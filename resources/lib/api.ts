/**
 * API client and types for GeoMetrikks backend.
 */

import axios from "axios"
import type {
  AccessLogTimeline,
  GeoLogEntry,
  ReportItemInput,
  TrafficOriginsResponse,
} from "@/generated/api/types.gen"
import {
  apiV1GeoEventsFacetsGetGeoLogFacets,
  apiV1GeoEventsLogsGetGeoLogs,
  apiV1GeoLocationsServerLocationsDeleteServerLocation,
  apiV1GeoLocationsServerLocationsServerLocations,
  apiV1InstancesInstanceNameDeleteInstance,
  apiV1InstancesListInstances,
  apiV1GeoEventsSummaryGetGeoLogSummary,
  apiV1GeoEventsTimeSeriesGetGeoLogTimeSeries,
  apiV1GeoEventsTopAsnsGetGeoLogTopAsns,
  apiV1GeoEventsTopCitiesGetGeoLogTopCities,
  apiV1GeoEventsTopCountriesGetGeoLogTopCountries,
  apiV1GeoEventsTopIpsGetGeoLogTopIps,
  apiV1AnalyticsGeoTimeSeriesGetGeoTimeSeries,
  apiV1AnalyticsMalformedTimeSeriesGetMalformedTimeSeries,
  apiV1AnalyticsFlaggedTrafficGetFlaggedTraffic,
  apiV1AnalyticsTimeSeriesGetTimeSeries,
  apiV1AnalyticsTopCitiesGetTopCities,
  apiV1AnalyticsTopCountriesGetTopCountries,
  apiV1AnalyticsTopIpsGetTopIps,
  apiV1AnalyticsTopUrlsGetTopUrls,
  apiV1AnalyticsTopAsnsGetTopAsns,
  apiV1AnalyticsTrafficFlowGetTrafficFlow,
  apiV1AnalyticsTopUserAgentsGetTopUserAgents,
  apiV1AnalyticsIpProfileGetIpProfile,
  apiV1ReportsAbuseGetAbuseReport,
  apiV1ReportsAbuseContactGetAbuseContact,
  apiV1AbuseipdbCheckCheckIp,
  apiV1AbuseipdbReportedIpsListReportedIps,
  apiV1AbuseipdbReportsCreateReports,
  apiV1AbuseipdbReportsHistoryListReportHistory,
  apiV1AbuseipdbReportsListReports,
  apiV1AbuseipdbBlacklistGetBlacklist,
  apiV1AbuseipdbStatusGetAbuseipdbStatus,
  apiV1ErrorLogsStatusGetErrorLogStatus,
  apiV1ErrorLogsOverviewGetErrorLogOverview,
  apiV1ErrorLogsProblemsKeyAcknowledgementSetProblemAcknowledgement,
  apiV1ErrorLogsProblemsListProblems,
  apiV1ErrorLogsProblemsOptionsListProblemOptions,
  apiV1ErrorLogsProblemsLabelsListProblemLabels,
  apiV1ErrorLogsProblemsKeyGetProblem,
  apiV1ErrorLogsFacetsGetErrorLogFacets,
  apiV1ErrorLogsTimelineGetErrorLogTimeline,
  apiV1ErrorLogsListErrorLogs,
  apiV1ErrorLogsLogIdGetErrorLog,
  apiV1AccessLogsLogIdErrorMatchGetAccessLogErrorMatch,
  apiV1AuthApiKeysListApiKeys,
  apiV1AuthApiKeysCreateApiKey,
  apiV1AuthApiKeysKeyIdRevokeApiKey,
  apiV1HostIconsListHostIcons,
  apiV1HostIconsUploadsListUploads,
  apiV1HostIconsUploadsUploadIdDeleteRemoveUpload,
  apiV1HostIconsSetHostIcon,
  apiV1MutedIpsListMutedIps,
  apiV1MutedIpsCreateMutedIp,
  apiV1MutedIpsEntryIdDeleteMutedIp,
} from "@/generated/api/sdk.gen"
import { BROWSER_TZ } from "@/lib/datetime"
import { autoChartGranularity } from "@/lib/sparklines"
import type { BanDecisionType } from "@/lib/crowdsec"
import type { LineSort } from "@/lib/error-logs-search"
import type {
  AsnFacet,
  FilterValueMatches,
  SetHostIconPayload,
  CreateMutedIpPayload,
  MutedIpView,
  GeoJsonFeatureCollection as GeoJSONFeatureCollection,
  SafeSettingsResponse,
  SystemSettingsResponse,
  SchedulerJobsResponse,
  SchedulerJobView,
  AboutResponse,
  AsnClassificationListResponse,
  ChangelogResponse,
  ReleaseCheckResponse,
  ClientIpResponse,
  CrowdSecStatusResponse,
  CrowdSecStatsResponse,
  AlertView,
  AlertPageView,
  AlertsPerDayView,
  AlertDetailView,
  ScenarioCount,
  DecisionView,
  DecisionGroupView,
  BannedIp,
  BannedRangeView,
  BannedMapCollection,
  BanNetworksRequest,
  BanNetworksResponse,
  DropNetworksResponse,
  SessionUser,
  AuthDisabled,
  AuthOptions,
  OidcStatus,
  LogoutResponse,
  ServerLocationsResponse,
  IngestionStatsResponse,
  AccessMatchRow,
  AccessStatusMatch,
  ErrorLogFacets,
  ErrorLogLine,
  ErrorLogRecord,
  ErrorLogStatus,
  ErrorMatchResponse,
  ErrorLogTimeline,
  ErrorSourceStatsView,
  ProblemClient,
  ProblemDetail,
  ProblemLabel,
  ProblemLabelList,
  ProblemList,
  ProblemOption,
  ProblemOptionList,
  ProblemSummary,
  ProblemTop,
  InstancesResponse,
  RawLineFields,
  DropListsResponse,
  ApiKeyList,
  ApiKeyView,
  CreateApiKeyPayload,
  CreatedApiKey,
} from "@/generated/api/types.gen"

export type {
  AccessMatchRow,
  AccessStatusMatch,
  ErrorLogFacets,
  ErrorLogLine,
  ErrorLogRecord,
  ErrorLogStatus,
  ErrorMatchResponse,
  ProblemClient,
  ProblemDetail,
  ProblemLabel,
  ProblemLabelList,
  ProblemList,
  ProblemOption,
  ProblemOptionList,
  ProblemSummary,
  ProblemTop,
  ErrorSourceStatsView,
  FilterValueMatches,
  CrowdSecStatusResponse,
  CrowdSecStatsResponse,
  AlertView,
  AlertPageView,
  AlertsPerDayView,
  AlertDetailView,
  ScenarioCount,
  DecisionView,
  BannedIp,
  BannedRangeView,
  BannedMapCollection,
  AuthOptions,
  OidcStatus,
  LogoutResponse,
  ApiKeyList,
  ApiKeyView,
  CreateApiKeyPayload,
  CreatedApiKey,
}

// Create axios instance with base configuration
export const api = axios.create({
  baseURL: "/api/v1",
  headers: {
    "Content-Type": "application/json",
  },
  // Litestar expects repeated keys (?countryCode=NO&countryCode=SE), not
  // axios' default bracket form (countryCode[]=NO).
  paramsSerializer: { indexes: null },
})

// Redirect to the login page on any 401 from the API (session expired or
// not yet logged in). Skip when already on /login to avoid a redirect loop.
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (
      error?.response?.status === 401 &&
      window.location.pathname !== "/login" &&
      !error?.config?.url?.includes("/auth/login")
    ) {
      window.location.href = "/login"
    }
    return Promise.reject(error)
  },
)

// ============================================================================
// Types & Functions - Auth API
// ============================================================================

/** Discriminated union: username exists only on the session branch. With
 *  APP_AUTH_DISABLED=true the endpoints stay registered and report "disabled"
 *  rather than 404ing. Comes from the generated schema, not hand-rolled, so
 *  a backend change to the tagged union cannot silently leave this stale. */
export type MeResponse = SessionUser | AuthDisabled

export async function login(username: string, password: string): Promise<MeResponse> {
  const { data } = await api.post<MeResponse>("/auth/login", { username, password })
  return data
}

export async function logout(): Promise<LogoutResponse> {
  const { data } = await api.post<LogoutResponse>("/auth/logout")
  return data
}

/** Which login methods exist. Unauthenticated: the login page needs it. */
export async function fetchAuthOptions(): Promise<AuthOptions> {
  const { data } = await api.get<AuthOptions>("/auth/options")
  return data
}

export async function fetchOidcStatus(): Promise<OidcStatus> {
  const { data } = await api.get<OidcStatus>("/auth/oidc/status")
  return data
}

export async function fetchMe(): Promise<MeResponse> {
  const { data } = await api.get<MeResponse>("/auth/me")
  return data
}

export async function fetchApiKeys(): Promise<ApiKeyList> {
  const { data } = await apiV1AuthApiKeysListApiKeys({ throwOnError: true })
  return data
}

/** The response is the only place the full key ever appears. */
export async function createApiKey(payload: CreateApiKeyPayload): Promise<CreatedApiKey> {
  const { data } = await apiV1AuthApiKeysCreateApiKey({ body: payload, throwOnError: true })
  return data
}

export async function revokeApiKey(keyId: string): Promise<void> {
  await apiV1AuthApiKeysKeyIdRevokeApiKey({ path: { key_id: keyId }, throwOnError: true })
}

export async function fetchHostIcons(signal?: AbortSignal) {
  const { data } = await apiV1HostIconsListHostIcons({ signal, throwOnError: true })
  return data
}

export async function fetchIconUploads(signal?: AbortSignal) {
  const { data } = await apiV1HostIconsUploadsListUploads({ signal, throwOnError: true })
  return data
}

export async function deleteIconUpload({
  uploadId,
  expectedRevisions,
}: {
  uploadId: string
  expectedRevisions: string[]
}) {
  const { data } = await apiV1HostIconsUploadsUploadIdDeleteRemoveUpload({
    path: { upload_id: uploadId },
    body: { expectedRevisions },
    signal: AbortSignal.timeout(15_000),
    throwOnError: true,
  })
  return data
}

export async function setHostIcon(payload: SetHostIconPayload) {
  const { data } = await apiV1HostIconsSetHostIcon({ body: payload, throwOnError: true })
  return data
}

export async function fetchMutedIps(signal?: AbortSignal): Promise<MutedIpView[]> {
  const { data } = await apiV1MutedIpsListMutedIps({ signal, throwOnError: true })
  return data
}

export async function addMutedIp(payload: CreateMutedIpPayload): Promise<MutedIpView> {
  const { data } = await apiV1MutedIpsCreateMutedIp({ body: payload, throwOnError: true })
  return data
}

export async function removeMutedIp(entryId: string): Promise<void> {
  await apiV1MutedIpsEntryIdDeleteMutedIp({ path: { entry_id: entryId }, throwOnError: true })
}

// ============================================================================
// Types - Health API
// ============================================================================

export interface HealthIngestionStatus {
  running: boolean
  parsedLines: number
  pendingRecords: number
  /** Labels of the unavailable sources. Kept for older clients. */
  missingFiles: string[]
  /** Sources ingestion is waiting for. Optional: absent on older backends,
   *  where missingFiles is the only signal. */
  unavailableSources?: { kind: string; label: string; reason: string | null }[]
  /** Wall-clock of the most recent ingested record; null before the first. */
  lastRecordAt: string | null
  /** "disabled" is a deliberate LOGPARSER_ENABLED=false setting, not a
   *  fault. Optional: absent on older backends. */
  status?: "running" | "starting" | "degraded" | "disabled"
  failedBatches?: number
  failedRecords?: number
  /** Sources whose log format was rejected at startup. Optional: absent on
   *  older backends. */
  formatRejectedSources?: {
    kind: string
    label: string
    reason: string
    format: string
    detectedFormat: string | null
  }[]
}

export interface Advisory {
  /** Stable slug, e.g. "server-name-pollution". */
  id: string
  severity: "warning" | "critical"
  summary: string
  detail?: string | null
  remedy?: string | null
  docsUrl?: string | null
}

export interface HealthResponse {
  status: "healthy" | "degraded"
  /** App start time; null in test harnesses without lifecycle startup. */
  startedAt: string | null
  ingestion: HealthIngestionStatus
  /** servicesActive is false while the backend runs DB-degraded: the database
   *  may answer while the scheduler, ingestion and live feeds are paused. */
  database: { reachable: boolean; servicesActive?: boolean }
  /** Build dates come from the mmdb metadata, one per GeoLite2 edition. */
  geoip: {
    available: boolean
    dbBuildDate: string | null
    asnAvailable: boolean
    asnDbBuildDate: string | null
  }
  crowdsec: { enabled: boolean; lapiReachable: boolean | null }
  timestamp: string
  /** Operator-actionable warnings; empty when nothing needs attention. */
  advisories?: Advisory[]
}

export type RuntimeSettings = SafeSettingsResponse

// ============================================================================
// Types - Analytics API
// ============================================================================

export interface PeriodSummary {
  totalRequests: number
  timedRequests: number
  totalGeoEvents: number
  uniqueIps: number
  uniqueCountries: number
  totalBytesSent: number
  avgBytesPerRequest: number
  status2xx: number
  status3xx: number
  status4xx: number
  status5xx: number
  avgRequestTime: number | null
  maxRequestTime: number | null
  malformedRequests: number
  errorRate: number
}

export interface PercentChange {
  logRecords: number | null
  geoRecords: number | null
  uniqueIps: number | null
  bytesSent: number | null
  avgRequestTime: number | null
  errorRate: number | null
  malformedRate: number | null
}

export interface SummaryResponse {
  startDate: string
  endDate: string
  currentPeriod: PeriodSummary
  previousPeriod: PeriodSummary | null
  percentChanges: PercentChange | null
}

// Time-series shapes come from the generated client (the old manual
// interfaces drifted: they lacked the percentile and unique_cities fields).
export type {
  TimeSeriesDataPoint,
  TimeSeriesResponse,
  GeoEventsDataPoint,
  GeoEventsTimeSeriesResponse,
} from "@/generated/api/types.gen"

// ============================================================================
// Types - GeoJSON API
// ============================================================================

export interface EmbeddedLocationDTO {
  id: number
  latitude: number
  longitude: number
  city: string | null
  countryCode: string | null
  countryName: string | null
}

export interface TopIPDTO {
  minAccuracyRadiusKm?: number | null
  maxAccuracyRadiusKm?: number | null
  ipAddress: string
  eventCount: number
  location: EmbeddedLocationDTO | null
  /** Set only in a single location's top IPs. */
  asn?: number | null
  asOrganization?: string | null
}

// GeoJSON shapes come from the generated client; the aliases keep the
// codebase's GeoJSON* casing.
export type {
  GeoJsonFeatureCollection as GeoJSONFeatureCollection,
  GeoJsonFeature as GeoJSONFeature,
  GeoJsonFeatureProperties as GeoJSONFeatureProperties,
  GeoJsonFeatureStats as GeoJSONFeatureStats,
  GeoJsonPointGeometry as GeoJSONPointGeometry,
} from "@/generated/api/types.gen"

// ============================================================================
// API Functions
// ============================================================================

/**
 * Fetch service health status.
 * Note: /health is at root level, not under /api/v1
 */
export async function fetchHealth(): Promise<HealthResponse> {
  const { data } = await axios.get<HealthResponse>("/health")
  return data
}

/** fetchHealth that gives up after timeoutMs. Separate from fetchHealth because
 *  that one is a TanStack queryFn, and the query context it receives must not
 *  reach axios as request config. */
export async function fetchHealthWithin(timeoutMs: number): Promise<HealthResponse> {
  const { data } = await axios.get<HealthResponse>("/health", { timeout: timeoutMs })
  return data
}

export type StatsResponse = IngestionStatsResponse

export async function fetchStats(): Promise<StatsResponse> {
  const { data } = await api.get<StatsResponse>("/stats")
  return data
}

export async function fetchRuntimeSettings(): Promise<RuntimeSettings> {
  const { data } = await api.get<RuntimeSettings>("/settings")
  return data
}

// ============================================================================
// Types & Functions - System API (settings page)
// ============================================================================

export async function fetchSystemSettings(): Promise<SystemSettingsResponse> {
  const { data } = await api.get<SystemSettingsResponse>("/system/settings")
  return data
}

export async function fetchSchedulerJobs(): Promise<SchedulerJobsResponse> {
  const { data } = await api.get<SchedulerJobsResponse>("/system/scheduler/jobs")
  return data
}

export async function runSchedulerJob(jobId: string): Promise<SchedulerJobView> {
  const { data } = await api.post<SchedulerJobView>(
    `/system/scheduler/jobs/${encodeURIComponent(jobId)}/run`,
  )
  return data
}

export async function fetchAbout(): Promise<AboutResponse> {
  const { data } = await api.get<AboutResponse>("/system/about")
  return data
}

export async function fetchDropLists(): Promise<DropListsResponse> {
  const { data } = await api.get<DropListsResponse>("/drop/lists")
  return data
}

export async function fetchReleaseCheck(): Promise<ReleaseCheckResponse> {
  const { data } = await api.get<ReleaseCheckResponse>("/system/release-check")
  return data
}

export async function fetchClientIp(): Promise<ClientIpResponse> {
  // A phone switching networks can stall the request, and taps wait for it.
  const { data } = await api.get<ClientIpResponse>("/system/client-ip", { timeout: 10_000 })
  return data
}

export async function fetchChangelog(): Promise<ChangelogResponse> {
  const { data } = await api.get<ChangelogResponse>("/system/changelog")
  return data
}

export async function fetchAsnClassification(): Promise<AsnClassificationListResponse> {
  const { data } = await api.get<AsnClassificationListResponse>("/system/asn-classification")
  return data
}

// ============================================================================
// Types & Functions - CrowdSec API
// ============================================================================

export interface CrowdSecDecisionsPage {
  items: DecisionGroupView[]
  total: number
  limit: number
  offset: number
}

/** Integration state; everything CrowdSec in the UI is gated on `enabled`. */
export async function fetchCrowdsecStatus(): Promise<CrowdSecStatusResponse> {
  const { data } = await api.get<CrowdSecStatusResponse>("/crowdsec/status")
  return data
}

/** One page of active decisions. Server defaults to local origins
 *  (crowdsec,cscli,geometrikks); pass `origins` to widen to CAPI/lists.
 *  `q` searches; an IP or CIDR searches every origin. */
export async function fetchCrowdsecDecisions(params?: {
  origins?: string
  q?: string
  currentPage?: number
  pageSize?: number
}): Promise<CrowdSecDecisionsPage> {
  const { data } = await api.get<CrowdSecDecisionsPage>("/crowdsec/decisions", {
    params: {
      origins: params?.origins || undefined,
      q: params?.q || undefined,
      currentPage: params?.currentPage ?? 1,
      pageSize: params?.pageSize ?? 50,
    },
  })
  return data
}

/** IPs under a current decision with the type to badge them as. */
export async function fetchCrowdsecBannedIps(): Promise<BannedIp[]> {
  const { data } = await api.get<BannedIp[]>("/crowdsec/banned-ips")
  return data
}

/** Every CIDR under a current Range decision, which /crowdsec/banned-ips leaves out. */
export async function fetchCrowdsecBannedRanges(): Promise<BannedRangeView[]> {
  const { data } = await api.get<BannedRangeView[]>("/crowdsec/banned-ranges")
  return data
}

/** Traffic from DROP-listed networks in the last `days`, busiest first, with each network's Range decision. */
export async function fetchDropNetworks(params: {
  days: 7 | 30 | 90
  page: number
  pageSize: number
}): Promise<DropNetworksResponse> {
  const { data } = await api.get<DropNetworksResponse>("/crowdsec/drop-networks", { params })
  return data
}

/** Bans DROP networks as Range decisions and reports each one; one failure never stops the rest. */
export async function banDropNetworks(body: BanNetworksRequest): Promise<BanNetworksResponse> {
  const { data } = await api.post<BanNetworksResponse>("/crowdsec/ban-networks", body)
  return data
}

/** IPs under a current CrowdSec decision, seen in the selected traffic window, grouped as GeoJSON. */
export async function fetchCrowdsecBannedLocations(
  params: {
    fromTimestamp?: string
    toTimestamp?: string
    countryCodes?: string[]
    cities?: string[]
    servers?: string[]
  } = {},
): Promise<BannedMapCollection> {
  const { data } = await api.get<BannedMapCollection>("/crowdsec/banned-locations", {
    params: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      countryCode: params.countryCodes?.length ? params.countryCodes : undefined,
      city: params.cities?.length ? params.cities : undefined,
      serverIn: params.servers?.length ? params.servers : undefined,
    },
  })
  return data
}

/** Decision counts grouped by origin plus the most frequent scenarios. */
export async function fetchCrowdsecStats(): Promise<CrowdSecStatsResponse> {
  const { data } = await api.get<CrowdSecStatsResponse>("/crowdsec/stats")
  return data
}

/** Alerts per day in the browser's timezone, by first event, oldest day
 *  first; requires writeEnabled. */
export async function fetchCrowdsecAlertsPerDay(
  days: number,
  signal?: AbortSignal,
): Promise<AlertsPerDayView> {
  const { data } = await api.get<AlertsPerDayView>("/crowdsec/alerts/daily", {
    params: { days, tz: BROWSER_TZ },
    signal,
  })
  return data
}

/** One page of LAPI alert history, newest first; requires writeEnabled
 *  (machine credentials). Pass a page's nextCursor as `before` for the next. */
export async function fetchCrowdsecAlerts(params?: {
  limit?: number
  since?: string
  fromTimestamp?: string
  toTimestamp?: string
  ip?: string
  scenarios?: string[]
  kind?: string
  hasActiveDecision?: boolean
  before?: string
}): Promise<AlertPageView> {
  const { data } = await api.get<AlertPageView>("/crowdsec/alerts", {
    params: {
      limit: params?.limit ?? 50,
      ...(params?.since ? { since: params.since } : {}),
      ...(params?.fromTimestamp ? { fromTimestamp: params.fromTimestamp } : {}),
      ...(params?.toTimestamp ? { toTimestamp: params.toTimestamp } : {}),
      ip: params?.ip || undefined,
      scenario: params?.scenarios?.length ? params.scenarios : undefined,
      kind: params?.kind || undefined,
      hasActiveDecision: params?.hasActiveDecision ?? undefined,
      before: params?.before || undefined,
    },
  })
  return data
}

/** Scenarios among the newest 500 alerts in the window, most frequent
 *  first; requires writeEnabled. */
export async function fetchCrowdsecAlertScenarios(params: {
  since?: string
  fromTimestamp?: string
  toTimestamp?: string
  kind?: string
}): Promise<ScenarioCount[]> {
  const window = params.fromTimestamp
    ? {
        fromTimestamp: params.fromTimestamp,
        ...(params.toTimestamp ? { toTimestamp: params.toTimestamp } : {}),
      }
    : { since: params.since }
  const { data } = await api.get<ScenarioCount[]>("/crowdsec/alerts/scenarios", {
    params: { ...window, kind: params.kind || undefined },
  })
  return data
}

/** One alert with its context, stored events and decisions. */
export async function fetchCrowdsecAlert(id: number): Promise<AlertDetailView> {
  const { data } = await api.get<AlertDetailView>(`/crowdsec/alerts/${id}`)
  return data
}

/** The alert that produced one decision. Blocklist decisions answer 404. */
export async function fetchCrowdsecDecisionAlert(
  decisionId: number,
  ip: string,
): Promise<AlertDetailView> {
  const { data } = await api.get<AlertDetailView>(`/crowdsec/decisions/${decisionId}/alert`, {
    params: { ip },
  })
  return data
}

/** Active decisions for one IP, no enrichment (the caller has the geo context). */
export async function fetchCrowdsecDecisionLookup(ip: string): Promise<DecisionView[]> {
  const { data } = await api.get<DecisionView[]>("/crowdsec/decisions/lookup", { params: { ip } })
  return data
}

/** Ban one IP or CIDR range. `duration` takes days, hours, minutes and
 *  seconds (7d, 1d12h, 4h); server defaults apply to omitted fields.
 *  Requires writeEnabled. The reason ends up in the alert message and the
 *  audit log. */
export async function banIp({
  ip,
  duration,
  reason,
  type,
}: {
  ip: string
  duration?: string
  reason?: string
  type?: BanDecisionType
}): Promise<void> {
  await api.post("/crowdsec/ban", { ip, duration, reason: reason || undefined, type })
}

/** Delete all active decisions on one IP or CIDR range; resolves to the
 *  number deleted. An IP keeps any wider range decision covering it. */
export async function unbanIp(ip: string): Promise<number> {
  const { data } = await api.post<{ deleted: number }>("/crowdsec/unban", { ip })
  return data.deleted
}

export interface SummaryParams {
  startDate: string // ISO date string (YYYY-MM-DD)
  endDate: string
  comparePrevious?: boolean
}

export async function fetchSummary(
  params: SummaryParams & { excludeMutedIps?: boolean },
): Promise<SummaryResponse> {
  const { data } = await api.get<SummaryResponse>("/analytics/summary", {
    params: {
      startDate: params.startDate,
      endDate: params.endDate,
      comparePrevious: params.comparePrevious ?? true,
      excludeMutedIps: params.excludeMutedIps,
    },
  })
  return data
}

export async function fetchLiveSummary(params: SummaryParams): Promise<SummaryResponse> {
  const { data } = await api.get<SummaryResponse>("/analytics/live-summary", {
    params: {
      startDate: params.startDate,
      endDate: params.endDate,
      comparePrevious: params.comparePrevious ?? true,
    },
  })
  return data
}

export interface TimeSeriesParams {
  startDate: string
  endDate: string
  granularity?: "hourly" | "daily"
}

export type ChartGranularity = "auto" | "hourly" | "daily"

export interface GeoJSONParams {
  fromTimestamp: string // Full ISO timestamp
  toTimestamp: string
  countryCodes?: string[]
  cities?: string[]
  /** Exact IPs to include; forces a raw geo_events scan on the backend. */
  ips?: string[]
  /** Exact IPs to exclude; forces a raw geo_events scan on the backend. */
  ipsExclude?: string[]
  /** Servers to include or exclude; both read the server-dimensioned location
   * CAGGs, falling back to a raw geo_events scan on installs that have not migrated. */
  servers?: string[]
  serversExclude?: string[]
  /** ASNs to include; forces a raw geo_events scan on the backend. */
  asns?: number[]
  /** ASNs to exclude (rows without ASN data are kept); forces a raw scan. */
  asnsExclude?: number[]
  countryCodesExclude?: string[]
  citiesExclude?: string[]
  excludeMutedIps?: boolean
}

export async function fetchTrafficOrigins(
  fromTimestamp: string,
  toTimestamp: string,
  excludeMutedIps?: boolean,
) {
  const { data } = await api.get<TrafficOriginsResponse>("/geo-locations/traffic-origins", {
    params: { fromTimestamp, toTimestamp, excludeMutedIps },
  })
  return data
}

export async function fetchGeoJSON(params: GeoJSONParams): Promise<GeoJSONFeatureCollection> {
  const { data } = await api.get<GeoJSONFeatureCollection>("/geo-locations/geojson", {
    params: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      countryCode: params.countryCodes?.length ? params.countryCodes : undefined,
      city: params.cities?.length ? params.cities : undefined,
      ipAddressIn: params.ips?.length ? params.ips : undefined,
      ipAddressNotIn: params.ipsExclude?.length ? params.ipsExclude : undefined,
      serverIn: params.servers?.length ? params.servers : undefined,
      asnIn: params.asns?.length ? params.asns : undefined,
      asnNotIn: params.asnsExclude?.length ? params.asnsExclude : undefined,
      countryCodeNotIn: params.countryCodesExclude?.length ? params.countryCodesExclude : undefined,
      cityNotIn: params.citiesExclude?.length ? params.citiesExclude : undefined,
      serverNotIn: params.serversExclude?.length ? params.serversExclude : undefined,
      excludeMutedIps: params.excludeMutedIps || undefined,
    },
  })
  return data
}

// ============================================================================
// Types & Functions - Top IPs API
// ============================================================================

export interface GlobalTopIPsResponse {
  topIps: TopIPDTO[]
}

// ============================================================================
// Types - Top Countries API
// ============================================================================

export interface TopCountryDTO {
  countryCode: string
  countryName: string | null
  eventCount: number
}

export interface TopCountriesResponse {
  topCountries: TopCountryDTO[]
}

// ============================================================================
// Types - Cumulative Time Series API
// ============================================================================

export interface CumulativeDataPoint {
  timestamp: string
  cumulativeGeoEvents: number
  cumulativeAccessLogs: number
  cumulativeBytes: number
}

export interface CumulativeTimeSeriesResponse {
  granularity: "hourly" | "daily"
  startDate: string
  endDate: string
  data: CumulativeDataPoint[]
}

export interface LocationTopIPsResponse {
  locationId: number
  uniqueIps: number
  topIps: TopIPDTO[]
}

export interface TopIPsParams {
  fromTimestamp: string
  toTimestamp: string
  limit?: number
}

export interface LocationTopIPsParams extends TopIPsParams {
  locationId: number
}

/**
 * Fetch global top IPs by event count with their primary locations.
 */
export async function fetchGlobalTopIPs(params: TopIPsParams): Promise<GlobalTopIPsResponse> {
  const { data } = await api.get<GlobalTopIPsResponse>("/geo-locations/top-ips", {
    params: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      limit: params.limit ?? 5,
    },
  })
  return data
}

/**
 * Fetch top IPs for a specific location.
 */
export async function fetchLocationTopIPs(
  params: LocationTopIPsParams,
): Promise<LocationTopIPsResponse> {
  const { data } = await api.get<LocationTopIPsResponse>(
    `/geo-locations/${params.locationId}/top-ips`,
    {
      params: {
        fromTimestamp: params.fromTimestamp,
        toTimestamp: params.toTimestamp,
        limit: params.limit ?? 5,
      },
    },
  )
  return data
}

/**
 * Fetch top countries by event count.
 */
export async function fetchTopCountries(params: TopIPsParams): Promise<TopCountriesResponse> {
  const { data } = await api.get<TopCountriesResponse>("/geo-locations/top-countries", {
    params: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      limit: params.limit ?? 10,
    },
  })
  return data
}

// ============================================================================
// Analytics fetchers on the generated SDK (types flow from the OpenAPI schema)
// ============================================================================

/**
 * Country/city/IP/host/ASN filters shared by the analytics page's seven filterable
 * endpoints. The generated client repeats array keys (?countryCode=NO&countryCode=SE)
 * as Litestar expects.
 */
export interface AnalyticsFilterParams {
  countryCodes?: string[]
  cities?: string[]
  ips?: string[]
  ipsExclude?: string[]
  hosts?: string[]
  hostsExclude?: string[]
  asns?: number[]
  asnsExclude?: number[]
  countryCodesExclude?: string[]
  citiesExclude?: string[]
  excludeMutedIps?: boolean
}

function analyticsFilterQuery(params: AnalyticsFilterParams) {
  return {
    countryCode: params.countryCodes?.length ? params.countryCodes : undefined,
    city: params.cities?.length ? params.cities : undefined,
    ipAddress: params.ips?.length ? params.ips : undefined,
    ipAddressNotIn: params.ipsExclude?.length ? params.ipsExclude : undefined,
    hostIn: params.hosts?.length ? params.hosts : undefined,
    hostNotIn: params.hostsExclude?.length ? params.hostsExclude : undefined,
    asnIn: params.asns?.length ? params.asns : undefined,
    asnNotIn: params.asnsExclude?.length ? params.asnsExclude : undefined,
    countryCodeNotIn: params.countryCodesExclude?.length ? params.countryCodesExclude : undefined,
    cityNotIn: params.citiesExclude?.length ? params.citiesExclude : undefined,
    excludeMutedIps: params.excludeMutedIps || undefined,
  }
}

export async function fetchTrafficFlow(params: TimeSeriesParams & AnalyticsFilterParams) {
  const { data } = await apiV1AnalyticsTrafficFlowGetTrafficFlow({
    query: {
      startDate: params.startDate,
      endDate: params.endDate,
      ...analyticsFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchTimeSeries(params: TimeSeriesParams & AnalyticsFilterParams) {
  const { data } = await apiV1AnalyticsTimeSeriesGetTimeSeries({
    query: {
      startDate: params.startDate,
      endDate: params.endDate,
      granularity: params.granularity,
      tz: BROWSER_TZ,
      ...analyticsFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchFlaggedTraffic(
  startDate: string,
  endDate: string,
  excludeMutedIps?: boolean,
) {
  const { data } = await apiV1AnalyticsFlaggedTrafficGetFlaggedTraffic({
    query: { startDate, endDate, excludeMutedIps },
    throwOnError: true,
  })
  return data
}

export async function fetchMalformedTimeSeries(
  params: TimeSeriesParams & { excludeMutedIps?: boolean },
) {
  const { data } = await apiV1AnalyticsMalformedTimeSeriesGetMalformedTimeSeries({
    query: { ...params, tz: BROWSER_TZ },
    throwOnError: true,
  })
  return data
}

export async function fetchGeoTimeSeries(params: TimeSeriesParams & { excludeMutedIps?: boolean }) {
  const { data } = await apiV1AnalyticsGeoTimeSeriesGetGeoTimeSeries({
    query: {
      startDate: params.startDate,
      endDate: params.endDate,
      granularity: params.granularity,
      tz: BROWSER_TZ,
      excludeMutedIps: params.excludeMutedIps,
    },
    throwOnError: true,
  })
  return data
}

export async function fetchTopUrls(
  params: TimeSeriesParams & { limit?: number } & AnalyticsFilterParams,
) {
  const { data } = await apiV1AnalyticsTopUrlsGetTopUrls({
    query: {
      startDate: params.startDate,
      endDate: params.endDate,
      limit: params.limit ?? 25,
      ...analyticsFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchTopUserAgents(
  params: TimeSeriesParams & { limit?: number } & AnalyticsFilterParams,
) {
  const { data } = await apiV1AnalyticsTopUserAgentsGetTopUserAgents({
    query: {
      startDate: params.startDate,
      endDate: params.endDate,
      limit: params.limit ?? 25,
      ...analyticsFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchTopAsns(
  params: TimeSeriesParams & { limit?: number } & AnalyticsFilterParams,
) {
  const { data } = await apiV1AnalyticsTopAsnsGetTopAsns({
    query: {
      startDate: params.startDate,
      endDate: params.endDate,
      limit: params.limit ?? 25,
      ...analyticsFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchTopIpStats(
  params: TimeSeriesParams & { limit?: number } & AnalyticsFilterParams,
  signal?: AbortSignal,
) {
  const { data } = await apiV1AnalyticsTopIpsGetTopIps({
    signal,
    query: {
      startDate: params.startDate,
      endDate: params.endDate,
      limit: params.limit ?? 25,
      ...analyticsFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchTopCountryStats(
  params: TimeSeriesParams & { limit?: number } & AnalyticsFilterParams,
) {
  const { data } = await apiV1AnalyticsTopCountriesGetTopCountries({
    query: {
      startDate: params.startDate,
      endDate: params.endDate,
      limit: params.limit ?? 25,
      ...analyticsFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchTopCityStats(
  params: TimeSeriesParams & { limit?: number } & AnalyticsFilterParams,
) {
  const { data } = await apiV1AnalyticsTopCitiesGetTopCities({
    query: {
      startDate: params.startDate,
      endDate: params.endDate,
      limit: params.limit ?? 25,
      ...analyticsFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchIpProfile(params: TimeSeriesParams & { ip: string }) {
  const { data } = await apiV1AnalyticsIpProfileGetIpProfile({
    query: {
      startDate: params.startDate,
      endDate: params.endDate,
      ipAddress: params.ip,
      tz: BROWSER_TZ,
    },
    throwOnError: true,
  })
  return data
}

/** What an abuse report or contact lookup is about. */
export type AbuseReportTarget = { kind: "ip"; ip: string } | { kind: "asn"; asn: number }

export async function fetchAbuseReport(
  params: TimeSeriesParams & { target: AbuseReportTarget; maxIps: number; linesPerIp: number },
) {
  const { target } = params
  const { data } = await apiV1ReportsAbuseGetAbuseReport({
    query: {
      startDate: params.startDate,
      endDate: params.endDate,
      ipAddress: target.kind === "ip" ? target.ip : undefined,
      asn: target.kind === "asn" ? target.asn : undefined,
      maxIps: params.maxIps,
      linesPerIp: params.linesPerIp,
    },
    throwOnError: true,
  })
  return data
}

export async function fetchAbuseContact(target: AbuseReportTarget) {
  const { data } = await apiV1ReportsAbuseContactGetAbuseContact({
    query: target.kind === "ip" ? { ipAddress: target.ip } : { asn: target.asn },
    throwOnError: true,
  })
  return data
}

export async function fetchAbuseIpdbStatus() {
  const { data } = await apiV1AbuseipdbStatusGetAbuseipdbStatus({ throwOnError: true })
  return data
}

export async function fetchErrorLogStatus() {
  const { data } = await apiV1ErrorLogsStatusGetErrorLogStatus({ throwOnError: true })
  return data
}

/** The Error Logs filters with the window they apply over, shared by the
 *  problems, a problem, and the timeline, so all count the same lines. */
export interface ErrorLogFilterParams {
  fromTimestamp: string
  toTimestamp: string
  searchString?: string
  levelIn?: string[]
  levelNotIn?: string[]
  logFormatIn?: string[]
  logFormatNotIn?: string[]
  contextIn?: string[]
  contextNotIn?: string[]
  methodIn?: string[]
  methodNotIn?: string[]
  httpVersionIn?: string[]
  httpVersionNotIn?: string[]
  hostIn?: string[]
  hostNotIn?: string[]
  serverNameIn?: string[]
  serverNameNotIn?: string[]
  serverIn?: string[]
  serverNotIn?: string[]
  clientIpIn?: string[]
  clientIpNotIn?: string[]
  countryCodeIn?: string[]
  countryCodeNotIn?: string[]
  cityIn?: string[]
  cityNotIn?: string[]
  asnIn?: number[]
  asnNotIn?: number[]
  upstreamIn?: string[]
  upstreamNotIn?: string[]
  connectionIn?: number[]
  connectionNotIn?: number[]
  problemKeyIn?: string[]
  problemKeyNotIn?: string[]
  excludeMutedIps?: boolean
}

function errorLogFilterQuery(params: ErrorLogFilterParams) {
  const list = <T>(values: T[] | undefined) => (values?.length ? values : undefined)
  return {
    fromTimestamp: params.fromTimestamp,
    toTimestamp: params.toTimestamp,
    searchString: params.searchString || undefined,
    levelIn: list(params.levelIn),
    levelNotIn: list(params.levelNotIn),
    logFormatIn: list(params.logFormatIn),
    logFormatNotIn: list(params.logFormatNotIn),
    contextIn: list(params.contextIn),
    contextNotIn: list(params.contextNotIn),
    methodIn: list(params.methodIn),
    methodNotIn: list(params.methodNotIn),
    httpVersionIn: list(params.httpVersionIn),
    httpVersionNotIn: list(params.httpVersionNotIn),
    hostIn: list(params.hostIn),
    hostNotIn: list(params.hostNotIn),
    serverNameIn: list(params.serverNameIn),
    serverNameNotIn: list(params.serverNameNotIn),
    serverIn: list(params.serverIn),
    serverNotIn: list(params.serverNotIn),
    clientIpIn: list(params.clientIpIn),
    clientIpNotIn: list(params.clientIpNotIn),
    countryCodeIn: list(params.countryCodeIn),
    countryCodeNotIn: list(params.countryCodeNotIn),
    cityIn: list(params.cityIn),
    cityNotIn: list(params.cityNotIn),
    asnIn: list(params.asnIn),
    asnNotIn: list(params.asnNotIn),
    upstreamIn: list(params.upstreamIn),
    upstreamNotIn: list(params.upstreamNotIn),
    connectionIn: list(params.connectionIn),
    connectionNotIn: list(params.connectionNotIn),
    problemKeyIn: list(params.problemKeyIn),
    problemKeyNotIn: list(params.problemKeyNotIn),
    excludeMutedIps: params.excludeMutedIps || undefined,
    tz: BROWSER_TZ,
  }
}

export interface ErrorProblemsPage extends ProblemList {
  /** The window and filters this page was fetched with, added on the client for the timeline. */
  sent: ErrorLogFilterParams
}

export async function setProblemAcknowledgement({
  key,
  ackRevision,
  acknowledged,
}: {
  key: string
  ackRevision: number
  acknowledged: boolean
}) {
  const { data } = await apiV1ErrorLogsProblemsKeyAcknowledgementSetProblemAcknowledgement({
    path: { key },
    body: { acknowledged, ackRevision },
    throwOnError: true,
  })
  return data
}

export async function fetchErrorProblems(
  params: ErrorLogFilterParams & {
    currentPage?: number
    pageSize?: number
    orderBy?: "lastSeen" | "lines"
    attentionOnly?: boolean
  },
): Promise<ErrorProblemsPage> {
  const { currentPage, pageSize, orderBy, attentionOnly, ...sent } = params
  const { data } = await apiV1ErrorLogsProblemsListProblems({
    query: { ...errorLogFilterQuery(sent), currentPage, pageSize, orderBy, attentionOnly },
    throwOnError: true,
  })
  return { ...data, sent }
}

export interface ErrorProblemOptionsPage extends ProblemOptionList {
  /** The signature query sent for this page, carried forward so the picker knows if data matches live input. */
  q: string
}

export async function fetchErrorProblemOptions(
  params: ErrorLogFilterParams & {
    q?: string
    limit?: number
  },
  signal?: AbortSignal,
): Promise<ErrorProblemOptionsPage> {
  const { q = "", limit, ...sent } = params
  const { tz: _tz, ...filters } = errorLogFilterQuery(sent)
  const { data } = await apiV1ErrorLogsProblemsOptionsListProblemOptions({
    query: { ...filters, q: q || undefined, limit },
    signal,
    throwOnError: true,
  })
  return { ...data, q }
}

export async function fetchErrorProblemLabels(
  keys: readonly string[],
  signal?: AbortSignal,
): Promise<ProblemLabel[]> {
  const { data } = await apiV1ErrorLogsProblemsLabelsListProblemLabels({
    query: { key: [...keys] },
    signal,
    throwOnError: true,
  })
  return data.items
}

/** A problem with the window and filters it was fetched with, which its chart and links use. */
export interface ErrorProblemDetail extends ProblemDetail {
  sent: ErrorLogFilterParams
}

export async function fetchErrorProblem(
  key: string,
  params: ErrorLogFilterParams,
): Promise<ErrorProblemDetail> {
  const { data } = await apiV1ErrorLogsProblemsKeyGetProblem({
    path: { key },
    query: errorLogFilterQuery(params),
    throwOnError: true,
  })
  return { ...data, sent: params }
}

/** The API's column for each Lines sort. */
export const LINE_SORT_COLUMNS: Record<LineSort, string> = {
  timestamp: "timestamp",
  level: "level",
  method: "method",
  url: "url",
  host: "host",
  clientIp: "client_ip",
  upstream: "upstream",
  server: "server",
}

/** One page of error lines, with the window and filters it was fetched with for the timeline. */
export interface ErrorLogLinesPage {
  items: ErrorLogLine[]
  total: number
  sent: ErrorLogFilterParams
}

export async function fetchErrorLogLines(
  params: ErrorLogFilterParams & {
    currentPage?: number
    pageSize?: number
    /** The API's column, such as `client_ip`. */
    orderBy?: string
    sortOrder?: SortOrder
  },
): Promise<ErrorLogLinesPage> {
  const { currentPage, pageSize, orderBy, sortOrder, ...sent } = params
  const { tz: _tz, ...filters } = errorLogFilterQuery(sent)
  const { data } = await apiV1ErrorLogsListErrorLogs({
    query: { ...filters, currentPage, pageSize, orderBy, sortOrder },
    throwOnError: true,
  })
  return { items: data.items ?? [], total: data.total ?? 0, sent }
}

/** The range a problem's line count covers, and whether it leaves out the muted clients' lines. */
interface ProblemCountWindow {
  fromTimestamp: string
  toTimestamp: string
  excludeMutedIps?: boolean
}

/** One error line by id and time, with its problem and its matched access request. */
export async function fetchErrorLogRecord(key: {
  id: number
  at: string
}): Promise<ErrorLogRecord> {
  const { data } = await apiV1ErrorLogsLogIdGetErrorLog({
    path: { log_id: key.id },
    query: { at: key.at },
    throwOnError: true,
  })
  return data
}

/** The error line matched to an access row, with its problem's line count over the range. */
export async function fetchAccessErrorMatch(
  key: { id: number; at: string },
  { excludeMutedIps, ...window }: ProblemCountWindow,
): Promise<ErrorMatchResponse> {
  const { data } = await apiV1AccessLogsLogIdErrorMatchGetAccessLogErrorMatch({
    path: { log_id: key.id },
    query: { at: key.at, ...window, excludeMutedIps: excludeMutedIps || undefined },
    throwOnError: true,
  })
  return data
}

export async function fetchErrorLogOverview(
  params: ErrorLogFilterParams & {
    distinct?: boolean
    granularity?: "hourly" | "daily"
    tz?: string
  },
) {
  const { data } = await apiV1ErrorLogsOverviewGetErrorLogOverview({
    query: {
      ...errorLogFilterQuery(params),
      tz: params.tz ?? BROWSER_TZ,
      distinct: params.distinct,
      granularity: params.granularity,
    },
    throwOnError: true,
  })
  return data
}

export async function fetchErrorLogTimeline(
  params: ErrorLogFilterParams,
  granularity?: "hourly" | "daily",
): Promise<ErrorLogTimeline> {
  const { data } = await apiV1ErrorLogsTimelineGetErrorLogTimeline({
    query: { ...errorLogFilterQuery(params), granularity },
    throwOnError: true,
  })
  return data
}

export async function fetchErrorLogFacets(range: {
  fromTimestamp: string
  toTimestamp: string
}): Promise<ErrorLogFacets> {
  const { data } = await apiV1ErrorLogsFacetsGetErrorLogFacets({
    query: range,
    throwOnError: true,
  })
  return data
}

export async function fetchAbuseIpdbBlacklist() {
  const { data } = await apiV1AbuseipdbBlacklistGetBlacklist({ throwOnError: true })
  return data
}

export async function fetchReportedIps() {
  const { data } = await apiV1AbuseipdbReportedIpsListReportedIps({ throwOnError: true })
  return data
}

export async function fetchAbuseIpdbReports(ipAddress: string) {
  const { data } = await apiV1AbuseipdbReportsListReports({
    query: { ipAddress },
    throwOnError: true,
  })
  return data
}

export async function fetchAbuseIpdbReportHistory(params: {
  q?: string
  categoryIn?: number[]
  statusIn?: ("sent" | "unconfirmed")[]
  currentPage: number
  pageSize: number
}) {
  const { data } = await apiV1AbuseipdbReportsHistoryListReportHistory({
    query: params,
    throwOnError: true,
  })
  return data
}

export async function fetchAbuseIpdbCheck(ipAddress: string) {
  const { data } = await apiV1AbuseipdbCheckCheckIp({ query: { ipAddress }, throwOnError: true })
  return data
}

export async function submitAbuseIpdbReport(report: ReportItemInput) {
  const { data } = await apiV1AbuseipdbReportsCreateReports({
    body: { reports: [report] },
    throwOnError: true,
  })
  return data
}

/**
 * Fetch cumulative time series data.
 */
export async function fetchCumulativeTimeSeries(
  params: TimeSeriesParams,
): Promise<CumulativeTimeSeriesResponse> {
  const { data } = await api.get<CumulativeTimeSeriesResponse>(
    "/analytics/time-series/cumulative",
    {
      params: {
        startDate: params.startDate,
        endDate: params.endDate,
      },
    },
  )
  return data
}

// ============================================================================
// Types & Functions - Geo Logs API (generated SDK; types flow from OpenAPI)
// ============================================================================

/**
 * Full geo-logs filter set, shared by every fetcher on the page so the map,
 * stats, chart, top lists and table reshape together.
 */
export interface GeoLogFilterParams {
  countryCodes?: string[]
  cities?: string[]
  ips?: string[]
  ipsExclude?: string[]
  servers?: string[]
  asns?: number[]
  asnsExclude?: number[]
  countryCodesExclude?: string[]
  citiesExclude?: string[]
  serversExclude?: string[]
  excludeMutedIps?: boolean
}

/** Shared query fragment; empty arrays are dropped from the query string. */
function geoLogFilterQuery(params: GeoLogFilterParams) {
  return {
    countryCodeIn: params.countryCodes?.length ? params.countryCodes : undefined,
    cityIn: params.cities?.length ? params.cities : undefined,
    ipAddressIn: params.ips?.length ? params.ips : undefined,
    ipAddressNotIn: params.ipsExclude?.length ? params.ipsExclude : undefined,
    serverIn: params.servers?.length ? params.servers : undefined,
    asnIn: params.asns?.length ? params.asns : undefined,
    asnNotIn: params.asnsExclude?.length ? params.asnsExclude : undefined,
    countryCodeNotIn: params.countryCodesExclude?.length ? params.countryCodesExclude : undefined,
    cityNotIn: params.citiesExclude?.length ? params.citiesExclude : undefined,
    serverNotIn: params.serversExclude?.length ? params.serversExclude : undefined,
    excludeMutedIps: params.excludeMutedIps || undefined,
  }
}

export interface GeoLogsWindowParams {
  fromTimestamp: string
  toTimestamp: string
}

export type GeoLogSortOrder = "asc" | "desc"

export type GeoLogSortField =
  | "city"
  | "postalCode"
  | "state"
  | "countryCode"
  | "countryName"
  | "ipAddress"
  | "latitude"
  | "longitude"
  | "eventCount"
  | "lastSeen"
  | "asn"

/** camelCase sort key -> backend snake_case column name for `orderBy`. */
const GEO_LOG_SORT_FIELD_TO_COLUMN: Record<GeoLogSortField, string> = {
  city: "city",
  postalCode: "postal_code",
  state: "state",
  countryCode: "country_code",
  countryName: "country_name",
  ipAddress: "ip_address",
  latitude: "latitude",
  longitude: "longitude",
  eventCount: "event_count",
  lastSeen: "last_seen",
  asn: "asn",
}

export async function fetchGeoLogs(
  params: GeoLogsWindowParams &
    GeoLogFilterParams & {
      currentPage?: number
      pageSize?: number
      sortField?: GeoLogSortField
      sortOrder?: GeoLogSortOrder
    },
) {
  const { data } = await apiV1GeoEventsLogsGetGeoLogs({
    query: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      currentPage: params.currentPage ?? 1,
      pageSize: params.pageSize ?? 50,
      orderBy: params.sortField ? GEO_LOG_SORT_FIELD_TO_COLUMN[params.sortField] : undefined,
      sortOrder: params.sortOrder ?? "desc",
      ...geoLogFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

/** One Geo Logs row, the location and IP pair over a record link's range.
 *  Naming the IP keeps a muted one. Null when the range holds no such row. */
export async function fetchGeoLogRecord(
  key: { locationId: number; ip: string; from: string; to: string },
  filters: GeoLogFilterParams,
): Promise<GeoLogEntry | null> {
  // Through axios, unlike fetchGeoLogs, so a 4xx reads as a client error.
  const { data } = await api.get<{ items: GeoLogEntry[] }>("/geo-events/logs", {
    params: {
      fromTimestamp: key.from,
      toTimestamp: key.to,
      // Server and ASN filters count only some of an IP's events, so the row
      // keeps the page's filters with the IP in place of its own.
      ...geoLogFilterQuery({ ...filters, ips: [key.ip], ipsExclude: [], excludeMutedIps: false }),
      // One IP has few locations; the endpoint's largest page covers them all.
      pageSize: 500,
    },
  })
  // An IPv4 filter also matches its ::ffff: twin, which can hold a row of its own.
  return (
    data.items.find((entry) => entry.locationId === key.locationId && entry.ipAddress === key.ip) ??
    null
  )
}

export async function fetchGeoLogSummary(
  params: GeoLogsWindowParams & GeoLogFilterParams & { comparePrevious?: boolean },
) {
  const { data } = await apiV1GeoEventsSummaryGetGeoLogSummary({
    query: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      comparePrevious: params.comparePrevious ?? true,
      ...geoLogFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchGeoLogTimeSeries(
  params: GeoLogsWindowParams & GeoLogFilterParams & { granularity?: "hourly" | "daily" },
) {
  const { data } = await apiV1GeoEventsTimeSeriesGetGeoLogTimeSeries({
    query: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      granularity: params.granularity,
      tz: BROWSER_TZ,
      ...geoLogFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchGeoLogTopIps(
  params: GeoLogsWindowParams & GeoLogFilterParams & { limit?: number },
) {
  const { data } = await apiV1GeoEventsTopIpsGetGeoLogTopIps({
    query: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      limit: params.limit ?? 10,
      ...geoLogFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchGeoLogTopCountries(
  params: GeoLogsWindowParams & GeoLogFilterParams & { limit?: number },
) {
  const { data } = await apiV1GeoEventsTopCountriesGetGeoLogTopCountries({
    query: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      limit: params.limit ?? 10,
      ...geoLogFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchGeoLogTopCities(
  params: GeoLogsWindowParams & GeoLogFilterParams & { limit?: number },
) {
  const { data } = await apiV1GeoEventsTopCitiesGetGeoLogTopCities({
    query: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      limit: params.limit ?? 10,
      ...geoLogFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

export async function fetchGeoLogTopAsns(
  params: GeoLogsWindowParams & GeoLogFilterParams & { limit?: number },
) {
  const { data } = await apiV1GeoEventsTopAsnsGetGeoLogTopAsns({
    query: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      limit: params.limit ?? 10,
      ...geoLogFilterQuery(params),
    },
    throwOnError: true,
  })
  return data
}

/** Distinct country/city/server/ASN values present in the data. */
export async function fetchGeoEventFacets() {
  const { data } = await apiV1GeoEventsFacetsGetGeoLogFacets({ throwOnError: true })
  return data
}

/** Every server's map location plus this instance's own location as the default. */
export async function fetchServerLocations(): Promise<ServerLocationsResponse> {
  const { data } = await apiV1GeoLocationsServerLocationsServerLocations({ throwOnError: true })
  return data
}

export async function deleteServerLocation(server: string): Promise<void> {
  await apiV1GeoLocationsServerLocationsDeleteServerLocation({
    path: { server },
    throwOnError: true,
  })
}

/** Every instance writing heartbeats to this database, the head included,
 *  each with its evaluated status and problems. */
export async function fetchInstances(): Promise<InstancesResponse> {
  const { data } = await apiV1InstancesListInstances({ throwOnError: true })
  return data
}

export async function deleteInstance(instanceName: string): Promise<void> {
  await apiV1InstancesInstanceNameDeleteInstance({
    path: { instance_name: instanceName },
    throwOnError: true,
  })
}

// ============================================================================
// Types & Functions - Access Logs API
// ============================================================================

export interface AccessLog {
  id: number
  timestamp: string
  ipAddress: string
  remoteUser: string | null
  method: string | null
  url: string | null
  httpVersion: string | null
  statusCode: number
  bytesSent: number
  referrer: string | null
  userAgent: string | null
  requestTime: number | null
  upstreamResponseTime: number | null
  host: string | null
  server: string | null
  logFormat: string | null
  connection: number | null
  countryCode: string | null
  countryName: string | null
  city: string | null
  autonomousSystemNumber: number | null
  autonomousSystemOrganization: string | null
}

export interface AccessLogsPage {
  items: AccessLog[]
  total: number
  limit: number
  offset: number
  /** The window and filters this page was fetched with, added on the client for the timeline. */
  sent?: AccessLogFilterParams
}

/** Columns the history table can sort by (must match the backend allowlist). */
export type AccessLogSortField =
  | "timestamp"
  | "statusCode"
  | "bytesSent"
  | "requestTime"
  | "method"
  | "ipAddress"
  | "host"
  | "url"
export type SortOrder = "asc" | "desc"

/** camelCase sort key -> backend snake_case column name for `orderBy`. */
const SORT_FIELD_TO_COLUMN: Record<AccessLogSortField, string> = {
  timestamp: "timestamp",
  statusCode: "status_code",
  bytesSent: "bytes_sent",
  requestTime: "request_time",
  method: "method",
  ipAddress: "ip_address",
  host: "host",
  url: "url",
}

export interface AccessLogsParams extends AccessLogFilterParams {
  currentPage?: number
  pageSize?: number
  sortField?: AccessLogSortField
  sortOrder?: SortOrder
}

export interface AccessLogFilterParams {
  listed?: boolean
  fromTimestamp: string
  toTimestamp: string
  /** Free-text search across url / referrer / user-agent. */
  searchString?: string
  /** Exact IP match(es). */
  ipAddressIn?: string[]
  /** IPs to exclude. */
  ipAddressNotIn?: string[]
  /** HTTP method(s) to include. */
  methodIn?: string[]
  /** HTTP methods to exclude. */
  methodNotIn?: string[]
  /** Exact host match(es), chosen from the facets list. */
  hostIn?: string[]
  /** Hosts to exclude. */
  hostNotIn?: string[]
  /** Exact server match(es), chosen from the facets list. */
  serverIn?: string[]
  /** Servers to exclude. */
  serverNotIn?: string[]
  /** Exact log-format match(es), chosen from the facets list. */
  logFormatIn?: string[]
  /** Log formats to exclude. */
  logFormatNotIn?: string[]
  /** Autonomous system number(s) to include. */
  asnIn?: number[]
  /** Autonomous system numbers to exclude. */
  asnNotIn?: number[]
  /** Exact city match(es). */
  cityIn?: string[]
  /** Cities to exclude. */
  cityNotIn?: string[]
  /** Exact ISO-3166 alpha-2 country code match(es). */
  countryCodeIn?: string[]
  /** Country codes to exclude. */
  countryCodeNotIn?: string[]
  statusIn?: number[]
  /** Status codes to exclude. */
  statusNotIn?: number[]
  excludeMutedIps?: boolean
}

/** One access log line by id and time, for a link to its record. */
export async function fetchAccessLogLine(id: number, at: string): Promise<AccessLog> {
  const { data } = await api.get<AccessLog>(`/access-logs/${id}`, { params: { at } })
  return data
}

/** The list's filters as query params, shared with the timeline so both count the same lines. */
function accessLogFilterQuery(params: AccessLogFilterParams) {
  // Excluding all four classes would put 400 statusNotIn parameters in the request URL.
  let excluded = params.statusNotIn
  let otherStatusOnly: true | undefined
  if (excluded && excluded.length >= 400) {
    const standard = new Set(
      excluded.filter((code) => Number.isInteger(code) && code >= 200 && code < 600),
    )
    if (standard.size === 400) {
      otherStatusOnly = true
      excluded = excluded.filter((code) => !standard.has(code))
    }
  }
  return {
    listed: params.listed || undefined,
    fromTimestamp: params.fromTimestamp,
    toTimestamp: params.toTimestamp,
    searchString: params.searchString || undefined,
    ipAddressIn: params.ipAddressIn?.length ? params.ipAddressIn : undefined,
    ipAddressNotIn: params.ipAddressNotIn?.length ? params.ipAddressNotIn : undefined,
    methodIn: params.methodIn?.length ? params.methodIn : undefined,
    methodNotIn: params.methodNotIn?.length ? params.methodNotIn : undefined,
    hostIn: params.hostIn?.length ? params.hostIn : undefined,
    hostNotIn: params.hostNotIn?.length ? params.hostNotIn : undefined,
    serverIn: params.serverIn?.length ? params.serverIn : undefined,
    serverNotIn: params.serverNotIn?.length ? params.serverNotIn : undefined,
    logFormatIn: params.logFormatIn?.length ? params.logFormatIn : undefined,
    logFormatNotIn: params.logFormatNotIn?.length ? params.logFormatNotIn : undefined,
    asnIn: params.asnIn?.length ? params.asnIn : undefined,
    asnNotIn: params.asnNotIn?.length ? params.asnNotIn : undefined,
    cityIn: params.cityIn?.length ? params.cityIn : undefined,
    cityNotIn: params.cityNotIn?.length ? params.cityNotIn : undefined,
    countryCodeIn: params.countryCodeIn?.length ? params.countryCodeIn : undefined,
    countryCodeNotIn: params.countryCodeNotIn?.length ? params.countryCodeNotIn : undefined,
    statusIn: params.statusIn?.length ? params.statusIn : undefined,
    statusNotIn: excluded?.length ? excluded : undefined,
    otherStatusOnly,
    excludeMutedIps: params.excludeMutedIps || undefined,
  }
}

export async function fetchAccessLogs(params: AccessLogsParams): Promise<AccessLogsPage> {
  const { data } = await api.get<AccessLogsPage>("/access-logs/", {
    params: {
      ...accessLogFilterQuery(params),
      currentPage: params.currentPage ?? 1,
      pageSize: params.pageSize ?? 50,
      orderBy: params.sortField ? SORT_FIELD_TO_COLUMN[params.sortField] : undefined,
      sortOrder: params.sortField ? (params.sortOrder ?? "desc") : undefined,
    },
  })
  const {
    currentPage: _page,
    pageSize: _size,
    sortField: _sort,
    sortOrder: _order,
    ...sent
  } = params
  return { ...data, sent }
}

/** Lines per hour or day under the list's filters; the buckets add up to the list's total. */
export async function fetchAccessLogTimeline(
  params: AccessLogFilterParams,
  granularity?: "hourly" | "daily",
): Promise<AccessLogTimeline> {
  const { data } = await api.get<AccessLogTimeline>("/access-logs/timeline", {
    params: { ...accessLogFilterQuery(params), tz: BROWSER_TZ, granularity },
  })
  return data
}

export interface CountryFacet {
  /** ISO-3166 alpha-2 code, e.g. "NO". */
  code: string
  /** Display name, e.g. "Norway". */
  name: string
}

export interface AccessLogFacets {
  /** Sorted by name. */
  countries: CountryFacet[]
  /** Sorted alphabetically. */
  cities: string[]
  /** Sorted alphabetically. */
  hosts: string[]
  /** Sorted alphabetically. */
  servers: string[]
  /** Sorted alphabetically. */
  logFormats: string[]
  /** Sorted by organization, unnamed last. */
  asns: AsnFacet[]
}

/** Distinct country/city/host/server/log-format/ASN values present in the data, for the filter dropdowns. */
export async function fetchAccessLogFacets(): Promise<AccessLogFacets> {
  const { data } = await api.get<AccessLogFacets>("/access-logs/facets")
  return data
}

/** Countries, cities, hosts, servers and networks whose name holds `query`, busiest first. */
export async function fetchFilterValueMatches(
  query: string,
  limit: number,
  signal?: AbortSignal,
): Promise<FilterValueMatches> {
  const { data } = await api.get<FilterValueMatches>("/access-logs/facets/search", {
    params: { q: query, limit },
    signal,
  })
  return data
}

// ============================================================================
// Access log debug (raw/malformed lines)
// ============================================================================

export type { RawLineField, RawLineFields } from "@/generated/api/types.gen"
export type {
  AccessLogTimeline,
  ErrorLogTimeline,
  ErrorTimelineMarker,
  TimelineBucket,
} from "@/generated/api/types.gen"

export interface AccessLogDebugEntry {
  id: number
  createdAt: string
  rawLine: string
  isMalformed: boolean
  accessLogId: number | null
  parseError: string | null
  /** The format that parsed the line. Null on rows from before it was recorded. */
  logFormat: string | null
  /** Denormalized access-log fields; null when the line never parsed into a log. */
  timestamp: string | null
  ipAddress: string | null
  method: string | null
  url: string | null
  host: string | null
  statusCode: number | null
  countryCode: string | null
  countryName: string | null
  city: string | null
  userAgent: string | null
  /** The raw line as fields when it is a JSON object, else null. */
  rawFields: RawLineFields | null
}

export interface AccessLogDebugPage {
  items: AccessLogDebugEntry[]
  total: number
  limit: number
  offset: number
}

/** Columns the debug table can sort by (must match the backend allowlist). */
export type AccessLogDebugSortField =
  | "createdAt"
  | "isMalformed"
  | "parseError"
  | "logFormat"
  | "timestamp"
  | "statusCode"
  | "ipAddress"
  | "host"
  | "countryCode"
  | "city"

/** camelCase sort key -> backend snake_case column name for `orderBy`. */
const DEBUG_SORT_FIELD_TO_COLUMN: Record<AccessLogDebugSortField, string> = {
  createdAt: "created_at",
  isMalformed: "is_malformed",
  parseError: "parse_error",
  logFormat: "log_format",
  timestamp: "timestamp",
  statusCode: "status_code",
  ipAddress: "ip_address",
  host: "host",
  countryCode: "country_code",
  city: "city",
}

export interface AccessLogDebugParams {
  fromTimestamp: string
  toTimestamp: string
  currentPage?: number
  pageSize?: number
  /** Free-text search across raw_line / parse_error. */
  searchString?: string
  /** Exact IP match(es) on the debug row's denormalized ip_address. */
  ipAddressIn?: string[]
  /** Exact ISO-3166 alpha-2 country code match(es); unlinked rows are excluded. */
  countryCodeIn?: string[]
  /** Exact city match(es); unlinked rows are excluded. */
  cityIn?: string[]
  /** true = malformed only, false = well-formed only, undefined = all. */
  malformed?: boolean
  sortField?: AccessLogDebugSortField
  sortOrder?: SortOrder
  /** Country codes to leave out; rows with no country stay. */
  countryCodeNotIn?: string[]
  /** Cities to leave out; rows with no city stay. */
  cityNotIn?: string[]
}

/** One stored raw line by id and storage time, for a link to its record. */
export async function fetchAccessLogDebugLine(
  id: number,
  at: string,
): Promise<AccessLogDebugEntry> {
  const { data } = await api.get<AccessLogDebugEntry>(`/access-log-debug/${id}`, { params: { at } })
  return data
}

export async function fetchAccessLogDebug(
  params: AccessLogDebugParams,
): Promise<AccessLogDebugPage> {
  const { data } = await api.get<AccessLogDebugPage>("/access-log-debug/", {
    params: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
      currentPage: params.currentPage ?? 1,
      pageSize: params.pageSize ?? 50,
      searchString: params.searchString || undefined,
      ipAddressIn: params.ipAddressIn?.length ? params.ipAddressIn : undefined,
      countryCodeIn: params.countryCodeIn?.length ? params.countryCodeIn : undefined,
      cityIn: params.cityIn?.length ? params.cityIn : undefined,
      malformed: params.malformed,
      orderBy: params.sortField ? DEBUG_SORT_FIELD_TO_COLUMN[params.sortField] : undefined,
      sortOrder: params.sortField ? (params.sortOrder ?? "desc") : undefined,
      countryCodeNotIn: params.countryCodeNotIn?.length ? params.countryCodeNotIn : undefined,
      cityNotIn: params.cityNotIn?.length ? params.cityNotIn : undefined,
    },
  })
  return data
}

export interface ParseErrorCount {
  error: string
  count: number
}

export interface AccessLogDebugStats {
  total: number
  malformed: number
  topParseError: ParseErrorCount | null
}

export async function fetchAccessLogDebugStats(params: {
  fromTimestamp: string
  toTimestamp: string
}): Promise<AccessLogDebugStats> {
  const { data } = await api.get<AccessLogDebugStats>("/access-log-debug/stats", {
    params: {
      fromTimestamp: params.fromTimestamp,
      toTimestamp: params.toTimestamp,
    },
  })
  return data
}

// ============================================================================
// Utility Functions
// ============================================================================

export { formatNumber } from "@/lib/format-number"

/**
 * Format bytes to human-readable string (KB, MB, GB).
 */
export function formatBytes(bytes: number): string {
  if (bytes === 0) return "0 B"
  const k = 1024
  const sizes = ["B", "KB", "MB", "GB", "TB", "PB", "EB"]
  const i = Math.min(Math.floor(Math.log(bytes) / Math.log(k)), sizes.length - 1)
  if (i <= 0) return `${Math.round(bytes)} B`
  return `${(bytes / Math.pow(k, i)).toFixed(1)} ${sizes[i]}`
}

/**
 * Format milliseconds to human-readable string.
 */
export function formatDuration(ms: number): string {
  if (ms < 1) return `${(ms * 1000).toFixed(0)}μs`
  if (ms < 1000) return `${ms.toFixed(0)}ms`
  return `${(ms / 1000).toFixed(2)}s`
}

/**
 * Format percentage with sign.
 */
export function formatPercent(value: number | string | null | undefined): string {
  if (value === null || value === undefined) return "-"
  const num = typeof value === "string" ? parseFloat(value) : value
  if (isNaN(num)) return "-"
  const sign = num >= 0 ? "+" : ""
  return `${sign}${num.toFixed(1)}%`
}

/**
 * Get ISO date string for N days ago (YYYY-MM-DD).
 */
export function getDateDaysAgo(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return date.toISOString().split("T")[0]
}

/**
 * Get full ISO timestamp for N minutes ago.
 */
export function getTimestampMinutesAgo(minutes: number): string {
  const date = new Date()
  date.setTime(date.getTime() - minutes * 60 * 1000)
  return date.toISOString()
}

/**
 * Get today's date string (YYYY-MM-DD).
 */
export function getTodayDate(): string {
  return new Date().toISOString().split("T")[0]
}

/**
 * Get current ISO timestamp.
 */
export function getNowTimestamp(): string {
  return new Date().toISOString()
}

// ============================================================================
// Time Range Types & Utilities
// ============================================================================

export type TimeRangeValue =
  | "5m"
  | "15m"
  | "30m"
  | "1h"
  | "2h"
  | "3h"
  | "6h"
  | "12h"
  | "24h"
  | "7d"
  | "14d"
  | "30d"
  | "90d"
  | "180d"
  | "365d"
  // Grafana-style presets
  | "today"
  | "this_week"
  | "this_month"
  | "yesterday"
  | "last_week"
  | "last_month"
  | "custom"

export interface CustomTimeRange {
  from: string // ISO timestamp
  to: string
}

export interface TimeRangePreset {
  label: string
  value: TimeRangeValue
  minutes: number
}

export const TIME_RANGE_PRESETS: TimeRangePreset[] = [
  { label: "5m", value: "5m", minutes: 5 },
  { label: "15m", value: "15m", minutes: 15 },
  { label: "30m", value: "30m", minutes: 30 },
  { label: "1h", value: "1h", minutes: 60 },
  { label: "2h", value: "2h", minutes: 120 },
  { label: "3h", value: "3h", minutes: 180 },
  { label: "6h", value: "6h", minutes: 360 },
  { label: "12h", value: "12h", minutes: 720 },
  { label: "24h", value: "24h", minutes: 1440 },
  { label: "7d", value: "7d", minutes: 10080 },
  { label: "14d", value: "14d", minutes: 20160 },
  { label: "30d", value: "30d", minutes: 43200 },
  { label: "90d", value: "90d", minutes: 129600 },
  { label: "180d", value: "180d", minutes: 259200 },
  { label: "365d", value: "365d", minutes: 525600 },
  // Grafana-style presets (computed dynamically)
  { label: "Today", value: "today", minutes: -1 },
  { label: "Yesterday", value: "yesterday", minutes: -1 },
  { label: "This week", value: "this_week", minutes: -1 },
  { label: "Last week", value: "last_week", minutes: -1 },
  { label: "This month", value: "this_month", minutes: -1 },
  { label: "Last month", value: "last_month", minutes: -1 },
]

export interface PollIntervalOption {
  label: string
  value: number // milliseconds, 0 = off
}

export const CHART_GRANULARITY_OPTIONS: { label: string; value: ChartGranularity }[] = [
  { label: "Auto", value: "auto" },
  { label: "Hourly", value: "hourly" },
  { label: "Daily", value: "daily" },
]

export const POLL_INTERVAL_OPTIONS: PollIntervalOption[] = [
  { label: "Off", value: 0 },
  { label: "5s", value: 5000 },
  { label: "10s", value: 10000 },
  { label: "30s", value: 30000 },
  { label: "1m", value: 60000 },
  { label: "5m", value: 300000 },
]

/**
 * Parse a time range value and return start/end ISO timestamps.
 * Always returns full ISO timestamps for backend compatibility.
 * Handles both relative (5m, 7d) and Grafana-style (today, this_week) presets.
 */
export function parseTimeRange(
  range: TimeRangeValue,
  referenceTime?: number,
  customRange?: CustomTimeRange | null,
): { startDate: string; endDate: string } {
  if (range === "custom" && customRange) {
    return { startDate: customRange.from, endDate: customRange.to }
  }

  const now = referenceTime ? new Date(referenceTime) : new Date()

  // Handle Grafana-style computed ranges
  switch (range) {
    case "today": {
      const start = new Date(now)
      start.setHours(0, 0, 0, 0)
      return { startDate: start.toISOString(), endDate: now.toISOString() }
    }
    case "yesterday": {
      const start = new Date(now)
      start.setDate(start.getDate() - 1)
      start.setHours(0, 0, 0, 0)
      const end = new Date(start)
      end.setHours(23, 59, 59, 999)
      return { startDate: start.toISOString(), endDate: end.toISOString() }
    }
    case "this_week": {
      const start = new Date(now)
      const dayOfWeek = start.getDay()
      const diff = dayOfWeek === 0 ? 6 : dayOfWeek - 1 // Monday = 0
      start.setDate(start.getDate() - diff)
      start.setHours(0, 0, 0, 0)
      return { startDate: start.toISOString(), endDate: now.toISOString() }
    }
    case "last_week": {
      const start = new Date(now)
      const dayOfWeek = start.getDay()
      const diff = dayOfWeek === 0 ? 6 : dayOfWeek - 1
      start.setDate(start.getDate() - diff - 7) // Go back to last Monday
      start.setHours(0, 0, 0, 0)
      const end = new Date(start)
      end.setDate(end.getDate() + 6)
      end.setHours(23, 59, 59, 999)
      return { startDate: start.toISOString(), endDate: end.toISOString() }
    }
    case "this_month": {
      const start = new Date(now.getFullYear(), now.getMonth(), 1, 0, 0, 0, 0)
      return { startDate: start.toISOString(), endDate: now.toISOString() }
    }
    case "last_month": {
      const start = new Date(now.getFullYear(), now.getMonth() - 1, 1, 0, 0, 0, 0)
      const end = new Date(now.getFullYear(), now.getMonth(), 0, 23, 59, 59, 999)
      return { startDate: start.toISOString(), endDate: end.toISOString() }
    }
  }

  // Handle relative time ranges (5m, 7d, etc.)
  const preset = TIME_RANGE_PRESETS.find((p) => p.value === range)
  if (!preset || preset.minutes < 0) {
    // Default to 7 days if invalid range
    const start = new Date(now)
    start.setDate(start.getDate() - 7)
    return { startDate: start.toISOString(), endDate: now.toISOString() }
  }

  const start = new Date(now.getTime() - preset.minutes * 60 * 1000)

  return {
    startDate: start.toISOString(),
    endDate: now.toISOString(),
  }
}

/** The chart buckets a page draws: the user's pick, or the Auto rule for the range. */
export function resolveChartGranularity(
  granularity: ChartGranularity,
  range: TimeRangeValue,
  customRange?: CustomTimeRange | null,
): "hourly" | "daily" {
  if (granularity !== "auto") return granularity
  const { startDate, endDate } = parseTimeRange(range, Date.now(), customRange)
  return autoChartGranularity(Date.parse(startDate), Date.parse(endDate))
}

/**
 * Get the appropriate granularity for a time range.
 * Shorter ranges use hourly, longer ranges use daily.
 */
export function getGranularityForRange(range: TimeRangeValue): "hourly" | "daily" {
  const preset = TIME_RANGE_PRESETS.find((p) => p.value === range)
  if (!preset) return "daily"
  // Use hourly for ranges <= 24 hours
  return preset.minutes <= 1440 ? "hourly" : "daily"
}
