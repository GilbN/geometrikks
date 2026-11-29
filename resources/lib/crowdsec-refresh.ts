import type { QueryClient } from "@tanstack/react-query"

/** Queries that read many alerts: alerts per day (up to 2000), a whole day
 *  of alert history (up to ten pages), its cut-off check and its scenario
 *  counts. A ban or unban
 *  refreshes them without waiting, or the dialog or the row controls would
 *  stay pending long after the ban landed. */
function slowCrowdsecQuery(queryKey: readonly unknown[]): boolean {
  const [, name, params] = queryKey
  if (name === "alerts-per-day" || name === "alerts-probe") return true
  return (
    (name === "alerts" || name === "alert-scenarios") &&
    typeof params === "object" &&
    params !== null &&
    "fromTimestamp" in params
  )
}

/** The CrowdSec queries a ban or unban waits on. */
export const AWAITED_CROWDSEC_QUERIES = {
  queryKey: ["crowdsec"],
  predicate: (query: { queryKey: readonly unknown[] }) => !slowCrowdsecQuery(query.queryKey),
} as const

/** Refreshes every CrowdSec query after a ban or unban. The returned promise
 *  covers only AWAITED_CROWDSEC_QUERIES. */
export function refreshCrowdsecAfterWrite(queryClient: QueryClient): Promise<void> {
  void queryClient.invalidateQueries({
    queryKey: ["crowdsec"],
    predicate: (query) => slowCrowdsecQuery(query.queryKey),
  })
  return queryClient.invalidateQueries(AWAITED_CROWDSEC_QUERIES)
}
