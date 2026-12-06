/** Presentation logic for Settings > Agents and the agent summary on
 *  Settings > Status. The API already orders instances head first, then red,
 *  amber and healthy, each by name, so nothing here re-sorts. */
import type {
  Advisory,
  DatabaseLinkReport,
  HealthResponse,
  HeadIdentityView,
  InstanceView,
  InstancesResponse,
  JobReport,
} from "@/generated/api/types.gen"
import type { LedTone } from "@/components/settings/status-led"
import {
  errorSourceLabel,
  formatRejectionText,
  formatUptime,
  relativeTime,
  type CardState,
} from "@/components/settings/status-logic"
import { displayVersion, publicVersion, sameRelease } from "@/lib/version"

export type AgentTone = "emerald" | "amber" | "red" | "muted"

export interface AgentSummary {
  tone: AgentTone
  line: string
}

export interface AgentAdvisoryCard {
  instanceName: string
  tone: "red" | "amber"
  summary: string
  moreCount: number
  /** "2d ago", against the head's clock rather than the browser's. */
  lastSeenAgo: string
}

type ProblemRef = Pick<Advisory, "id" | "severity">

interface ProblemKind {
  matches: (problem: ProblemRef) => boolean
  label: string
  pluralLabel?: string
}

const OUT_OF_DATE_IDS = new Set(["instance-schema-behind", "instance-version-mismatch"])

// Order is the summary's word order, worst first. The last kind catches
// advisories forwarded from the agent's own /health and anything newer.
const PROBLEM_KINDS: ProblemKind[] = [
  { matches: ({ id }) => id === "instance-not-checking-in", label: "not checking in" },
  // In an agent's first 5 minutes the head has no counts yet, so only the
  // agent's own report says its writes are failing now.
  {
    matches: ({ id, severity }) =>
      id === "instance-writes-failing" ||
      (id === "ingestion-write-failures" && severity === "critical"),
    label: "with failing writes",
  },
  { matches: ({ id }) => OUT_OF_DATE_IDS.has(id), label: "out of date" },
  { matches: ({ id }) => id === "instance-schema-ahead", label: "newer than the head" },
  { matches: ({ id }) => id === "instance-name-conflict", label: "with a name conflict" },
  { matches: ({ id }) => id === "instance-name-not-set", label: "unnamed" },
  { matches: ({ id }) => id === "instance-restart-loop", label: "restarting" },
  { matches: ({ id }) => id === "log-format-rejected", label: "with a rejected log format" },
  { matches: () => true, label: "needs attention", pluralLabel: "need attention" },
]

function problemKindIndex(problem: ProblemRef): number {
  return PROBLEM_KINDS.findIndex((kind) => kind.matches(problem))
}

export function agentInstances(response: InstancesResponse | undefined): InstanceView[] {
  return (response?.instances ?? []).filter((instance) => !instance.isSelf)
}

export function agentsNeedingAttention(response: InstancesResponse | undefined): InstanceView[] {
  return agentInstances(response).filter((instance) => instance.status !== "ok")
}

const STATUS_LABELS: Record<InstanceView["status"], string> = {
  ok: "Healthy",
  warning: "Needs attention",
  critical: "Critical",
}

/** The status light's meaning in words, for screen readers. */
export function instanceStatusLabel(status: InstanceView["status"]): string {
  return STATUS_LABELS[status]
}

/** TanStack Router parses `?instance=123` into a number and `?instance=true`
 *  into a boolean, and instance names can be either. */
export function instanceSearchValue(value: unknown): string | undefined {
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (typeof value === "string" && value !== "") return value
  return undefined
}

export function instanceTone(instance: InstanceView): LedTone {
  if (instance.status === "critical") return "red"
  if (instance.status === "warning") return "amber"
  return "emerald"
}

/** "3 agents, 1 out of date, 1 not checking in". An agent counts once per
 *  kind, so one with two forwarded advisories still adds 1. */
export function agentSummary(response: InstancesResponse | undefined): AgentSummary | null {
  const agents = agentInstances(response)
  if (agents.length === 0) return null
  const kindCounts = PROBLEM_KINDS.map(() => 0)
  for (const agent of agents) {
    const agentKinds = new Set(agent.problems.map((problem) => problemKindIndex(problem)))
    for (const kindIndex of agentKinds) kindCounts[kindIndex] += 1
  }
  const agentCount = agents.length === 1 ? "1 agent" : `${agents.length} agents`
  const kindParts = PROBLEM_KINDS.flatMap((kind, kindIndex) => {
    const count = kindCounts[kindIndex]
    if (count === 0) return []
    return [`${count} ${count === 1 ? kind.label : (kind.pluralLabel ?? kind.label)}`]
  })
  let tone: AgentTone = "emerald"
  if (agents.some((agent) => agent.status === "critical")) tone = "red"
  else if (agents.some((agent) => agent.status === "warning")) tone = "amber"
  if (kindParts.length === 0) {
    return {
      tone,
      line: agents.length === 1 ? `${agentCount}, healthy` : `${agentCount}, all healthy`,
    }
  }
  return { tone, line: [agentCount, ...kindParts].join(", ") }
}

/** One card per agent needing attention. The backend sorts problems worst
 *  first, so the first one is the headline. */
export function agentAdvisoryCards(response: InstancesResponse | undefined): AgentAdvisoryCard[] {
  if (!response) return []
  const checkedAtMs = Date.parse(response.checkedAt)
  return agentsNeedingAttention(response).flatMap((agent) => {
    const worstProblem = agent.problems[0]
    if (!worstProblem) return []
    return [
      {
        instanceName: agent.instanceName,
        tone: agent.status === "critical" ? "red" : "amber",
        summary: worstProblem.summary,
        moreCount: agent.problems.length - 1,
        lastSeenAgo: relativeTime(agent.lastSeen, checkedAtMs),
      },
    ]
  })
}

/** A running agent would write its row straight back, so Remove only shows
 *  for rows that stopped checking in. */
export function canRemove(instance: InstanceView): boolean {
  return !instance.isSelf && !instance.checkingIn
}

/** A failed refetch keeps the last answer cached, but showing it would list
 *  agents as checking in while the head cannot read the table at all. */
export function instancesErrorState(
  isError: boolean,
  response: InstancesResponse | undefined,
): "error" | "loading" | "ready" {
  if (isError) return "error"
  if (!response) return "loading"
  return "ready"
}

/** Red when the instance was built for another migration, amber when only
 *  the version differs. */
export function versionTone(
  instance: InstanceView,
  head: HeadIdentityView,
): "red" | "amber" | null {
  if (instance.schemaRevision !== head.schemaRevision) return "red"
  if (!sameRelease(instance.appVersion, head.appVersion)) return "amber"
  return null
}

export function jobReportState(job: Pick<JobReport, "lastStatus">): CardState {
  if (job.lastStatus === "success") return { tone: "emerald", label: "ok" }
  if (job.lastStatus === "error") return { tone: "red", label: "failed" }
  if (job.lastStatus === "missed") return { tone: "amber", label: "missed" }
  if (!job.lastStatus) return { tone: "muted", label: "not run yet" }
  return { tone: "muted", label: job.lastStatus }
}

const SOURCE_REASON_LABELS: Record<string, string> = {
  missing: "missing",
  unreadable: "not readable",
  rejected: "rejected by Loki",
  unreachable: "unreachable",
}

export function sourceReasonLabel(reason: string | null | undefined): string {
  if (!reason) return "unavailable"
  return SOURCE_REASON_LABELS[reason] ?? reason
}

const SCHEMA_WAIT_STATES: Record<string, CardState> = {
  ready: { tone: "emerald", label: "ready" },
  waiting: { tone: "amber", label: "waiting for the head to migrate" },
  newer: { tone: "amber", label: "database is ahead of this build" },
  timeout: { tone: "red", label: "gave up waiting" },
}

/** Null for a head, which migrates instead of waiting. */
export function schemaWaitState(schemaWait: string | null | undefined): CardState | null {
  if (!schemaWait) return null
  return SCHEMA_WAIT_STATES[schemaWait] ?? { tone: "muted", label: schemaWait }
}

/** Writes failing now outrank a missing source; failedBatches counts since
 *  startup, so only the 5-minute count says whether it is still happening. */
export function agentIngestionState(
  ingestion: HealthResponse["ingestion"] | undefined,
  failedLastFiveMinutes: number | null | undefined,
): CardState {
  if (!ingestion) return { tone: "muted", label: "unknown" }
  if (ingestion.status === "disabled") return { tone: "muted", label: "turned off" }
  if (ingestion.status === "starting") return { tone: "muted", label: "starting" }
  if (!ingestion.running) return { tone: "amber", label: "not running" }
  if ((failedLastFiveMinutes ?? 0) > 0) return { tone: "red", label: "running, writes failing" }
  if ((ingestion.unavailableSources ?? []).length > 0) {
    return { tone: "amber", label: "running, a source is unavailable" }
  }
  if ((ingestion.formatRejectedSources ?? []).length > 0) {
    return { tone: "amber", label: "running, log format rejected" }
  }
  return { tone: "emerald", label: "running" }
}

/** A run of text in a summary line; red or amber parts are colored. */
export interface TextPart {
  text: string
  tone?: "red" | "amber"
  /** Versions break at their hyphens otherwise. */
  nowrap?: boolean
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1)
}

function withoutFinalPeriod(text: string): string {
  return text.endsWith(".") ? text.slice(0, -1) : text
}

/** The version as a tag without its +local suffix, "v0.23.0-dev.5". */
export function shortVersion(version: string): string {
  return displayVersion(publicVersion(version))
}

/** A few words for a problem, for a list row that has no room for the
 *  sentence. Problems the head computes get fixed wording; forwarded ones
 *  keep their own summary. */
export function problemHeadline(
  problem: Pick<Advisory, "id" | "summary" | "severity">,
  instanceName: string,
): string {
  switch (problem.id) {
    case "instance-not-checking-in":
      return "Not checking in"
    case "instance-writes-failing":
      return problem.severity === "critical" ? "Writes failing" : "Some writes failing"
    case "ingestion-write-failures":
      return problem.severity === "critical" ? "Writes failing" : "Writes failed since startup"
    case "instance-schema-behind":
    case "instance-version-mismatch":
      return "Out of date"
    case "instance-schema-ahead":
      return "Newer than the head"
    case "instance-name-conflict":
      return "Name used by more than one process"
    case "instance-name-not-set":
      return "Runs under the default name"
    case "instance-payload-unreadable":
      return "Health report unreadable"
  }
  const summary = withoutFinalPeriod(problem.summary)
  if (
    problem.id === "instance-ingestion-degraded" &&
    summary.startsWith(`Ingestion on ${instanceName} `)
  ) {
    return "Ingestion not running"
  }
  const namePrefix = `${instanceName} `
  if (!summary.startsWith(namePrefix)) return summary
  const rest = summary.slice(namePrefix.length)
  if (rest.startsWith("cannot read ")) return `Can't read ${rest.slice("cannot read ".length)}`
  return capitalize(rest)
}

export function countText(count: number, singular: string, plural = `${singular}s`): string {
  return `${count.toLocaleString()} ${count === 1 ? singular : plural}`
}

/** True when access ingestion is turned off and the instance tails only error logs. */
export function isErrorOnlyInstance(instance: InstanceView): boolean {
  const sources = instance.payload?.sources ?? []
  const errorSources = instance.payload?.errorSources ?? []
  return (
    sources.length === 0 &&
    errorSources.length > 0 &&
    instance.health?.ingestion.status === "disabled"
  )
}

/** The second line of an agent's list row: what is wrong, or "Healthy" and
 *  how much it read in the last 5 minutes. */
export function instanceRowLine(instance: InstanceView): TextPart[] {
  const [worstProblem, ...otherProblems] = instance.problems
  if (worstProblem) {
    const parts: TextPart[] = [{ text: problemHeadline(worstProblem, instance.instanceName) }]
    if (otherProblems.length > 0)
      parts.push({ text: `${countText(otherProblems.length, "more problem")}` })
    return parts
  }
  const parts: TextPart[] = [{ text: "Healthy" }]
  const payload = instance.payload
  const sources = payload?.sources ?? []
  const errorSources = payload?.errorSources ?? []
  const linesLastFiveMinutes = payload?.lines5M
  const failedLastFiveMinutes = payload?.failed5M ?? 0
  if (sources.length === 0 && errorSources.length > 0) {
    const errorCount = countText(errorSources.length, "error log source")
    parts.push({ text: instance.isSelf ? `serves the UI, ${errorCount}` : errorCount })
  } else if (sources.length === 0) {
    parts.push({ text: instance.isSelf ? "serves the UI, no log sources" : "no log sources" })
  } else if (linesLastFiveMinutes === null || linesLastFiveMinutes === undefined) {
    parts.push({ text: "line count needs 5 minutes of heartbeats" })
  } else {
    parts.push({ text: `${countText(linesLastFiveMinutes, "line")} in 5 min` })
  }
  if (failedLastFiveMinutes > 0)
    parts.push({ text: `${failedLastFiveMinutes.toLocaleString()} failed`, tone: "red" })
  return parts
}

/** The line under the agent's name in its details: when it was last seen,
 *  how long it has run, whether its version matches the head's, and its
 *  database connection when it reports one. */
export function instanceHeaderLine(
  instance: InstanceView,
  head: HeadIdentityView,
  checkedAtMs: number,
): TextPart[][] {
  const seen = relativeTime(instance.lastSeen, checkedAtMs)
  const drift = versionTone(instance, head)
  const version: TextPart[] = drift
    ? [
        { text: shortVersion(instance.appVersion), tone: drift, nowrap: true },
        { text: ", head " },
        { text: shortVersion(head.appVersion), nowrap: true },
      ]
    : [{ text: shortVersion(instance.appVersion), nowrap: true }]
  const databaseLink = databaseLinkState(instance.payload?.databaseLink)
  // Non-breaking up to the state, so a wrapped line never ends on "database" or "connection".
  const connection: TextPart[][] = databaseLink
    ? [[{ text: `database\u00a0connection\u00a0${databaseLink.text}` }]]
    : []
  if (!instance.checkingIn) {
    return [
      [{ text: `Last seen ${seen}`, tone: "red" }],
      version,
      ...connection,
      [{ text: "details from its last heartbeat" }],
    ]
  }
  const uptime = formatUptime(instance.startedAt, checkedAtMs)
  return [
    [{ text: `Seen ${seen}` }],
    ...(uptime ? [[{ text: uptime }]] : []),
    version,
    ...connection,
  ]
}

export type LinkLock = "verified" | "encrypted" | "open"

export interface DatabaseLinkState {
  text: string
  hint: string
  lock: LinkLock
}

/** Null for an instance on a release that doesn't report its link. */
export function databaseLinkState(
  link: DatabaseLinkReport | null | undefined,
): DatabaseLinkState | null {
  if (!link) return null
  let lock: LinkLock = "open"
  let text = "not encrypted"
  if (link.encrypted && link.serverVerified) {
    lock = "verified"
    text = "encrypted, server verified"
  } else if (link.encrypted) {
    lock = "encrypted"
    text = "encrypted"
  }
  return { text, hint: `Database connection ${text}`, lock }
}

/** Why the version is colored, in words. */
export function versionDriftText(tone: "red" | "amber" | null): string | null {
  if (tone === "red") return "built for a different migration than the head"
  if (tone === "amber") return "a different version than the head"
  return null
}

/** A failed write's message without the exception class prefixes, so the
 *  database's own sentence leads. */
export function errorHeadline(message: string): string {
  return message
    .replace(/^\([^)]*\)\s*/, "")
    .replace(/^<class '[^']*'>:\s*/, "")
    .trim()
}

export type DetailSectionId =
  | "ingestion"
  | "last-error"
  | "sources"
  | "jobs"
  | "geoip"
  | "instance"
  | "server-locations"

export interface DetailSection {
  id: DetailSectionId
  title: string
  tone: LedTone
  summary: TextPart[]
}

/** Lights that describe the agent right now. Once it stops checking in they
 *  only say how it was at its last heartbeat, so they go grey. */
export function liveTone(tone: LedTone, checkingIn: boolean): LedTone {
  return checkingIn ? tone : "muted"
}

function partTone(tone: LedTone): TextPart["tone"] {
  return tone === "red" || tone === "amber" ? tone : undefined
}

function formatShortDate(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short" })
}

function ingestionSection(instance: InstanceView): DetailSection {
  const health = instance.health
  const title = "Ingestion"
  if (!health) {
    return {
      id: "ingestion",
      title,
      tone: "muted",
      summary: [{ text: "Unknown" }, { text: "no readable health report" }],
    }
  }
  const failedLastFiveMinutes = instance.payload?.failed5M ?? 0
  const state = agentIngestionState(health.ingestion, failedLastFiveMinutes)
  const parsedLines = { text: countText(health.ingestion.parsedLines, "line") }
  if (!instance.checkingIn) {
    return {
      id: "ingestion",
      title,
      tone: "muted",
      summary: [{ text: `${capitalize(state.label)} when last seen` }, parsedLines],
    }
  }
  return {
    id: "ingestion",
    title,
    tone: state.tone,
    summary: [
      { text: capitalize(state.label), tone: partTone(state.tone) },
      failedLastFiveMinutes > 0
        ? { text: `${failedLastFiveMinutes.toLocaleString()} failed in 5 min` }
        : parsedLines,
    ],
  }
}

function lastErrorSection(instance: InstanceView): DetailSection | null {
  const message = instance.payload?.lastError?.message
  if (!message) return null
  // The last error is kept since startup; only a failure in the last 5
  // minutes means writes are still failing.
  const failingNow = (instance.payload?.failed5M ?? 0) > 0
  const tone = liveTone(failingNow ? "red" : "amber", instance.checkingIn)
  return {
    id: "last-error",
    title: "Last error",
    tone,
    summary: [{ text: errorHeadline(message) }],
  }
}

function sourcesSection(instance: InstanceView, ingestionShowsLines: boolean): DetailSection {
  const sources = instance.payload?.sources ?? []
  const errorSources = instance.payload?.errorSources ?? []
  const title = "Sources"
  if (sources.length === 0 && errorSources.length === 0)
    return { id: "sources", title, tone: "muted", summary: [{ text: "None reported" }] }
  const unavailableCount =
    sources.filter((source) => !source.available).length +
    errorSources.filter((source) => source.available === false).length
  const rejectedCount = sources.filter(
    (source) => source.available && source.formatRejection,
  ).length
  let worst: LedTone = "emerald"
  if (unavailableCount > 0) worst = "red"
  else if (rejectedCount > 0) worst = "amber"
  const tone = liveTone(worst, instance.checkingIn)
  if (sources.length === 0) {
    if (errorSources.length === 1) {
      const [source] = errorSources
      const label = { text: source.path || "unnamed source" }
      if (source.available === false) {
        return {
          id: "sources",
          title,
          tone,
          summary: [label, { text: errorSourceLabel(source), tone: partTone(tone) }],
        }
      }
      return {
        id: "sources",
        title,
        tone,
        summary: [label, { text: countText(source.linesRead ?? 0, "line read", "lines read") }],
      }
    }
    const totalErrorLines = errorSources.reduce((sum, source) => sum + (source.linesRead ?? 0), 0)
    return {
      id: "sources",
      title,
      tone,
      summary: [
        { text: countText(errorSources.length, "error log source") },
        unavailableCount > 0
          ? { text: `${unavailableCount.toLocaleString()} unavailable`, tone: partTone(tone) }
          : { text: countText(totalErrorLines, "line read", "lines read") },
      ],
    }
  }
  if (errorSources.length > 0) {
    const totalAccessLines = sources.reduce((sum, source) => sum + (source.parsedLines ?? 0), 0)
    return {
      id: "sources",
      title,
      tone,
      summary: [
        {
          text: `${sources.length.toLocaleString()} access, ${errorSources.length.toLocaleString()} error`,
        },
        unavailableCount > 0
          ? { text: `${unavailableCount.toLocaleString()} unavailable`, tone: partTone(tone) }
          : rejectedCount > 0
            ? { text: `${countText(rejectedCount, "format")} rejected`, tone: partTone(tone) }
            : { text: countText(totalAccessLines, "access line") },
      ],
    }
  }
  if (sources.length === 1) {
    const [source] = sources
    const label = { text: source.label || "unnamed source" }
    if (!source.available)
      return {
        id: "sources",
        title,
        tone,
        summary: [label, { text: sourceReasonLabel(source.reason), tone: partTone(tone) }],
      }
    if (source.formatRejection)
      return {
        id: "sources",
        title,
        tone,
        summary: [
          label,
          {
            text: formatRejectionText(
              source.formatRejection,
              source.logFormat,
              source.detectedFormat,
            ),
            tone: partTone(tone),
          },
        ],
      }
    // The Ingestion line already counts the lines when nothing fails.
    const second = ingestionShowsLines
      ? { text: source.logFormat || "format pending" }
      : { text: countText(source.parsedLines ?? 0, "line") }
    return { id: "sources", title, tone, summary: [label, second] }
  }
  const totalLines = sources.reduce((sum, source) => sum + (source.parsedLines ?? 0), 0)
  return {
    id: "sources",
    title,
    tone,
    summary: [
      { text: countText(sources.length, "source") },
      unavailableCount > 0
        ? { text: `${unavailableCount.toLocaleString()} unavailable`, tone: partTone(tone) }
        : rejectedCount > 0
          ? { text: `${countText(rejectedCount, "format")} rejected`, tone: partTone(tone) }
          : { text: countText(totalLines, "line") },
    ],
  }
}

function jobsSection(instance: InstanceView, nowMs: number): DetailSection {
  const jobs = instance.payload?.jobs ?? []
  const title = "Scheduled jobs"
  if (jobs.length === 0)
    return { id: "jobs", title, tone: "muted", summary: [{ text: "None reported" }] }
  const failedJobs = jobs.filter((job) => job.lastStatus === "error")
  const countsByLabel = new Map<string, number>()
  for (const job of jobs) {
    if (job.lastStatus === "error") continue
    const label = jobReportState(job).label
    countsByLabel.set(label, (countsByLabel.get(label) ?? 0) + 1)
  }
  const summary: TextPart[] = []
  if (failedJobs.length === 1) {
    const [failedJob] = failedJobs
    const when = failedJob.lastStart ? ` ${relativeTime(failedJob.lastStart, nowMs)}` : ""
    summary.push({ text: `${failedJob.name || failedJob.id || "A job"} failed${when}` })
  } else if (failedJobs.length > 1) {
    summary.push({ text: `${failedJobs.length.toLocaleString()} failed` })
  }
  for (const [label, count] of countsByLabel)
    summary.push({ text: `${count.toLocaleString()} ${label}` })
  let tone: LedTone = "muted"
  if (failedJobs.length > 0) tone = "red"
  else if (jobs.some((job) => job.lastStatus === "missed")) tone = "amber"
  else if (jobs.some((job) => job.lastStatus === "success")) tone = "emerald"
  if (!instance.checkingIn) {
    const lastPart = summary[summary.length - 1]
    summary[summary.length - 1] = { text: `${lastPart.text} when last seen` }
  }
  return { id: "jobs", title, tone: liveTone(tone, instance.checkingIn), summary }
}

function geoipSection(instance: InstanceView, nowMs: number): DetailSection {
  const geoip = instance.health?.geoip
  const title = "GeoIP"
  if (!geoip) return { id: "geoip", title, tone: "muted", summary: [{ text: "Unknown" }] }
  if (!geoip.available) {
    if (!instance.checkingIn)
      return {
        id: "geoip",
        title,
        tone: "muted",
        summary: [{ text: "City not loaded when last seen" }],
      }
    return { id: "geoip", title, tone: "red", summary: [{ text: "City not loaded", tone: "red" }] }
  }
  const built = geoip.dbBuildDate
    ? ` built ${formatShortDate(geoip.dbBuildDate)}, ${relativeTime(geoip.dbBuildDate, nowMs)}`
    : " loaded"
  const summary: TextPart[] = geoip.asnAvailable
    ? [{ text: `City and ASN${built}` }]
    : [{ text: `City${built}` }, { text: "ASN not loaded" }]
  if (!instance.checkingIn)
    return {
      id: "geoip",
      title,
      tone: "muted",
      summary: [{ text: "Loaded when last seen" }, ...summary],
    }
  return { id: "geoip", title, tone: "emerald", summary }
}

function instanceSection(instance: InstanceView): DetailSection {
  const health = instance.health
  const schemaWait = schemaWaitState(health?.schemaWait)
  const summary: TextPart[] = [
    { text: instance.mode },
    { text: `migration ${instance.schemaRevision}` },
  ]
  let tone: LedTone = "muted"
  if (health) {
    const reachable = health.database.reachable
    summary.push({
      text: reachable ? "database reachable" : "database unreachable",
      tone: reachable ? undefined : "red",
    })
    tone = reachable ? "emerald" : "red"
    if (schemaWait && tone === "emerald" && schemaWait.tone !== "emerald") tone = schemaWait.tone
    if (schemaWait?.tone === "red") tone = "red"
  }
  if (!instance.checkingIn) {
    tone = "muted"
    for (const part of summary) part.tone = undefined
  }
  return { id: "instance", title: "Instance", tone, summary }
}

function serverLocationsSection(instance: InstanceView): DetailSection {
  const serverLocations = instance.serverLocations
  const title = "Server locations"
  if (serverLocations.length === 0) {
    return {
      id: "server-locations",
      title,
      tone: "muted",
      summary: [
        {
          text: isErrorOnlyInstance(instance)
            ? "Not recorded for error-only instances"
            : "None recorded yet",
        },
      ],
    }
  }
  if (serverLocations.length === 1) {
    const [serverLocation] = serverLocations
    return {
      id: "server-locations",
      title,
      tone: "emerald",
      summary: [
        { text: serverLocation.server },
        { text: `${serverLocation.latitude.toFixed(2)}, ${serverLocation.longitude.toFixed(2)}` },
      ],
    }
  }
  return {
    id: "server-locations",
    title,
    tone: "emerald",
    summary: [
      { text: countText(serverLocations.length, "server") },
      { text: serverLocations.map((serverLocation) => serverLocation.server).join(", ") },
    ],
  }
}

/** The detail sections of an agent, each with a light and a one-line
 *  summary. Red and amber sections come first so a failure is on the first
 *  screen; the rest keep their usual order. */
export function instanceDetailSections(instance: InstanceView, nowMs: number): DetailSection[] {
  const ingestion = ingestionSection(instance)
  const ingestionShowsLines = (instance.payload?.failed5M ?? 0) === 0 && instance.health !== null
  const sections = [
    ingestion,
    lastErrorSection(instance),
    sourcesSection(instance, ingestionShowsLines),
    jobsSection(instance, nowMs),
    geoipSection(instance, nowMs),
    instanceSection(instance),
    serverLocationsSection(instance),
  ].filter((section): section is DetailSection => section !== null)
  const needsAttention = (section: DetailSection) =>
    section.tone === "red" || section.tone === "amber"
  return [
    ...sections.filter(needsAttention),
    ...sections.filter((section) => !needsAttention(section)),
  ]
}

/** How far to scroll, up when negative, so a deep-linked row and its
 *  details show, without pushing the card's title and column headers off
 *  the top unless the row would stay out of view. Rects are relative to the
 *  viewport. */
export function deepLinkScrollDelta({
  viewportTop,
  viewportBottom,
  cardTop,
  rowTop,
  rowBottom,
  detailBottom,
}: {
  viewportTop: number
  viewportBottom: number
  cardTop: number
  rowTop: number
  rowBottom: number
  detailBottom: number
}): number {
  const margin = 16
  if (rowTop < viewportTop) {
    // Above the viewport: up to the card's top when the row still shows
    // from there, otherwise just far enough to show the row.
    const toCardTop = Math.min(0, cardTop - viewportTop)
    if (rowBottom - toCardTop <= viewportBottom) return toCardTop
    return rowTop - viewportTop - margin
  }
  const needed = detailBottom + margin - viewportBottom
  if (needed <= 0) return 0
  const keepCard = Math.max(0, Math.min(needed, cardTop - viewportTop))
  if (rowBottom - keepCard <= viewportBottom) return keepCard
  return Math.max(0, Math.min(needed, rowTop - viewportTop - margin))
}

/** The agent a deep link names, or null when it is not in the list, so a
 *  stale link doesn't open an empty drawer. */
export function deepLinkedInstance(
  response: InstancesResponse | undefined,
  instanceName: string | undefined,
): InstanceView | null {
  if (!instanceName) return null
  return response?.instances.find((instance) => instance.instanceName === instanceName) ?? null
}

/** What to say when removing an agent failed, or null for a 404, which
 *  means someone else already removed it. The generated client throws the
 *  parsed error body. */
export function removeFailureMessage(error: unknown, instanceName: string): string | null {
  const status =
    typeof error === "object" && error !== null && "status_code" in error
      ? error.status_code
      : undefined
  if (status === 404) return null
  return `Could not remove ${instanceName}. Try again.`
}
