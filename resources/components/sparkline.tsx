import { smooth as smoothSeries } from "@/lib/live-traffic/summary"
import { sparklinePoints, type SparklineBaseline } from "@/lib/sparkline-scale"

const SPARKLINE_WIDTH = 200
const SPARKLINE_HEIGHT = 28

export function Sparkline({
  values,
  className = "block h-7 w-full",
  smooth = true,
  baseline = "zero",
}: {
  values: number[]
  className?: string
  /** Per-second counts of bursty traffic draw a comb, not a rhythm. */
  smooth?: boolean
  baseline?: SparklineBaseline
}) {
  if (values.length < 2) return <div className={className} />
  const series = smooth ? smoothSeries(values) : values
  const points = sparklinePoints(series, baseline, SPARKLINE_WIDTH, SPARKLINE_HEIGHT)
  const line = points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ")
  // Close the shape along the baseline so the line can carry a soft area fill.
  const area = `${line} ${SPARKLINE_WIDTH},${SPARKLINE_HEIGHT} 0,${SPARKLINE_HEIGHT}`

  return (
    <svg
      viewBox={`0 0 ${SPARKLINE_WIDTH} ${SPARKLINE_HEIGHT}`}
      preserveAspectRatio="none"
      className={className}
      aria-hidden
    >
      <polygon points={area} fill="var(--primary)" opacity={0.14} />
      <polyline points={line} fill="none" stroke="var(--primary)" strokeWidth={1.4} opacity={0.9} />
    </svg>
  )
}
