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
export const LINE_SORTS = ["timestamp", "level", "host", "clientIp", "upstream", "server"] as const
export const LINE_PAGE_SIZES = ACCESS_LOGS_PAGE_SIZES

export type ProblemSort = (typeof PROBLEM_SORTS)[number]
export type LineSort = (typeof LINE_SORTS)[number]

const PAGE_SIZES: ReadonlySet<number> = new Set([...PROBLEM_PAGE_SIZES, ...LINE_PAGE_SIZES])

// Absent keys mean "default", so a clean state gives a clean URL. Sort and
// page size take either tab's values here; tabParams() drops the other tab's.
export const errorLogsSearchSchema = z.object({
  tab: z.enum(ERROR_LOGS_TABS).optional().catch(undefined),
  q: z.string().optional().catch(undefined),
  level: z.array(z.string()).optional().catch(undefined),
  host: z.array(z.string()).optional().catch(undefined),
  server: z.array(z.string()).optional().catch(undefined),
  ip: z.array(z.string()).optional().catch(undefined),
  ipx: z.array(z.string()).optional().catch(undefined),
  upstream: z.array(z.string()).optional().catch(undefined),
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
  hosts: string[]
  servers: string[]
  ips: string[]
  ipsExclude: string[]
  upstreams: string[]
  problems: string[]
}

export const EMPTY_ERROR_LOG_FILTERS: ErrorLogFilterState = {
  search: "",
  levels: [],
  hosts: [],
  servers: [],
  ips: [],
  ipsExclude: [],
  upstreams: [],
  problems: [],
}

/** The Problem picker's options load once a picker asked for them, or while a problem filter is
 *  set, so the chip can name its problem. */
export function problemOptionsEnabled(
  optionsWanted: boolean,
  filters: ErrorLogFilterState,
): boolean {
  return optionsWanted || filters.problems.length > 0
}

export function decodeErrorLogsSearch(search: ErrorLogsSearch): ErrorLogFilterState {
  return {
    search: search.q ?? "",
    levels: search.level ?? [],
    hosts: search.host ?? [],
    servers: search.server ?? [],
    ips: search.ip ?? [],
    ipsExclude: search.ipx ?? [],
    upstreams: search.upstream ?? [],
    problems: search.problem ?? [],
  }
}

export function encodeErrorLogFilters(filters: ErrorLogFilterState): Partial<ErrorLogsSearch> {
  return {
    q: filters.search || undefined,
    level: arrayParam(filters.levels),
    host: arrayParam(filters.hosts),
    server: arrayParam(filters.servers),
    ip: arrayParam(filters.ips),
    ipx: arrayParam(filters.ipsExclude),
    upstream: arrayParam(filters.upstreams),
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

/** The docked problem's key. On Lines the record is a line, which the Problems panel can still
 *  read while it unmounts after a tab change. */
export function problemRecordKey(search: {
  tab?: unknown
  record?: number | string
}): string | null {
  if (search.tab === "lines" || search.record === undefined) return null
  return String(search.record)
}
