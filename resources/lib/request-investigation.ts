import { z } from "zod"
import type { CustomTimeRange } from "./api"

const timestamp = z.number().int().min(0).max(253402300799999)
const interval = z.object({ start: timestamp, end: timestamp })
const valid = ({ start, end }: Interval) => start < end
export type Interval = z.infer<typeof interval>
export const statusClass = z.number().int().min(2).max(5)
const metric = z.enum(["totalRequests", "status5xx", "avgRequestTime"])
const point = z.object({
  bucket: timestamp,
  granularity: z.enum(["hourly", "daily"]),
  chart: z.enum(["requests", "bandwidth", "latency"]),
  metric,
})
const preview = interval
  .extend({
    status: statusClass.optional(),
    slowest: z.boolean().optional(),
    clipped: z.boolean().optional(),
    includeAllStatuses: z.boolean().optional(),
  })
  .refine(valid)
export const trafficSearch = {
  point: point.optional().catch(undefined),
  preview: preview.optional().catch(undefined),
}
export type TrafficPoint = z.infer<typeof point>
export type RequestSelection = z.infer<typeof preview>

const iso = z.iso.datetime({ offset: true })
const bounds = z.object({ from: iso, to: iso })
const ordered = ({ from, to }: CustomTimeRange) => Date.parse(from) <= Date.parse(to)
const errorPoint = point.extend({ chart: z.literal("logs"), metric: z.literal("logs") })
const errorPreview = z.object({ errorLines: bounds.refine(ordered) })
export const overviewTrafficSearch = {
  point: z.union([point, errorPoint]).optional().catch(undefined),
  preview: z.union([preview, errorPreview]).optional().catch(undefined),
}
export type OverviewPoint = TrafficPoint | z.infer<typeof errorPoint>
export type OverviewPreview = RequestSelection | z.infer<typeof errorPreview>

export const logWindow = bounds
  .extend({ parents: z.array(bounds.refine(ordered)).optional().catch(undefined) })
  .refine(ordered)
  .optional()
  .catch(undefined)

export function inclusiveWindow({ start, end }: Interval): CustomTimeRange {
  // The list includes its upper bound. PostgreSQL can store six fractional digits.
  return {
    from: new Date(start).toISOString(),
    to: new Date(end - 1).toISOString().replace("Z", "999Z"),
  }
}

// Date drops the last three digits of a PostgreSQL timestamp.
export function exclusiveLogEnd(to: string): string {
  const fraction = /\.(\d+)/.exec(to)?.[1] ?? ""
  const micros = Number(fraction.padEnd(6, "0").slice(3, 6)) + 1
  const ms = Date.parse(to)
  if (micros === 1000) return new Date(ms + 1).toISOString()
  return new Date(ms).toISOString().replace("Z", String(micros).padStart(3, "0") + "Z")
}

export type LogWindow = NonNullable<z.infer<typeof logWindow>>

// The linked window can start or end partway through an inspector or timeline bucket.
// Keep its exact bounds in the link so Zoom out survives Back and tab changes.
export function zoomLogWindow(window: LogWindow, bucket: Interval): LogWindow | null {
  const { from, to, parents = [] } = window
  if (bucket.start > Date.parse(to) || bucket.end <= Date.parse(from)) return null
  const zoom = inclusiveWindow(bucket)
  if (bucket.start <= Date.parse(from)) zoom.from = from
  if (bucket.end > Date.parse(to)) zoom.to = to
  if (zoom.from === from && zoom.to === to) return null
  return { ...zoom, parents: [...parents, { from, to }] }
}

export function previousLogWindow({ parents = [] }: LogWindow): LogWindow | null {
  const parent = parents.at(-1)
  if (!parent || parents.length === 1) return parent ?? null
  return { ...parent, parents: parents.slice(0, -1) }
}
