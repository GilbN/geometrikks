import { useId, useMemo, useState } from "react"
import { Area, AreaChart, YAxis } from "recharts"

import { ChartContainer } from "@/components/ui/chart"
import { cn } from "@/lib/utils"

/** Above this many buckets, a ~260px card has multiple points per pixel. */
const MAX_SPARKLINE_POINTS = 240

/**
 * Min-max envelope downsampling for dense sparklines (e.g. 180d hourly = 4,320
 * points in a ~260px card). Preserves start, end, and every bucket's local min
 * and max in chronological order so spikes and dips stay intact.
 */
export function downsampleSparkline(
  values: readonly number[],
  maxPoints: number = MAX_SPARKLINE_POINTS,
): readonly number[] {
  const n = values.length
  if (n <= maxPoints || maxPoints < 4) return values
  const buckets = Math.floor((maxPoints - 2) / 2)
  const out: number[] = [values[0]]
  const span = n - 2
  for (let b = 0; b < buckets; b++) {
    const start = 1 + Math.floor((b * span) / buckets)
    const end = 1 + Math.floor(((b + 1) * span) / buckets)
    if (start >= end) continue
    let minIdx = start
    let maxIdx = start
    for (let i = start + 1; i < end; i++) {
      if (values[i] < values[minIdx]) minIdx = i
      if (values[i] > values[maxIdx]) maxIdx = i
    }
    // Always emit two points per bucket so flat stretches stay proportional in width.
    if (minIdx <= maxIdx) {
      out.push(values[minIdx], values[maxIdx])
    } else {
      out.push(values[maxIdx], values[minIdx])
    }
  }
  out.push(values[n - 1])
  return out
}

/**
 * How a stat card's value moved across the range, drawn as a line in the
 * current text colour with a gradient fading down from it. It has no axes or
 * tooltip because the card's figure is the reading.
 *
 * The line sweeps in from the left once, when it is first drawn, as the
 * Analytics charts do. Later data redraws it in place: recharts would
 * otherwise slide every point on each refresh, and a new hour shifts them all.
 * Remount it to sweep again.
 */
export function StatSparkline({
  values,
  className,
}: {
  values: readonly number[]
  className?: string
}) {
  // url(#...) does not resolve an id with the colons useId puts in it.
  const gradientId = `sparkline-${useId().replace(/:/g, "")}`
  const [sweeping, setSweeping] = useState(() => !prefersReducedMotion())
  const rows = useMemo(
    () =>
      values.length < 2
        ? []
        : downsampleSparkline(values).map((value, index) => ({ index, value })),
    [values],
  )
  if (values.length < 2) return <div className={className} />

  return (
    <ChartContainer config={{}} className={cn("aspect-auto text-primary", className)} aria-hidden>
      <AreaChart data={rows} margin={{ top: 2, right: 0, bottom: 0, left: 0 }}>
        <defs>
          <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
            <stop offset="5%" stopColor="currentColor" stopOpacity={0.5} />
            <stop offset="95%" stopColor="currentColor" stopOpacity={0.05} />
          </linearGradient>
        </defs>
        <YAxis hide domain={[0, "dataMax"]} />
        {/* monotone, unlike natural, never swings below zero around a spike. */}
        <Area
          dataKey="value"
          type="monotone"
          stroke="currentColor"
          strokeWidth={1.5}
          fill={`url(#${gradientId})`}
          dot={false}
          activeDot={false}
          isAnimationActive={sweeping}
          onAnimationEnd={() => setSweeping(false)}
        />
      </AreaChart>
    </ChartContainer>
  )
}

function prefersReducedMotion(): boolean {
  return (
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  )
}
