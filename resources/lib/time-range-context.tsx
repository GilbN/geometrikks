import type { LogWindow } from "./request-investigation"
import { useMatches, useNavigate } from "@tanstack/react-router"
import { NO_RECORD, parseLineRecord } from "./record-search"
import { createContext, useContext, useState, useCallback, useEffect, useMemo } from "react"
import { holdPolling } from "./polling-hold"
import type { ChartGranularity, CustomTimeRange, TimeRangeValue } from "./api"

const STORAGE_KEY = "geometrikks-time-range"
const DEFAULT_RANGE: TimeRangeValue = "7d"
const DEFAULT_POLL_INTERVAL = 30000 // 30 seconds
const DEFAULT_GRANULARITY: ChartGranularity = "auto"
const DEFAULT_CUSTOM_RANGE: CustomTimeRange | null = null

interface TimeRangeState {
  range: TimeRangeValue
  pollInterval: number
  lastRefresh: number
  granularity: ChartGranularity
  customRange: CustomTimeRange | null
}

interface TimeRangeContextValue extends TimeRangeState {
  logWindow?: LogWindow
  zoomRange: (range: LogWindow) => void
  /** What queries poll with: the auto refresh setting, or false while auto
   *  refresh is off. Holds pause polling through TanStack's focusManager. */
  refetchInterval: number | false
  /** Pauses auto refresh until the returned release runs. See usePollingHold. */
  holdPolling: () => () => void
  setRange: (range: TimeRangeValue) => void
  setPollInterval: (interval: number) => void
  setGranularity: (granularity: ChartGranularity) => void
  setCustomRange: (customRange: CustomTimeRange) => void
  /** Puts back a range and the custom dates beside it in one change. */
  restoreRange: (range: TimeRangeValue, customRange: CustomTimeRange | null) => void
  refresh: () => void
}

const TimeRangeContext = createContext<TimeRangeContextValue | null>(null)

function loadFromStorage(): Partial<TimeRangeState> {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    if (stored) {
      return JSON.parse(stored)
    }
  } catch {
    // Ignore parse errors
  }
  return {}
}

function saveToStorage(state: Partial<TimeRangeState>) {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(state))
  } catch {
    // Ignore storage errors
  }
}

export function TimeRangeProvider({ children }: { children: React.ReactNode }) {
  const navigate = useNavigate()
  const logWindow = useMatches({
    select: (matches) => {
      const page = matches.at(-1)
      return page?.routeId === "/access-logs" ||
        page?.routeId === "/error-logs" ||
        page?.routeId === "/map"
        ? page.search.logWindow
        : undefined
    },
    structuralSharing: true,
  })
  const changeWindow = useCallback(
    (next?: LogWindow) => {
      if (!logWindow) return
      void navigate({
        to: ".",
        replace: true,
        resetScroll: false,
        search: (prev: Record<string, unknown>) => {
          const line = parseLineRecord(prev)
          const at = line && Date.parse(line.at)
          const outside =
            next && at != null && (at < Date.parse(next.from) || at > Date.parse(next.to))
          return { ...prev, logWindow: next, page: undefined, ...(outside ? NO_RECORD : {}) }
        },
      })
    },
    [navigate, logWindow],
  )
  const [state, setState] = useState<TimeRangeState>(() => {
    const stored = loadFromStorage()
    const initial = {
      range: stored.range ?? DEFAULT_RANGE,
      pollInterval: stored.pollInterval ?? DEFAULT_POLL_INTERVAL,
      lastRefresh: Date.now(),
      granularity: stored.granularity ?? DEFAULT_GRANULARITY,
      customRange: stored.customRange ?? DEFAULT_CUSTOM_RANGE,
    }
    return initial
  })

  // Persist to localStorage when range, statsRange, pollInterval, granularity, or customRange changes
  useEffect(() => {
    saveToStorage({
      range: state.range,
      pollInterval: state.pollInterval,
      granularity: state.granularity,
      customRange: state.customRange,
    })
  }, [state.range, state.pollInterval, state.granularity, state.customRange])

  const setRange = useCallback(
    (range: TimeRangeValue) => {
      changeWindow()
      setState((prev) => ({ ...prev, range, lastRefresh: Date.now() }))
    },
    [changeWindow],
  )

  const setPollInterval = useCallback((pollInterval: number) => {
    setState((prev) => ({ ...prev, pollInterval }))
  }, [])

  const setGranularity = useCallback((granularity: ChartGranularity) => {
    setState((prev) => ({ ...prev, granularity }))
  }, [])

  const setCustomRange = useCallback(
    (customRange: CustomTimeRange) => {
      changeWindow()
      setState((prev) => ({ ...prev, range: "custom", customRange, lastRefresh: Date.now() }))
    },
    [changeWindow],
  )

  const restoreRange = useCallback((range: TimeRangeValue, customRange: CustomTimeRange | null) => {
    setState((prev) => ({ ...prev, range, customRange, lastRefresh: Date.now() }))
  }, [])

  const refresh = useCallback(() => {
    setState((prev) => ({ ...prev, lastRefresh: Date.now() }))
  }, [])

  const refetchInterval = state.pollInterval > 0 ? state.pollInterval : false

  const value = useMemo<TimeRangeContextValue>(
    () => ({
      ...state,
      ...(logWindow && { range: "custom" as const, customRange: logWindow }),
      logWindow,
      zoomRange: logWindow ? changeWindow : setCustomRange,
      refetchInterval,
      holdPolling,
      setRange,
      setPollInterval,
      setGranularity,
      setCustomRange,
      restoreRange,
      refresh,
    }),
    [
      state,
      logWindow,
      changeWindow,
      refetchInterval,
      setRange,
      setPollInterval,
      setGranularity,
      setCustomRange,
      restoreRange,
      refresh,
    ],
  )

  return <TimeRangeContext.Provider value={value}>{children}</TimeRangeContext.Provider>
}

export function useTimeRange() {
  const context = useContext(TimeRangeContext)
  if (!context) {
    throw new Error("useTimeRange must be used within a TimeRangeProvider")
  }
  return context
}

/**
 * Holds auto refresh while `active`. For menus and dialogs that belong to
 * a row: a refresh can push that row off the page (newer requests fill
 * page 1 of Access Logs from the top), and the row takes its open menu
 * with it.
 */
export function usePollingHold(active: boolean) {
  const { holdPolling } = useTimeRange()
  useEffect(() => (active ? holdPolling() : undefined), [active, holdPolling])
}
