/**
 * Opens and closes a page's record through the URL, the way the IP inspector
 * does with `?inspect=`: opening pushes an entry, so Back closes the record,
 * and a link or a reload opens it again. A record takes the dock from the
 * inspector, and another record replaces a docked one's entry, so one Back
 * still closes the dock.
 */
import { useTimeRange } from "@/lib/time-range-context"
import { useCallback, useLayoutEffect, useMemo, useRef } from "react"
import { useNavigate, useSearch } from "@tanstack/react-router"
import { useIpInspectorDock, useShownRecordRef } from "@/lib/ip-inspector"
import { useOverlayEntry, useOverlayHistory } from "@/lib/overlay-history"
import type { AccessLogsSearch } from "@/lib/access-logs-search"
import { crossRouteSearch, type OpenOnRoute } from "@/lib/error-log-links"
import type { ErrorLogsSearch } from "@/lib/error-logs-search"
import { NO_RECORD, type RecordSearch } from "@/lib/record-search"

const RECORD_OVERLAY = "record"

function useCloseRecord() {
  const navigate = useNavigate()
  const overlays = useOverlayHistory()
  return useCallback(() => {
    if (overlays.backFrom(RECORD_OVERLAY)) return
    void navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({ ...prev, ...NO_RECORD }),
      replace: true,
    })
  }, [navigate, overlays])
}

export function useRecordLink() {
  const navigate = useNavigate()
  const overlays = useOverlayHistory()
  const { logWindow } = useTimeRange()
  const close = useCloseRecord()
  const current = useSearch({
    strict: false,
    select: (search) => ({
      record: search.record,
      at: search.at,
      decision: search.decision,
      decisionIp: search.decisionIp,
    }),
    structuralSharing: true,
  })
  const { docked } = useIpInspectorDock()
  const shownRecord = useShownRecordRef()
  // A ref, so `open` keeps its identity while records change.
  const dockedRef = useRef(false)
  useLayoutEffect(() => {
    dockedRef.current = docked
  })

  const open = useCallback(
    (next: RecordSearch, extra?: Record<string, unknown>) => {
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          ...extra,
          ...NO_RECORD,
          inspect: undefined,
          ...next,
        }),
        state: overlays.stateFor(RECORD_OVERLAY),
        // A record param that opens nothing, such as a mistyped link, has no
        // dock for this record to take over.
        replace: dockedRef.current && shownRecord.current !== undefined,
      })
    },
    [navigate, overlays, shownRecord],
  )

  // No history state: the overlay history keeps the record's entry on a
  // replace that still opens a record.
  const replace = useCallback(
    (next: RecordSearch) => {
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({ ...prev, ...NO_RECORD, ...next }),
        replace: true,
      })
    },
    [navigate],
  )

  /** Opens a record or filtered view on another log page. The search starts
   *  from nothing, so this page's params never leak there and `inspect`
   *  closes. It always pushes with no record overlay state, so Back returns
   *  here and closing the record there only drops the record. */
  const openOnRoute: OpenOnRoute = useCallback(
    (to: "/error-logs" | "/access-logs", search: ErrorLogsSearch | AccessLogsSearch) => {
      void navigate({ to, search: crossRouteSearch({ logWindow, ...search }) })
    },
    [navigate, logWindow],
  )

  return useMemo(
    () => ({ search: current, open, close, replace, openOnRoute }),
    [current, open, close, replace, openOnRoute],
  )
}

/** Registers the record's history entry for the whole app. A page's table
 *  unmounts when you leave it, and Back to its record lands before the table
 *  mounts again, so a registration there would read as stale and Back would
 *  skip the record. */
export function RecordOverlayEntry() {
  const close = useCloseRecord()
  const open = useSearch({
    strict: false,
    select: (search) => search.record !== undefined || search.decision !== undefined,
  })
  useOverlayEntry(RECORD_OVERLAY, open, close, { adopt: true, openAt: hrefOpensRecord })
  return null
}

function hrefOpensRecord(href: string): boolean {
  const query = href.split("#")[0].split("?")[1] ?? ""
  const params = new URLSearchParams(query)
  return params.has("record") || params.has("decision")
}
