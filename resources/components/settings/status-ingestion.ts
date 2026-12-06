/** Pure presentation resolver for the Settings > Status Ingestion section and
 *  the sidebar dot's agent-ingestion signal. Normalizes both local head
 *  ingestion and agent-backed ingestion (on a UI-only head) into one view model
 *  so desktop and phone stay in step. */
import type { HealthResponse } from "@/lib/api"
import type {
  IngestionStatsResponse,
  InstancesResponse,
  InstanceView,
  LogFileView,
  SourceReport,
} from "@/generated/api/types.gen"
import { splitPath } from "@/components/settings/about-logic"
import { agentInstances, countText } from "@/components/settings/agents-logic"
import {
  accessLogUnavailableLabel,
  type AgentSidebarIngestion,
  type CardState,
  type ErrorTotalPart,
  errorTotalsParts,
  fileRowState,
  fileUnavailableReasonLabel,
  FORMAT_REJECTED_LABEL,
  formatRejectedSources,
  formatRejectionText,
  formatUptime,
  ingestionCounts,
  ingestionState,
  lokiRowState,
  sourceRejectionText,
  sourcesPhrase,
  unavailableIngestionState,
  unavailableReasonWord,
  unavailableSources,
} from "@/components/settings/status-logic"

export interface AccessFileRow {
  key: string
  /** Display name: basename when unique within the owning instance. */
  label: string
  /** Full configured path for tooltips and PathText disambiguation. */
  path: string
  usePathText: boolean
  /** Shown beside the file name when multiple instances contribute access rows. */
  instanceName?: string
  available: boolean
  unavailableLabel: string
  rejectionReason?: string
  rejectionText?: string
  sizeBytes: number | null
  modifiedAt: string | null
  /** False for last-known rows from an agent that stopped checking in. */
  live: boolean
}

export interface LokiSourceRow {
  key: string
  query: string
  server: string
  /** Shown when multiple instances contribute and instanceName !== server. */
  instanceName?: string
  available: boolean
  unavailableReason?: string | null
  rejectionReason?: string
  rejectionText?: string
  parsedLines: number
  logFormat: string | null
  live: boolean
}

export interface ErrorSourceRow {
  key: string
  path: string
  /** Shown when multiple instances contribute error rows, or when the single
   *  contributor differs from the single access agent named in the caption. */
  instanceName?: string
  available: boolean
  reason: string | null
  linesRead: number
  skippedLines: number
  sizeBytes: number | null
  live: boolean
}

export interface IngestionCounters {
  parsedLines?: number
  processed?: number
  skipped?: number
  ignored?: number
  pending?: number
  failedBatches: number
  failedRecords: number
  lastRecordAt: string | null
  running: boolean
}

export type IngestionCaption =
  | { kind: "local"; startedAt?: string | null }
  | { kind: "single-agent"; instanceName: string; startedAt: string }
  | { kind: "text"; text: string }

export type IngestionFact =
  | { kind: "text"; text: string }
  | { kind: "live"; sourcesPrefix: string; lastRecordAt: string | null }

export interface AgentsLink {
  to: "/settings/agents"
  label: "Open Agents"
  search?: { instance?: string }
}

export interface IngestionView {
  mode: "local" | "delegated" | "loading" | "error"
  state: CardState
  /** False when backed by agents or waiting on the instance list: agent
   *  problems already turn the board verdict Attention instead of Degraded. */
  counts: boolean
  showCounters: boolean
  countersError: boolean
  counters: IngestionCounters
  fact: IngestionFact | null
  end?: string
  caption?: IngestionCaption
  showAccessSources: boolean
  accessFilesError: boolean
  accessSourcesKnown: boolean
  emptyAccessText: string
  accessFiles: AccessFileRow[]
  lokiSources: LokiSourceRow[]
  errorSources: ErrorSourceRow[]
  errorTotals: ErrorTotalPart[]
  agentsLink?: AgentsLink
  tileSub?: string
}

export interface ResolveIngestionInput {
  health: HealthResponse | undefined
  healthError: boolean
  stats: IngestionStatsResponse | undefined
  statsError: boolean
  accessFiles: LogFileView[]
  filesLoaded: boolean
  filesError: boolean
  instances: InstancesResponse | undefined
  instancesLoading: boolean
  instancesError: boolean
}

const EMPTY_COUNTERS: IngestionCounters = {
  failedBatches: 0,
  failedRecords: 0,
  lastRecordAt: null,
  running: false,
}

type UnavailableEntry = { kind: string; reason?: string | null }

/** Whether a non-self instance handles (or last handled) access log ingestion.
 *  Null health falls back to whether its payload reports access sources, so
 *  checking-in and offline agents share one classification rule. */
function isAccessAgent(instance: InstanceView): boolean {
  if (instance.health) return instance.health.ingestion.status !== "disabled"
  return (instance.payload?.sources ?? []).length > 0
}

function hasErrorSources(instance: InstanceView): boolean {
  return (instance.payload?.errorSources ?? []).length > 0
}

function partitionAgents(instances: InstancesResponse | undefined): {
  checkingInAccess: InstanceView[]
  offlineAccess: InstanceView[]
  checkingInError: InstanceView[]
  offlineError: InstanceView[]
} {
  const others = agentInstances(instances)
  return {
    checkingInAccess: others.filter((instance) => instance.checkingIn && isAccessAgent(instance)),
    offlineAccess: others.filter((instance) => !instance.checkingIn && isAccessAgent(instance)),
    checkingInError: others.filter((instance) => instance.checkingIn && hasErrorSources(instance)),
    offlineError: others.filter((instance) => !instance.checkingIn && hasErrorSources(instance)),
  }
}

function agentUnavailableSources(instance: InstanceView): UnavailableEntry[] {
  const sources = instance.payload?.sources ?? []
  if (sources.length > 0) {
    return sources
      .filter((source) => source.available === false)
      .map((source) => ({ kind: source.kind || "file", reason: source.reason }))
  }
  const health = instance.health
  if (!health) return []
  return unavailableSources(health)
}

function agentHasFormatRejection(instance: InstanceView): boolean {
  const sources = instance.payload?.sources ?? []
  if (sources.some((source) => source.available !== false && Boolean(source.formatRejection))) {
    return true
  }
  return formatRejectedSources(instance.health ?? undefined).length > 0
}

function sumOptional(values: readonly (number | null | undefined)[]): number | undefined {
  let total = 0
  for (const value of values) {
    if (value === null || value === undefined) return undefined
    total += value
  }
  return total
}

function newestTimestamp(timestamps: readonly (string | null | undefined)[]): string | null {
  let newest: string | null = null
  let newestMs = -Infinity
  for (const iso of timestamps) {
    if (!iso) continue
    const parsed = Date.parse(iso)
    if (Number.isNaN(parsed)) continue
    if (parsed > newestMs) {
      newestMs = parsed
      newest = iso
    }
  }
  return newest
}

function formatAgentListPhrase(agents: readonly InstanceView[], verb: string): string {
  if (agents.length === 1) return `${agents[0].instanceName} ${verb}`
  return `${countText(agents.length, "agent")} ${verb}`
}

function silentAgentsSentence(count: number): string {
  return count === 1
    ? "1 agent is not checking in."
    : `${count.toLocaleString()} agents are not checking in.`
}

function buildLocalAccessRows(
  health: HealthResponse | undefined,
  accessFiles: LogFileView[],
  stats: IngestionStatsResponse | undefined,
): { accessFiles: AccessFileRow[]; lokiSources: LokiSourceRow[] } {
  const fileRows: AccessFileRow[] = accessFiles.map((file, index) => {
    const row = fileRowState(health, file)
    return {
      key: `local:file:${file.path ?? file.name}:${index}`,
      label: file.name,
      path: file.path ?? file.name,
      usePathText: false,
      available: row.available,
      unavailableLabel: accessLogUnavailableLabel(file, health),
      rejectionReason: row.rejection?.reason,
      rejectionText: row.rejection ? sourceRejectionText(row.rejection) : undefined,
      sizeBytes: row.available ? file.sizeBytes : null,
      modifiedAt: row.available ? (file.modifiedAt ?? null) : null,
      live: true,
    }
  })

  const lokiRows: LokiSourceRow[] = (stats?.lokiSources ?? []).map((source, index) => {
    const row = lokiRowState(health, source)
    return {
      key: `local:loki:${source.label}:${index}`,
      query: source.query,
      server: source.server,
      available: row.available,
      unavailableReason: row.unavailableReason ?? source.reason,
      rejectionReason: row.rejection?.reason,
      rejectionText: row.rejection ? sourceRejectionText(row.rejection) : undefined,
      parsedLines: source.parsedLines,
      logFormat: source.logFormat ?? row.rejection?.format ?? null,
      live: true,
    }
  })

  return { accessFiles: fileRows, lokiSources: lokiRows }
}

function legacyFileRejection(
  instance: InstanceView,
  source: SourceReport,
): { reason: string; format: string; detectedFormat?: string | null } | undefined {
  if (source.kind !== "file" || !source.label) return undefined
  return formatRejectedSources(instance.health ?? undefined).find(
    (entry) => entry.kind === "file" && entry.label === source.label,
  )
}

function buildAgentAccessRows(agents: readonly InstanceView[]): {
  accessFiles: AccessFileRow[]
  lokiSources: LokiSourceRow[]
} {
  const accessFiles: AccessFileRow[] = []
  const lokiSources: LokiSourceRow[] = []
  const labelInstances = agents.length > 1

  for (const agent of agents) {
    const sources = agent.payload?.sources ?? []
    const fileSources = sources.filter((source) => (source.kind || "file") === "file")
    const basenameCounts = new Map<string, number>()
    for (const source of fileSources) {
      const path = source.label || "unnamed source"
      const base = splitPath(path).fileName
      basenameCounts.set(base, (basenameCounts.get(base) ?? 0) + 1)
    }

    let fileIndex = 0
    let lokiIndex = 0
    for (const source of sources) {
      const kind = source.kind || "file"
      const available = source.available !== false
      if (kind === "loki") {
        const query = source.label || "unnamed source"
        const server = source.serverName ?? ""
        const rejectionReason = available ? (source.formatRejection ?? undefined) : undefined
        const rejectionText = rejectionReason
          ? formatRejectionText(rejectionReason, source.logFormat, source.detectedFormat)
          : undefined
        lokiSources.push({
          key: `${agent.instanceName}:loki:${query}:${lokiIndex++}`,
          query,
          server,
          instanceName:
            labelInstances && agent.instanceName !== server ? agent.instanceName : undefined,
          available,
          unavailableReason: available ? null : (source.reason ?? null),
          rejectionReason,
          rejectionText,
          parsedLines: source.parsedLines ?? 0,
          logFormat: source.logFormat ?? null,
          live: agent.checkingIn,
        })
        continue
      }

      const path = source.label || "unnamed source"
      const base = splitPath(path).fileName
      const duplicateBase = (basenameCounts.get(base) ?? 0) > 1
      const legacyRejection =
        available && !source.formatRejection ? legacyFileRejection(agent, source) : undefined
      const rejectionReason = available
        ? (source.formatRejection ?? legacyRejection?.reason ?? undefined)
        : undefined
      const rejectionText = rejectionReason
        ? formatRejectionText(
            rejectionReason,
            source.logFormat ?? legacyRejection?.format,
            source.detectedFormat ?? legacyRejection?.detectedFormat,
          )
        : undefined
      accessFiles.push({
        key: `${agent.instanceName}:file:${path}:${fileIndex++}`,
        label: base,
        path,
        usePathText: duplicateBase,
        instanceName: labelInstances ? agent.instanceName : undefined,
        available,
        unavailableLabel: fileUnavailableReasonLabel(source.reason),
        rejectionReason,
        rejectionText,
        sizeBytes: available ? (source.sizeBytes ?? null) : null,
        // Older agents omit modifiedAt; lastReadAt is the closest timestamp they send.
        modifiedAt: available ? (source.modifiedAt ?? source.lastReadAt ?? null) : null,
        live: agent.checkingIn,
      })
    }
  }

  return { accessFiles, lokiSources }
}

function buildErrorSources(
  stats: IngestionStatsResponse | undefined,
  statsError: boolean,
  errorAgents: readonly InstanceView[],
  headName: string,
  singleAccessAgentName: string | null,
): {
  errorSources: ErrorSourceRow[]
  errorTotals: ErrorTotalPart[]
  hasLocalErrorSources: boolean
} {
  const localSources = !statsError ? (stats?.errorSources ?? []) : []
  const hasLocalErrorSources = localSources.length > 0
  const contributorNames = new Set<string>()
  if (hasLocalErrorSources) contributorNames.add(headName)
  for (const agent of errorAgents) contributorNames.add(agent.instanceName)

  const shouldLabelOwner = (owner: string): boolean => {
    if (contributorNames.size > 1) return true
    if (singleAccessAgentName && owner !== singleAccessAgentName) return true
    if (!singleAccessAgentName && owner !== headName && errorAgents.length > 0) return true
    return false
  }

  const rows: ErrorSourceRow[] = []
  for (let index = 0; index < localSources.length; index++) {
    const source = localSources[index]
    rows.push({
      key: `${headName}:error:${source.name}:${index}`,
      path: source.name,
      instanceName: shouldLabelOwner(headName) ? headName : undefined,
      available: source.available,
      reason: source.reason ?? null,
      linesRead: source.linesRead,
      skippedLines: source.skippedLines,
      sizeBytes: source.sizeBytes ?? null,
      live: true,
    })
  }

  for (const agent of errorAgents) {
    const sources = agent.payload?.errorSources ?? []
    for (let index = 0; index < sources.length; index++) {
      const source = sources[index]
      const path = source.path || "unnamed source"
      rows.push({
        key: `${agent.instanceName}:error:${path}:${index}`,
        path,
        instanceName: shouldLabelOwner(agent.instanceName) ? agent.instanceName : undefined,
        available: source.available !== false,
        reason: source.reason ?? null,
        linesRead: source.linesRead ?? 0,
        skippedLines: source.skippedLines ?? 0,
        sizeBytes: source.sizeBytes ?? null,
        live: agent.checkingIn,
      })
    }
  }

  let errorIgnoredLines = hasLocalErrorSources ? (stats?.errorIgnoredLines ?? 0) : 0
  let errorDroppedLines = hasLocalErrorSources ? (stats?.errorDroppedLines ?? 0) : 0
  for (const agent of errorAgents) {
    if (!agent.checkingIn) continue
    errorIgnoredLines += agent.payload?.errorIgnoredLines ?? 0
    errorDroppedLines += agent.payload?.errorDroppedLines ?? 0
  }

  return {
    errorSources: rows,
    errorTotals: errorTotalsParts({ errorIgnoredLines, errorDroppedLines }),
    hasLocalErrorSources,
  }
}

function buildAgentsLink(
  backingAgentNames: ReadonlySet<string>,
  hasLocalErrorSources: boolean,
): AgentsLink | undefined {
  if (backingAgentNames.size === 0) return undefined
  if (backingAgentNames.size === 1 && !hasLocalErrorSources) {
    const [single] = backingAgentNames
    return { to: "/settings/agents", label: "Open Agents", search: { instance: single } }
  }
  return { to: "/settings/agents", label: "Open Agents" }
}

function buildLocalView(input: ResolveIngestionInput): IngestionView {
  const { health, healthError, stats, statsError, accessFiles, filesLoaded, filesError } = input
  const state = ingestionState(health, healthError)
  const disabled = !healthError && health?.ingestion.status === "disabled"
  const { accessFiles: fileRows, lokiSources: lokiRows } = buildLocalAccessRows(
    health,
    accessFiles,
    stats,
  )
  const localErrorSources = !statsError ? (stats?.errorSources ?? []) : []
  const errorRows: ErrorSourceRow[] = localErrorSources.map((source, index) => ({
    key: `local:error:${source.name}:${index}`,
    path: source.name,
    available: source.available,
    reason: source.reason ?? null,
    linesRead: source.linesRead,
    skippedLines: source.skippedLines,
    sizeBytes: source.sizeBytes ?? null,
    live: true,
  }))

  const total = fileRows.length + lokiRows.length
  const unavailable = unavailableSources(health)
  const sourcesKnown = filesLoaded && stats !== undefined
  const lastRecordAt = health?.ingestion.lastRecordAt ?? null
  let fact: IngestionFact | null = null
  if (health && !healthError) {
    if (disabled) {
      fact = { kind: "text", text: "Log tailing is turned off" }
    } else {
      const sourcesPrefix = sourcesKnown
        ? `${sourcesPhrase(Math.max(total, unavailable.length), unavailable.length, unavailableReasonWord(unavailable))} · `
        : ""
      fact = { kind: "live", sourcesPrefix, lastRecordAt }
    }
  }

  return {
    mode: "local",
    state,
    counts: ingestionCounts(health),
    showCounters: true,
    countersError: statsError,
    counters: {
      parsedLines: stats?.totalParsedLines,
      processed: stats?.totalProcessed,
      skipped: stats?.totalSkippedLines,
      ignored: stats?.totalIgnoredLines,
      pending: stats?.totalPendingRecords,
      failedBatches: health?.ingestion.failedBatches ?? 0,
      failedRecords: health?.ingestion.failedRecords ?? 0,
      lastRecordAt,
      running: health?.ingestion.running ?? false,
    },
    fact,
    caption: { kind: "local", startedAt: health?.startedAt },
    showAccessSources: !disabled && !healthError && health !== undefined,
    accessFilesError: filesError,
    accessSourcesKnown: sourcesKnown,
    emptyAccessText: "No access logs configured.",
    accessFiles: fileRows,
    lokiSources: lokiRows,
    errorSources: errorRows,
    errorTotals: !statsError ? errorTotalsParts(stats) : [],
    tileSub:
      stats && !statsError ? `${stats.totalParsedLines.toLocaleString()} lines parsed` : undefined,
  }
}

function delegatedState(
  checkingInAccess: readonly InstanceView[],
  checkingInWithHealth: readonly InstanceView[],
  offlineAccess: readonly InstanceView[],
  unavailable: readonly UnavailableEntry[],
): CardState {
  const stopped = checkingInWithHealth.filter(
    (agent) => !agent.health!.ingestion.running && agent.health!.ingestion.status !== "starting",
  )
  const starting = checkingInWithHealth.filter(
    (agent) => !agent.health!.ingestion.running && agent.health!.ingestion.status === "starting",
  )
  const running = checkingInWithHealth.filter((agent) => agent.health!.ingestion.running)
  const unreadableCount = checkingInAccess.length - checkingInWithHealth.length

  if (stopped.length > 0) {
    const label =
      running.length === 0
        ? "Not running"
        : `Running, ${countText(stopped.length, "agent")} not running`
    const detail = `${formatAgentListPhrase(stopped, stopped.length === 1 ? "is not tailing logs." : "are not tailing logs.")} Open Settings > Agents for details.`
    return { tone: "amber", label, detail }
  }

  if (offlineAccess.length > 0) {
    const prefix = running.length === 0 && starting.length > 0 ? "Starting" : "Running"
    const label = `${prefix}, ${countText(offlineAccess.length, "agent")} not checking in`
    const detail = `${formatAgentListPhrase(offlineAccess, "stopped checking in.")} Open Settings > Agents for details.`
    return { tone: "amber", label, detail }
  }

  if (running.length === 0 && starting.length > 0) {
    const detail =
      starting.length === 1
        ? `Ingestion is starting on ${starting[0].instanceName}.`
        : `Ingestion is starting on ${countText(starting.length, "agent")}.`
    return { tone: "muted", label: "Starting", detail }
  }

  if (unavailable.length > 0) {
    const base = unavailableIngestionState(unavailable)
    return { ...base, detail: `${base.detail} Open Settings > Agents for details.` }
  }

  if (checkingInAccess.some(agentHasFormatRejection)) {
    return {
      tone: "amber",
      label: FORMAT_REJECTED_LABEL,
      detail:
        "GeoMetrikks rejected a source's log format. Open Settings > Agents to see the source and the fix.",
    }
  }

  if (unreadableCount > 0) {
    const unreadable =
      unreadableCount === 1
        ? "1 agent's health report could not be read."
        : `${unreadableCount.toLocaleString()} agents' health reports could not be read.`
    return {
      tone: "amber",
      label: "Running, health report unreadable",
      detail: `${unreadable} Open Settings > Agents for details.`,
    }
  }

  if (starting.length > 0) {
    return {
      tone: "emerald",
      label: "Running",
      detail: `${countText(starting.length, "other agent")} still starting.`,
    }
  }

  return { tone: "emerald", label: "Running" }
}

/** Resolve the full Settings > Status Ingestion view for both local and
 *  agent-backed (UI-only head) deployments. */
export function resolveIngestionView(input: ResolveIngestionInput): IngestionView {
  const { health, healthError, stats, statsError, instances, instancesLoading, instancesError } =
    input

  // Check healthError / missing health first so stale cached health cannot
  // enter the delegated branch while the head itself is unreachable.
  if (healthError || !health || health.ingestion.status !== "disabled") {
    return buildLocalView(input)
  }

  const headName = instances?.head?.instanceName ?? "head"

  if (instancesError) {
    const { errorSources, errorTotals } = buildErrorSources(stats, statsError, [], headName, null)
    return {
      mode: "error",
      state: {
        tone: "muted",
        label: "Unknown",
        detail: "The agent list could not be read.",
      },
      counts: false,
      showCounters: false,
      countersError: false,
      counters: EMPTY_COUNTERS,
      fact: { kind: "text", text: "The agent list could not be read" },
      showAccessSources: false,
      accessFilesError: false,
      accessSourcesKnown: false,
      emptyAccessText: "No access log sources reported.",
      accessFiles: [],
      lokiSources: [],
      errorSources,
      errorTotals,
    }
  }

  if (instancesLoading && !instances) {
    return {
      mode: "loading",
      state: { tone: "muted", label: "Loading" },
      counts: false,
      showCounters: false,
      countersError: false,
      counters: EMPTY_COUNTERS,
      fact: null,
      showAccessSources: false,
      accessFilesError: false,
      accessSourcesKnown: false,
      emptyAccessText: "No access log sources reported.",
      accessFiles: [],
      lokiSources: [],
      errorSources: [],
      errorTotals: [],
    }
  }

  const { checkingInAccess, offlineAccess, checkingInError, offlineError } =
    partitionAgents(instances)
  const allErrorAgents = [...checkingInError, ...offlineError]

  // No registered access-ingesting agents: keep the local Disabled state,
  // while still surfacing any error-only agents' error log sources.
  if (checkingInAccess.length === 0 && offlineAccess.length === 0) {
    const local = buildLocalView(input)
    if (allErrorAgents.length === 0) return local
    const { errorSources, errorTotals, hasLocalErrorSources } = buildErrorSources(
      stats,
      statsError,
      allErrorAgents,
      headName,
      null,
    )
    const backing = new Set(allErrorAgents.map((agent) => agent.instanceName))
    return {
      ...local,
      errorSources,
      errorTotals,
      agentsLink: buildAgentsLink(backing, hasLocalErrorSources),
    }
  }

  const allAccessAgents = [...checkingInAccess, ...offlineAccess]
  const { accessFiles, lokiSources } = buildAgentAccessRows(allAccessAgents)
  const singleLiveAccessName =
    checkingInAccess.length === 1 && offlineAccess.length === 0
      ? checkingInAccess[0].instanceName
      : null
  const { errorSources, errorTotals, hasLocalErrorSources } = buildErrorSources(
    stats,
    statsError,
    allErrorAgents,
    headName,
    singleLiveAccessName,
  )
  const backingAgents = new Set([
    ...allAccessAgents.map((agent) => agent.instanceName),
    ...allErrorAgents.map((agent) => agent.instanceName),
  ])
  const agentsLink = buildAgentsLink(backingAgents, hasLocalErrorSources)
  const totalAccessAgents = allAccessAgents.length
  const end =
    totalAccessAgents === 1
      ? `via ${allAccessAgents[0].instanceName}`
      : countText(totalAccessAgents, "agent")

  // Every registered access agent has stopped checking in.
  if (checkingInAccess.length === 0) {
    const factText =
      offlineAccess.length === 1
        ? `${offlineAccess[0].instanceName} stopped checking in`
        : `${countText(offlineAccess.length, "agent")} stopped checking in`
    const captionText =
      offlineAccess.length === 1
        ? `Last reported by ${offlineAccess[0].instanceName} before it stopped checking in`
        : "Last reported before agents stopped checking in"
    return {
      mode: "delegated",
      state: {
        tone: "amber",
        label: "Not checking in",
        detail: `${factText}. Open Settings > Agents for details.`,
      },
      counts: false,
      showCounters: false,
      countersError: false,
      counters: EMPTY_COUNTERS,
      fact: { kind: "text", text: factText },
      end,
      caption: { kind: "text", text: captionText },
      showAccessSources: true,
      accessFilesError: false,
      accessSourcesKnown: true,
      emptyAccessText: "No access log sources reported.",
      accessFiles,
      lokiSources,
      errorSources,
      errorTotals,
      agentsLink,
    }
  }

  const checkingInWithHealth = checkingInAccess.filter((agent) => agent.health !== null)
  // Checking-in access agents exist, but none have a decodable health report.
  if (checkingInWithHealth.length === 0) {
    return {
      mode: "delegated",
      state: {
        tone: "muted",
        label: "Unknown",
        detail:
          checkingInAccess.length === 1
            ? `The health report from ${checkingInAccess[0].instanceName} could not be read. Open Settings > Agents for details.`
            : "The agents' health reports could not be read. Open Settings > Agents for details.",
      },
      counts: false,
      showCounters: false,
      countersError: false,
      counters: EMPTY_COUNTERS,
      fact: { kind: "text", text: "Health report unreadable" },
      end,
      caption: {
        kind: "text",
        text:
          totalAccessAgents === 1
            ? `Reported by ${checkingInAccess[0].instanceName}`
            : offlineAccess.length > 0
              ? `Reported by ${countText(totalAccessAgents, "agent")}. ${silentAgentsSentence(offlineAccess.length)}`
              : `Reported by ${countText(totalAccessAgents, "agent")}`,
      },
      showAccessSources: true,
      accessFilesError: false,
      accessSourcesKnown: true,
      emptyAccessText: "No access log sources reported.",
      accessFiles,
      lokiSources,
      errorSources,
      errorTotals,
      agentsLink,
    }
  }

  const unavailable = checkingInAccess.flatMap(agentUnavailableSources)
  const state = delegatedState(checkingInAccess, checkingInWithHealth, offlineAccess, unavailable)
  const unreadableCount = checkingInAccess.length - checkingInWithHealth.length
  const hasUnreadableCheckingIn = unreadableCount > 0

  const parsedLines = hasUnreadableCheckingIn
    ? undefined
    : checkingInWithHealth.reduce((sum, agent) => sum + agent.health!.ingestion.parsedLines, 0)
  const pending = hasUnreadableCheckingIn
    ? undefined
    : checkingInWithHealth.reduce((sum, agent) => sum + agent.health!.ingestion.pendingRecords, 0)
  const failedBatches = checkingInWithHealth.reduce(
    (sum, agent) => sum + (agent.health!.ingestion.failedBatches ?? 0),
    0,
  )
  const failedRecords = checkingInWithHealth.reduce(
    (sum, agent) => sum + (agent.health!.ingestion.failedRecords ?? 0),
    0,
  )
  const processed = hasUnreadableCheckingIn
    ? undefined
    : sumOptional(checkingInWithHealth.map((agent) => agent.payload?.processedRecords))
  const skipped = hasUnreadableCheckingIn
    ? undefined
    : sumOptional(checkingInWithHealth.map((agent) => agent.payload?.skippedLines))
  const ignored = hasUnreadableCheckingIn
    ? undefined
    : sumOptional(checkingInWithHealth.map((agent) => agent.payload?.ignoredLines))
  const lastRecordAt = newestTimestamp(
    checkingInWithHealth.map((agent) => agent.health!.ingestion.lastRecordAt),
  )
  const anyRunning = checkingInWithHealth.some((agent) => agent.health!.ingestion.running)

  const displayedAccessSources = accessFiles.length + lokiSources.length
  const totalForFact = Math.max(displayedAccessSources, unavailable.length)
  const sourcesPrefix =
    totalForFact > 0
      ? `${sourcesPhrase(totalForFact, unavailable.length, unavailableReasonWord(unavailable))} · `
      : ""

  let caption: IngestionCaption
  if (hasUnreadableCheckingIn) {
    const unreadable =
      unreadableCount === 1
        ? "1 agent's health report could not be read."
        : `${unreadableCount.toLocaleString()} agents' health reports could not be read.`
    const silent = offlineAccess.length > 0 ? ` ${silentAgentsSentence(offlineAccess.length)}` : ""
    caption = {
      kind: "text",
      text: `Reported by ${countText(totalAccessAgents, "agent")}. ${unreadable}${silent}`,
    }
  } else if (checkingInAccess.length === 1 && offlineAccess.length === 0) {
    caption = {
      kind: "single-agent",
      instanceName: checkingInAccess[0].instanceName,
      startedAt: checkingInAccess[0].startedAt,
    }
  } else if (checkingInAccess.length === 1 && offlineAccess.length > 0) {
    caption = {
      kind: "text",
      text: `Counters from ${checkingInAccess[0].instanceName} only. ${silentAgentsSentence(offlineAccess.length)}`,
    }
  } else if (offlineAccess.length > 0) {
    caption = {
      kind: "text",
      text: `Combined across ${countText(checkingInAccess.length, "checking-in agent")} since each started. ${silentAgentsSentence(offlineAccess.length)}`,
    }
  } else {
    caption = {
      kind: "text",
      text: `Combined across ${countText(checkingInAccess.length, "agent")} since each started.`,
    }
  }

  return {
    mode: "delegated",
    state,
    counts: false,
    showCounters: !hasUnreadableCheckingIn,
    countersError: false,
    counters: {
      parsedLines,
      processed,
      skipped,
      ignored,
      pending,
      failedBatches,
      failedRecords,
      lastRecordAt,
      running: anyRunning,
    },
    fact: { kind: "live", sourcesPrefix, lastRecordAt },
    end,
    caption,
    showAccessSources: true,
    accessFilesError: false,
    accessSourcesKnown: true,
    emptyAccessText: "No access log sources reported.",
    accessFiles,
    lokiSources,
    errorSources,
    errorTotals,
    agentsLink,
    tileSub:
      !hasUnreadableCheckingIn && parsedLines !== undefined
        ? `${parsedLines.toLocaleString()} lines parsed`
        : undefined,
  }
}

/** Formats an IngestionCaption for a given wall-clock timestamp. */
export function formatIngestionCaptionText(caption: IngestionCaption, nowMs: number): string {
  if (caption.kind === "text") return caption.text
  if (caption.kind === "single-agent") {
    const uptime = formatUptime(caption.startedAt, nowMs)?.replace(/^up /, "")
    return uptime
      ? `Via ${caption.instanceName}, started ${uptime} ago`
      : `Via ${caption.instanceName}`
  }
  const uptime = formatUptime(caption.startedAt, nowMs)?.replace(/^up /, "")
  return uptime ? `Since the app started ${uptime} ago` : "Since the app started"
}

/** Sidebar dot signal for a UI-only head, using the same agent partition as
 *  Settings > Status so the sidebar and Status row never disagree. */
export function agentSidebarIngestion(
  instances: InstancesResponse | undefined,
  { isError, isLoading }: { isError: boolean; isLoading: boolean },
): AgentSidebarIngestion {
  if (isError) return "inactive"
  if (isLoading && !instances) return "inactive"
  const { checkingInAccess, offlineAccess } = partitionAgents(instances)
  if (checkingInAccess.length === 0 && offlineAccess.length === 0) return "none"
  if (checkingInAccess.some((agent) => agent.health?.ingestion.running === true)) return "running"
  return "inactive"
}
