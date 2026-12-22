import {
  accessLogParams,
  decodeAccessLogsSearch,
  type AccessLogsSearch,
} from "@/lib/access-logs-search"
import { encodeAnalyticsFilters } from "@/lib/analytics-search"
import type { AnalyticsFilterState } from "@/lib/analytics-filters-context"
import {
  inclusiveWindow,
  type OverviewPreview,
  type RequestSelection,
} from "@/lib/request-investigation"
import type { ErrorTimelineBucket } from "@/generated/api/types.gen"
import type { AccessLogsParams, PeriodSummary, TimeSeriesResponse } from "@/lib/api"
import { readsDailyRollup } from "@/lib/chart-zoom"
import { bucketInterval, bucketEndMs, fillHourlyGaps } from "@/components/analytics/traffic-series"

export const metrics = {
  totalRequests: { label: "Requests", title: "Total requests", color: "var(--primary)" },
  status5xx: { label: "5xx", title: "Server errors", color: "var(--status-5xx)" },
  avgRequestTime: { label: "Avg time", title: "Average request time", color: "var(--chart-1)" },
}
export type Metric = keyof typeof metrics
export type Interval = { start: number; end: number }
export type OpenPreview = (range: OverviewPreview) => void
export const statuses = [
  { code: 2, label: "Success", key: "status2xx" },
  { code: 3, label: "Redirects", key: "status3xx" },
  { code: 4, label: "Client errors", key: "status4xx" },
  { code: 5, label: "Server errors", key: "status5xx" },
] as const
export function responseMix(
  period: Pick<PeriodSummary, "totalRequests" | (typeof statuses)[number]["key"]>,
) {
  const counts = statuses.map(({ code, label, key }) => ({
    code,
    label,
    count: period[key],
    status: `${code}xx` as const,
    share: period.totalRequests ? period[key] / period.totalRequests : 0,
  }))
  const other = period.totalRequests - counts.reduce((sum, row) => sum + row.count, 0)
  return other > 0
    ? [
        ...counts,
        {
          code: 0,
          label: "Other",
          count: other,
          status: "other" as const,
          share: other / period.totalRequests,
        },
      ]
    : counts
}

export function requestSearch(selection: RequestSelection, filters?: AnalyticsFilterState) {
  return {
    ...(filters && encodeAnalyticsFilters(filters)),
    logWindow: inclusiveWindow(selection),
    statusClass: selection.status,
    // Match the Avg time chart's LATENCY_STATUS_EXCLUSIONS in timescale.py.
    statusx: selection.slowest && !selection.includeAllStatuses ? [0, 101] : undefined,
    sort: selection.slowest ? ("requestTime" as const) : ("timestamp" as const),
  } satisfies AccessLogsSearch
}

export function previewParams(search: ReturnType<typeof requestSearch>): AccessLogsParams {
  return {
    ...accessLogParams(decodeAccessLogsSearch(search)),
    currentPage: 1,
    pageSize: 10,
    sortField: search.sort,
    sortOrder: "desc",
    fromTimestamp: search.logWindow.from,
    toTimestamp: search.logWindow.to,
  }
}

const timestamp = new Intl.DateTimeFormat(undefined, {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  timeZoneName: "shortOffset",
})

export function bucketLabel(stamp: number) {
  return timestamp.format(stamp)
}

export function usesUtcDays(
  start: number,
  end: number,
  zone: string,
  hourly: boolean,
  readsRaw: boolean,
) {
  return readsDailyRollup(start, end, {
    granularity: hourly ? "hourly" : "daily",
    readsRaw,
    utc: zone === "UTC",
  })
}

export function plotSeries(
  series: TimeSeriesResponse,
  metric: Metric,
  keptSince: number,
  zone: string,
  now: number,
  readsRaw = false,
) {
  const start = Date.parse(series.startDate),
    end = Date.parse(series.endDate)
  const hourly = series.granularity === "hourly"
  const dailyRollup = usesUtcDays(start, end, zone, hourly, readsRaw)
  const utc = dailyRollup || zone === "UTC"
  const gridStart = readsRaw ? Math.max(start, keptSince) : start
  const rows = fillHourlyGaps(
    hourly && gridStart > start
      ? { ...series, startDate: new Date(gridStart).toISOString() }
      : series,
    keptSince,
    now,
  )
  const times = rows.map((row) => Date.parse(row.timestamp))
  const values = new Map(rows.map((row, i) => [times[i], row[metric]]))
  if (!hourly && times.length) {
    const first = new Date(gridStart)
    if (utc) first.setUTCHours(0, 0, 0, 0)
    else first.setHours(0, 0, 0, 0)
    // Retention drops whole chunks, so the first row can predate the cutoff.
    let cursor =
      dailyRollup || gridStart >= keptSince ? Math.min(first.getTime(), times[0]) : times[0]
    const days: number[] = []
    while (cursor < Math.min(end, now) && days.length < 10000) {
      days.push(cursor)
      cursor = bucketEndMs([cursor], 0, "daily", utc)
    }
    const grid = new Set(days)
    if (times.every((time) => grid.has(time))) times.splice(0, times.length, ...days)
  }
  return times.flatMap((timestamp, index) => {
    const interval = bucketInterval(
      times,
      index,
      series.granularity,
      { startMs: start, endMs: end },
      utc,
      readsRaw,
    )
    if (!interval || interval.start >= now) return []
    const value = values.get(timestamp) ?? (metric === "avgRequestTime" ? null : 0)
    return [
      {
        timestamp,
        value,
        ...interval,
        position: (interval.start - start) / (end - start),
      },
    ]
  })
}

export function errorPoints(
  buckets: ErrorTimelineBucket[],
  { start, end }: Interval,
  granularity: "hourly" | "daily",
  utcDays = false,
) {
  const times = buckets.map((bucket) => Date.parse(bucket.timestamp))
  return buckets.map((levels, i) => {
    const timestamp = times[i]
    const covered = { start: timestamp, end: bucketEndMs(times, i, granularity, utcDays) }
    const from = Math.max(timestamp, start)
    // The log API includes a line exactly at the range end, even on a bucket boundary.
    return {
      timestamp,
      levels,
      value: levels.total,
      covered,
      start: from,
      end: Math.min(covered.end, end + 1),
      clipped: false,
      position: (from - start) / Math.max(1, end - start),
    }
  })
}
