/** Searches for links between Error Logs and Access Logs. Each builds the
 *  target's search from nothing, so one page's params never leak into the
 *  other. Pure module, like the search codecs. */
import type { AccessStatusMatch } from "@/lib/api"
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
