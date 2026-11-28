/**
 * The inspector's link back to the record it took over from. The inspector's
 * history entry carries the record's name and the key of the record's entry,
 * the entry just below.
 */
import type { RouterHistory } from "@tanstack/react-router"

export interface RecordReturn {
  label: string
  key: string
}

declare module "@tanstack/history" {
  interface HistoryState {
    fromRecord?: RecordReturn
  }
}

type HistoryLocation = RouterHistory["location"]

function shownRecord(location: HistoryLocation): string | null {
  const params = new URLSearchParams(location.search)
  const record = params.get("record")
  return record === null ? null : `${location.pathname} ${record} ${params.get("at") ?? ""}`
}

function opensInspector(location: HistoryLocation): boolean {
  return !!new URLSearchParams(location.search).get("inspect")
}

export function createRecordReturns(history: RouterHistory) {
  // A replace gives an entry a new key. Each replaced record entry maps to
  // its new key, or to null once it shows another record or none, as when
  // another row takes a docked record's entry.
  const replaced = new Map<string, string | null>()
  let last = history.location

  return {
    /** The link back, or undefined once the entry below no longer shows that
     *  record. Forward onto an inspector entry can find it changed. */
    resolve(from: RecordReturn | undefined): RecordReturn | undefined {
      let key: string | null | undefined = from?.key
      const seen = new Set<string>()
      while (key && replaced.has(key) && !seen.has(key)) {
        seen.add(key)
        key = replaced.get(key)
      }
      return key ? from : undefined
    },
    start() {
      last = history.location
      return history.subscribe(({ location, action }) => {
        const previous = last
        last = history.location
        if (action.type !== "REPLACE") return
        // Another subscriber replaced the entry again before this one heard
        // of it; that later replace arrives with the right previous entry.
        if (location.state.__TSR_key !== history.location.state.__TSR_key) return
        const previousKey = previous.state.__TSR_key
        const record = shownRecord(previous)
        if (previousKey && record !== null) {
          const same = shownRecord(location) === record
          replaced.set(previousKey, same ? (location.state.__TSR_key ?? null) : null)
        }
        // Sorting, paging or a filter replaces the inspector's entry without
        // state, while the record entry below it stays.
        const from = previous.state.fromRecord
        if (
          from &&
          !location.state.fromRecord &&
          previous.pathname === location.pathname &&
          opensInspector(location)
        ) {
          history.replace(
            location.href,
            { ...location.state, fromRecord: from },
            { ignoreBlocker: true },
          )
        }
      })
    },
  }
}
