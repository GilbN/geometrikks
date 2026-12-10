/** URL codec for the Error Logs page, plus the route's search schema.
 *  Pure module: vitest runs without a DOM, so no router imports here. */
import { z } from "zod"
import { ACCESS_LOGS_PAGE_SIZES } from "@/lib/access-logs-search"
import { NO_RECORD, recordSearchShape } from "@/lib/record-search"
import { arrayParam } from "@/lib/url-filters"

export const ERROR_LOGS_TABS = ["problems", "lines"] as const
export type ErrorLogsTab = (typeof ERROR_LOGS_TABS)[number]

export const PROBLEM_SORTS = ["lastSeen", "lines"] as const
export const PROBLEM_PAGE_SIZES = [25, 50, 100] as const
export const LINE_SORTS = [
  "timestamp",
  "level",
  "method",
  "url",
  "host",
  "clientIp",
  "upstream",
  "server",
] as const
export const LINE_PAGE_SIZES = ACCESS_LOGS_PAGE_SIZES
export const HTTP_VERSIONS = ["HTTP/1.0", "HTTP/1.1", "HTTP/2.0", "HTTP/3.0"] as const

export function parseConnectionInput(raw: string): number | null {
  const digits = raw.trim().replace(/^\*/, "")
  if (!/^\d+$/.test(digits)) return null
  const value = Number(digits)
  return Number.isSafeInteger(value) && value >= 0 ? value : null
}

export function isValidConnectionFilter(raw: string): boolean {
  return parseConnectionInput(raw) !== null
}

export function connectionFilterHint(raw: string): string | null {
  if (!raw.trim() || isValidConnectionFilter(raw)) return null
  return "Enter a connection number such as 91402 or *91402."
}

export type ProblemSort = (typeof PROBLEM_SORTS)[number]
export type LineSort = (typeof LINE_SORTS)[number]

const PAGE_SIZES: ReadonlySet<number> = new Set([...PROBLEM_PAGE_SIZES, ...LINE_PAGE_SIZES])

// Absent keys mean "default", so a clean state gives a clean URL. Sort and
// page size take either tab's values here; tabParams() drops the other tab's.
export const errorLogsSearchSchema = z.object({
  tab: z.enum(ERROR_LOGS_TABS).optional().catch(undefined),
  q: z.string().optional().catch(undefined),
  level: z.array(z.string()).optional().catch(undefined),
  levelx: z.array(z.string()).optional().catch(undefined),
  logFormat: z.array(z.string()).optional().catch(undefined),
  logFormatx: z.array(z.string()).optional().catch(undefined),
  context: z.array(z.string()).optional().catch(undefined),
  contextx: z.array(z.string()).optional().catch(undefined),
  method: z.array(z.string()).optional().catch(undefined),
  httpVersion: z.array(z.string()).optional().catch(undefined),
  host: z.array(z.string()).optional().catch(undefined),
  hostx: z.array(z.string()).optional().catch(undefined),
  serverName: z.array(z.string()).optional().catch(undefined),
  serverNamex: z.array(z.string()).optional().catch(undefined),
  server: z.array(z.string()).optional().catch(undefined),
  serverx: z.array(z.string()).optional().catch(undefined),
  ip: z.array(z.string()).optional().catch(undefined),
  ipx: z.array(z.string()).optional().catch(undefined),
  country: z.array(z.string()).optional().catch(undefined),
  city: z.array(z.string()).optional().catch(undefined),
  asn: z.array(z.number().int()).optional().catch(undefined),
  asnx: z.array(z.number().int()).optional().catch(undefined),
  upstream: z.array(z.string()).optional().catch(undefined),
  upstreamx: z.array(z.string()).optional().catch(undefined),
  connection: z
    .array(z.number().int().min(0).max(Number.MAX_SAFE_INTEGER))
    .optional()
    .catch(undefined),
  problem: z.array(z.string()).optional().catch(undefined),
  page: z.number().int().min(1).optional().catch(undefined),
  pageSize: z
    .number()
    .refine((size) => PAGE_SIZES.has(size))
    .optional()
    .catch(undefined),
  sort: z
    .enum([...PROBLEM_SORTS, ...LINE_SORTS])
    .optional()
    .catch(undefined),
  order: z.enum(["asc", "desc"]).optional().catch(undefined),
  ...recordSearchShape,
})

export type ErrorLogsSearch = z.infer<typeof errorLogsSearchSchema>

export interface ErrorLogFilterState {
  search: string
  levels: string[]
  levelsExclude: string[]
  logFormats: string[]
  logFormatsExclude: string[]
  contexts: string[]
  contextsExclude: string[]
  methods: string[]
  httpVersions: string[]
  hosts: string[]
  hostsExclude: string[]
  serverNames: string[]
  serverNamesExclude: string[]
  servers: string[]
  serversExclude: string[]
  ips: string[]
  ipsExclude: string[]
  countryCodes: string[]
  cities: string[]
  asns: number[]
  asnsExclude: number[]
  upstreams: string[]
  upstreamsExclude: string[]
  connections: number[]
  problems: string[]
}

export const EMPTY_ERROR_LOG_FILTERS: ErrorLogFilterState = {
  search: "",
  levels: [],
  levelsExclude: [],
  logFormats: [],
  logFormatsExclude: [],
  contexts: [],
  contextsExclude: [],
  methods: [],
  httpVersions: [],
  hosts: [],
  hostsExclude: [],
  serverNames: [],
  serverNamesExclude: [],
  servers: [],
  serversExclude: [],
  ips: [],
  ipsExclude: [],
  countryCodes: [],
  cities: [],
  asns: [],
  asnsExclude: [],
  upstreams: [],
  upstreamsExclude: [],
  connections: [],
  problems: [],
}

export function decodeErrorLogsSearch(search: ErrorLogsSearch): ErrorLogFilterState {
  return {
    search: search.q ?? "",
    levels: search.level ?? [],
    levelsExclude: search.levelx ?? [],
    logFormats: search.logFormat ?? [],
    logFormatsExclude: search.logFormatx ?? [],
    contexts: search.context ?? [],
    contextsExclude: search.contextx ?? [],
    methods: search.method ?? [],
    httpVersions: search.httpVersion ?? [],
    hosts: search.host ?? [],
    hostsExclude: search.hostx ?? [],
    serverNames: search.serverName ?? [],
    serverNamesExclude: search.serverNamex ?? [],
    servers: search.server ?? [],
    serversExclude: search.serverx ?? [],
    ips: search.ip ?? [],
    ipsExclude: search.ipx ?? [],
    countryCodes: search.country ?? [],
    cities: search.city ?? [],
    asns: search.asn ?? [],
    asnsExclude: search.asnx ?? [],
    upstreams: search.upstream ?? [],
    upstreamsExclude: search.upstreamx ?? [],
    connections: search.connection ?? [],
    problems: search.problem ?? [],
  }
}

export function encodeErrorLogFilters(filters: ErrorLogFilterState): Partial<ErrorLogsSearch> {
  return {
    q: filters.search || undefined,
    level: arrayParam(filters.levels),
    levelx: arrayParam(filters.levelsExclude),
    logFormat: arrayParam(filters.logFormats),
    logFormatx: arrayParam(filters.logFormatsExclude),
    context: arrayParam(filters.contexts),
    contextx: arrayParam(filters.contextsExclude),
    method: arrayParam(filters.methods),
    httpVersion: arrayParam(filters.httpVersions),
    host: arrayParam(filters.hosts),
    hostx: arrayParam(filters.hostsExclude),
    serverName: arrayParam(filters.serverNames),
    serverNamex: arrayParam(filters.serverNamesExclude),
    server: arrayParam(filters.servers),
    serverx: arrayParam(filters.serversExclude),
    ip: arrayParam(filters.ips),
    ipx: arrayParam(filters.ipsExclude),
    country: arrayParam(filters.countryCodes),
    city: arrayParam(filters.cities),
    asn: arrayParam(filters.asns),
    asnx: arrayParam(filters.asnsExclude),
    upstream: arrayParam(filters.upstreams),
    upstreamx: arrayParam(filters.upstreamsExclude),
    connection: arrayParam(filters.connections),
    problem: arrayParam(filters.problems),
  }
}

/** Every filter change sends either tab back to its first page and closes the
 *  record, which the new scope may not hold. */
export const ERROR_LOGS_RESET_ON_CHANGE: Partial<ErrorLogsSearch> = {
  page: undefined,
  ...NO_RECORD,
}

function includes<T extends string | number>(allowed: readonly T[], value: unknown): value is T {
  return (allowed as readonly unknown[]).includes(value)
}

/** The sort, order and page size that apply on the URL's tab. Problems sort
 *  one way only, so an order applies on Lines alone. */
export function tabParams(search: ErrorLogsSearch): {
  sort?: string
  order?: "asc" | "desc"
  pageSize?: number
} {
  const lines = search.tab === "lines"
  const sorts = lines ? LINE_SORTS : PROBLEM_SORTS
  const pageSizes: readonly number[] = lines ? LINE_PAGE_SIZES : PROBLEM_PAGE_SIZES
  const sortAllowed = search.sort === undefined || includes(sorts, search.sort)
  return {
    sort: sortAllowed ? search.sort : undefined,
    order: lines && sortAllowed ? search.order : undefined,
    pageSize: includes(pageSizes, search.pageSize) ? search.pageSize : undefined,
  }
}

/** The search patch that moves to `tab`. Filters stay as they are. */
export function switchTab(tab: ErrorLogsTab): Partial<ErrorLogsSearch> {
  return {
    tab: tab === "problems" ? undefined : tab,
    sort: undefined,
    order: undefined,
    page: undefined,
    pageSize: undefined,
    ...NO_RECORD,
  }
}

/** Removes any value present in `picked` from `opposite`, returning undefined when empty. */
export function stripOverlap<T>(
  opposite: readonly T[] | undefined,
  picked: readonly T[] | undefined,
): T[] | undefined {
  if (!opposite?.length || !picked?.length) return arrayParam(opposite ? [...opposite] : undefined)
  const chosen = new Set(picked)
  return arrayParam(opposite.filter((value) => !chosen.has(value)))
}

/** Updates one side of an include/exclude filter pair while stripping overlapping values from the other. */
export function setDisjointPair<T>(
  include: readonly T[],
  exclude: readonly T[],
  mode: "include" | "exclude",
  values: T[],
): [T[], T[]] {
  const chosen = new Set(values)
  return mode === "include"
    ? [values, exclude.filter((entry) => !chosen.has(entry))]
    : [include.filter((entry) => !chosen.has(entry)), values]
}

/** The docked problem's key. On Lines the record is a line, which the Problems panel can still
 *  read while it unmounts after a tab change. */
export function problemRecordKey(search: {
  tab?: unknown
  record?: number | string
}): string | null {
  if (search.tab === "lines" || search.record === undefined) return null
  return String(search.record)
}
