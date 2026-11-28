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

// Session storage lasts as long as the tab's history, so a reload still
// knows which record entries changed.
const REPLACED_STORAGE_KEY = "geometrikks-replaced-record-entries"
const REPLACED_LIMIT = 200

function loadReplaced(): Map<string, string | null> {
  try {
    const raw = sessionStorage.getItem(REPLACED_STORAGE_KEY)
    return new Map(raw ? (JSON.parse(raw) as [string, string | null][]) : [])
  } catch {
    return new Map()
  }
}

function saveReplaced(replaced: Map<string, string | null>): void {
  try {
    sessionStorage.setItem(REPLACED_STORAGE_KEY, JSON.stringify([...replaced]))
  } catch {
    // Storage may be blocked; the map still works until a reload.
  }
}

export function createRecordReturns(history: RouterHistory) {
  // A replace gives an entry a new key. Each replaced record entry maps to
  // its new key, or to null once it shows another record or none, as when
  // another row takes a docked record's entry.
  const replaced = loadReplaced()
  let last = history.location

  /** The link back, or undefined once the entry below no longer shows that
   *  record. Forward onto an inspector entry can find it changed. */
  function resolve(from: RecordReturn | undefined): RecordReturn | undefined {
    let key: string | null | undefined = from?.key
    const seen = new Set<string>()
    while (key && replaced.has(key) && !seen.has(key)) {
      seen.add(key)
      key = replaced.get(key)
    }
    return key ? from : undefined
  }

  return {
    resolve,
    start() {
      last = history.location
      return history.subscribe(({ location, action }) => {
        const previous = last
        last = history.location
        if (action.type !== "REPLACE") {
          // The map is lost on a reload, so a link that went stale leaves
          // the entry for good when Back or Forward lands on it.
          const from = location.state.fromRecord
          if (action.type === "PUSH" || !from || resolve(from)) return
          queueMicrotask(() => {
            if (history.location.state.__TSR_key !== location.state.__TSR_key) return
            history.replace(
              location.href,
              { ...location.state, fromRecord: undefined },
              { ignoreBlocker: true },
            )
          })
          return
        }
        // Another subscriber replaced the entry again before this one heard
        // of it; that later replace arrives with the right previous entry.
        if (location.state.__TSR_key !== history.location.state.__TSR_key) return
        const previousKey = previous.state.__TSR_key
        const record = shownRecord(previous)
        if (previousKey && record !== null) {
          const same = shownRecord(location) === record
          replaced.set(previousKey, same ? (location.state.__TSR_key ?? null) : null)
          while (replaced.size > REPLACED_LIMIT) replaced.delete(replaced.keys().next().value!)
          saveReplaced(replaced)
        }
        // Sorting, paging or a filter replaces the inspector's entry without
        // state, while the record entry below it stays.
        const from = previous.state.fromRecord
        if (
          resolve(from) &&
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
