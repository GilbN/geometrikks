import { useSyncExternalStore } from "react"

/** The pages whose stat cards draw charts, and the log pages' timelines. Each keeps its own choice. */
export type CardChartsPage = "overview" | "geo-logs" | "access-logs" | "error-logs"

type ChartPreference = CardChartsPage | "request-errors" | "traffic-flow-waves"
export const CARD_CHARTS_STORAGE_KEYS: Record<ChartPreference, string> = {
  overview: "geometrikks-overview-charts",
  "request-errors": "geometrikks-overview-request-errors",
  "traffic-flow-waves": "geometrikks-traffic-flow-waves",
  "geo-logs": "geometrikks-geo-logs-charts",
  "access-logs": "geometrikks-access-logs-timeline",
  "error-logs": "geometrikks-error-logs-timeline",
}

export function loadCardChartsPreference(page: ChartPreference): boolean {
  try {
    return localStorage.getItem(CARD_CHARTS_STORAGE_KEYS[page]) !== "false"
  } catch {
    return true
  }
}

export function saveCardChartsPreference(page: ChartPreference, enabled: boolean): void {
  try {
    localStorage.setItem(CARD_CHARTS_STORAGE_KEYS[page], String(enabled))
  } catch {
    // Storage may be blocked; keep the in-memory preference for this session.
  }
}

// The page header switch and the phone range drawer both set this, so it
// lives outside React and both read the same value.
const listeners = new Set<() => void>()
const current = new Map<ChartPreference, boolean>()

function readCurrent(page: ChartPreference): boolean {
  let enabled = current.get(page)
  if (enabled === undefined) {
    enabled = loadCardChartsPreference(page)
    current.set(page, enabled)
  }
  return enabled
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setCardCharts(page: ChartPreference, enabled: boolean): void {
  current.set(page, enabled)
  saveCardChartsPreference(page, enabled)
  listeners.forEach((listener) => listener())
}

export function useCardCharts(page: ChartPreference): [boolean, (enabled: boolean) => void] {
  const enabled = useSyncExternalStore(
    subscribe,
    () => readCurrent(page),
    () => true,
  )
  return [enabled, (next: boolean) => setCardCharts(page, next)]
}
