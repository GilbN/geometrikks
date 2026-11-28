/**
 * The inspector's link back to the record it took over from. The inspector's
 * history entry carries the record's name, the record, and the position of
 * the record's entry, the entry just below.
 */
import type { RouterHistory } from "@tanstack/react-router"

export interface RecordReturn {
  label: string
  /** The `__TSR_index` of the record's entry. */
  index: number
  record: string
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

/** The link back for an inspector opened from the record `location` shows. */
export function recordReturnFrom(
  location: HistoryLocation,
  label: string,
): RecordReturn | undefined {
  const record = shownRecord(location)
  return record === null ? undefined : { label, index: location.state.__TSR_index, record }
}

// Session storage lasts as long as the tab's history, so a reload still
// knows what each entry shows.
const SHOWN_STORAGE_KEY = "geometrikks-history-records"

function loadShown(): Map<number, string | null> {
  try {
    const raw = sessionStorage.getItem(SHOWN_STORAGE_KEY)
    return new Map(raw ? (JSON.parse(raw) as [number, string | null][]) : [])
  } catch {
    return new Map()
  }
}

function saveShown(shown: Map<number, string | null>): void {
  try {
    sessionStorage.setItem(SHOWN_STORAGE_KEY, JSON.stringify([...shown]))
  } catch {
    // Storage may be blocked; the map still works until a reload.
  }
}

export function createRecordReturns(history: RouterHistory) {
  // The record each history entry shows, by position. A push drops the
  // entries above it, as the browser does, so the map never outgrows the
  // tab's history.
  const shown = loadShown()
  let last = history.location

  function note(location: HistoryLocation, pushed: boolean) {
    const index = location.state.__TSR_index
    if (pushed) for (const above of shown.keys()) if (above > index) shown.delete(above)
    shown.set(index, shownRecord(location))
    saveShown(shown)
  }

  /** The link back, or undefined once the entry below shows another record or
   *  none, as after Back, another row, then Forward. */
  function resolve(from: RecordReturn | undefined): RecordReturn | undefined {
    if (!from) return undefined
    const now = shown.get(from.index)
    return now === undefined || now === from.record ? from : undefined
  }

  return {
    resolve,
    start() {
      last = history.location
      note(last, false)
      return history.subscribe(({ location, action }) => {
        const previous = last
        last = history.location
        if (action.type === "PUSH") return note(location, true)
        if (action.type !== "REPLACE") {
          // A link that went stale leaves its entry when Back or Forward
          // lands on it.
          const from = location.state.fromRecord
          if (!from || resolve(from)) return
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
        note(location, false)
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
