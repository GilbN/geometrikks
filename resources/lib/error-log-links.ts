/** Links between Error Logs and Access Logs, and the helpers that decide what
 *  the cross-page card and the Status error source lists show. Each search
 *  builder starts from nothing, so one page's params never leak into the
 *  other. Pure module, like the search codecs. */
import type { LedTone } from "@/components/settings/status-led"
import type { AccessStatusMatch, ErrorSourceStatsView } from "@/lib/api"
import type { AccessLogsSearch } from "@/lib/access-logs-search"
import type { ErrorLogsSearch } from "@/lib/error-logs-search"
import { lineRecord } from "@/lib/record-search"
import { arrayParam } from "@/lib/url-filters"

function withoutUndefined<T extends object>(search: T): T {
  return Object.fromEntries(Object.entries(search).filter(([, value]) => value !== undefined)) as T
}

function single(value: string | undefined): string[] | undefined {
  return value === undefined ? undefined : [value]
}

export function errorLineSearch(line: { id: number; timestamp: string }): ErrorLogsSearch {
  return { tab: "lines", ...lineRecord({ id: line.id, at: line.timestamp }) }
}

export function errorProblemSearch(key: string, ip?: string): ErrorLogsSearch {
  return withoutUndefined({ record: key, ip: single(ip) })
}

export function errorLinesSearch(filters: { problem?: string; ip?: string }): ErrorLogsSearch {
  return withoutUndefined({
    tab: "lines" as const,
    problem: single(filters.problem),
    ip: single(filters.ip),
  })
}

/** Access Logs filtered to the requests behind one status of a problem. */
export function accessLogsForStatusSearch(
  match: AccessStatusMatch,
  ip?: string[],
): AccessLogsSearch {
  return withoutUndefined({
    status: [match.status],
    server: arrayParam(match.servers),
    // Null when a matched row has no stored host: a host filter would hide it.
    host: match.hosts === null ? undefined : arrayParam(match.hosts),
    ip: arrayParam(ip),
  })
}

export function accessRecordSearch(row: { id: number; timestamp: string }): AccessLogsSearch {
  return { ...lineRecord({ id: row.id, at: row.timestamp }) }
}

// Without the `never` keys, a search held in a variable with the other page's
// filters still fits structurally, and the target page ignores those filters.
type OnlyKeysOf<Own, Other> = Own & { [K in Exclude<keyof Other, keyof Own>]?: never }

/** Each cross link opens one of the two log pages with that page's search. */
export interface OpenOnRoute {
  (to: "/error-logs", search: OnlyKeysOf<ErrorLogsSearch, AccessLogsSearch>): void
  (to: "/access-logs", search: OnlyKeysOf<AccessLogsSearch, ErrorLogsSearch>): void
}

/** The search a cross link navigates with. The inspector always closes, even
 *  for a search built from a page that had it open: on a phone it would cover
 *  the record the link opens. */
export function crossRouteSearch<T extends object>(
  search: T,
): Omit<T, "inspect"> & { inspect: undefined } {
  return { ...search, inspect: undefined }
}

/** Only a 4xx or 5xx request can have an error line behind it, and only an
 *  instance that shows Error Logs has lines to match. */
export function shouldFetchErrorMatch(status: number, visible: boolean): boolean {
  return visible && status >= 400 && status <= 599
}

/** The match to show, or null. A failed refetch keeps the cached match in the query, but its
 *  count and links may be out of date, so the card goes until a refetch succeeds. */
export function visibleErrorMatch<Match>(query: {
  data: { match: Match | null } | undefined
  isError: boolean
}): Match | null {
  return query.isError ? null : (query.data?.match ?? null)
}

type ErrorSourceState = Pick<ErrorSourceStatsView, "available" | "reason">

/** Green while the file can be read, else the tone the access sources use on
 *  that surface: amber on the desktop board, red in the phone drawer. */
export function errorSourceTone(source: ErrorSourceState, surface: "board" | "drawer"): LedTone {
  if (source.available) return "emerald"
  return surface === "board" ? "amber" : "red"
}

/** An error source's state in words, lowercase like the access sources'. A
 *  failed GeoIP reload also reports `failed` while the tails keep reading, so
 *  that copy must not say ingestion stopped. */
export function errorSourceLabel(source: ErrorSourceState): string {
  if (source.available) return "available"
  switch (source.reason) {
    case "missing":
      return "missing"
    case "unreadable":
      return "not readable"
    case "paused":
      return "waiting for the database"
    case "failed":
      return "failed, see the server log"
    default:
      return "unavailable"
  }
}
