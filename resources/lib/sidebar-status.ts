import type { SidebarIngestionVariant } from "@/components/settings/status-logic"
import { formatNumber } from "@/lib/format-number"

type TrafficInstance = {
  checkingIn: boolean
  lastSeen: string
  payload: {
    written5M?: number | null
    writtenPerMinute?: number[] | null
    writtenPerMinuteUntil?: string | null
  } | null
}

type TrafficResponse = {
  checkedAt: string
  instances: readonly TrafficInstance[]
}

export type TrafficSeries = { values: number[]; minutes: number; low: number; high: number }
export type LiveTraffic = { rate: number | null; series: TrafficSeries | null }

/** The head's own row always counts as checking in, so a stalled head
 *  heartbeat would repeat an old rate without this cut-off. */
const FRESH_MS = 180_000
const CHART_MINUTES = 30
const MINUTE_MS = 60_000

const toMinute = (iso: string | null | undefined) =>
  iso == null ? Number.NaN : Math.floor(Date.parse(iso) / MINUTE_MS)

/** Records written per minute from every instance that reports in, and the
 *  per-minute chart over the same instances. Both null until an instance has
 *  run for 5 minutes; the chart is also null whenever one contributor's
 *  minutes are missing or out of step, so it never disagrees with the rate. */
export function liveTraffic(response: TrafficResponse | undefined): LiveTraffic {
  const checkedAtMs = Date.parse(response?.checkedAt ?? "")
  const contributors = (response?.instances ?? []).filter((instance) => {
    if (!instance.checkingIn || instance.payload?.written5M == null) return false
    const lastSeenMs = Date.parse(instance.lastSeen)
    if (Number.isNaN(checkedAtMs) || Number.isNaN(lastSeenMs)) return true
    return checkedAtMs - lastSeenMs <= FRESH_MS
  })
  if (contributors.length === 0) return { rate: null, series: null }

  const written = contributors.reduce(
    (sum, instance) => sum + (instance.payload?.written5M ?? 0),
    0,
  )
  return { rate: written / 5, series: sumSeries(contributors, checkedAtMs) }
}

function sumSeries(contributors: TrafficInstance[], checkedAtMs: number): TrafficSeries | null {
  if (Number.isNaN(checkedAtMs)) return null
  const nowMinute = Math.floor(checkedAtMs / MINUTE_MS)
  const aligned: { values: number[]; end: number }[] = []
  for (const instance of contributors) {
    const values = instance.payload?.writtenPerMinute
    const end = toMinute(instance.payload?.writtenPerMinuteUntil)
    if (!values?.length || Number.isNaN(end)) return null
    if (end < nowMinute - 3 || end > nowMinute + 1) return null
    aligned.push({ values, end })
  }

  const end = Math.min(...aligned.map((entry) => entry.end))
  const latestFirst = Math.max(...aligned.map((entry) => entry.end - entry.values.length))
  const start = Math.max(latestFirst, end - CHART_MINUTES)
  if (end - start < 2) return null

  const values: number[] = []
  for (let minute = start; minute < end; minute++) {
    values.push(
      aligned.reduce(
        (sum, entry) => sum + entry.values[entry.values.length - (entry.end - minute)],
        0,
      ),
    )
  }
  return { values, minutes: values.length, low: Math.min(...values), high: Math.max(...values) }
}

export function requestsPerMinute(response: TrafficResponse | undefined): number | null {
  return liveTraffic(response).rate
}

export function footerTraffic(
  variant: SidebarIngestionVariant,
  healthKnown: boolean,
  traffic: LiveTraffic,
): "card" | "none" {
  return healthKnown && ingestionInFooter(variant) && traffic.rate !== null ? "card" : "none"
}

function requestsAMinute(perMinute: number): string {
  if (perMinute > 0 && perMinute < 1) return "less than 1 request a minute"
  const whole = Math.round(perMinute)
  return `${formatNumber(whole)} ${whole === 1 ? "request" : "requests"} a minute`
}

/** What a screen reader hears for the live traffic card and dot. */
export function liveTrafficDescription(traffic: LiveTraffic): string {
  const sentence = `Live traffic: ${requestsAMinute(traffic.rate ?? 0)} over the last 5 minutes, from every server that reports in.`
  const { series } = traffic
  if (series === null) return sentence
  return `${sentence} Over the last ${series.minutes} minutes it ranged from ${formatNumber(series.low)} to ${formatNumber(series.high)} a minute.`
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })

export function formatRateValue(perMinute: number): string {
  if (perMinute > 0 && perMinute < 1) return "<1"
  return compact.format(Math.round(perMinute))
}

export function formatRequestRate(perMinute: number): string {
  return `${formatRateValue(perMinute)} req/min`
}

export function formatNavCount(count: number): string {
  return compact.format(count)
}

export interface NavCount {
  value: number
  label: string
}

/** The badge count is compact; this is the full number for screen readers
 *  and the tooltip. */
export function navCountText(count: NavCount): string {
  return `${formatNumber(count.value)} ${count.label}`
}

export function newProblemsCount(newCount: number | null): NavCount | undefined {
  if (newCount === null || newCount <= 0) return undefined
  return {
    value: newCount,
    label: newCount === 1 ? "problem needing attention" : "problems needing attention",
  }
}

export function ingestionInFooter(variant: SidebarIngestionVariant): boolean {
  return variant !== "degraded" && variant !== "attention" && variant !== "offline"
}
