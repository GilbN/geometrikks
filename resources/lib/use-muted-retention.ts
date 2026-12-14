import { parseTimeRange } from "./api"
import { retentionNoteFor, type MutedScope } from "./muted-ips"
import { useRuntimeSettings } from "./queries"
import { useTimeRange } from "./time-range-context"

/** Whether muted IPs push the selected range past raw retention, and the days it reaches back. */
export function useMutedRetention(scope: MutedScope): {
  active: boolean
  previous: boolean
  days: number
  rangeMs: number
} {
  const { range, customRange } = useTimeRange()
  const { data } = useRuntimeSettings()
  const now = Date.now()
  const { startDate, endDate } = parseTimeRange(range, now, customRange)
  const days = data?.analytics.rawRetentionDays ?? 0
  const start = new Date(startDate)
  const rangeMs = Date.parse(endDate) - start.getTime()
  const exceedsRetention = (rangeStart: Date) =>
    data !== undefined &&
    retentionNoteFor({ flag: scope.flag, rangeStart, now: new Date(now), rawRetentionDays: days })
  return {
    active: exceedsRetention(start),
    // Counting the one-second gap between periods would warn at exactly half the retention window.
    previous: exceedsRetention(new Date(start.getTime() - rangeMs)),
    days,
    rangeMs,
  }
}
