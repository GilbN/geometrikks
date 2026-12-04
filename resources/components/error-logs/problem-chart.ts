/**
 * The docked problem's lines-per-bucket chart: where its first-seen marker
 * goes and how the X axis is labelled. Pure, so the tests read it directly.
 */
import { markerBucket } from "@/components/access-logs/log-timeline"
import { hourlyTicks } from "@/components/analytics/traffic-series"

/** The bucket that holds the problem's first line, or null when that line falls outside the
 *  window the detail was fetched with. A window without an end runs to now. */
export function firstSeenBucket(
  firstSeen: string,
  buckets: readonly string[],
  window: { fromTimestamp?: string | null; toTimestamp?: string | null },
  now: number = Date.now(),
): string | null {
  const startMs = Date.parse(window.fromTimestamp ?? "")
  const endMs = window.toTimestamp ? Date.parse(window.toTimestamp) : now
  return markerBucket({ timestamp: firstSeen, label: "" }, buckets, startMs, endMs)
}

const DAY_LABEL = { month: "short", day: "numeric" } as const

/** The X axis' ticks, shared with the page's timeline: hours on short ranges, local days on long
 *  ones. Daily buckets leave the ticks to the chart and read as dates. */
export function problemAxisTicks(
  buckets: readonly string[],
  granularity: string,
  plotWidth: number,
): { ticks: string[] | undefined; format: (timestamp: string) => string } {
  const hourly = hourlyTicks(buckets, granularity, plotWidth)
  if (hourly) return hourly
  return {
    ticks: undefined,
    format: (timestamp) => new Date(timestamp).toLocaleDateString(undefined, DAY_LABEL),
  }
}
