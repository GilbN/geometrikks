/**
 * Asks a table to search for an IP, range or scenario: the Security
 * decisions search (on its current origins, or on all of them), the alerts IP
 * filter, the AbuseIPDB reports search or the Debug Logs IP filter. Those boxes are table state, so a request made before
 * the table mounts waits here until the table takes it.
 */
import { useEffect } from "react"

export type TableSearchTarget = "decisions" | "decisions-all" | "alerts" | "reports" | "debug-logs"

/** A request the table has not taken lapses, so it can't fill the box on a later visit. */
const LAPSE_MS = 15_000
const EVENT = "request"
const events = new EventTarget()
const requests = new Map<TableSearchTarget, { query: string; at: number }>()

export function requestTableSearch(target: TableSearchTarget, query: string): void {
  requests.set(target, { query, at: Date.now() })
  events.dispatchEvent(new Event(EVENT))
}

/** The waiting request for `target`, which it clears. */
export function takeTableSearch(target: TableSearchTarget, now = Date.now()): string | null {
  const pending = requests.get(target)
  requests.delete(target)
  return pending && now - pending.at < LAPSE_MS ? pending.query : null
}

/** Calls `search` for a request made before or while the table is mounted.
 *  `search` must be stable, or every render takes the request again. */
export function useTableSearchRequest(
  target: TableSearchTarget,
  search: (query: string) => void,
): void {
  useEffect(() => {
    const take = () => {
      const query = takeTableSearch(target)
      if (query !== null) search(query)
    }
    take()
    events.addEventListener(EVENT, take)
    return () => events.removeEventListener(EVENT, take)
  }, [target, search])
}
