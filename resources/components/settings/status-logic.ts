/** Pure presentation logic for the Settings > Status page. Kept free of React
 *  so state derivation is unit-testable without rendering. */
import type { HealthIngestionStatus, HealthResponse, MeResponse, OidcStatus } from "@/lib/api"
import type {
  CrowdSecStatusResponse,
  HypertableStatsView,
  LogFileView,
  SchedulerJobView,
  ServerLocationsResponse,
} from "@/generated/api/types.gen"
import type { LogRecord } from "@/lib/logstream"
import type { LiveFeedStatus } from "@/lib/websocket"
import type { LedTone } from "@/components/settings/status-led"

export interface CardState {
  tone: LedTone
  label: string
  detail?: string
}

export interface AdvisoryCard {
  id: string
  tone: LedTone
  label: string
  detail?: string
  remedy?: string
  docsUrl?: string
}

export function overallState(
  health: HealthResponse | undefined,
  isError: boolean,
  agentAttentionCount = 0,
): CardState {
  if (isError) {
    return { tone: "red", label: "Unreachable", detail: "The API did not answer the health probe." }
  }
  if (!health) return { tone: "muted", label: "Loading" }
  if (health.status !== "healthy") {
    return {
      tone: "amber",
      label: "Degraded",
      detail: "One or more components are not operational.",
    }
  }
  const advisoryCount = (health.advisories ?? []).length
  if (advisoryCount > 0 || agentAttentionCount > 0) {
    return {
      tone: "amber",
      label: "Attention",
      detail: asSentences(attentionParts(advisoryCount, agentAttentionCount)),
    }
  }
  return { tone: "emerald", label: "Healthy", detail: "All components operational." }
}

/** Generic operator advisories from health; one status-page card each. */
export function advisoryCards(health: HealthResponse | undefined): AdvisoryCard[] {
  return (health?.advisories ?? []).map((a) => ({
    id: a.id,
    tone: a.severity === "critical" ? "red" : "amber",
    label: a.summary,
    detail: a.detail ?? undefined,
    remedy: a.remedy ?? undefined,
    docsUrl: a.docsUrl ?? undefined,
  }))
}

export function unavailableIngestionState(
  sources: readonly { kind: string; reason?: string | null }[],
): CardState {
  const onlyFilesWithReason = (reason: string) =>
    sources.every((source) => source.kind === "file" && source.reason === reason)
  if (onlyFilesWithReason("missing")) {
    return {
      tone: "amber",
      label: "Running, log file missing",
      detail: "A configured log file is missing. Ingestion is waiting for it to appear.",
    }
  }
  if (onlyFilesWithReason("unreadable")) {
    return {
      tone: "amber",
      label: "Running, log file not readable",
      detail:
        "GeoMetrikks cannot read a configured log file. Check its permissions and those of its directory. Ingestion resumes once it can.",
    }
  }
  if (sources.some((source) => source.kind === "loki" && source.reason === "rejected")) {
    return {
      tone: "amber",
      label: "Running, Loki rejected the query",
      detail: "Check LOKI_QUERIES and the credentials. Ingestion retries every poll.",
    }
  }
  return {
    tone: "amber",
    label: "Running, log source unavailable",
    detail: "A configured log source is unavailable. Ingestion is waiting for it to come back.",
  }
}

export function ingestionState(health: HealthResponse | undefined, isError: boolean): CardState {
  if (isError || !health) return { tone: "muted", label: "Unknown" }
  // Muted, not amber: a deliberate operator setting (UI-head deployments),
  // not a fault. Same treatment as authState's disabled branch.
  if (health.ingestion.status === "disabled") {
    return {
      tone: "muted",
      label: "Disabled",
      detail:
        "Log tailing is turned off (LOGPARSER_ENABLED=false). This instance serves data ingested by other instances or agents.",
    }
  }
  if (!health.ingestion.running) {
    return {
      tone: "amber",
      label: "Not running",
      detail: "No log files are being tailed. Check the Logs tab for ingestion errors.",
    }
  }
  const unavailable = unavailableSources(health)
  if (unavailable.length > 0) return unavailableIngestionState(unavailable)
  if (formatRejectedSources(health).length > 0) {
    return {
      tone: "amber",
      label: FORMAT_REJECTED_LABEL,
      detail:
        "GeoMetrikks rejected a source's log format. The advisory names each source and the fix.",
    }
  }
  return { tone: "emerald", label: "Running" }
}

export const FORMAT_REJECTED_LABEL = "Running, log format rejected"

/** Whether the Ingestion row counts toward the board's Degraded verdict. A
 *  rejected format alone doesn't: the advisory already makes it Attention. */
export function ingestionCounts(health: HealthResponse | undefined): boolean {
  return ingestionState(health, false).label !== FORMAT_REJECTED_LABEL
}

type FormatRejectedSource = NonNullable<HealthIngestionStatus["formatRejectedSources"]>[number]

export function formatRejectedSources(
  health: { ingestion: Pick<HealthIngestionStatus, "formatRejectedSources"> } | undefined,
): FormatRejectedSource[] {
  return health?.ingestion.formatRejectedSources ?? []
}

/** "traefik-json rejected, looks like geometrikks-json" or "nginx: access
 *  logs off", from a /health entry or an agent's source report. */
export function formatRejectionText(
  reason: string,
  format: string | null | undefined,
  detected: string | null | undefined,
): string {
  let state: string
  if (reason === "geo-only") state = format ? `${format}: access logs off` : "access logs off"
  else state = format ? `${format} rejected` : "format rejected"
  return detected ? `${state}, looks like ${detected}` : state
}

export function rejectedSourceFor(
  health: HealthResponse | undefined,
  kind: "file" | "loki",
  match: (label: string) => boolean,
): FormatRejectedSource | undefined {
  return formatRejectedSources(health).find((source) => source.kind === kind && match(source.label))
}

export function sourceRejectionText(source: FormatRejectedSource): string {
  return formatRejectionText(source.reason, source.format, source.detectedFormat)
}

export interface SourceRowState {
  available: boolean
  unavailableReason?: string | null
  rejection?: FormatRejectedSource
}

/** A file or Loki row's state. /health polls faster than the file and Loki
 *  lists, so its unavailable entry wins over a list row that still says
 *  available, and hides that row's rejection. That override needs an exact
 *  join: a name-only match from an older backend could pick the wrong file. */
function sourceRowState(
  health: HealthResponse | undefined,
  kind: "file" | "loki",
  listedAvailable: boolean,
  match: (label: string) => boolean,
  exactJoin: boolean,
): SourceRowState {
  const unavailable = exactJoin
    ? unavailableSources(health).find((source) => source.kind === kind && match(source.label))
    : undefined
  if (unavailable) return { available: false, unavailableReason: unavailable.reason }
  if (!listedAvailable) return { available: false }
  const rejection = rejectedSourceFor(health, kind, match)
  return rejection ? { available: true, rejection } : { available: true }
}

export function fileRowState(
  health: HealthResponse | undefined,
  file: LogFileView,
): SourceRowState {
  return sourceRowState(
    health,
    "file",
    file.available,
    (label) => fileHealthLabelMatches(file, label),
    Boolean(file.path),
  )
}

export function lokiRowState(
  health: HealthResponse | undefined,
  source: { label: string; available: boolean },
): SourceRowState {
  return sourceRowState(health, "loki", source.available, (label) => label === source.label, true)
}

/** Whether a /health file label is this file. Two configured paths can share
 *  a file name, and the file list then calls the second "access.log.2", so
 *  only an older backend without `path` falls back to the name. */
export function fileHealthLabelMatches(file: LogFileView, label: string): boolean {
  if (file.path) return file.path === label
  return label.split(/[\\/]/).pop() === file.name
}

type UnavailableSource = NonNullable<HealthIngestionStatus["unavailableSources"]>[number]

export function unavailableSources(
  health:
    | { ingestion: Pick<HealthIngestionStatus, "unavailableSources" | "missingFiles"> }
    | undefined,
): UnavailableSource[] {
  if (!health) return []
  return (
    health.ingestion.unavailableSources ??
    (health.ingestion.missingFiles ?? []).map((label) => ({
      kind: "file",
      label,
      reason: "missing",
    }))
  )
}

export type AgentSidebarIngestion = "running" | "inactive" | "none"

export type SidebarIngestionVariant =
  | "offline"
  | "degraded"
  | "attention"
  | "disabled"
  | "running"
  | "inactive"

/** Semantics of the sidebar's ingestion-health dot; the component maps the
 * variant to colors/labels. Degraded wins over advisories, which win over the
 * configured-off state. An agent needing attention counts as an advisory, but
 * the head's own offline and degraded states still come first. */
export function sidebarIngestionVariant(
  health: HealthResponse | undefined,
  isError: boolean,
  agentAttentionCount = 0,
  options?: { agentIngestion?: AgentSidebarIngestion },
): SidebarIngestionVariant {
  if (isError) return "offline"
  if (!health) return "inactive"
  if (health.status === "degraded") return "degraded"
  if ((health.advisories ?? []).length > 0 || agentAttentionCount > 0) return "attention"
  if (health.ingestion.status === "disabled") {
    if (options?.agentIngestion === "running") return "running"
    if (options?.agentIngestion === "inactive") return "inactive"
    return "disabled"
  }
  if (health.ingestion.running) return "running"
  return "inactive"
}

function countedAttention(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? `${singular} needs` : `${plural} need`} attention`
}

/** ["2 advisories need attention", "1 agent needs attention"], empty when nothing does. */
export function attentionParts(advisoryCount: number, agentAttentionCount = 0): string[] {
  const parts: string[] = []
  if (advisoryCount > 0) parts.push(countedAttention(advisoryCount, "advisory", "advisories"))
  if (agentAttentionCount > 0) parts.push(countedAttention(agentAttentionCount, "agent", "agents"))
  return parts
}

function asSentences(parts: string[]): string {
  return parts.map((part) => `${part}.`).join(" ")
}

export function sidebarStatusTooltip(
  base: string,
  advisoryCount: number,
  variant: "degraded" | "attention",
  agentAttentionCount = 0,
): string {
  const parts = attentionParts(advisoryCount, agentAttentionCount)
  if (parts.length === 0) return base
  const countText = asSentences(parts)
  if (variant === "attention") {
    const page = advisoryCount === 0 ? "Settings > Agents" : "Settings > Status"
    return `${countText} See ${page}.`
  }
  const separator = /[.!?]$/.test(base) ? " " : ". "
  const statusLink = base.includes("Settings > Status") ? "" : " See Settings > Status."
  return `${base}${separator}${countText}${statusLink}`
}

/** The tail of an agent's Status card, after its worst problem. */
export function agentMoreProblemsText(moreCount: number): string | null {
  if (moreCount <= 0) return null
  return `And ${moreCount} more ${moreCount === 1 ? "problem" : "problems"}.`
}

export function databaseState(health: HealthResponse | undefined): CardState {
  if (!health) return { tone: "muted", label: "Unknown" }
  if (!health.database.reachable) {
    return {
      tone: "red",
      label: "Unreachable",
      detail: "Running in degraded mode without a database.",
    }
  }
  if (health.database.servicesActive === false) {
    return {
      tone: "amber",
      label: "Reachable, services paused",
      detail: "Background jobs and ingestion are waiting for recovery. See the advisory above.",
    }
  }
  return { tone: "emerald", label: "Connected" }
}

export function geoipState(health: HealthResponse | undefined): CardState {
  if (!health) return { tone: "muted", label: "Unknown" }
  return health.geoip.available
    ? { tone: "emerald", label: "Available" }
    : {
        tone: "amber",
        label: "Missing",
        detail: "The City database is unavailable. GeoMetrikks cannot locate requests.",
      }
}

export function crowdsecState(
  status: CrowdSecStatusResponse | undefined,
  isError: boolean,
): CardState {
  if (isError) return { tone: "muted", label: "Unavailable" }
  if (!status) return { tone: "muted", label: "Unknown" }
  if (!status.enabled) return { tone: "muted", label: "Disabled" }
  return status.lapiReachable
    ? { tone: "emerald", label: "LAPI reachable" }
    : {
        tone: "red",
        label: "LAPI unreachable",
        detail: "Viewing and managing bans is unavailable until the LAPI answers.",
      }
}

export function accessLogFiles(files: LogFileView[] | undefined): LogFileView[] {
  return (files ?? []).filter((f) => f.kind === "access")
}

export function fileUnavailableReasonLabel(reason: string | null | undefined): string {
  if (reason === "missing") return "missing"
  if (reason === "unreadable") return "not readable"
  return "unavailable"
}

/** Why an unavailable access log cannot be tailed, from its file source's
 *  health entry. */
export function accessLogUnavailableLabel(
  file: LogFileView,
  health: HealthResponse | undefined,
): string {
  const source = unavailableSources(health).find(
    (candidate) => candidate.kind === "file" && fileHealthLabelMatches(file, candidate.label),
  )
  return fileUnavailableReasonLabel(source?.reason)
}

type ErrorSourceState = {
  available?: boolean
  reason?: string | null
}

/** Green while the source can be read, else the tone the access sources use on
 *  that surface: amber on the desktop board, red in the phone drawer. */
export function errorSourceTone(source: ErrorSourceState, surface: "board" | "drawer"): LedTone {
  if (source.available !== false) return "emerald"
  return surface === "board" ? "amber" : "red"
}

/** An error source's state in words, lowercase like the access sources'. A
 *  failed GeoIP reload also reports `failed` while the tails keep reading, so
 *  that copy must not say ingestion stopped. */
export function errorSourceLabel(source: ErrorSourceState): string {
  if (source.available !== false) return "available"
  switch (source.reason) {
    case "missing":
      return "missing"
    case "unreadable":
      return "not readable"
    case "unreachable":
      return "unreachable"
    case "rejected":
      return "rejected by Loki"
    case "paused":
      return "waiting for the database"
    case "failed":
      return "failed, see the server log"
    default:
      return "unavailable"
  }
}

export interface ErrorTotalPart {
  kind: "ignored" | "dropped"
  text: string
}

function entryWord(count: number): string {
  return count === 1 ? "entry" : "entries"
}

/** Service-wide error entry loss lines shown under Error log sources.
 *  Empty when both counts are zero or stats have not loaded yet. */
export function errorTotalsParts(
  stats: { errorIgnoredLines?: number; errorDroppedLines?: number } | null | undefined,
): ErrorTotalPart[] {
  if (!stats) return []
  const parts: ErrorTotalPart[] = []
  const ignored = stats.errorIgnoredLines ?? 0
  const dropped = stats.errorDroppedLines ?? 0
  if (ignored > 0) {
    parts.push({
      kind: "ignored",
      text: `${ignored.toLocaleString()} ${entryWord(ignored)} ignored by LOGPARSER_IGNORE_IPS`,
    })
  }
  if (dropped > 0) {
    parts.push({
      kind: "dropped",
      text: `${dropped.toLocaleString()} ${entryWord(dropped)} lost to failed database writes`,
    })
  }
  return parts
}

/** "5 skipped" when an error source skipped raw lines, else null. */
export function errorSourceSkippedText(skippedLines: number | undefined): string | null {
  if (skippedLines === undefined || skippedLines <= 0) return null
  return `${skippedLines.toLocaleString()} skipped`
}

export interface ServerLocationRow {
  server: string
  coords: string
  source: "auto" | "override"
  /** "Traffic 23 Aug" / "Traffic 2 months ago" / "No traffic". Day precision
   *  is all the backend has (it reads the daily server aggregate). */
  lastSeen: string
  /** A stale auto row; "No traffic" or 14+ days since the last day with events. */
  stale: boolean
}

const STALE_AFTER_DAYS = 14

/** Per-server rows for the Settings > Status server locations block: the
 *  server, lat/lon to 2 decimals, auto/override so an operator can tell a
 *  detected location from a configured one (e.g. diagnosing CGNAT drift),
 *  and when the server last recorded traffic so a retired one stands out.
 *  nowMs injected for testability. */
export function serverLocationRows(
  data: ServerLocationsResponse | undefined,
  nowMs: number = Date.now(),
): ServerLocationRow[] {
  return (data?.locations ?? []).map((serverLocation) => {
    const lastMs = serverLocation.lastEventDay
      ? Date.parse(`${serverLocation.lastEventDay}T00:00:00Z`)
      : null
    const ageDays = lastMs === null ? Infinity : Math.floor((nowMs - lastMs) / 86_400_000)
    return {
      server: serverLocation.server,
      coords: `${serverLocation.latitude.toFixed(2)}, ${serverLocation.longitude.toFixed(2)}`,
      source: serverLocation.source,
      lastSeen: lastMs === null ? "No traffic" : `Traffic ${formatLastDay(lastMs, ageDays)}`,
      stale: serverLocation.source === "auto" && ageDays >= STALE_AFTER_DAYS,
    }
  })
}

function formatLastDay(lastMs: number, ageDays: number): string {
  if (ageDays <= 0) return "today"
  if (ageDays === 1) return "yesterday"
  if (ageDays < 30) return `${ageDays}d ago`
  return new Date(lastMs).toLocaleDateString(undefined, {
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  })
}

export function formatSize(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${bytes} B`
}

/** "2.2M" / "15.4k" style approximate row counts; "-" when unknown. */
export function formatApproxRows(rows: number | null | undefined): string {
  if (rows === null || rows === undefined) return "-"
  if (rows >= 1_000_000) return `${(rows / 1_000_000).toFixed(1)}M`
  if (rows >= 1_000) return `${(rows / 1_000).toFixed(1)}k`
  return `${rows}`
}

/** Aggregate compression ratio across hypertables that have compressed
 *  chunks; null when the compression policies have not run yet. */
export function compressionSummary(hypertables: HypertableStatsView[] | undefined): string | null {
  let before = 0
  let after = 0
  for (const t of hypertables ?? []) {
    if (t.beforeCompressionBytes !== null && t.afterCompressionBytes !== null) {
      before += t.beforeCompressionBytes
      after += t.afterCompressionBytes
    }
  }
  if (before === 0 || after === 0) return null
  const ratio = (before / after).toFixed(1)
  return `${ratio}x (${formatSize(before)} compressed to ${formatSize(after)})`
}

const TIME_UNITS: Array<[label: string, ms: number]> = [
  ["d", 86_400_000],
  ["h", 3_600_000],
  ["m", 60_000],
  ["s", 1_000],
]

/** "3m ago" / "in 2d" / "never". nowMs injected for testability. */
export function relativeTime(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return "never"
  const diffMs = Date.parse(iso) - nowMs
  const abs = Math.abs(diffMs)
  for (const [label, ms] of TIME_UNITS) {
    if (abs >= ms || label === "s") {
      const value = Math.floor(abs / ms)
      return diffMs < 0 ? `${value}${label} ago` : `in ${value}${label}`
    }
  }
  return "now"
}

/** "up 2h 12m" / "up 2d 0h" / "up <1m"; null when start time is unknown. */
export function formatUptime(startedAt: string | null | undefined, nowMs: number): string | null {
  if (!startedAt) return null
  const upMs = Math.max(0, nowMs - Date.parse(startedAt))
  const days = Math.floor(upMs / 86_400_000)
  const hours = Math.floor((upMs % 86_400_000) / 3_600_000)
  const minutes = Math.floor((upMs % 3_600_000) / 60_000)
  if (days > 0) return `up ${days}d ${hours}h`
  if (hours > 0) return `up ${hours}h ${minutes}m`
  if (minutes > 0) return `up ${minutes}m`
  return "up <1m"
}

const STALE_EVENT_MS = 15 * 60_000

/** Freshness of the most recently ingested record. */
export function lastEventState(
  lastRecordAt: string | null | undefined,
  running: boolean,
  nowMs: number,
): CardState {
  const label = relativeTime(lastRecordAt, nowMs)
  if (!lastRecordAt || !running) return { tone: "muted", label }
  if (nowMs - Date.parse(lastRecordAt) > STALE_EVENT_MS) {
    return {
      tone: "amber",
      label,
      detail: "Ingestion is running but no events have arrived recently.",
    }
  }
  return { tone: "emerald", label }
}

export function schedulerJobState(job: SchedulerJobView): CardState {
  if (job.running) return { tone: "accent", label: "Running" }
  if (job.lastStatus === "error") {
    return { tone: "red", label: "Last run failed", detail: job.lastError ?? undefined }
  }
  if (job.lastStatus === "missed") return { tone: "amber", label: "Missed last run" }
  if (job.lastStatus === "success") return { tone: "emerald", label: "OK" }
  return { tone: "muted", label: "Not run yet" }
}

/** Newest-first error/critical records, capped at limit. Tail order is
 *  oldest to newest, so reverse before capping. */
export function filterErrorRecords(records: LogRecord[] | undefined, limit: number): LogRecord[] {
  return (records ?? [])
    .filter((r) => r.level === "error" || r.level === "critical")
    .reverse()
    .slice(0, limit)
}

/** The Status page actively subscribes to /ws/live while mounted, so
 *  "disconnected" here means the probe cannot connect, not idle. */
export function liveFeedState(status: LiveFeedStatus): CardState {
  if (status === "connected") return { tone: "emerald", label: "Connected" }
  if (status === "connecting") return { tone: "amber", label: "Connecting" }
  if (status === "unavailable") {
    return {
      tone: "amber",
      label: "Paused by server",
      detail:
        "The server accepted the connection and closed it because the database or ingestion is not available. It reconnects on its own.",
    }
  }
  return {
    tone: "amber",
    label: "Not connected",
    detail:
      "The live WebSocket is not connecting. If this persists, check WebSocket support on your reverse proxy.",
  }
}

export function authState(me: MeResponse | undefined, isError: boolean): CardState {
  if (isError) return { tone: "muted", label: "Unavailable" }
  if (!me) return { tone: "muted", label: "Unknown" }
  // Emerald, not muted: on this page the hollow dot marks things that are
  // off (Ingestion "Disabled"), and a logged-in session is not off.
  if (me.mode === "session") {
    return {
      tone: "emerald",
      label: me.provider === "oidc" ? "SSO login active" : "Session login active",
    }
  }
  // Amber, not muted: this is a deliberate setting, but an operator scanning
  // the status page should notice that the app is unauthenticated. Says only
  // what is observable; the app cannot tell whether a proxy is in front.
  return {
    tone: "amber",
    label: "Disabled",
    detail:
      "Built-in authentication is turned off (APP_AUTH_DISABLED=true). Anyone who can reach this app has full access.",
  }
}

/** Null when there is nothing to show: OIDC off, still loading, or the
 *  status query itself failed (the Authentication line already says so). */
export function oidcState(status: OidcStatus | undefined, isError: boolean): CardState | null {
  if (isError || !status || !status.configured) return null
  if (status.discovery === "ok") return { tone: "emerald", label: "IdP reachable" }
  if (status.discovery === "failed") {
    return {
      tone: "red",
      label: "Discovery failed",
      detail:
        status.detail ??
        "The identity provider could not be reached. Sign-in will fail until it answers.",
    }
  }
  return { tone: "muted", label: "Checking identity provider" }
}

/** Chips under the provider line: whether the password form is still offered
 *  beside SSO, and whether logout also ends the provider session. */
export function loginMethodBadges(status: OidcStatus | undefined): string[] {
  if (!status?.configured) return []
  return [
    status.passwordLogin ? "password login on" : "password login off",
    status.idpLogout ? "IdP logout on" : "IdP logout off",
  ]
}

/** One row in the phone Status page's problem list: an operator advisory or
 *  an agent that needs attention. */
export interface StatusProblem {
  id: string
  tone: "red" | "amber"
  label: string
  detail?: string
  remedy?: string
  docsUrl?: string
  /** Set for agent problems: the agent to open on the Agents page. */
  agentName?: string
}

/** Advisories and agent problems in one list, critical ones first. */
export function statusProblems(
  advisories: readonly AdvisoryCard[],
  agents: readonly {
    instanceName: string
    tone: "red" | "amber"
    summary: string
    moreCount: number
    lastSeenAgo: string
  }[],
): StatusProblem[] {
  const rows: StatusProblem[] = [
    ...advisories.map((card) => ({
      id: card.id,
      tone: card.tone === "red" ? ("red" as const) : ("amber" as const),
      label: card.label,
      detail: card.detail,
      remedy: card.remedy,
      docsUrl: card.docsUrl,
    })),
    ...agents.map((card) => ({
      id: `agent-${card.instanceName}`,
      tone: card.tone,
      label: card.summary,
      detail: agentProblemDetail(card.lastSeenAgo, card.moreCount),
      agentName: card.instanceName,
    })),
  ]
  return rows.sort((a, b) => Number(b.tone === "red") - Number(a.tone === "red"))
}

function agentProblemDetail(lastSeenAgo: string, moreCount: number): string {
  const lastSeen = `Last seen ${lastSeenAgo}`
  if (moreCount <= 0) return lastSeen
  return `${lastSeen}, and ${moreCount} more ${moreCount === 1 ? "problem" : "problems"}`
}

/** The phone verdict: how many things need attention, or the overall state. */
export function verdictTitle(overall: CardState, problemCount: number): string {
  if (overall.label === "Attention" && problemCount > 0) {
    return problemCount === 1 ? "1 thing needs attention" : `${problemCount} things need attention`
  }
  return overall.label
}

const TONE_RANK: Record<LedTone, number> = { red: 4, amber: 3, accent: 2, emerald: 1, muted: 0 }

/** The Scheduler tile: the worst job state as its light, and the next run. */
export function schedulerSummary(
  jobs: readonly SchedulerJobView[] | undefined,
  isError: boolean,
  now: number,
): CardState {
  if (isError) return { tone: "muted", label: "Unavailable" }
  if (!jobs) return { tone: "muted", label: "Loading" }
  const tone = jobs
    .map((job) => schedulerJobState(job).tone)
    .reduce<LedTone>((worst, next) => (TONE_RANK[next] > TONE_RANK[worst] ? next : worst), "muted")
  const nextRun = jobs
    .map((job) => job.nextRunTime)
    .filter((time): time is string => !!time)
    .sort((a, b) => Date.parse(a) - Date.parse(b))[0]
  // The light alone doesn't reach a screen reader, so problems go in the text.
  const failed = jobs.filter((job) => !job.running && job.lastStatus === "error").length
  const missed = jobs.filter((job) => !job.running && job.lastStatus === "missed").length
  const parts = [
    jobs.length === 1 ? "1 job" : `${jobs.length} jobs`,
    failed > 0 ? `${failed} failed` : null,
    missed > 0 ? `${missed} missed` : null,
  ]
  return {
    tone,
    label: parts.filter(Boolean).join(", "),
    detail: nextRun ? `Next ${relativeTime(nextRun, now)}` : undefined,
  }
}

// ---- The desktop status board ----------------------------------------------

/** What the board needs to know about one row to order and open it. */
export interface BoardSignal {
  id: string
  tone: LedTone
  /** False for Agents and Recent errors, which do not say this instance is
   *  broken. They still sort up, but the verdict leaves them out. */
  counts: boolean
  /** False for Recent errors, which moves up with the problems but stays
   *  closed. Its errors usually repeat another row's problem. */
  autoOpen?: boolean
  /** False for a problem that is a setting, such as login turned off. It
   *  does not close the rows the page opens on load. */
  closesDefault?: boolean
}

export function isProblemTone(tone: LedTone): tone is "red" | "amber" {
  return tone === "red" || tone === "amber"
}

/** Problems first, red before amber, each group in the given order. Rows in
 *  `stillUp` are problems whose state could not be read, and sort with amber. */
export function boardOrder(
  signals: readonly BoardSignal[],
  stillUp: readonly string[] = [],
): string[] {
  const rank = ({ id, tone }: BoardSignal) =>
    tone === "red" ? 0 : tone === "amber" || stillUp.includes(id) ? 1 : 2
  return signals
    .map((signal, index) => ({ signal, index }))
    .sort((a, b) => rank(a.signal) - rank(b.signal) || a.index - b.index)
    .map(({ signal }) => signal.id)
}

export interface BoardState {
  /** Row ids in display order. */
  order: string[]
  /** The problem rows the order was sorted for. */
  orderedFor: string[]
  open: string[]
  /** Problem rows the board or the user has already acted on. */
  seen: string[]
  /** Rows the board opened itself and the user has not touched since. */
  autoOpened: string[]
  /** Rows open because the page opens them on load, untouched since. */
  defaultOpened: string[]
}

export const EMPTY_BOARD: BoardState = {
  order: [],
  orderedFor: [],
  open: [],
  seen: [],
  autoOpened: [],
  defaultOpened: [],
}

function sameSet(a: readonly string[], b: readonly string[]): boolean {
  return a.length === b.length && a.every((id) => b.includes(id))
}

/** Folds the latest row states into the board. A row opens by itself only
 *  when it turns into a problem, so a user who closes it keeps it closed for
 *  as long as the problem lasts. A muted row, whose state could not be read,
 *  has not recovered, so it keeps that memory. A row the board opened closes
 *  again when it recovers. The order changes only when the set of problems
 *  or rows does, so an ordinary poll never moves anything. Returns the same
 *  object when nothing changed. */
export function boardObserve(state: BoardState, signals: readonly BoardSignal[]): BoardState {
  const ids = signals.map((signal) => signal.id)
  const toneOf = new Map(signals.map((signal) => [signal.id, signal.tone]))
  const problems = signals.filter((signal) => isProblemTone(signal.tone)).map((signal) => signal.id)
  const unknown = signals.filter((signal) => signal.tone === "muted").map((signal) => signal.id)
  const appeared = problems.filter((id) => !state.seen.includes(id))
  const opening = appeared.filter(
    (id) => signals.find((signal) => signal.id === id)?.autoOpen !== false,
  )
  const recovered = state.seen.filter(
    (id) => toneOf.has(id) && !problems.includes(id) && !unknown.includes(id),
  )
  const closeOnRecovery = recovered.filter((id) => state.autoOpened.includes(id))
  // A new problem makes room for itself. Rows that are open only because the
  // page opened them on load close, unless they are problems themselves.
  const closesDefault = new Set(
    signals.filter((signal) => signal.closesDefault !== false).map((signal) => signal.id),
  )
  // Any problem on another row, new or still there, makes room for itself.
  // Remembered problems whose state could not be read this poll count too.
  const activeProblems = [...problems, ...unknown.filter((id) => state.seen.includes(id))]
  const newProblem = activeProblems.some(
    (id) => closesDefault.has(id) && !state.defaultOpened.includes(id),
  )
  // A default-open row with its own problem, or one whose state could not be
  // read, stays open and tracked, so it closes once it has recovered.
  const keepOpen = (id: string) =>
    problems.includes(id) || (unknown.includes(id) && state.seen.includes(id))
  const closeForProblem = newProblem ? state.defaultOpened.filter((id) => !keepOpen(id)) : []
  const defaultOpened = newProblem ? state.defaultOpened.filter(keepOpen) : state.defaultOpened
  const open = [
    ...state.open.filter(
      (id) => ids.includes(id) && !closeOnRecovery.includes(id) && !closeForProblem.includes(id),
    ),
    ...opening.filter((id) => !state.open.includes(id)),
  ]
  const autoOpened = [
    ...state.autoOpened.filter((id) => problems.includes(id) || unknown.includes(id)),
    ...opening.filter((id) => !state.open.includes(id)),
  ]
  const seen = [
    ...state.seen.filter((id) => problems.includes(id) || unknown.includes(id)),
    ...appeared,
  ]
  // A problem whose state could not be read for a poll keeps its place.
  const stillProblems = [...problems, ...state.orderedFor.filter((id) => unknown.includes(id))]
  const reorder = !sameSet(state.orderedFor, stillProblems) || !sameSet(state.order, ids)
  const order = reorder ? boardOrder(signals, stillProblems) : state.order
  if (
    !reorder &&
    sameSet(open, state.open) &&
    sameSet(autoOpened, state.autoOpened) &&
    sameSet(seen, state.seen) &&
    sameSet(defaultOpened, state.defaultOpened)
  ) {
    return state
  }
  return {
    order,
    orderedFor: reorder ? stillProblems : state.orderedFor,
    open,
    seen,
    autoOpened,
    defaultOpened,
  }
}

/** The board on page load: `defaultOpen` rows start open while nothing is
 *  wrong. The first problem closes them, unless the user has touched them. */
export function initialBoard(
  signals: readonly BoardSignal[],
  defaultOpen: readonly string[],
): BoardState {
  const ids = signals.map((signal) => signal.id)
  const rows = defaultOpen.filter((id) => ids.includes(id))
  return boardObserve({ ...EMPTY_BOARD, open: rows, defaultOpened: rows }, signals)
}

/** The user opens or closes a row; the board stops managing it. Toggling a
 *  problem row counts as having seen it, so it does not open again by itself
 *  when a held update applies. */
export function boardToggle(state: BoardState, id: string, isProblem = false): BoardState {
  const open = state.open.includes(id)
    ? state.open.filter((openId) => openId !== id)
    : [...state.open, id]
  const seen = isProblem && !state.seen.includes(id) ? [...state.seen, id] : state.seen
  return {
    ...state,
    open,
    seen,
    autoOpened: state.autoOpened.filter((autoId) => autoId !== id),
    defaultOpened: state.defaultOpened.filter((defaultId) => defaultId !== id),
  }
}

export function boardSetAll(
  state: BoardState,
  signals: readonly BoardSignal[],
  expand: boolean,
): BoardState {
  // A problem can be visible before a held update has recorded it in seen.
  const seen = new Set(state.seen)
  for (const { id, tone } of signals) {
    if (isProblemTone(tone)) seen.add(id)
  }
  return {
    ...state,
    open: expand ? signals.map((signal) => signal.id) : [],
    seen: [...seen],
    autoOpened: [],
    defaultOpened: [],
  }
}

export type VerdictIcon = "healthy" | "warning" | "down" | "loading"

export interface BoardVerdict extends CardState {
  icon: VerdictIcon
}

/** The line on top of the board. Rows that count and are amber or red make
 *  it Degraded with a count. Otherwise it follows the overall state, which
 *  already carries advisories and agents. */
export function boardVerdict(overall: CardState, signals: readonly BoardSignal[]): BoardVerdict {
  if (overall.label === "Unreachable") return { ...overall, icon: "down" }
  if (overall.label === "Loading") return { ...overall, icon: "loading" }
  const total = signals.length
  const broken = signals.filter((signal) => signal.counts && isProblemTone(signal.tone)).length
  if (broken > 0) {
    return {
      tone: "amber",
      icon: "warning",
      label: "Degraded",
      detail: `${broken} of ${total} components ${broken === 1 ? "is" : "are"} not operational.`,
    }
  }
  if (overall.tone !== "emerald") return { ...overall, icon: "warning" }
  return { ...overall, icon: "healthy", detail: `All ${total} components operational.` }
}

/** "21d old" for a database build date. */
export function ageLabel(iso: string, nowMs: number): string {
  return relativeTime(iso, nowMs).replace(/ ago$/, " old")
}

/** "2 sources", or "1 of 2 sources missing" when some cannot be read. */
export function sourcesPhrase(total: number, unavailable: number, word: string): string {
  const noun = total === 1 ? "source" : "sources"
  if (total === 0) return "No sources"
  if (unavailable === 0) return `${total} ${noun}`
  return `${unavailable} of ${total} ${noun} ${word}`
}

/** One word for why a set of unavailable sources is down, for the row fact. */
export function unavailableReasonWord(sources: readonly { reason?: string | null }[]): string {
  if (sources.length > 0 && sources.every((source) => source.reason === "missing")) {
    return "missing"
  }
  if (sources.length > 0 && sources.every((source) => source.reason === "unreadable")) {
    return "not readable"
  }
  return "unavailable"
}

/** One word for why ingestion's unavailable sources are down, for the row. */
export function unavailableSourcesWord(health: HealthResponse | undefined): string {
  return unavailableReasonWord(unavailableSources(health))
}

export function unavailableSourceCount(health: HealthResponse | undefined): number {
  return unavailableSources(health).length
}

/** The scheduler row's fact: the job that runs next, and when. */
export function nextSchedulerJob(
  jobs: readonly SchedulerJobView[] | undefined,
): SchedulerJobView | null {
  const waiting = (jobs ?? []).filter((job) => !job.running && job.nextRunTime)
  waiting.sort((a, b) => Date.parse(a.nextRunTime!) - Date.parse(b.nextRunTime!))
  return waiting[0] ?? null
}

/** "edge 50.11, 8.68 · homelab 59.91, 10.75" */
export function locationsFact(rows: readonly ServerLocationRow[]): string {
  return rows.map((row) => `${row.server} ${row.coords}`).join(" · ")
}

/** Where the locations come from: "auto", "override", or a count of each. */
export function locationsSource(rows: readonly ServerLocationRow[]): string {
  const overrides = rows.filter((row) => row.source === "override").length
  if (overrides === 0) return "auto"
  if (overrides === rows.length) return "override"
  return `${rows.length - overrides} auto, ${overrides} override`
}

/** A time of day for today, a short date and time for any other day. */
export function clockOrDate(iso: string, nowMs: number): string {
  const date = new Date(iso)
  if (date.toDateString() === new Date(nowMs).toDateString()) return date.toLocaleTimeString()
  return date.toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "numeric",
    minute: "2-digit",
  })
}

/** "3.2x" for one hypertable, "-" before its first compressed chunk. */
export function compressionRatio(table: HypertableStatsView): string {
  const { beforeCompressionBytes: before, afterCompressionBytes: after } = table
  if (!before || !after) return "-"
  return `${(before / after).toFixed(1)}x`
}

/** "3s ago" for a time in the past, never "in 0s" when a poll brings a time
 *  newer than the last tick. */
export function sinceLabel(iso: string | null | undefined, nowMs: number): string {
  if (iso && Math.abs(Date.parse(iso) - nowMs) < 1000) return "0s ago"
  return relativeTime(iso, nowMs)
}

/** "in 4s" for a time ahead, "now" once it is due, so a run the last poll has
 *  not caught up with never reads as "1s ago". */
export function untilLabel(iso: string, nowMs: number): string {
  return Date.parse(iso) - nowMs < 1000 ? "now" : relativeTime(iso, nowMs)
}
