/**
 * TanStack Query hooks for GeoMetrikks API.
 */

import { useEffect, useMemo, useRef, useState } from "react"
import { exclusiveLogEnd } from "./request-investigation"
import { releaseCheckPollMs, showsReleaseDot } from "@/lib/release-check"
import { useSeenRelease } from "@/lib/release-seen"
import { useReloadNotice } from "@/lib/reload-notice"
import type { LatestReleaseView } from "@/generated/api/types.gen"
import {
  keepPreviousData,
  type InfiniteData,
  type Query,
  type QueryClient,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query"
import {
  fetchSummary,
  fetchLiveSummary,
  fetchGeoJSON,
  fetchTrafficOrigins,
  fetchFlaggedTraffic,
  fetchGeoTimeSeries,
  fetchMalformedTimeSeries,
  fetchGlobalTopIPs,
  fetchLocationTopIPs,
  fetchTimeSeries,
  fetchTopCountries,
  fetchTopCityStats,
  fetchTopCountryStats,
  fetchTopIpStats,
  fetchTopUrls,
  fetchTopAsns,
  fetchTrafficFlow,
  fetchTopUserAgents,
  fetchCumulativeTimeSeries,
  fetchAccessLogs,
  fetchAccessLogTimeline,
  type AccessLogFilterParams,
  fetchAccessLogLine,
  fetchAccessLogFacets,
  fetchGeoLogs,
  fetchGeoLogRecord,
  fetchGeoLogSummary,
  fetchGeoLogTimeSeries,
  fetchGeoLogTopIps,
  fetchGeoLogTopCountries,
  fetchGeoLogTopCities,
  fetchGeoLogTopAsns,
  fetchGeoEventFacets,
  deleteServerLocation,
  fetchServerLocations,
  deleteInstance,
  fetchInstances,
  fetchRuntimeSettings,
  fetchSystemSettings,
  fetchSchedulerJobs,
  fetchAbout,
  fetchChangelog,
  fetchAsnClassification,
  fetchHealth,
  fetchMe,
  fetchOidcStatus,
  fetchApiKeys,
  createApiKey,
  revokeApiKey,
  type CreateApiKeyPayload,
  fetchHostIcons,
  fetchIconUploads,
  deleteIconUpload,
  setHostIcon,
  fetchMutedIps,
  addMutedIp,
  removeMutedIp,
  fetchStats,
  fetchCrowdsecStatus,
  fetchCrowdsecBannedIps,
  fetchCrowdsecBannedRanges,
  fetchDropNetworks,
  banDropNetworks,
  fetchCrowdsecStats,
  fetchCrowdsecDecisions,
  fetchCrowdsecAlerts,
  fetchCrowdsecAlertsPerDay,
  fetchCrowdsecAlertScenarios,
  fetchCrowdsecAlert,
  fetchCrowdsecDecisionAlert,
  fetchCrowdsecBannedLocations,
  fetchCrowdsecDecisionLookup,
  fetchIpProfile,
  fetchAbuseReport,
  fetchAbuseContact,
  fetchAbuseIpdbBlacklist,
  fetchAbuseIpdbStatus,
  fetchErrorLogStatus,
  fetchErrorLogFacets,
  fetchErrorLogTimeline,
  fetchErrorLogOverview,
  fetchErrorLogLines,
  fetchAccessErrorMatch,
  fetchErrorLogRecord,
  fetchErrorProblem,
  fetchErrorProblemLabels,
  fetchErrorProblemOptions,
  fetchErrorProblems,
  setProblemAcknowledgement,
  type ErrorLogFilterParams,
  type ErrorLogLinesPage,
  LINE_SORT_COLUMNS,
  type ErrorProblemOptionsPage,
  type ErrorProblemDetail,
  type ErrorProblemsPage,
  type ProblemLabel,
  fetchReportedIps,
  fetchAbuseIpdbReportHistory,
  fetchAbuseIpdbReports,
  fetchAbuseIpdbCheck,
  submitAbuseIpdbReport,
  type AbuseReportTarget,
  type CustomTimeRange,
  type TimeRangeValue,
  banIp,
  unbanIp,
  parseTimeRange,
  resolveChartGranularity,
  type GeoLogSortField,
  type GeoLogSortOrder,
  type SummaryParams,
  type AccessLogsParams,
  type GlobalTopIPsResponse,
  type LocationTopIPsResponse,
  type TopCountriesResponse,
  type CumulativeTimeSeriesResponse,
  type AccessLogsPage,
  type AccessLogFacets,
  type AccessLogSortField,
  type SortOrder,
  type CrowdSecStatusResponse,
  type BannedIp,
  type BannedRangeView,
  fetchAccessLogDebug,
  fetchAccessLogDebugLine,
  fetchAccessLogDebugStats,
  type AccessLogDebugPage,
  type AccessLogDebugSortField,
  type AccessLogDebugStats,
  type AlertPageView,
  fetchReleaseCheck,
  fetchClientIp,
  fetchDropLists,
  type GeoLogFilterParams,
} from "./api"
import {
  geoLogSparklinesFromSeries,
  hasSparklines,
  type CardSparklines,
  type GeoLogSparklines,
} from "./sparklines"
import { BROWSER_TZ } from "./datetime"
import { canonicalIp } from "./abuseipdb"
import { holdWhenFailed } from "./options-state"
import { normalizeProblemLabelKeys, PROBLEM_OPTIONS_LIMIT } from "./error-problem-options"
import { securityNavStatus } from "./security-tabs"
import {
  buildDropIndex,
  matchDropNetwork,
  type DropIndex,
  type DropNetworkMatch,
} from "./drop-lists"
import type {
  AbuseIpdbBlacklistResponse,
  DropListsResponse,
  ReportedIpDto,
} from "@/generated/api/types.gen"
import { applyBannedIpsDelta, applyStatusFrame, parseCrowdsecFrame } from "./crowdsec-live"
import {
  apiV1LogsFilesListFiles,
  apiV1LogsTailTail,
  apiV1SystemDatabaseGetDatabaseInfo,
} from "@/generated/api/sdk.gen"
import type { LogRecord } from "./logstream"
import { shouldRefetchOnFocus } from "./polling-hold"
import { useTimeRange } from "./time-range-context"
import { hasUnseenChanges, pageBuildKey, saveSeenBuild, useSeenBuild } from "./changelog-seen"
import { useAnalyticsFilters, useMutedScope } from "./analytics-filters-context"
import { groupIpLocations } from "@/lib/ip-locations"
import { useGeoLogFilters } from "./geo-log-filters-context"
import { useErrorLogFilters } from "./error-log-filters-context"
import { CLOSE_TRY_AGAIN_LATER } from "./websocket"
import { nextAlertPageParam, type AlertPageParam, type AlertWindowParams } from "./crowdsec-alerts"
import { refreshCrowdsecAfterWrite } from "./crowdsec-refresh"
import { isClientError } from "./crowdsec-errors"
import type { GeoRecordKey } from "./record-search"
import type { ErrorLogFilterState, LineSort } from "./error-logs-search"
import {
  DEFAULT_MUTED_SCOPE,
  currentWriteSequence,
  findMutedFields,
  keepIfSameMuted,
  markUnconfirmed,
  mutedKeyFields,
  noteFirstLoadFailed,
  noteListLoaded,
  type MutedScope,
} from "./muted-ips"
import type { CreateMutedIpPayload, HostIconView, IconUploadView } from "@/generated/api/types.gen"

// ============================================================================
// Query Keys
// ============================================================================

export const ERROR_LOGS_STATUS_KEY = ["error-logs", "status"] as const

export const queryKeys = {
  errorLogs: {
    status: ERROR_LOGS_STATUS_KEY,
    problems: (params: Record<string, unknown>, refreshKey?: number) =>
      ["error-logs", "problems", params, refreshKey] as const,
    problemOptions: (scope: Record<string, unknown>, q: string, refreshKey?: number) =>
      ["error-logs", "problem-options", scope, q, refreshKey] as const,
    problemLabels: (keys: readonly string[]) => ["error-logs", "problem-labels", keys] as const,
    problem: (key: string, params: Record<string, unknown>, refreshKey?: number) =>
      ["error-logs", "problem", key, params, refreshKey] as const,
    lines: (params: Record<string, unknown>, refreshKey?: number) =>
      ["error-logs", "lines", params, refreshKey] as const,
    line: (id: number, at: string, params: Record<string, unknown>) =>
      ["error-logs", "line", id, at, params] as const,
    overview: (params: Record<string, unknown>) => ["error-logs", "overview", params] as const,
    timeline: (params: Record<string, unknown>) => ["error-logs", "timeline", params] as const,
    facets: (params: Record<string, unknown>, refreshKey?: number) =>
      ["error-logs", "facets", params, refreshKey] as const,
  },
  records: {
    accessLog: (id: number, at: string) => ["records", "access-log", id, at] as const,
    accessErrorMatch: (id: number, at: string, params: Record<string, unknown>) =>
      ["records", "access-error-match", id, at, params] as const,
    debugLine: (id: number, at: string) => ["records", "debug-line", id, at] as const,
    geoLog: (key: GeoRecordKey, filters: GeoLogFilterParams) =>
      ["records", "geo-log", key.locationId, key.ip, key.from, key.to, filters] as const,
  },
  settings: ["settings"] as const,
  hostIcons: ["host-icons"] as const,
  iconUploads: ["host-icon-uploads"] as const,
  mutedIps: ["muted-ips"] as const,
  auth: {
    me: ["auth", "me"] as const,
    oidcStatus: ["auth", "oidc-status"] as const,
    apiKeys: ["auth", "api-keys"] as const,
    createApiKey: ["auth", "api-keys", "create"] as const,
    revokeApiKey: ["auth", "api-keys", "revoke"] as const,
  },
  system: {
    settings: ["system", "settings"] as const,
    schedulerJobs: ["system", "scheduler-jobs"] as const,
    about: ["system", "about"] as const,
    changelog: ["system", "changelog"] as const,
    releaseCheck: ["system", "release-check"] as const,
    clientIp: ["system", "client-ip"] as const,
    asnClassification: ["system", "asn-classification"] as const,
    stats: ["system", "stats"] as const,
    database: ["system", "database"] as const,
    instances: ["system", "instances"] as const,
  },
  drop: {
    lists: ["drop", "lists"] as const,
  },
  crowdsec: {
    status: ["crowdsec", "status"] as const,
    bannedIps: ["crowdsec", "banned-ips"] as const,
    bannedRanges: ["crowdsec", "banned-ranges"] as const,
    dropNetworks: (params: Record<string, unknown>) =>
      ["crowdsec", "drop-networks", params] as const,
    stats: ["crowdsec", "stats"] as const,
    bannedLocations: (params: Record<string, unknown>, refreshKey?: number) =>
      ["crowdsec", "banned-locations", params, refreshKey] as const,
    decisions: (params: Record<string, unknown>) => ["crowdsec", "decisions", params] as const,
    alerts: (params: Record<string, unknown>) => ["crowdsec", "alerts", params] as const,
    alertsProbe: (params: Record<string, unknown>) => ["crowdsec", "alerts-probe", params] as const,
    alertsPerDay: (days: number) => ["crowdsec", "alerts-per-day", days] as const,
    alertScenarios: (params: Record<string, unknown>) =>
      ["crowdsec", "alert-scenarios", params] as const,
    alert: (id: number) => ["crowdsec", "alert", id] as const,
    decisionAlert: (decisionId: number, ip: string) =>
      ["crowdsec", "decision-alert", decisionId, ip] as const,
    lookup: (ip: string, refreshKey?: number) => ["crowdsec", "lookup", ip, refreshKey] as const,
    latestAlert: (ip: string, refreshKey?: number) =>
      ["crowdsec", "latest-alert", ip, refreshKey] as const,
  },
  analytics: {
    all: ["analytics"] as const,
    summary: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "summary", params, refreshKey] as const,
    liveSummary: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "live-summary", params, refreshKey] as const,
    cumulativeTimeSeries: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "cumulative-time-series", params, refreshKey] as const,
    timeSeries: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "time-series", params, refreshKey] as const,
    geoTimeSeries: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "geo-time-series", params, refreshKey] as const,
    flaggedTraffic: (params: Record<string, unknown>) =>
      [...queryKeys.analytics.all, "flagged-traffic", params] as const,
    malformedTimeSeries: (params: Record<string, unknown>, refreshKey: number) =>
      [...queryKeys.analytics.all, "malformed-time-series", params, refreshKey] as const,
    topUrls: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "top-urls", params, refreshKey] as const,
    topUserAgents: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "top-user-agents", params, refreshKey] as const,
    trafficFlow: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "traffic-flow", params, refreshKey] as const,
    topAsns: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "top-asns", params, refreshKey] as const,
    topIps: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "top-ips", params, refreshKey] as const,
    topCountryStats: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "top-country-stats", params, refreshKey] as const,
    topCityStats: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "top-city-stats", params, refreshKey] as const,
    ipProfile: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.analytics.all, "ip-profile", params, refreshKey] as const,
  },
  geo: {
    all: ["geo"] as const,
    geojson: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geo.all, "geojson", params, refreshKey] as const,
    trafficOrigins: (params: Record<string, unknown>, refreshKey: number) =>
      [...queryKeys.geo.all, "traffic-origins", params, refreshKey] as const,
    globalTopIPs: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geo.all, "global-top-ips", params, refreshKey] as const,
    locationTopIPs: (locationId: number, params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geo.all, "location-top-ips", locationId, params, refreshKey] as const,
    topCountries: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geo.all, "top-countries", params, refreshKey] as const,
    serverLocations: ["geo", "server-locations"] as const,
  },
  accessLogs: {
    all: ["access-logs"] as const,
    list: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.accessLogs.all, "list", params, refreshKey] as const,
    facets: () => [...queryKeys.accessLogs.all, "facets"] as const,
    timeline: (params: Record<string, unknown>) =>
      [...queryKeys.accessLogs.all, "timeline", params] as const,
  },
  accessLogDebug: {
    all: ["access-log-debug"] as const,
    list: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.accessLogDebug.all, "list", params, refreshKey] as const,
    stats: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.accessLogDebug.all, "stats", params, refreshKey] as const,
  },
  geoLogs: {
    all: ["geo-logs"] as const,
    list: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geoLogs.all, "list", params, refreshKey] as const,
    summary: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geoLogs.all, "summary", params, refreshKey] as const,
    timeSeries: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geoLogs.all, "time-series", params, refreshKey] as const,
    topIps: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geoLogs.all, "top-ips", params, refreshKey] as const,
    topCountries: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geoLogs.all, "top-countries", params, refreshKey] as const,
    topCities: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geoLogs.all, "top-cities", params, refreshKey] as const,
    topAsns: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geoLogs.all, "top-asns", params, refreshKey] as const,
    geojson: (params: Record<string, unknown>, refreshKey?: number) =>
      [...queryKeys.geoLogs.all, "geojson", params, refreshKey] as const,
    facets: () => [...queryKeys.geoLogs.all, "facets"] as const,
  },
  logs: {
    tail: (lines: number, source: "app" | "login") => ["logs", "tail", lines, source] as const,
    files: ["logs", "files"] as const,
  },
  ipInspector: {
    locations: (params: Record<string, unknown>, refreshKey?: number) =>
      ["ip-inspector", "locations", params, refreshKey] as const,
    latestRequests: (params: Record<string, unknown>, refreshKey?: number) =>
      ["ip-inspector", "latest-requests", params, refreshKey] as const,
  },
  reports: {
    abuse: (params: Record<string, unknown>, refreshKey?: number) =>
      ["reports", "abuse", params, refreshKey] as const,
    abuseContact: (target: AbuseReportTarget) => ["reports", "abuse-contact", target] as const,
  },
  abuseipdb: {
    status: ["abuseipdb", "status"] as const,
    blacklist: ["abuseipdb", "blacklist"] as const,
    reportedIps: ["abuseipdb", "reported-ips"] as const,
    reports: (ip: string) => ["abuseipdb", "reports", ip] as const,
    reportHistory: (params: object) => ["abuseipdb", "reports", "history", params] as const,
    check: (ip: string) => ["abuseipdb", "check", ip] as const,
  },
}

// ============================================================================
// Hooks
// ============================================================================

export function useRuntimeSettings() {
  return useQuery({
    queryKey: queryKeys.settings,
    queryFn: fetchRuntimeSettings,
    staleTime: Number.POSITIVE_INFINITY,
  })
}

export function useSystemSettings() {
  return useQuery({
    queryKey: queryKeys.system.settings,
    queryFn: fetchSystemSettings,
    staleTime: 60_000,
  })
}

export function useSchedulerJobs() {
  return useQuery({
    queryKey: queryKeys.system.schedulerJobs,
    queryFn: fetchSchedulerJobs,
    refetchInterval: 5000,
  })
}

/** About carries the DROP state and credit date, which change while a tab stays open. */
export const ABOUT_STALE_MS = 5 * 60_000

export function useAbout() {
  return useQuery({
    queryKey: queryKeys.system.about,
    queryFn: fetchAbout,
    staleTime: ABOUT_STALE_MS,
    refetchInterval: ABOUT_STALE_MS,
    refetchOnWindowFocus: () => shouldRefetchOnFocus(),
  })
}

export const DROP_LISTS_STALE_MS = 30 * 60_000
export const DROP_LISTS_REFETCH_MS = 60 * 60_000

// TanStack Query runs select once per observer, and every IP on screen is an
// observer, so this caches the index per response.
const dropIndexByNetworks = new WeakMap<DropListsResponse["networks"], DropIndex>()

export function selectDropIndex(dropLists: DropListsResponse): DropIndex | null {
  if (!dropLists.enabled || !dropLists.loaded) return null
  let dropIndex = dropIndexByNetworks.get(dropLists.networks)
  if (dropIndex === undefined) {
    dropIndex = buildDropIndex(dropLists.networks)
    dropIndexByNetworks.set(dropLists.networks, dropIndex)
  }
  return dropIndex
}

/**
 * Query options for the DROP lists of one download. About's `updatedAt` is
 * in the key, so a first download or a refresh fetches the new lists at once
 * instead of waiting for the hourly poll.
 */
export function dropListsQueryOptions(updatedAt: string | null, enabled: boolean) {
  return {
    queryKey: [...queryKeys.drop.lists, updatedAt] as const,
    queryFn: fetchDropLists,
    enabled,
    // A cached answer from while DROP was off or not downloaded is stale at once, so re-enabling refetches.
    staleTime: (query: Query<DropListsResponse>) =>
      query.state.data?.enabled && query.state.data.loaded ? DROP_LISTS_STALE_MS : 0,
    refetchInterval: DROP_LISTS_REFETCH_MS,
    // A new updatedAt is a new key. The old lists keep the underlines drawn until the new ones arrive.
    placeholderData: keepPreviousData,
    select: selectDropIndex,
  }
}

/**
 * The DROP networks as a lookup index. It fetches only after About reports
 * the lists enabled and downloaded, so a disabled install never asks for them.
 */
export function useDropLists(): { data?: DropIndex; loaded: boolean } {
  const { data: about } = useAbout()
  const active = about?.dropLists?.enabled === true && about.dropLists.loaded
  const { data: dropIndex } = useQuery(
    dropListsQueryOptions(about?.dropLists?.updatedAt ?? null, active),
  )
  if (!active || !dropIndex) return { loaded: false }
  return { data: dropIndex, loaded: true }
}

// Each DROP mark is an observer, so the Set is cached per response like selectDropIndex.
const dropAsnSets = new WeakMap<DropListsResponse, ReadonlySet<number>>()
function selectDropAsns(lists: DropListsResponse): ReadonlySet<number> {
  let asns = dropAsnSets.get(lists)
  if (!asns) {
    asns = new Set(lists.asns.map((entry) => entry.asn))
    dropAsnSets.set(lists, asns)
  }
  return asns
}

/** The ASNs on Spamhaus ASN-DROP, from the same download as the networks. */
export function useDropAsns(): ReadonlySet<number> | undefined {
  const { data: about } = useAbout()
  const active = about?.dropLists?.enabled === true && about.dropLists.loaded
  const { data } = useQuery({
    ...dropListsQueryOptions(about?.dropLists?.updatedAt ?? null, active),
    select: selectDropAsns,
  })
  return active ? data : undefined
}

/** The DROP network holding `ip`, or null while the lists are off, loading, or miss it. */
export function useDropNetwork(ip: string): DropNetworkMatch | null {
  const { data: dropIndex } = useDropLists()
  return useMemo(() => (dropIndex ? matchDropNetwork(dropIndex, ip) : null), [dropIndex, ip])
}

export function useReleaseCheck() {
  return useQuery({
    queryKey: queryKeys.system.releaseCheck,
    queryFn: fetchReleaseCheck,
    staleTime: (query) => releaseCheckPollMs(query.state.data?.status) || Number.POSITIVE_INFINITY,
    refetchInterval: (query) => releaseCheckPollMs(query.state.data?.status),
  })
}

/** The address the server sees for this browser. A phone changes address between networks, so the query refetches whenever the tab regains focus. */
export function useClientIp() {
  return useQuery({
    queryKey: queryKeys.system.clientIp,
    queryFn: fetchClientIp,
    staleTime: 30_000,
    refetchOnWindowFocus: () => (shouldRefetchOnFocus() ? "always" : false),
  })
}

/** Asks the server for the address with a request of its own. fetchQuery would reuse a focus refetch already in flight, which may report the old network. */
export async function fetchFreshClientIp(queryClient: QueryClient) {
  // A slower refetch from before the tap would overwrite the fresh address.
  await queryClient.cancelQueries({ queryKey: queryKeys.system.clientIp, exact: true })
  const fresh = await fetchClientIp()
  queryClient.setQueryData(queryKeys.system.clientIp, fresh)
  return fresh
}

export function useChangelog() {
  return useQuery({
    queryKey: queryKeys.system.changelog,
    queryFn: fetchChangelog,
    staleTime: Number.POSITIVE_INFINITY,
  })
}

/**
 * True while the running build differs from the one the user last opened
 * the Changelog page on. A browser that has never stored a build adopts
 * the current one silently, so a fresh install shows no dot.
 */
export function useChangelogUnseen(): boolean {
  const { data } = useAbout()
  const seen = useSeenBuild()
  const current = data ? pageBuildKey(data.app) : null
  useEffect(() => {
    if (current && seen === null) saveSeenBuild(current)
  }, [current, seen])
  return hasUnseenChanges(seen, current)
}

/**
 * The newer release while About has not announced it to this browser yet,
 * else null. A pending reload takes the dot's place, so it is null then too.
 */
export function useUnseenRelease(): LatestReleaseView | null {
  const { data: releaseCheck } = useReleaseCheck()
  const seenRelease = useSeenRelease()
  const { pending: reloadPending } = useReloadNotice()
  const latest = releaseCheck?.latest ?? null
  const shown = showsReleaseDot({
    reloadPending,
    latestVersion: latest?.version ?? null,
    seenVersion: seenRelease,
  })
  return shown ? latest : null
}

/** The vendored hosting-ASN list; fetched only while its dialog is open. */
export function useAsnClassification(enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.system.asnClassification,
    queryFn: fetchAsnClassification,
    staleTime: Number.POSITIVE_INFINITY,
    enabled,
  })
}

/** Shares the ["health"] cache with the sidebar LiveIndicator's 10s poll. */
export function useHealth() {
  return useQuery({
    queryKey: ["health"],
    queryFn: fetchHealth,
    refetchInterval: 10_000,
    retry: 1,
  })
}

/** Ingestion counters for the Status page; polls while mounted. */
export function useStats() {
  return useQuery({
    queryKey: queryKeys.system.stats,
    queryFn: fetchStats,
    refetchInterval: 10_000,
  })
}

/** Database size/version/hypertable stats for the Status page. Catalog
 *  queries only, but still polled slowly. */
export function useDatabaseInfo() {
  return useQuery({
    queryKey: queryKeys.system.database,
    queryFn: async () => {
      const { data } = await apiV1SystemDatabaseGetDatabaseInfo({ throwOnError: true })
      return data
    },
    refetchInterval: 60_000,
  })
}

// ============================================================================
// Auth
// ============================================================================

export function useMe() {
  return useQuery({
    queryKey: queryKeys.auth.me,
    queryFn: fetchMe,
    // The API 401s for an anonymous caller and the axios interceptor
    // redirects; retrying would just repeat that.
    retry: false,
    staleTime: Infinity,
  })
}

export function useOidcStatus() {
  return useQuery({
    queryKey: queryKeys.auth.oidcStatus,
    queryFn: fetchOidcStatus,
    staleTime: 60_000,
    refetchInterval: 30_000,
  })
}

export function useApiKeys() {
  return useQuery({
    queryKey: queryKeys.auth.apiKeys,
    queryFn: fetchApiKeys,
    refetchInterval: 30_000,
  })
}

export function useCreateApiKey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: queryKeys.auth.createApiKey,
    mutationFn: (payload: CreateApiKeyPayload) => createApiKey(payload),
    // The response holds the full key. With gcTime 0 and a reset() from the
    // caller once it has the key, no cache keeps it after the reveal.
    gcTime: 0,
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.apiKeys })
    },
  })
}

export function useRevokeApiKey() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationKey: queryKeys.auth.revokeApiKey,
    mutationFn: (keyId: string) => revokeApiKey(keyId),
    // Settled, as in useDeleteInstance: a 404 means another tab already revoked it.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.auth.apiKeys })
    },
  })
}

// ============================================================================
// Muted IPs
// ============================================================================

async function fetchMutedIpsTracked({ signal }: { signal: AbortSignal }) {
  const startedAtWrite = currentWriteSequence()
  try {
    const entries = await fetchMutedIps(signal)
    noteListLoaded(
      entries.map((entry) => entry.network),
      startedAtWrite,
    )
    return entries
  } catch (error) {
    // A cancel during a write is not a failed load.
    if (!signal.aborted) noteFirstLoadFailed()
    throw error
  }
}

export const mutedIpsQueryOptions = {
  queryKey: queryKeys.mutedIps,
  queryFn: fetchMutedIpsTracked,
  // Dropping the list after the default five idle minutes would turn a confirmed version back into an unknown one.
  gcTime: Infinity,
}

/** The page-level observer: the only one that refetches on mount and focus. */
export function useMutedIpsList(refetchInterval: number | false, enabled = true) {
  return useQuery({ ...mutedIpsQueryOptions, refetchInterval, enabled })
}

/** Cache only. The page-level observer and the refetch after a write keep the list fresh. */
export const mutedIpsPassiveQueryOptions = { ...mutedIpsQueryOptions, enabled: false }

/** Row menus read the cached list so scrolling a table never sends GET /muted-ips. */
export function useMutedIpsPassive() {
  return useQuery(mutedIpsPassiveQueryOptions)
}

/** The generated client throws the parsed error envelope, not an AxiosError. A 409
 *  or 404 means another device changed the list, so it settles like a success. */
function changedTheList(error: unknown): boolean {
  if (error === null || typeof error !== "object" || !("status_code" in error)) return false
  return error.status_code === 409 || error.status_code === 404
}

export async function settleMutedIpWrite(queryClient: QueryClient): Promise<void> {
  // A GET already in flight carries the list from before the write.
  await queryClient.cancelQueries({ queryKey: queryKeys.mutedIps, exact: true })
  markUnconfirmed()
  // fetchQuery, not refetchQueries: that skips a disabled query, and a row menu's passive observer may be the only reader.
  await queryClient.fetchQuery({ ...mutedIpsQueryOptions, staleTime: 0 }).catch(() => {
    // The store stays unconfirmed until a later GET succeeds.
  })
}

export function useHostIconsQuery() {
  return useQuery({
    queryKey: queryKeys.hostIcons,
    queryFn: ({ signal }) => fetchHostIcons(signal),
    retry: false,
    refetchInterval: 30_000,
    staleTime: 0,
  })
}

export function useIconUploads() {
  return useQuery({
    queryKey: queryKeys.iconUploads,
    queryFn: ({ signal }) => fetchIconUploads(signal),
    retry: false,
    refetchInterval: 30_000,
  })
}

export function useDeleteIconUpload() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: deleteIconUpload,
    networkMode: "always",
    onSuccess: async (resets, { uploadId }) => {
      await Promise.all(
        [queryKeys.hostIcons, queryKeys.iconUploads].map((queryKey) =>
          client.cancelQueries({ queryKey }),
        ),
      )
      client.setQueryData<IconUploadView[]>(queryKeys.iconUploads, (prior) =>
        prior?.filter((row) => row.id !== uploadId),
      )
      const changed = new Map(resets.map((row) => [row.host, row]))
      client.setQueryData<HostIconView[]>(queryKeys.hostIcons, (prior) =>
        prior?.map((row) => changed.get(row.host) ?? row),
      )
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.hostIcons })
      void client.invalidateQueries({ queryKey: queryKeys.iconUploads })
    },
  })
}

export function useSetHostIcon() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: setHostIcon,
    networkMode: "always",
    gcTime: 0,
    onSuccess: async ({ current }) => {
      // Invalidating alone can reuse an initial uploads request that predates this save.
      if (current.uploadId) await client.cancelQueries({ queryKey: queryKeys.iconUploads })
      await client.cancelQueries({ queryKey: queryKeys.hostIcons })
      client.setQueryData<HostIconView[]>(
        queryKeys.hostIcons,
        (prior) => prior && [...prior.filter((row) => row.host !== current.host), current],
      )
    },
    onSettled: () => {
      void client.invalidateQueries({ queryKey: queryKeys.hostIcons })
      void client.invalidateQueries({ queryKey: queryKeys.iconUploads })
    },
  })
}

export function useAddMutedIp() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (payload: CreateMutedIpPayload) => addMutedIp(payload),
    onSuccess: () => settleMutedIpWrite(queryClient),
    onError: (error) => (changedTheList(error) ? settleMutedIpWrite(queryClient) : undefined),
  })
}

export function useRemoveMutedIp() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (entryId: string) => removeMutedIp(entryId),
    onSuccess: () => settleMutedIpWrite(queryClient),
    onError: (error) => (changedTheList(error) ? settleMutedIpWrite(queryClient) : undefined),
  })
}

// ============================================================================
// CrowdSec
// ============================================================================

/** Whether the CrowdSec integration is configured; gates all CrowdSec UI.
 *  The 30s poll is a safety net for blocked WebSockets; live reachability
 *  changes arrive over /ws/crowdsec and are patched into this cache. */
export function useCrowdsecStatus() {
  return useQuery({
    queryKey: queryKeys.crowdsec.status,
    queryFn: fetchCrowdsecStatus,
    staleTime: 60_000,
    refetchInterval: 30_000,
  })
}

/** IP to decision type for every IP under a current decision (all origins,
 *  CAPI included), for badge rendering; empty until the integration is
 *  enabled and loaded. */
// The palette's rows and every IP menu observe this list, so the Map is cached per response.
const bannedIpMaps = new WeakMap<BannedIp[], Map<string, string>>()
function selectBannedIps(ips: BannedIp[]): Map<string, string> {
  let bannedIpMap = bannedIpMaps.get(ips)
  if (bannedIpMap === undefined) {
    bannedIpMap = new Map(ips.map((entry) => [entry.ip, entry.type]))
    bannedIpMaps.set(ips, bannedIpMap)
  }
  return bannedIpMap
}

export function useBannedIps() {
  const { data: status } = useCrowdsecStatus()
  return useQuery({
    queryKey: queryKeys.crowdsec.bannedIps,
    queryFn: fetchCrowdsecBannedIps,
    retry: false,
    enabled: status?.enabled === true,
    // With CAPI blocklists the list holds tens of thousands of IPs. Without a
    // staleTime, each IP sheet or popup that mounts refetches it.
    staleTime: 60_000,
    refetchInterval: 60_000,
    select: selectBannedIps,
  })
}

// Every IP menu is an observer, so the Map is cached per response like selectDropIndex.
const bannedRangeMaps = new WeakMap<BannedRangeView[], Map<string, BannedRangeView>>()

function selectBannedRanges(bannedRanges: BannedRangeView[]): Map<string, BannedRangeView> {
  let bannedRangeMap = bannedRangeMaps.get(bannedRanges)
  if (bannedRangeMap === undefined) {
    bannedRangeMap = new Map(bannedRanges.map((bannedRange) => [bannedRange.value, bannedRange]))
    bannedRangeMaps.set(bannedRanges, bannedRangeMap)
  }
  return bannedRangeMap
}

/** CIDR to its Range decision, for every range under one. /ws/crowdsec
 *  carries IP decisions only, so this polls. With `active` false it never
 *  asks the LAPI. */
export function useBannedRanges(active = true) {
  const { data: status } = useCrowdsecStatus()
  return useQuery({
    queryKey: queryKeys.crowdsec.bannedRanges,
    queryFn: fetchCrowdsecBannedRanges,
    enabled: active && status?.enabled === true,
    staleTime: 60_000,
    refetchInterval: 60_000,
    select: selectBannedRanges,
  })
}

export const DROP_NETWORKS_REFETCH_MS = 5 * 60_000

/** Per-network DROP traffic for the Security card. It sits in the crowdsec group, so a
 *  ban anywhere refreshes the statuses at once. Each answer aggregates the whole
 *  window, so the poll is slow. With `active` false it never asks. */
export function useDropNetworks(
  params: { days: 7 | 30 | 90; page: number; pageSize: number },
  active = true,
) {
  const { data: status } = useCrowdsecStatus()
  return useQuery({
    queryKey: queryKeys.crowdsec.dropNetworks(params),
    queryFn: () => fetchDropNetworks(params),
    enabled: active && status?.enabled === true,
    placeholderData: keepPreviousData,
    refetchInterval: DROP_NETWORKS_REFETCH_MS,
    refetchOnWindowFocus: () => shouldRefetchOnFocus(),
  })
}

/** Bans DROP networks in bulk, then refreshes every CrowdSec query, after a
 *  failure too, since a 500 can follow bans that went through. */
export function useBanDropNetworks() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: banDropNetworks,
    // The promise is not returned, or mutateAsync would wait for the refetch,
    // which takes the LAPI timeout when CrowdSec flakes.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: ["crowdsec"] })
    },
  })
}

/** GeoJSON for the Banned IPs layer, under every map filter. */
export function useBannedLocations(
  active: boolean,
  filters: {
    countryCodes?: string[]
    cities?: string[]
    servers?: string[]
  } = {},
) {
  const { data: status } = useCrowdsecStatus()
  const { range, customRange, lastRefresh } = useTimeRange()
  return useQuery({
    queryKey: queryKeys.crowdsec.bannedLocations({ range, customRange, ...filters }, lastRefresh),
    // Compute the date range at fetch time so refetches get fresh bounds
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchCrowdsecBannedLocations({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        ...filters,
      })
    },
    enabled: active && status?.enabled === true,
    refetchInterval: 60_000,
  })
}

/** Decision counts, their split and the top scenarios for the Security summary. */
export function useCrowdsecStats() {
  const { data: status } = useCrowdsecStatus()
  return useQuery({
    queryKey: queryKeys.crowdsec.stats,
    queryFn: fetchCrowdsecStats,
    enabled: status?.enabled === true,
    refetchInterval: 60_000,
  })
}

/** One server-paginated page of active decisions for the Security table. */
export function useCrowdsecDecisions(params: {
  origins?: string
  q?: string
  currentPage: number
  pageSize: number
}) {
  const { data: status } = useCrowdsecStatus()
  return useQuery({
    queryKey: queryKeys.crowdsec.decisions(params),
    queryFn: () => fetchCrowdsecDecisions(params),
    enabled: status?.enabled === true,
    placeholderData: keepPreviousData,
    refetchInterval: 60_000,
  })
}

export type AlertHistoryParams = AlertWindowParams & {
  kind?: string
  ip?: string
  scenarios?: string[]
  pageSize: number
}

/** Whether a window ended in the past, so its alerts can no longer change on their own. */
function pastWindow(params: AlertWindowParams): boolean {
  return (
    "toTimestamp" in params && !!params.toTimestamp && Date.parse(params.toTimestamp) <= Date.now()
  )
}

/** Alert history, one page at a time; fetchNextPage loads older alerts. A
 *  day or Today stops at WHOLE_DAY_ROW_CAP rows. Only fetched when machine
 *  credentials are set. */
export function useCrowdsecAlerts(params: AlertHistoryParams) {
  const { data: status } = useCrowdsecStatus()
  const wholeDay = "fromTimestamp" in params
  const past = pastWindow(params)
  const onePage = (query: { state: { data?: InfiniteData<AlertPageView, AlertPageParam> } }) =>
    (query.state.data?.pages.length ?? 0) <= 1
  return useInfiniteQuery({
    queryKey: queryKeys.crowdsec.alerts(params),
    queryFn: ({ pageParam }) =>
      fetchCrowdsecAlerts({
        ...params,
        limit: pageParam.limit ?? params.pageSize,
        before: pageParam.before,
      }),
    initialPageParam: {} as AlertPageParam,
    getNextPageParam: (_lastPage, pages) => nextAlertPageParam(pages, wholeDay, params.pageSize),
    enabled: status?.writeEnabled === true,
    // A refetch reloads every loaded page in turn, one LAPI request each, so
    // a deep view stops refreshing. Nothing else invalidates this key on new
    // alerts, so the footer says updates pause and offers useTrimCrowdsecAlerts.
    // A past day can't change on its own: it refetches only once invalidated.
    staleTime: past ? Number.POSITIVE_INFINITY : 0,
    refetchInterval: (query) => (!past && onePage(query) ? 60_000 : false),
    refetchOnWindowFocus: (query) => !past && onePage(query) && shouldRefetchOnFocus(),
    refetchOnReconnect: (query) => !past && onePage(query),
    refetchOnMount: (query) => past || onePage(query),
    placeholderData: keepPreviousData,
    retry: (failureCount, error) => !isClientError(error) && failureCount < 1,
  })
}

/** Drops every page but the newest from the alert history and refetches it,
 *  which brings back the 60 s refresh a deep view turns off. */
export function useTrimCrowdsecAlerts(params: AlertHistoryParams) {
  const queryClient = useQueryClient()
  return () => {
    const queryKey = queryKeys.crowdsec.alerts(params)
    queryClient.setQueryData<InfiniteData<AlertPageView, AlertPageParam>>(
      queryKey,
      (data) => data && { pages: data.pages.slice(0, 1), pageParams: data.pageParams.slice(0, 1) },
    )
    return queryClient.refetchQueries({ queryKey, exact: true })
  }
}

/** Whether a day holds an alert past the ones the table shows: one alert
 *  after the last page's cursor, with the same window and filters. */
export function useCrowdsecAlertProbe(
  params: AlertHistoryParams,
  before: string | null,
  enabled: boolean,
) {
  const { pageSize: _pageSize, ...filters } = params
  return useQuery({
    queryKey: queryKeys.crowdsec.alertsProbe({ ...filters, before }),
    queryFn: () => fetchCrowdsecAlerts({ ...filters, limit: 1, before: before ?? undefined }),
    enabled: enabled && before !== null,
    staleTime: pastWindow(params) ? Number.POSITIVE_INFINITY : 60_000,
    refetchOnWindowFocus: false,
    retry: (failureCount, error) => !isClientError(error) && failureCount < 1,
  })
}

/** Drops the cached alert history and cut-off probes for a day, whatever
 *  their other filters, so a deliberate pick loads it from its first page. */
export function resetAlertWindow(
  queryClient: QueryClient,
  window: { fromTimestamp: string; toTimestamp?: string },
) {
  const sameWindow = (query: { queryKey: readonly unknown[] }) => {
    const params = query.queryKey[2] as Partial<AlertHistoryParams> | undefined
    return (
      !!params &&
      "fromTimestamp" in params &&
      params.fromTimestamp === window.fromTimestamp &&
      params.toTimestamp === window.toTimestamp
    )
  }
  return Promise.all([
    queryClient.resetQueries({ queryKey: ["crowdsec", "alerts"], predicate: sameWindow }),
    queryClient.resetQueries({ queryKey: ["crowdsec", "alerts-probe"], predicate: sameWindow }),
  ])
}

/** Scenario counts for the alert history's scenario picker. */
export function useCrowdsecAlertScenarios(
  params: AlertWindowParams & { kind?: string },
  enabled: boolean,
) {
  const { data: status } = useCrowdsecStatus()
  return useQuery({
    queryKey: queryKeys.crowdsec.alertScenarios(params),
    queryFn: () => fetchCrowdsecAlertScenarios(params),
    enabled: enabled && status?.writeEnabled === true,
    staleTime: 60 * 1000,
    retry: (failureCount, error) => !isClientError(error) && failureCount < 1,
  })
}

/** Alerts per day for the Security summary. Each fetch reads up to 2000
 *  alerts from the LAPI, so it refreshes less often than the stats. */
export function useCrowdsecAlertsPerDay(days: number, active = true) {
  const { data: status } = useCrowdsecStatus()
  return useQuery({
    queryKey: queryKeys.crowdsec.alertsPerDay(days),
    queryFn: ({ signal }) => fetchCrowdsecAlertsPerDay(days, signal),
    enabled: active && status?.writeEnabled === true,
    staleTime: 5 * 60_000,
    refetchInterval: 5 * 60_000,
    retry: (failureCount, error) => !isClientError(error) && failureCount < 1,
  })
}

/** Detail for the alert sheet. Fetches once a row opens it. */
export function useCrowdsecAlert(id: number | null) {
  return useQuery({
    queryKey: queryKeys.crowdsec.alert(id ?? 0),
    queryFn: () => fetchCrowdsecAlert(id!),
    enabled: id !== null,
    staleTime: 30 * 1000,
    // A link can name an alert the LAPI no longer holds.
    retry: (failureCount, error) => !isClientError(error) && failureCount < 1,
  })
}

// A record from a link does not change, and a 4xx means the link is wrong
// or retention removed the row, which a retry would only repeat.
const RECORD_QUERY = {
  staleTime: Infinity,
  retry: (failureCount: number, error: unknown) => !isClientError(error) && failureCount < 1,
} as const

/** The access log line a record link names. */
export function useAccessLogLine(key: { id: number; at: string } | null) {
  return useQuery({
    queryKey: queryKeys.records.accessLog(key?.id ?? 0, key?.at ?? ""),
    queryFn: () => fetchAccessLogLine(key!.id, key!.at),
    enabled: key !== null,
    ...RECORD_QUERY,
  })
}

/** The stored raw line a record link names. */
export function useAccessLogDebugLine(key: { id: number; at: string } | null) {
  return useQuery({
    queryKey: queryKeys.records.debugLine(key?.id ?? 0, key?.at ?? ""),
    queryFn: () => fetchAccessLogDebugLine(key!.id, key!.at),
    enabled: key !== null,
    ...RECORD_QUERY,
  })
}

/** The Geo Logs row a record link names, over the link's own range and the
 *  page's filters, which can change the row's count. */
export function useGeoLogRecord(key: GeoRecordKey | null, filters: GeoLogFilterParams) {
  return useQuery({
    queryKey: queryKeys.records.geoLog(key ?? { locationId: 0, ip: "", from: "", to: "" }, filters),
    queryFn: () => fetchGeoLogRecord(key!, filters),
    enabled: key !== null,
    ...RECORD_QUERY,
    // A late import can still add events to the window, as on the list.
    staleTime: 15 * 1000,
  })
}

/** The alert behind a decision, for the sheet an Active decisions row opens. */
export function useCrowdsecDecisionAlert(decision: { id: number; ip: string } | null) {
  return useQuery({
    queryKey: queryKeys.crowdsec.decisionAlert(decision?.id ?? 0, decision?.ip ?? ""),
    queryFn: () => fetchCrowdsecDecisionAlert(decision!.id, decision!.ip),
    enabled: decision !== null,
    staleTime: 30 * 1000,
    retry: false,
  })
}

/** Ban an IP, then refresh badges, decisions, and stats. */
export function useBanIp() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: banIp,
    onSuccess: () => refreshCrowdsecAfterWrite(queryClient),
  })
}

/** Unban an IP or range, then refresh badges, decisions, and stats. */
export function useUnbanIp() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: unbanIp,
    onSuccess: () => refreshCrowdsecAfterWrite(queryClient),
  })
}

/** Live badge + reachability updates: subscribes to /ws/crowdsec while the
 *  integration is enabled, patches the cached banned-IP list on each delta,
 *  and patches cached /crowdsec/status on reachability frames (invalidating
 *  all CrowdSec queries on recovery). Reconnects with capped exponential
 *  backoff, same policy as /ws/live. */
export function useCrowdsecLiveUpdates(active = true) {
  const { data: status } = useCrowdsecStatus()
  const queryClient = useQueryClient()
  const enabled = active && status?.enabled === true

  useEffect(() => {
    if (!enabled) return
    let ws: WebSocket | null = null
    let closed = false
    let retryMs = 1000
    let timer: ReturnType<typeof setTimeout> | null = null
    let refreshTimer: ReturnType<typeof setTimeout> | null = null

    const connect = () => {
      const proto = window.location.protocol === "https:" ? "wss" : "ws"
      ws = new WebSocket(`${proto}://${window.location.host}/ws/crowdsec`)
      ws.onmessage = (msg) => {
        const frame = parseCrowdsecFrame(msg.data)
        if (!frame) return
        // Reset backoff only on a valid frame, not onopen: the server accepts
        // and immediately closes 1013 while the poller is down, so an onopen
        // reset would pin the reconnect loop at the 1s floor.
        retryMs = 1000
        if (frame.type === "crowdsec_status") {
          const previous = queryClient.getQueryData<CrowdSecStatusResponse>(
            queryKeys.crowdsec.status,
          )
          queryClient.setQueryData<CrowdSecStatusResponse>(queryKeys.crowdsec.status, (status) =>
            applyStatusFrame(status, frame),
          )
          // Recovery: refetch decisions/alerts/stats immediately so the page
          // leaves its stale state without waiting for the 60s intervals.
          if (frame.lapi_reachable && previous?.lapiReachable === false) {
            void queryClient.invalidateQueries({ queryKey: ["crowdsec"] })
          }
          return
        }
        // Keepalives are empty decision frames; they carry no news.
        if (frame.added.length === 0 && frame.deleted.length === 0) return
        queryClient.setQueryData<BannedIp[]>(queryKeys.crowdsec.bannedIps, (ips) =>
          applyBannedIpsDelta(ips, frame),
        )
        // The delta cannot tell whether another decision survives a deleted
        // one. Refetch the authoritative badge, map and selected-IP queries
        // once per burst.
        if (refreshTimer === null) {
          refreshTimer = setTimeout(() => {
            refreshTimer = null
            void queryClient.invalidateQueries({ queryKey: queryKeys.crowdsec.bannedIps })
            void queryClient.invalidateQueries({ queryKey: ["crowdsec", "banned-locations"] })
            void queryClient.invalidateQueries({ queryKey: ["crowdsec", "lookup"] })
          }, 500)
        }
      }
      ws.onclose = (event) => {
        if (closed) return
        if (event.code === CLOSE_TRY_AGAIN_LATER) retryMs = 30_000
        timer = setTimeout(connect, retryMs)
        retryMs = Math.min(retryMs * 2, 30_000)
      }
    }

    connect()
    return () => {
      closed = true
      if (timer) clearTimeout(timer)
      if (refreshTimer) clearTimeout(refreshTimer)
      ws?.close()
    }
  }, [enabled, queryClient])
}

function useOverviewWindow() {
  const client = useQueryClient()
  const { range, customRange, lastRefresh, refetchInterval } = useTimeRange()
  const muted = useMutedScope()
  const mutedFields = mutedKeyFields(muted)
  const scope = JSON.stringify([range, customRange, mutedFields])
  const resolve = () => {
    const refresh = Date.now()
    return { ...parseTimeRange(range, refresh, customRange), refresh, scope, mutedFields }
  }
  const queryKey = ["overview-window", scope, lastRefresh]
  return useQuery({
    queryKey,
    initialData: resolve,
    queryFn: () => {
      // Changing the key before a slow read settles would discard its response on every poll.
      const current = client.getQueryData<ReturnType<typeof resolve>>(queryKey)
      if (
        current &&
        client.isFetching({
          type: "active",
          predicate: (query) => query.meta?.overviewRefresh === current.refresh,
        })
      )
        return current
      return resolve()
    },
    staleTime: Infinity,
    gcTime: 0,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval,
  }).data
}

type OverviewWindow = ReturnType<typeof useOverviewWindow>

// With no cached data, a retry changes the query back to pending until it settles.
export function overviewReadFailed(query: {
  isError: boolean
  isPending: boolean
  errorUpdateCount: number
}) {
  return query.isError || (query.isPending && query.errorUpdateCount > 0)
}

// Query placeholders disappear on error. Retain only a successful read of this scope.
function useOverviewRead<T>(
  scope: string,
  refresh: number,
  key: readonly unknown[],
  read: () => Promise<T>,
  enabled = true,
) {
  const query = useQuery({
    queryKey: key,
    queryFn: read,
    meta: { overviewRefresh: refresh },
    enabled,
    staleTime: Infinity,
    gcTime: 30000,
  })
  const [snapshot, setSnapshot] = useState<{
    scope: string
    refresh: number
    data: T | undefined
    failed?: boolean
  }>({
    scope,
    refresh,
    data: undefined,
  })
  const current = enabled && query.isSuccess ? query.data : undefined
  // A retry of a failed key returns to pending. Keep its last reading labelled until success.
  const sameScope = snapshot.scope === scope
  const failed = enabled && (query.isError || (query.isPending && sameScope && !!snapshot.failed))
  if (
    !sameScope ||
    (current !== undefined &&
      (snapshot.refresh !== refresh || snapshot.data !== current || snapshot.failed))
  )
    setSnapshot({ scope, refresh, data: current })
  else if (failed && !snapshot.failed) setSnapshot({ ...snapshot, failed: true })
  return {
    current,
    pending: enabled && query.isPending && !failed,
    refresh: current ? refresh : snapshot.refresh,
    data: current ?? (failed && sameScope ? snapshot.data : undefined),
    failed,
    retry: query.refetch,
  }
}

function useSummary({ startDate, endDate, refresh, scope, mutedFields }: OverviewWindow) {
  const params = {
    startDate,
    endDate,
    comparePrevious: true,
    excludeMutedIps: mutedFields.excludeMutedIps,
  }
  return useOverviewRead(
    scope,
    refresh,
    queryKeys.analytics.summary({ ...params, ...mutedFields }, refresh),
    () => fetchSummary(params),
  )
}

// The summary controller leaves one second between the periods.
function previousPeriod(start: number, end: number) {
  const previousEnd = start - 1000
  return {
    startDate: new Date(previousEnd - (end - start)).toISOString(),
    endDate: new Date(previousEnd).toISOString(),
  }
}

export function useOverviewErrors(
  series: ReturnType<typeof useOverviewSeries>,
  scope: MutedScope | undefined,
  mode: "count" | "details",
  granularity?: "hourly" | "daily",
  tz = BROWSER_TZ,
) {
  const { window, access } = series
  const muted = scope ?? DEFAULT_MUTED_SCOPE
  const enabled = !!scope
  async function readPeriod(
    { startDate, endDate }: Pick<OverviewWindow, "startDate" | "endDate">,
    distinct: boolean,
  ) {
    const data = await fetchErrorLogOverview({
      fromTimestamp: startDate,
      toTimestamp: endDate,
      excludeMutedIps: muted.flag || undefined,
      distinct,
      granularity,
      tz,
    })
    return { ...data, start: Date.parse(startDate), end: Date.parse(endDate), endDate }
  }
  const read = useQuery({
    enabled,
    queryKey: queryKeys.errorLogs.overview({
      scope: window.scope,
      mode,
      granularity,
      tz,
      ...mutedKeyFields(muted),
    }),
    queryFn: async () => {
      // Publish both periods together so a faster read never replaces half the chart.
      const current = await readPeriod(window, mode === "details")
      const prior = previousPeriod(current.start, current.end)
      const previous =
        mode === "details" && Date.parse(prior.startDate) >= Date.parse(current.keptSince)
          ? await readPeriod(prior, false).catch(() => null)
          : undefined
      // Requests can advance several polls while the overlay loads. Keep the curves for this read.
      const requests =
        mode === "count" && granularity && access.current && access.refresh === window.refresh
          ? { current: access.current, previous: series.previous.current, refresh: access.refresh }
          : undefined
      return { ...current, previous, refresh: window.refresh, requests }
    },
    // The count stays valid while the switch adds or removes buckets for the same window.
    placeholderData: (previous, query) =>
      mode === "count" &&
      previous?.refresh === window.refresh &&
      previous.start === Date.parse(window.startDate) &&
      previous.end === Date.parse(window.endDate)
        ? keepIfSameMuted(mutedKeyFields(muted))(previous, query)
        : undefined,
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
  })
  // Keep the chart mounted during a poll. A slow error-log read must not hold up the other cards.
  const { refetch, isFetching } = read
  const lastRefresh = useRef(window.refresh)
  const loaded = read.data?.refresh
  useEffect(() => {
    if (!enabled || isFetching || lastRefresh.current === window.refresh) return
    lastRefresh.current = window.refresh
    if (loaded !== window.refresh) void refetch({ cancelRefetch: false })
  }, [window.refresh, loaded, refetch, isFetching, enabled])
  return read
}

export function useOverviewErrorLines(params: ErrorLogFilterParams | undefined, open: boolean) {
  const muted = useMutedScope()
  return useQuery({
    queryKey: queryKeys.errorLogs.lines({ ...params, ...mutedKeyFields(muted), preview: true }),
    enabled: open && !!params,
    queryFn: () =>
      fetchErrorLogLines({ ...params!, excludeMutedIps: muted.flag || undefined, pageSize: 10 }),
    retry: false,
    refetchOnWindowFocus: false,
  })
}

export function useOverviewSeries(window: OverviewWindow, metrics: boolean, charts: boolean) {
  const { startDate, endDate, refresh, mutedFields } = window
  const granularity = useCardChartGranularity()
  const start = Date.parse(startDate),
    end = Date.parse(endDate)
  const drawable = hasSparklines(start, end, granularity)
  const shown = charts && drawable
  const scope = JSON.stringify([window.scope, granularity, BROWSER_TZ])
  const params = {
    startDate,
    endDate,
    granularity,
    tz: BROWSER_TZ,
    excludeMutedIps: mutedFields.excludeMutedIps,
  }
  const prior = { ...params, ...previousPeriod(start, end) }
  const access = useOverviewRead(
    scope,
    refresh,
    queryKeys.analytics.timeSeries({ ...params, ...mutedFields }, refresh),
    () => fetchTimeSeries(params),
    shown,
  )
  const previous = useOverviewRead(
    scope,
    refresh,
    queryKeys.analytics.timeSeries({ ...prior, ...mutedFields }, refresh),
    () => fetchTimeSeries(prior),
    shown && !metrics,
  )
  const geo = useOverviewRead(
    scope,
    refresh,
    queryKeys.analytics.geoTimeSeries({ ...params, ...mutedFields }, refresh),
    () => fetchGeoTimeSeries(params),
    shown && metrics,
  )
  const malformed = useOverviewRead(
    scope,
    refresh,
    queryKeys.analytics.malformedTimeSeries({ ...params, ...mutedFields }, refresh),
    () => fetchMalformedTimeSeries(params),
    shown && metrics,
  )
  return { window, access, previous, geo, malformed, shown, drawable, granularity }
}

export function useOverviewData(metrics: boolean, charts: boolean) {
  const window = useOverviewWindow()
  const summary = useSummary(window)
  const series = useOverviewSeries(window, metrics, charts)
  const { access, previous, geo, malformed } = series
  const reads = [summary, access, previous, geo, malformed]
  const scope = JSON.stringify([window.scope, metrics, series.granularity, series.shown])
  const next = { scope, window, summary, series }
  // A slow comparison must not hide a failed refresh or keep old actions enabled.
  const [settled, setSettled] = useState<typeof next>()
  if (reads.some((read) => read.pending)) {
    if (settled?.scope === scope && !reads.some((read) => read.failed)) return settled
    if (settled) setSettled(undefined)
    return next
  }
  if (
    !settled ||
    scope !== settled.scope ||
    window.refresh !== settled.window.refresh ||
    summary.current !== settled.summary.current ||
    access.current !== settled.series.access.current ||
    previous.current !== settled.series.previous.current ||
    geo.current !== settled.series.geo.current ||
    malformed.current !== settled.series.malformed.current
  ) {
    setSettled(next)
  }
  return next
}

export function usePreviewRequests(
  params: AccessLogsParams | undefined,
  open: boolean,
  options?: { refreshKey?: number; keepPrevious?: boolean },
) {
  const muted = useMutedScope()
  return useQuery({
    queryKey: queryKeys.accessLogs.list(
      { ...params, preview: true, ...mutedKeyFields(muted) },
      options?.refreshKey,
    ),
    placeholderData: options?.keepPrevious ? keepIfSameMuted(mutedKeyFields(muted)) : undefined,
    enabled: open && !!params,
    queryFn: () => fetchAccessLogs({ ...params!, excludeMutedIps: muted.flag || undefined }),
    retry: false,
    refetchOnWindowFocus: false,
  })
}

export interface UseSummaryOptions {
  /** Compare with previous period (default: true) */
  comparePrevious?: boolean
  /** Enable/disable the query */
  enabled?: boolean
}

/**
 * Fetch live summary statistics for the dashboard.
 * Uses timeRange from TimeRangeContext (can be more granular).
 */
export function useLiveSummary(options: UseSummaryOptions = {}) {
  const { comparePrevious = true, enabled = true } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()

  // Use range (can be more granular) for live summary stats queries
  const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
  const params: SummaryParams = {
    startDate,
    endDate,
    comparePrevious,
  }

  return useQuery({
    // Query key uses range + lastRefresh for stability
    queryKey: queryKeys.analytics.liveSummary({ range, customRange, comparePrevious }, lastRefresh),
    queryFn: () => fetchLiveSummary(params),
    enabled,
    staleTime: 15 * 1000, // 15 seconds
    refetchInterval,
  })
}

export interface UseTimeSeriesOptions {
  /** Override granularity (default: auto based on range) */
  granularity?: "hourly" | "daily"
  /** Enable/disable the query */
  enabled?: boolean
}

export function useFlaggedTraffic() {
  const muted = useMutedScope()
  const about = useAbout()
  const status = useAbuseIpdbStatus()
  const { range, customRange, lastRefresh, refetchInterval } = useTimeRange()
  // About can return null list metadata during a database outage.
  const drop = about.data?.dropEnabled ?? about.data?.dropLists?.enabled
  const blacklist = status.data?.blacklistEnabled
  const aboutError = !about.data && overviewReadFailed(about) ? about : undefined
  const blacklistError = !status.data && overviewReadFailed(status) ? status : undefined
  const enabled = !about.isPending && !status.isPending && !!(drop || blacklist)
  const queryKey = queryKeys.analytics.flaggedTraffic({
    range,
    customRange,
    ...mutedKeyFields(muted),
    drop,
    blacklist,
    dropUpdated: about.data?.dropLists?.updatedAt,
    blacklistUpdated: about.data?.abuseipdbBlacklist?.refreshedAt,
    expired: about.data?.abuseipdbBlacklist?.expired,
  })
  const query = useQuery({
    queryKey,
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchFlaggedTraffic(startDate, endDate, muted.flag || undefined)
    },
    enabled,
    gcTime: 0,
    staleTime: ABOUT_STALE_MS,
    refetchInterval: refetchInterval ? Math.max(ABOUT_STALE_MS, refetchInterval) : false,
  })
  const previous = useRef(lastRefresh)
  const { refetch } = query
  const refreshAbout = about.refetch
  const refreshStatus = status.refetch
  useEffect(() => {
    if (previous.current === lastRefresh) return
    previous.current = lastRefresh
    void refreshAbout({ cancelRefetch: false })
    void refreshStatus({ cancelRefetch: false })
    // Keep the query key stable so retries preserve the failed snapshot until success.
    if (enabled) void refetch({ cancelRefetch: false })
  }, [lastRefresh, enabled, refreshAbout, refreshStatus, refetch])
  return { query, scope: JSON.stringify(queryKey), drop, blacklist, aboutError, blacklistError }
}

export function useTrafficOrigins(enabled: boolean) {
  const muted = useMutedScope()
  const { range, customRange, lastRefresh } = useTimeRange()
  return useQuery({
    queryKey: queryKeys.geo.trafficOrigins(
      { range, customRange, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchTrafficOrigins(startDate, endDate, muted.flag || undefined)
    },
    enabled,
    staleTime: Infinity,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  })
}

export interface UseGeoJSONOptions {
  /** Enable/disable the query */
  enabled?: boolean
  /** Filter to these ISO country codes */
  countryCodes?: string[]
  /** Filter to these city names */
  cities?: string[]
  /** Filter to these servers */
  servers?: string[]
}

/**
 * Fetch GeoJSON data for map visualization.
 * Uses TimeRangeContext for time filtering.
 */
export function useGeoJSON(options: UseGeoJSONOptions = {}) {
  const { enabled = true, countryCodes, cities, servers } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()

  return useQuery({
    // Query key uses lastRefresh for cache invalidation on manual refresh
    queryKey: queryKeys.geo.geojson(
      { range, customRange, countryCodes, cities, servers },
      lastRefresh,
    ),
    // Compute date range at fetch time so polls get fresh data
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchGeoJSON({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        countryCodes,
        cities,
        servers,
      })
    },
    enabled,
    staleTime: 60 * 1000, // Geo data changes less frequently
    refetchInterval,
  })
}

export interface UseGlobalTopIPsOptions {
  /** Enable/disable the query */
  enabled?: boolean
  /** Maximum number of IPs to return */
  limit?: number
}

/**
 * Fetch global top IPs by event count.
 * Uses TimeRangeContext for time filtering.
 */
export function useGlobalTopIPs(options: UseGlobalTopIPsOptions = {}) {
  const { enabled = true, limit = 5 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()

  return useQuery<GlobalTopIPsResponse>({
    queryKey: queryKeys.geo.globalTopIPs({ range, customRange, limit }, lastRefresh),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchGlobalTopIPs({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        limit,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

export interface UseLocationTopIPsOptions {
  /** Enable/disable the query */
  enabled?: boolean
  /** Maximum number of IPs to return */
  limit?: number
}

/**
 * Fetch top IPs for a specific location.
 * Uses TimeRangeContext for time filtering.
 */
export function useLocationTopIPs(
  locationId: number | null,
  options: UseLocationTopIPsOptions = {},
) {
  const { enabled = true, limit = 5 } = options
  const { range, customRange, lastRefresh, refetchInterval } = useTimeRange()

  return useQuery<LocationTopIPsResponse>({
    queryKey: queryKeys.geo.locationTopIPs(
      locationId ?? 0,
      { range, customRange, limit },
      lastRefresh,
    ),
    queryFn: () => {
      if (locationId === null) {
        throw new Error("locationId is required")
      }
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchLocationTopIPs({
        locationId,
        fromTimestamp: startDate,
        toTimestamp: endDate,
        limit,
      })
    },
    placeholderData: (data, previous) => {
      const key = previous?.queryKey
      return key?.[2] === locationId &&
        JSON.stringify(key[3]) === JSON.stringify({ range, customRange, limit })
        ? data
        : undefined
    },
    enabled: enabled && locationId !== null,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

export interface UseTopCountriesOptions {
  /** Enable/disable the query */
  enabled?: boolean
  /** Maximum number of countries to return */
  limit?: number
}

/**
 * Fetch top countries by event count.
 * Uses TimeRangeContext for time filtering.
 */
export function useTopCountries(options: UseTopCountriesOptions = {}) {
  const { enabled = true, limit = 10 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()

  return useQuery<TopCountriesResponse>({
    queryKey: queryKeys.geo.topCountries({ range, customRange, limit }, lastRefresh),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchTopCountries({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        limit,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

export interface UseCumulativeTimeSeriesOptions {
  /** Enable/disable the query */
  enabled?: boolean
}

/**
 * Fetch cumulative time series data for area charts.
 * Uses TimeRangeContext for time filtering.
 */
export function useCumulativeTimeSeries(options: UseCumulativeTimeSeriesOptions = {}) {
  const { enabled = true } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()

  return useQuery<CumulativeTimeSeriesResponse>({
    queryKey: queryKeys.analytics.cumulativeTimeSeries({ range, customRange }, lastRefresh),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchCumulativeTimeSeries({
        startDate,
        endDate,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

// ============================================================================
// Analytics page hooks (generated-SDK fetchers; types infer from the fetcher
// so the generated shapes, including percentiles and unique_cities, flow to the charts)
// ============================================================================

export interface UseAnalyticsQueryOptions {
  /** Enable/disable the query */
  enabled?: boolean
}

export interface UseTopListOptions extends UseAnalyticsQueryOptions {
  /** Maximum number of rows to return */
  limit?: number
}

/**
 * Fetch per-bucket access-log metrics (requests, status, bytes, latency).
 * Uses TimeRangeContext for time filtering.
 */
export function useTimeSeries(options: UseAnalyticsQueryOptions = {}) {
  const { enabled = true } = options
  const { range, customRange, granularity, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useAnalyticsFilters()
  const resolved = resolveChartGranularity(granularity, range, customRange)

  return useQuery({
    queryKey: queryKeys.analytics.timeSeries(
      { range, customRange, granularity: resolved, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchTimeSeries({
        startDate,
        endDate,
        granularity: resolved,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/**
 * Fetch per-bucket geo-event metrics (events, unique IPs/countries/cities).
 * Uses TimeRangeContext for time filtering.
 */
export function useGeoTimeSeries(options: UseAnalyticsQueryOptions = {}) {
  const { enabled = true } = options
  const { range, customRange, granularity, refetchInterval, lastRefresh } = useTimeRange()
  const resolved = resolveChartGranularity(granularity, range, customRange)

  return useQuery({
    queryKey: queryKeys.analytics.geoTimeSeries(
      { range, customRange, granularity: resolved },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchGeoTimeSeries({ startDate, endDate, granularity: resolved })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/**
 * The charts on a page's stat cards, at the page's chart granularity.
 * Switching them off keeps the last lines, so the cards can fold them away
 * instead of dropping them. `scope` holds whatever else the lines depend on,
 * such as the page's filters; a new scope sweeps the lines in again, as a new
 * range does.
 */
function useCardSparklines<Data, Lines>(
  enabled: boolean,
  queryKey: (params: Record<string, unknown>, refreshKey?: number) => readonly unknown[],
  scope: Record<string, unknown>,
  fetchData: (window: {
    startDate: string
    endDate: string
    granularity: "hourly" | "daily"
  }) => Promise<Data>,
  toLines: (data: Data) => Lines,
): CardSparklines<Lines> {
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
  const granularity = useCardChartGranularity()
  const drawable = hasSparklines(Date.parse(startDate), Date.parse(endDate), granularity)
  const shown = enabled && drawable

  const key = queryKey({ range, customRange, granularity, ...scope }, lastRefresh)

  const query = useQuery({
    // A hidden card stays off a key the page's chart fills. Otherwise the
    // chart's data for a range too short to draw becomes the next placeholder.
    queryKey: shown ? key : [...key, "hidden"],
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchData({ startDate, endDate, granularity })
    },
    select: toLines,
    enabled: shown,
    // Each refresh is a new key; keeping the last lines stops them blinking out.
    // Without muted fields on either side this keeps them as before.
    placeholderData: keepIfSameMuted(findMutedFields(scope)),
    staleTime: 60 * 1000,
    refetchInterval,
  })

  const scopeKey = JSON.stringify([range, customRange, granularity, scope])
  const [drawnScope, setDrawnScope] = useState("")
  if (query.data !== undefined && !query.isPlaceholderData && drawnScope !== scopeKey) {
    setDrawnScope(scopeKey)
  }

  return {
    shown,
    drawable,
    lines: drawable ? query.data : undefined,
    drawKey: drawable ? drawnScope : "",
  }
}

/** Chart buckets for the card charts, and for Geo Logs' Over-time chart so that page sends one request. */
export function useCardChartGranularity(): "hourly" | "daily" {
  const { range, customRange, granularity } = useTimeRange()
  return resolveChartGranularity(granularity, range, customRange)
}

/** The Geo Logs cards' charts, under the page's filters like the cards. */
export function useGeoLogSparklines({
  enabled = true,
}: { enabled?: boolean } = {}): CardSparklines<GeoLogSparklines> {
  const { filters, muted } = useGeoLogFilters()
  return useCardSparklines(
    enabled,
    queryKeys.geoLogs.timeSeries,
    // The same fields at the same level as useGeoLogTimeSeries' key: the chart and these cards share one request.
    { filters, ...mutedKeyFields(muted) },
    ({ startDate, endDate, granularity }) =>
      fetchGeoLogTimeSeries({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        granularity,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      }),
    geoLogSparklinesFromSeries,
  )
}

/**
 * Fetch the top URLs by hit count.
 * Uses TimeRangeContext for time filtering.
 */
export function useTopUrls(options: UseTopListOptions = {}) {
  const { enabled = true, limit = 25 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useAnalyticsFilters()

  return useQuery({
    queryKey: queryKeys.analytics.topUrls(
      { range, customRange, limit, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchTopUrls({
        startDate,
        endDate,
        limit,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/**
 * Fetch the top user agents by hit count.
 * Uses TimeRangeContext for time filtering.
 */
export function useTopUserAgents(options: UseTopListOptions = {}) {
  const { enabled = true, limit = 25 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useAnalyticsFilters()

  return useQuery({
    queryKey: queryKeys.analytics.topUserAgents(
      { range, customRange, limit, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchTopUserAgents({
        startDate,
        endDate,
        limit,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

export function useTrafficFlow() {
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useAnalyticsFilters()
  return useQuery({
    queryKey: queryKeys.analytics.trafficFlow(
      { range, customRange, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () =>
      fetchTrafficFlow({
        ...parseTimeRange(range, Date.now(), customRange),
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      }),
    staleTime: 60_000,
    refetchInterval,
  })
}

/**
 * Fetch the top ASNs plus hosting-vs-other category totals.
 * Uses TimeRangeContext for time filtering.
 */
export function useTopAsns(options: UseTopListOptions = {}) {
  const { enabled = true, limit = 25 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useAnalyticsFilters()

  return useQuery({
    queryKey: queryKeys.analytics.topAsns(
      { range, customRange, limit, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchTopAsns({
        startDate,
        endDate,
        limit,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/**
 * Fetch the top client IPs by hit count.
 * Uses TimeRangeContext for time filtering.
 */
export function useTopIpStats(options: UseTopListOptions = {}) {
  const { enabled = true, limit = 25 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useAnalyticsFilters()

  return useQuery({
    queryKey: queryKeys.analytics.topIps(
      { range, customRange, limit, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchTopIpStats({
        startDate,
        endDate,
        limit,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/**
 * Fetch the top countries by hit count.
 * Uses TimeRangeContext for time filtering.
 */
export function useTopCountryStats(options: UseTopListOptions = {}) {
  const { enabled = true, limit = 25 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useAnalyticsFilters()

  return useQuery({
    queryKey: queryKeys.analytics.topCountryStats(
      { range, customRange, limit, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchTopCountryStats({
        startDate,
        endDate,
        limit,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/**
 * Fetch the top cities by hit count.
 * Uses TimeRangeContext for time filtering.
 */
export function useTopCityStats(options: UseTopListOptions = {}) {
  const { enabled = true, limit = 25 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useAnalyticsFilters()

  return useQuery({
    queryKey: queryKeys.analytics.topCityStats(
      { range, customRange, limit, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchTopCityStats({
        startDate,
        endDate,
        limit,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

// ============================================================================
// Access logs
// ============================================================================

// An error hides the selection controls. Let the next poll restore the table.
function listPolling(paused: boolean | undefined, interval: number | false) {
  if (!paused) return { refetchInterval: interval }
  type ListQuery = { state: { status: string } }
  const failed = (query: ListQuery) => query.state.status === "error"
  return {
    refetchInterval: (query: ListQuery) => (failed(query) ? interval : false),
    refetchOnWindowFocus: (query: ListQuery) => failed(query) && shouldRefetchOnFocus(),
    refetchOnReconnect: failed,
  }
}

export interface UseAccessLogsOptions {
  paused?: boolean
  currentPage?: number
  pageSize?: number
  enabled?: boolean
  searchString?: string
  ipAddressIn?: string[]
  ipAddressNotIn?: string[]
  methodIn?: string[]
  methodNotIn?: string[]
  hostIn?: string[]
  hostNotIn?: string[]
  serverIn?: string[]
  serverNotIn?: string[]
  logFormatIn?: string[]
  logFormatNotIn?: string[]
  asnIn?: number[]
  asnNotIn?: number[]
  cityIn?: string[]
  cityNotIn?: string[]
  countryCodeIn?: string[]
  countryCodeNotIn?: string[]
  listed?: boolean
  statusIn?: number[]
  statusNotIn?: number[]
  sortField?: AccessLogSortField
  sortOrder?: SortOrder
  /** The page's muted IPs scope; omit it for a query that never hides muted IPs. */
  muted?: MutedScope
}

/**
 * Fetch a page of historical access logs within the global time range.
 * Server-side pagination; keeps the previous page visible while the next loads.
 */
export function useAccessLogs(options: UseAccessLogsOptions = {}) {
  const {
    currentPage = 1,
    pageSize = 50,
    enabled = true,
    searchString,
    ipAddressIn,
    ipAddressNotIn,
    methodIn,
    methodNotIn,
    hostIn,
    hostNotIn,
    serverIn,
    serverNotIn,
    logFormatIn,
    logFormatNotIn,
    asnIn,
    asnNotIn,
    cityIn,
    cityNotIn,
    countryCodeIn,
    countryCodeNotIn,
    listed,
    statusIn,
    statusNotIn,
    sortField,
    sortOrder,
    muted = DEFAULT_MUTED_SCOPE,
  } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()

  return useQuery<AccessLogsPage>({
    queryKey: queryKeys.accessLogs.list(
      {
        range,
        customRange,
        currentPage,
        pageSize,
        searchString,
        ipAddressIn,
        ipAddressNotIn,
        methodIn,
        methodNotIn,
        hostIn,
        hostNotIn,
        serverIn,
        serverNotIn,
        logFormatIn,
        logFormatNotIn,
        asnIn,
        asnNotIn,
        cityIn,
        cityNotIn,
        countryCodeIn,
        countryCodeNotIn,
        listed,
        statusIn,
        statusNotIn,
        sortField,
        sortOrder,
        ...mutedKeyFields(muted),
      },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchAccessLogs({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        currentPage,
        pageSize,
        searchString,
        ipAddressIn,
        ipAddressNotIn,
        methodIn,
        methodNotIn,
        hostIn,
        hostNotIn,
        serverIn,
        serverNotIn,
        logFormatIn,
        logFormatNotIn,
        asnIn,
        asnNotIn,
        cityIn,
        cityNotIn,
        countryCodeIn,
        countryCodeNotIn,
        listed,
        statusIn,
        statusNotIn,
        sortField,
        sortOrder,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    // Built inline per render so TanStack v5 doesn't reuse an earlier placeholder callback.
    placeholderData: keepIfSameMuted(mutedKeyFields(muted)),
    staleTime: 15 * 1000,
    ...listPolling(options.paused, refetchInterval),
  })
}

/**
 * Lines per hour or day for the timeline above the Access Logs rows. It takes
 * the window and filters a page of rows was fetched with, and that fetch's
 * time as `version`, so it refetches whenever the rows do and its buckets add
 * up to their total. Without them it waits.
 */
export function useAccessLogTimeline(
  sent: AccessLogFilterParams | undefined,
  version: number,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const { granularity } = useTimeRange()
  return useQuery({
    queryKey: queryKeys.accessLogs.timeline({ sent, version, granularity }),
    queryFn: () => fetchAccessLogTimeline(sent!, granularity === "auto" ? undefined : granularity),
    enabled: enabled && sent !== undefined,
    // The old bars stay up until the new ones arrive; the strip dims them meanwhile.
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  })
}

/**
 * Distinct country/city filter options. Fetched lazily (enable on first
 * dropdown open); staleTime keeps reopen-refetches to at most one per minute.
 */
export function useAccessLogFacets({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery<AccessLogFacets>({
    queryKey: queryKeys.accessLogs.facets(),
    queryFn: fetchAccessLogFacets,
    enabled,
    staleTime: 60 * 1000,
  })
}

// ============================================================================
// Access log debug
// ============================================================================

export interface UseAccessLogDebugOptions {
  paused?: boolean
  currentPage?: number
  pageSize?: number
  enabled?: boolean
  searchString?: string
  ipAddressIn?: string[]
  countryCodeIn?: string[]
  cityIn?: string[]
  /** true = malformed only, false = well-formed only, undefined = all. */
  malformed?: boolean
  sortField?: AccessLogDebugSortField
  sortOrder?: SortOrder
  countryCodeNotIn?: string[]
  cityNotIn?: string[]
}

/**
 * Fetch a page of debug lines within the global time range.
 * Server-side pagination; keeps the previous page visible while the next loads.
 */
export function useAccessLogDebug(options: UseAccessLogDebugOptions = {}) {
  const {
    currentPage = 1,
    pageSize = 50,
    enabled = true,
    searchString,
    ipAddressIn,
    countryCodeIn,
    cityIn,
    malformed,
    sortField,
    sortOrder,
    countryCodeNotIn,
    cityNotIn,
  } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()

  return useQuery<AccessLogDebugPage>({
    queryKey: queryKeys.accessLogDebug.list(
      {
        range,
        customRange,
        currentPage,
        pageSize,
        searchString,
        ipAddressIn,
        countryCodeIn,
        cityIn,
        malformed,
        sortField,
        sortOrder,
        countryCodeNotIn,
        cityNotIn,
      },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchAccessLogDebug({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        currentPage,
        pageSize,
        searchString,
        ipAddressIn,
        countryCodeIn,
        cityIn,
        malformed,
        sortField,
        sortOrder,
        countryCodeNotIn,
        cityNotIn,
      })
    },
    enabled,
    placeholderData: (prev) => prev,
    staleTime: 15 * 1000,
    ...listPolling(options.paused, refetchInterval),
  })
}

/** Aggregate debug-line stats for the stat cards, within the global time range. */
export function useAccessLogDebugStats() {
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()

  return useQuery<AccessLogDebugStats>({
    queryKey: queryKeys.accessLogDebug.stats({ range, customRange }, lastRefresh),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchAccessLogDebugStats({ fromTimestamp: startDate, toTimestamp: endDate })
    },
    staleTime: 15 * 1000,
    refetchInterval,
  })
}

// ============================================================================
// Geo logs page (generated-SDK fetchers; every hook threads the full filter
// set from GeoLogFiltersContext so map/stats/chart/top-10s/table move together)
// ============================================================================

export interface UseGeoLogsOptions {
  paused?: boolean
  currentPage?: number
  pageSize?: number
  sortField?: GeoLogSortField
  sortOrder?: GeoLogSortOrder
  enabled?: boolean
}

/**
 * Grouped (location, IP) rows with counts for the geo-logs table.
 * Server-side pagination; keeps the previous page visible while the next loads.
 */
export function useGeoLogs(options: UseGeoLogsOptions = {}) {
  const {
    currentPage = 1,
    pageSize = 50,
    sortField = "eventCount",
    sortOrder = "desc",
    enabled = true,
  } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useGeoLogFilters()

  return useQuery({
    queryKey: queryKeys.geoLogs.list(
      {
        range,
        customRange,
        currentPage,
        pageSize,
        sortField,
        sortOrder,
        filters,
        ...mutedKeyFields(muted),
      },
      lastRefresh,
    ),
    queryFn: async () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      const page = await fetchGeoLogs({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        currentPage,
        pageSize,
        sortField,
        sortOrder,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
      // A record link keeps the window its row was counted in.
      return { ...page, window: { from: startDate, to: endDate } }
    },
    enabled,
    // Built inline per render so TanStack v5 doesn't reuse an earlier placeholder callback.
    placeholderData: keepIfSameMuted(mutedKeyFields(muted)),
    staleTime: 15 * 1000,
    ...listPolling(options.paused, refetchInterval),
  })
}

/** Aggregate totals/uniques for the geo-logs stat cards. */
export function useGeoLogSummary(options: { comparePrevious?: boolean; enabled?: boolean } = {}) {
  const { comparePrevious = true, enabled = true } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useGeoLogFilters()

  return useQuery({
    queryKey: queryKeys.geoLogs.summary(
      { range, customRange, comparePrevious, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchGeoLogSummary({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        comparePrevious,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 15 * 1000,
    refetchInterval,
  })
}

/** Bucketed geo-event totals + unique IPs for the geo-logs chart. */
export function useGeoLogTimeSeries(options: UseAnalyticsQueryOptions = {}) {
  const { enabled = true } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useGeoLogFilters()
  const resolved = useCardChartGranularity()

  return useQuery({
    queryKey: queryKeys.geoLogs.timeSeries(
      { range, customRange, granularity: resolved, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchGeoLogTimeSeries({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        granularity: resolved,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/** Top IPs by geo-event count (across all locations). */
export function useGeoLogTopIps(options: UseTopListOptions = {}) {
  const { enabled = true, limit = 10 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useGeoLogFilters()

  return useQuery({
    queryKey: queryKeys.geoLogs.topIps(
      { range, customRange, limit, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchGeoLogTopIps({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        limit,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/** Top countries by geo-event count with exact unique-IP counts. */
export function useGeoLogTopCountries(options: UseTopListOptions = {}) {
  const { enabled = true, limit = 10 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useGeoLogFilters()

  return useQuery({
    queryKey: queryKeys.geoLogs.topCountries(
      { range, customRange, limit, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchGeoLogTopCountries({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        limit,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/** Top cities by geo-event count (NULL cities excluded). */
export function useGeoLogTopCities(options: UseTopListOptions = {}) {
  const { enabled = true, limit = 10 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useGeoLogFilters()

  return useQuery({
    queryKey: queryKeys.geoLogs.topCities(
      { range, customRange, limit, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchGeoLogTopCities({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        limit,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/** Top ASNs by geo-event count with exact unique-IP counts (rows without ASN data excluded). */
export function useGeoLogTopAsns(options: UseTopListOptions = {}) {
  const { enabled = true, limit = 10 } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useGeoLogFilters()

  return useQuery({
    queryKey: queryKeys.geoLogs.topAsns(
      { range, customRange, limit, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchGeoLogTopAsns({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        limit,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/**
 * GeoJSON for the embedded geo-logs map: same endpoint as the map page but
 * threaded through the full geo-logs filter set (incl. IP exclude/server).
 */
export function useGeoLogsGeoJSON({ enabled = true }: { enabled?: boolean } = {}) {
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  const { filters, muted } = useGeoLogFilters()

  return useQuery({
    queryKey: queryKeys.geoLogs.geojson(
      { range, customRange, filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchGeoJSON({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        ...filters,
        excludeMutedIps: muted.flag || undefined,
      })
    },
    // Without data the map unmounts for the length of the request.
    placeholderData: keepIfSameMuted(mutedKeyFields(muted)),
    enabled,
    staleTime: 60 * 1000,
    refetchInterval,
  })
}

/**
 * Distinct country/city/server/ASN filter options. Fetched lazily (enable on
 * first dropdown open); staleTime keeps reopen-refetches to one per minute.
 */
export function useGeoEventFacets({ enabled = true }: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: queryKeys.geoLogs.facets(),
    queryFn: fetchGeoEventFacets,
    enabled,
    staleTime: 60 * 1000,
  })
}

/** Every server's map location; they change rarely. */
export function useServerLocations(enabled = true) {
  return useQuery({
    queryKey: queryKeys.geo.serverLocations,
    queryFn: fetchServerLocations,
    enabled,
    staleTime: 5 * 60 * 1000,
  })
}

/** Removes a retired server's auto-detected location; the map's resolver
 *  rebuilds from the refetched list. */
export function useDeleteServerLocation() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (server: string) => deleteServerLocation(server),
    // Settled, not success, as in useDeleteInstance: a 404 means it is already
    // gone, and the refetch takes the row away.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.geo.serverLocations })
    },
  })
}

export function useInstances() {
  return useQuery({
    queryKey: queryKeys.system.instances,
    queryFn: fetchInstances,
    refetchInterval: 30_000,
    retry: 1,
  })
}

export function useDeleteInstance() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (instanceName: string) => deleteInstance(instanceName),
    // Settled, not success: a 404 means another tab already removed it. Not
    // returned, so mutate() callbacks run before the refetch unmounts the row
    // that called them; TanStack skips callbacks of unmounted observers.
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.system.instances })
    },
  })
}

// ============================================================================
// Logs
// ============================================================================

/**
 * Initial page of recent structured log records for the Logs page.
 * The live stream (logStream) takes over after this loads, so it never refetches.
 */
export function useLogTail(lines = 500, source: "app" | "login" = "app") {
  return useQuery({
    queryKey: queryKeys.logs.tail(lines, source),
    queryFn: async () => {
      const { data } = await apiV1LogsTailTail({
        query: { lines, source },
        throwOnError: true,
      })
      return data.records
    },
    staleTime: Number.POSITIVE_INFINITY, // stream takes over after initial load
  })
}

/** Recent app-log records for the Status page error panel. Raw records;
 *  error filtering lives in status-logic so it stays unit-testable. */
export function useRecentErrors() {
  return useQuery({
    queryKey: ["logs", "recent-errors"],
    queryFn: async () => {
      const { data } = await apiV1LogsTailTail({
        query: { lines: 300, source: "app" },
        throwOnError: true,
      })
      return data.records as LogRecord[]
    },
    refetchInterval: 15_000,
  })
}

/** Available log files (app/login/access) for the Logs page file picker. */
export function useLogFiles() {
  return useQuery({
    queryKey: queryKeys.logs.files,
    queryFn: async () => {
      const { data } = await apiV1LogsFilesListFiles({
        throwOnError: true,
      })
      return data.files
    },
    refetchInterval: 30_000,
  })
}

// ---- IP inspector ---------------------------------------------------------

export function useIpProfile(ip: string | undefined) {
  const { range, customRange, lastRefresh, logWindow } = useTimeRange()
  const profile = useQuery({
    queryKey: queryKeys.analytics.ipProfile({ range, customRange, ip }, lastRefresh),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchIpProfile({ startDate, endDate, ip: ip! })
    },
    enabled: Boolean(ip),
    staleTime: 60 * 1000,
  })

  // The profile includes proxy errors at the end but excludes requests there.
  // Reuse the inspector's latest requests to check for a row at that exact microsecond.
  const latest = useIpLatestRequests(logWindow ? ip : undefined).data?.items[0]
  const endDate =
    logWindow &&
    latest?.timestamp &&
    exclusiveLogEnd(latest.timestamp) === exclusiveLogEnd(logWindow.to)
      ? exclusiveLogEnd(logWindow.to)
      : undefined
  const requests = useQuery({
    queryKey: queryKeys.analytics.ipProfile(
      { ip, startDate: logWindow?.from, endDate },
      lastRefresh,
    ),
    queryFn: () => fetchIpProfile({ ip: ip!, startDate: logWindow!.from, endDate: endDate! }),
    enabled: !!ip && !!endDate,
    staleTime: 60 * 1000,
  })
  if (!endDate || !profile.data || profile.isError) return profile
  if (!requests.data) return requests
  const { proxyErrors, totalErrorLines } = profile.data
  return { ...requests, data: { ...requests.data, proxyErrors, totalErrorLines } }
}

/** A partial page can rank locations but cannot prove a unique match. */
export function useIpLocations(ip: string | undefined) {
  const { range, customRange, lastRefresh } = useTimeRange()
  const params = { range, customRange, ip }
  return useQuery({
    select: groupIpLocations,
    queryKey: queryKeys.ipInspector.locations(params, lastRefresh),
    placeholderData: (previous, query) =>
      JSON.stringify(query?.queryKey[2]) === JSON.stringify(params) ? previous : undefined,
    retry: false,
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchGeoLogs({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        ips: [ip!],
        pageSize: 50,
        sortField: "eventCount",
        sortOrder: "desc",
      })
    },
    enabled: Boolean(ip),
    staleTime: 60 * 1000,
  })
}

export function useIpDecisions(ip: string | undefined) {
  const { data: status } = useCrowdsecStatus()
  const { lastRefresh } = useTimeRange()
  return useQuery({
    queryKey: queryKeys.crowdsec.lookup(ip ?? "", lastRefresh),
    queryFn: () => fetchCrowdsecDecisionLookup(ip!),
    retry: false,
    enabled: Boolean(ip) && status?.enabled === true,
    staleTime: 30 * 1000,
  })
}

/** Newest alert for the IP that still holds a live decision; its createdAt
 *  is the ban start. Alerts without a decision, such as a rejected browser
 *  challenge, would otherwise pose as the ban. Alerts need machine
 *  credentials, hence the writeEnabled gate. */
export function useIpLatestAlert(ip: string | undefined) {
  const { data: status } = useCrowdsecStatus()
  const { lastRefresh } = useTimeRange()
  return useQuery({
    queryKey: queryKeys.crowdsec.latestAlert(ip ?? "", lastRefresh),
    queryFn: () => fetchCrowdsecAlerts({ ip: ip!, limit: 1, hasActiveDecision: true }),
    enabled: Boolean(ip) && status?.writeEnabled === true,
    staleTime: 30 * 1000,
    select: (page) => page.alerts[0] ?? null,
  })
}

export function useIpLatestRequests(ip: string | undefined) {
  const { range, customRange, lastRefresh } = useTimeRange()
  return useQuery({
    queryKey: queryKeys.ipInspector.latestRequests({ range, customRange, ip }, lastRefresh),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchAccessLogs({
        fromTimestamp: startDate,
        toTimestamp: endDate,
        ipAddressIn: [ip!],
        pageSize: 10,
        sortField: "timestamp",
        sortOrder: "desc",
      })
    },
    enabled: Boolean(ip),
    staleTime: 30 * 1000,
  })
}

// ---- Abuse reports --------------------------------------------------------

function abuseReportQueryOptions(
  target: AbuseReportTarget,
  selection: { range: TimeRangeValue; customRange: CustomTimeRange | null },
  options: { maxIps: number; linesPerIp: number; enabled: boolean },
  refreshKey?: number,
) {
  const { range, customRange } = selection
  const { maxIps, linesPerIp, enabled } = options
  return {
    queryKey: queryKeys.reports.abuse(
      { range, customRange, target, maxIps, linesPerIp },
      refreshKey,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchAbuseReport({ startDate, endDate, target, maxIps, linesPerIp })
    },
    enabled,
    staleTime: 60 * 1000,
  }
}

export function useAbuseReport(
  target: AbuseReportTarget,
  options: { maxIps: number; linesPerIp: number; enabled: boolean },
) {
  const { range, customRange, lastRefresh } = useTimeRange()
  return useQuery({
    ...abuseReportQueryOptions(target, { range, customRange }, options, lastRefresh),
    placeholderData: (previous) => previous,
  })
}

/** RDAP lookup; runs only when asked, since it leaves the server. */
export function useAbuseContact(target: AbuseReportTarget, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.reports.abuseContact(target),
    queryFn: () => fetchAbuseContact(target),
    enabled,
    staleTime: 60 * 60 * 1000,
    retry: false,
  })
}

// ---- AbuseIPDB -------------------------------------------------------------

export function useAbuseIpdbStatus() {
  return useQuery({
    queryKey: queryKeys.abuseipdb.status,
    queryFn: fetchAbuseIpdbStatus,
    staleTime: 60_000,
  })
}

// Every IP menu is an observer, so the Set is cached per response like selectBannedRanges.
const blacklistSets = new WeakMap<AbuseIpdbBlacklistResponse, Set<string>>()

function selectBlacklist(blacklist: AbuseIpdbBlacklistResponse): Set<string> {
  let blacklistSet = blacklistSets.get(blacklist)
  if (blacklistSet === undefined) {
    blacklistSet = new Set(blacklist.ips)
    blacklistSets.set(blacklist, blacklistSet)
  }
  return blacklistSet
}

export function abuseIpdbBlacklistQueryOptions(enabled: boolean) {
  return {
    queryKey: queryKeys.abuseipdb.blacklist,
    queryFn: fetchAbuseIpdbBlacklist,
    enabled,
    // An empty answer means no download yet or an expired list, so it goes stale fast.
    staleTime: (query: Query<AbuseIpdbBlacklistResponse>) =>
      query.state.data?.refreshedAt ? 60 * 60_000 : 60_000,
    // A map popup can be the only observer. With the default five minutes, reopening one downloads the list again.
    gcTime: 60 * 60_000,
    select: selectBlacklist,
  }
}

function useAbuseIpdbBlacklist() {
  const { data: status } = useAbuseIpdbStatus()
  return useQuery(abuseIpdbBlacklistQueryOptions(status?.blacklistEnabled === true))
}

export function useAbuseIpdbBlacklistSet(): ReadonlySet<string> | null {
  const { data: status } = useAbuseIpdbStatus()
  const { data: blacklist } = useAbuseIpdbBlacklist()
  // A disabled query keeps its cached data, so turning the feature off has to be checked here too.
  if (status?.blacklistEnabled !== true) return null
  return blacklist ?? null
}

export function useAbuseIpdbBlacklistGeneratedAt(): string | null {
  const { data: status } = useAbuseIpdbStatus()
  const enabled = status?.blacklistEnabled === true
  const { data: generatedAt } = useQuery({
    ...abuseIpdbBlacklistQueryOptions(enabled),
    select: (blacklist: AbuseIpdbBlacklistResponse) => blacklist.generatedAt,
  })
  if (!enabled) return null
  return generatedAt ?? null
}

export function useAbuseIpdbBlacklisted(ip: string): boolean {
  return useAbuseIpdbBlacklistSet()?.has(canonicalIp(ip) ?? ip) ?? false
}

// Every IP menu is an observer, so the Map is cached per response like selectBannedRanges.
const reportedIpMaps = new WeakMap<ReportedIpDto[], Map<string, ReportedIpDto>>()

function selectReportedIps(reportedIps: ReportedIpDto[]): Map<string, ReportedIpDto> {
  let reportedIpMap = reportedIpMaps.get(reportedIps)
  if (reportedIpMap === undefined) {
    reportedIpMap = new Map(reportedIps.map((reportedIp) => [reportedIp.ipAddress, reportedIp]))
    reportedIpMaps.set(reportedIps, reportedIpMap)
  }
  return reportedIpMap
}

/** IP to its latest report, for every IP reported in the last 90 days. With
 *  `active` false it never asks, so closed menus cost no polling. */
export function useReportedIps(active = true) {
  const { data: status } = useAbuseIpdbStatus()
  return useQuery({
    queryKey: queryKeys.abuseipdb.reportedIps,
    queryFn: fetchReportedIps,
    enabled: active && status?.reportingEnabled === true,
    refetchInterval: 60_000,
    select: selectReportedIps,
  })
}

export function useAbuseIpdbReportHistory(
  params: Parameters<typeof fetchAbuseIpdbReportHistory>[0],
) {
  return useQuery({
    queryKey: queryKeys.abuseipdb.reportHistory(params),
    queryFn: () => fetchAbuseIpdbReportHistory(params),
    placeholderData: (previous) => previous,
    refetchInterval: 60_000,
  })
}

// ============================================================================
// Error logs
// ============================================================================

type ErrorLogFilterFields = Omit<
  ErrorLogFilterParams,
  "fromTimestamp" | "toTimestamp" | "excludeMutedIps"
>

/** The page's filter state as the API's filter params, without the window. */
export function errorLogFilterFields(filters: ErrorLogFilterState): ErrorLogFilterFields {
  return {
    searchString: filters.search || undefined,
    levelIn: filters.levels,
    levelNotIn: filters.levelsExclude,
    logFormatIn: filters.logFormats,
    logFormatNotIn: filters.logFormatsExclude,
    contextIn: filters.contexts,
    contextNotIn: filters.contextsExclude,
    methodIn: filters.methods,
    methodNotIn: filters.methodsExclude,
    httpVersionIn: filters.httpVersions,
    httpVersionNotIn: filters.httpVersionsExclude,
    hostIn: filters.hosts,
    hostNotIn: filters.hostsExclude,
    serverNameIn: filters.serverNames,
    serverNameNotIn: filters.serverNamesExclude,
    serverIn: filters.servers,
    serverNotIn: filters.serversExclude,
    clientIpIn: filters.ips,
    clientIpNotIn: filters.ipsExclude,
    countryCodeIn: filters.countryCodes,
    countryCodeNotIn: filters.countryCodesExclude,
    cityIn: filters.cities,
    cityNotIn: filters.citiesExclude,
    asnIn: filters.asns,
    asnNotIn: filters.asnsExclude,
    upstreamIn: filters.upstreams,
    upstreamNotIn: filters.upstreamsExclude,
    connectionIn: filters.connections,
    connectionNotIn: filters.connectionsExclude,
    problemKeyIn: filters.problems,
    problemKeyNotIn: filters.problemsExclude,
  }
}

export function useProblemAcknowledgement() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: setProblemAcknowledgement,
    retry: false,
    onSuccess: (state, { key }) => {
      // A failed refresh can leave the previous record in the open dock.
      client.setQueriesData<ErrorProblemDetail>(
        { queryKey: ["error-logs", "problem", key] },
        (detail) =>
          detail && detail.ackRevision < state.ackRevision ? { ...detail, ...state } : detail,
      )
    },
    onSettled: async (_, __, { key }) => {
      await Promise.all([
        client.invalidateQueries({ queryKey: queryKeys.errorLogs.status }),
        client.invalidateQueries({ queryKey: ["error-logs", "problems"] }),
        client.invalidateQueries({ queryKey: ["error-logs", "problem", key] }),
      ])
    },
  })
}

/** One page of problems with lines in the global range, under the page's filters. */
export function useErrorProblems(options: {
  paused?: boolean
  attentionOnly?: boolean
  filters: ErrorLogFilterFields
  currentPage: number
  pageSize: number
  orderBy: "lastSeen" | "lines"
  muted: MutedScope
  enabled?: boolean
}) {
  const { filters, currentPage, pageSize, orderBy, attentionOnly, muted, enabled = true } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  return useQuery<ErrorProblemsPage>({
    queryKey: queryKeys.errorLogs.problems(
      {
        range,
        customRange,
        currentPage,
        pageSize,
        orderBy,
        attentionOnly,
        ...filters,
        ...mutedKeyFields(muted),
      },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchErrorProblems({
        ...filters,
        fromTimestamp: startDate,
        toTimestamp: endDate,
        excludeMutedIps: muted.flag || undefined,
        currentPage,
        pageSize,
        orderBy,
        attentionOnly,
      })
    },
    enabled,
    placeholderData: keepIfSameMuted(mutedKeyFields(muted)),
    staleTime: 15 * 1000,
    ...listPolling(options.paused, refetchInterval),
  })
}

/** Matching problems in scope for the Problem filter picker, busiest first. */
export function useErrorProblemOptions(options: {
  filters: ErrorLogFilterFields
  q: string
  limit?: number
  muted: MutedScope
  enabled?: boolean
}) {
  const { filters, q, limit = PROBLEM_OPTIONS_LIMIT, muted, enabled = true } = options
  const { range, customRange, lastRefresh } = useTimeRange()
  const scope = { range, customRange, limit, ...filters, ...mutedKeyFields(muted) }
  return useQuery<ErrorProblemOptionsPage>({
    queryKey: queryKeys.errorLogs.problemOptions(scope, q, lastRefresh),
    queryFn: ({ signal }) => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchErrorProblemOptions(
        {
          ...filters,
          fromTimestamp: startDate,
          toTimestamp: endDate,
          excludeMutedIps: muted.flag || undefined,
          q,
          limit,
        },
        signal,
      )
    },
    enabled,
    // Keep previous results across q changes and manual Refresh within the same scope,
    // not across range, filter or mute changes.
    placeholderData: (previous, previousQuery) =>
      JSON.stringify(previousQuery?.queryKey[2]) === JSON.stringify(scope) ? previous : undefined,
    staleTime: 60 * 1000,
    ...holdWhenFailed(false),
  })
}

/** Signatures for selected problem keys, regardless of the active range or filters. */
export function useErrorProblemLabels(
  keys: readonly string[],
  excludeKeys: readonly string[] = [],
) {
  const normalized = normalizeProblemLabelKeys(keys, excludeKeys)
  return useQuery<ProblemLabel[]>({
    queryKey: queryKeys.errorLogs.problemLabels(normalized),
    queryFn: ({ signal }) => fetchErrorProblemLabels(normalized, signal),
    enabled: normalized.length > 0,
    staleTime: Infinity,
    refetchInterval: false,
    refetchOnWindowFocus: false,
    placeholderData: keepPreviousData,
  })
}

/**
 * A problem under the Error Logs page's range, filters and mute switch: the Problems dock, and the
 * line dock's count, which must equal what that dock shows when the line's problem link opens it.
 */
export function useDockedErrorProblem(key: string | null) {
  const { filters, muted } = useErrorLogFilters()
  return useErrorProblem(key, errorLogFilterFields(filters), muted)
}

function useErrorProblem(key: string | null, filters: ErrorLogFilterFields, muted: MutedScope) {
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  return useQuery({
    queryKey: queryKeys.errorLogs.problem(
      key ?? "",
      { range, customRange, ...filters, ...mutedKeyFields(muted) },
      lastRefresh,
    ),
    queryFn: async () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      const detail = await fetchErrorProblem(key!, {
        ...filters,
        fromTimestamp: startDate,
        toTimestamp: endDate,
        excludeMutedIps: muted.flag || undefined,
      })
      // A placeholder kept through a range change names the range its count is for.
      return { ...detail, countedRange: range }
    },
    enabled: key !== null,
    // A poll, a range change or the mute toggle keeps the problem on screen while it refetches;
    // a step to another problem does not. A filter change closes the dock through the reset rule.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === key ? previous : undefined,
    staleTime: 15 * 1000,
    refetchInterval,
    retry: (failureCount, error) => !isClientError(error) && failureCount < 1,
  })
}

/** One page of error lines in the global range, under the page's filters. */
export function useErrorLogLines(options: {
  paused?: boolean
  filters: ErrorLogFilterFields
  currentPage: number
  pageSize: number
  sort: LineSort
  order: SortOrder
  muted: MutedScope
}) {
  const { filters, currentPage, pageSize, sort, order, muted } = options
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  return useQuery<ErrorLogLinesPage>({
    queryKey: queryKeys.errorLogs.lines(
      {
        range,
        customRange,
        currentPage,
        pageSize,
        sort,
        order,
        ...filters,
        ...mutedKeyFields(muted),
      },
      lastRefresh,
    ),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchErrorLogLines({
        ...filters,
        fromTimestamp: startDate,
        toTimestamp: endDate,
        excludeMutedIps: muted.flag || undefined,
        currentPage,
        pageSize,
        orderBy: LINE_SORT_COLUMNS[sort],
        sortOrder: order,
      })
    },
    placeholderData: keepIfSameMuted(mutedKeyFields(muted)),
    staleTime: 15 * 1000,
    ...listPolling(options.paused, refetchInterval),
  })
}

/** The docked error line, with its problem and its matched access request. */
export function useErrorLogRecord(key: { id: number; at: string } | null) {
  const { refetchInterval, lastRefresh } = useTimeRange()
  return useQuery({
    queryKey: queryKeys.errorLogs.line(key?.id ?? 0, key?.at ?? "", { lastRefresh }),
    queryFn: () => fetchErrorLogRecord(key!),
    enabled: key !== null,
    // A manual Refresh keeps the line on screen while it refetches; a step to another line does not.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === key?.id && previousQuery?.queryKey[3] === key?.at
        ? previous
        : undefined,
    staleTime: 15 * 1000,
    refetchInterval,
    retry: (failureCount, error) => !isClientError(error) && failureCount < 1,
  })
}

/** The error line matched to a docked access row, with its problem's lines over the global
 *  range. Pass null to ask for nothing (see `shouldFetchErrorMatch`). */
export function useAccessErrorMatch(key: { id: number; at: string } | null, muted: MutedScope) {
  const { range, customRange, refetchInterval, lastRefresh } = useTimeRange()
  return useQuery({
    queryKey: queryKeys.records.accessErrorMatch(key?.id ?? 0, key?.at ?? "", {
      range,
      customRange,
      lastRefresh,
      ...mutedKeyFields(muted),
    }),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchAccessErrorMatch(key!, {
        fromTimestamp: startDate,
        toTimestamp: endDate,
        excludeMutedIps: muted.flag,
      })
    },
    enabled: key !== null,
    // A range change, the mute switch or a manual Refresh keeps the card while its count
    // refetches; a step to another row does not.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey[2] === key?.id && previousQuery?.queryKey[3] === key?.at
        ? previous
        : undefined,
    staleTime: 15 * 1000,
    refetchInterval,
    retry: (failureCount, error) => !isClientError(error) && failureCount < 1,
  })
}

/**
 * Lines per bucket and new-problem markers under the window and filters a page
 * of problems was fetched with, refetched whenever the problems are.
 */
export function useErrorLogTimeline(
  sent: ErrorLogFilterParams | undefined,
  version: number,
  { enabled = true }: { enabled?: boolean } = {},
) {
  const { granularity } = useTimeRange()
  return useQuery({
    queryKey: queryKeys.errorLogs.timeline({ sent, version, granularity }),
    queryFn: () => fetchErrorLogTimeline(sent!, granularity === "auto" ? undefined : granularity),
    enabled: enabled && sent !== undefined,
    placeholderData: keepPreviousData,
    staleTime: Infinity,
  })
}

/** Levels, hosts, servers and upstreams with lines in the global range, for the filter bar. */
export function useErrorLogFacets({ enabled = true }: { enabled?: boolean } = {}) {
  const { range, customRange, lastRefresh } = useTimeRange()
  const params = { range, customRange }
  return useQuery({
    queryKey: queryKeys.errorLogs.facets(params, lastRefresh),
    queryFn: () => {
      const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
      return fetchErrorLogFacets({ fromTimestamp: startDate, toTimestamp: endDate })
    },
    enabled,
    // A Refresh keeps an open picker's values while they refetch; a range change shows "Loading…".
    placeholderData: (previous, previousQuery) =>
      JSON.stringify(previousQuery?.queryKey[2]) === JSON.stringify(params) ? previous : undefined,
    staleTime: 60 * 1000,
    ...holdWhenFailed(false),
  })
}

export function useErrorLogStatusQuery() {
  return useQuery({
    queryKey: queryKeys.errorLogs.status,
    queryFn: fetchErrorLogStatus,
    staleTime: 60_000,
    refetchInterval: 60_000,
  })
}

/** Security appears in the navigation for CrowdSec or for AbuseIPDB reporting. */
export function useSecurityNavStatus() {
  const crowdsec = useCrowdsecStatus()
  const abuseIpdb = useAbuseIpdbStatus()
  return securityNavStatus(
    crowdsec.data?.enabled,
    crowdsec.isError,
    abuseIpdb.data?.reportingEnabled,
    abuseIpdb.isError,
  )
}

export function useAbuseIpdbReports(ip: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.abuseipdb.reports(ip),
    queryFn: () => fetchAbuseIpdbReports(ip),
    enabled,
    // The report dialog holds polling, which tells TanStack the window is unfocused and so
    // pauses retries. A retry would leave the query paused with neither data nor an error.
    retry: false,
  })
}

/** Leaves the server and spends AbuseIPDB quota: runs for a missing or expired score, never after a failure. */
export function useAbuseIpdbCheck(ip: string, enabled: boolean) {
  return useQuery({
    queryKey: queryKeys.abuseipdb.check(canonicalIp(ip) ?? ip),
    queryFn: () => fetchAbuseIpdbCheck(ip),
    enabled,
    staleTime: 15 * 60_000,
    gcTime: 15 * 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchOnMount: (query) => query.state.status !== "error",
    retryOnMount: false,
  })
}

/** The evidence for one IP over the dialog's own range, not the page's. */
export function useAbuseReportForRange(
  target: AbuseReportTarget,
  selection: { range: TimeRangeValue; customRange: CustomTimeRange | null },
  enabled: boolean,
) {
  return useQuery({
    ...abuseReportQueryOptions(target, selection, { maxIps: 1, linesPerIp: 0, enabled }),
    // The polling hold pauses retries here too, as in useAbuseIpdbReports.
    retry: false,
    placeholderData: (previous, previousQuery) => {
      const previousParams = previousQuery?.queryKey[2] as
        | { target?: AbuseReportTarget }
        | undefined
      return JSON.stringify(previousParams?.target) === JSON.stringify(target)
        ? previous
        : undefined
    },
  })
}

export function useSubmitAbuseIpdbReport() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: submitAbuseIpdbReport,
    retry: false,
    // An unconfirmed answer is an error but still stored a row. The whole
    // reports prefix goes stale because one IPv6 address has several spellings.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: queryKeys.abuseipdb.reportedIps }),
        queryClient.invalidateQueries({ queryKey: ["abuseipdb", "reports"] }),
        queryClient.invalidateQueries({ queryKey: queryKeys.abuseipdb.status }),
      ]),
  })
}
