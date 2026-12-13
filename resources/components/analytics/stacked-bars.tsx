/**
 * Renders stacked or single-series bar charts inside a Recharts ComposedChart
 * using one SVG `<path>` per series instead of one React component and `<g>`
 * node per bar. Keeps Recharts' axes, grid, scales and z-index layers while
 * animating entrances on the compositor.
 */
import { Pattern } from "@/components/status-marks"
import type { MarkPattern } from "@/lib/color-vision"
import { useId, useMemo } from "react"
import { usePlotArea, useXAxisScale, useYAxisScale, ZIndexLayer } from "recharts"

export interface StackedBarSeries {
  pattern?: MarkPattern
  dataKey: string
  fill: string
  /** Fraction of the bar slot width (default 1), centered on the slot. */
  widthRatio?: number
}

export interface BarPathResult {
  dataKey: string
  fill: string
  d: string
  count: number
}

function fmt(n: number): string {
  return String(Math.round(n * 10) / 10)
}

function appendRect(x: number, y: number, w: number, h: number, radius: number): string {
  const x1 = fmt(x)
  const y1 = fmt(y)
  const x2 = fmt(x + w)
  const y2 = fmt(y + h)
  if (radius > 0 && w >= radius * 2 && h >= radius) {
    const r = fmt(radius)
    const rx1 = fmt(x + radius)
    const rx2 = fmt(x + w - radius)
    const ry1 = fmt(y + radius)
    return `M${x1},${ry1}A${r},${r} 0 0 1 ${rx1},${y1}H${rx2}A${r},${r} 0 0 1 ${x2},${ry1}V${y2}H${x1}Z`
  }
  return `M${x1},${y1}H${x2}V${y2}H${x1}Z`
}

/** Maximum rows for the SVG `<g>` rise animation; denser ranges skip it so the
 *  browser does not re-rasterize thousands of vertical segments each frame. */
const MAX_ANIMATED_BAR_ROWS = 200

type Segment = { index: number; x1: number; x2: number; top: number; bottom: number }

/**
 * Joins consecutive-bucket touching segments into one closed step-band polygon
 * per run. Requiring consecutive row indexes prevents a zero-value bucket from
 * being bridged on narrow phone charts where slots are thinner than 0.75 px.
 */
function buildStepBandPath(segments: readonly Segment[]): string {
  const out: string[] = []
  let i = 0
  while (i < segments.length) {
    let end = i
    while (
      end + 1 < segments.length &&
      segments[end + 1].index === segments[end].index + 1 &&
      segments[end + 1].x1 <= segments[end].x2 + 0.25
    ) {
      end += 1
    }
    const first = segments[i]
    let topEdge = `M${fmt(first.x1)},${fmt(first.top)}H${fmt(first.x2)}`
    let prevTop = fmt(first.top)
    for (let j = i + 1; j <= end; j++) {
      const seg = segments[j]
      const t = fmt(seg.top)
      if (t !== prevTop) {
        topEdge += `V${t}`
        prevTop = t
      }
      topEdge += `H${fmt(seg.x2)}`
    }
    const last = segments[end]
    let bottomEdge = `V${fmt(last.bottom)}`
    let prevBot = fmt(last.bottom)
    for (let j = end - 1; j >= i; j--) {
      const seg = segments[j]
      const b = fmt(seg.bottom)
      if (b !== prevBot) {
        bottomEdge += `H${fmt(seg.x2)}V${b}`
        prevBot = b
      }
    }
    bottomEdge += `H${fmt(first.x1)}Z`
    out.push(topEdge + bottomEdge)
    i = end + 1
  }
  return out.join("")
}

/**
 * Pure geometry builder for `StackedBarsLayer`, exported for unit testing.
 * Builds one SVG path string per series from the plot area and Recharts scales.
 */
export function buildStackedBarPaths({
  rows,
  series,
  plot,
  xAt,
  yAt,
  stackOffset,
  mode = "stacked",
  radius = 2,
}: {
  rows: ReadonlyArray<Record<string, unknown> & { timestamp: string }>
  series: readonly StackedBarSeries[]
  plot: { x: number; y: number; width: number; height: number }
  xAt: (timestamp: string) => number | undefined
  yAt: (value: number) => number | undefined
  stackOffset?: "expand"
  /** "stacked" stacks series cumulatively; "overlay" draws each series from the baseline. */
  mode?: "stacked" | "overlay"
  radius?: number
}): BarPathResult[] {
  const count = rows.length
  const seriesCount = series.length
  if (count === 0 || seriesCount === 0 || plot.width <= 0 || plot.height <= 0) {
    return series.map((s) => ({ dataKey: s.dataKey, fill: s.fill, d: "", count: 0 }))
  }

  const top = plot.y
  const bottom = plot.y + plot.height
  const clampY = (y: number) => Math.min(Math.max(y, top), bottom)
  const step = plot.width / count
  // Match Recharts' default 10% category gap on wider bars, and fill the full
  // slot when bars drop below ~2 px so dense hourly ranges stay solid.
  const dense = step < 2
  const barWidth = dense ? Math.max(0.75, step) : step * 0.8
  const cornerRadius = barWidth >= 4 ? radius : 0

  const parts: string[][] = Array.from({ length: seriesCount }, () => [])
  const denseSegments: Segment[][] = dense ? Array.from({ length: seriesCount }, () => []) : []
  const counts = Array.from({ length: seriesCount }, () => 0)

  const mergeSeries = (s: StackedBarSeries) =>
    dense && (mode !== "overlay" || (s.widthRatio ?? 1) >= 1)

  if (seriesCount === 1 || mode === "overlay") {
    for (let s = 0; s < seriesCount; s++) {
      const key = series[s].dataKey
      const ratio = mode === "overlay" ? (series[s].widthRatio ?? 1) : 1
      const w = Math.max(0.75, barWidth * ratio)
      const r = w >= 4 ? radius : 0
      const mergeDense = mergeSeries(series[s])
      const out = parts[s]
      const segs = denseSegments[s]
      for (let i = 0; i < count; i++) {
        const row = rows[i]
        const raw = Number(row[key])
        if (!Number.isFinite(raw) || raw <= 0) continue
        const cx = xAt(row.timestamp)
        if (cx == null || !Number.isFinite(cx)) continue
        const yTopRaw = yAt(raw)
        if (yTopRaw == null || !Number.isFinite(yTopRaw)) continue
        const segTop = clampY(yTopRaw)
        const h = bottom - segTop
        if (h <= 0) continue
        const x1 = cx - w / 2
        if (mergeDense) segs.push({ index: i, x1, x2: x1 + w, top: segTop, bottom })
        else out.push(appendRect(x1, segTop, w, h, r))
        counts[s] += 1
      }
    }
  } else {
    const baseYRaw = yAt(0)
    const baseY = baseYRaw != null && Number.isFinite(baseYRaw) ? clampY(baseYRaw) : bottom
    const vals = Array.from({ length: seriesCount }, () => 0)

    for (let i = 0; i < count; i++) {
      const row = rows[i]
      let total = 0
      let topIdx = -1
      for (let s = 0; s < seriesCount; s++) {
        const raw = Number(row[series[s].dataKey])
        const v = Number.isFinite(raw) && raw > 0 ? raw : 0
        vals[s] = v
        if (v > 0) {
          total += v
          topIdx = s
        }
      }
      if (topIdx < 0) continue
      const cx = xAt(row.timestamp)
      if (cx == null || !Number.isFinite(cx)) continue

      const x = cx - barWidth / 2
      const divisor = stackOffset === "expand" ? total : 1
      let cumulative = 0
      let prevY = baseY

      for (let s = 0; s <= topIdx; s++) {
        const v = vals[s]
        if (v <= 0) continue
        cumulative += v / divisor
        const yNextRaw = yAt(cumulative)
        if (yNextRaw == null || !Number.isFinite(yNextRaw)) continue
        const segTop = clampY(yNextRaw)
        const segBottom = prevY
        prevY = segTop
        if (segBottom - segTop <= 0) continue
        if (dense) {
          denseSegments[s].push({
            index: i,
            x1: x,
            x2: x + barWidth,
            top: segTop,
            bottom: segBottom,
          })
        } else {
          parts[s].push(
            appendRect(x, segTop, barWidth, segBottom - segTop, s === topIdx ? cornerRadius : 0),
          )
        }
        counts[s] += 1
      }
    }
  }

  return series.map((s, idx) => ({
    dataKey: s.dataKey,
    fill: s.fill,
    d: mergeSeries(s) ? buildStepBandPath(denseSegments[idx]) : parts[idx].join(""),
    count: counts[idx],
  }))
}

export function StackedBarsLayer({
  rows,
  series,
  stackOffset,
  mode = "stacked",
  spacer,
  isAnimationActive = "auto",
  animationKey,
}: {
  rows: ReadonlyArray<Record<string, unknown> & { timestamp: string }>
  series: readonly StackedBarSeries[]
  stackOffset?: "expand"
  mode?: "stacked" | "overlay"
  spacer?: { stroke?: string; strokeWidth?: number }
  isAnimationActive?: boolean | "auto"
  /** Changing this key replays the CSS rise animation when animation is enabled. */
  animationKey?: string | number
}) {
  const plot = usePlotArea()
  const xScale = useXAxisScale()
  const yScale = useYAxisScale()
  const clipId = useId()

  const paths = useMemo(() => {
    if (!plot || !xScale || !yScale) return []
    return buildStackedBarPaths({
      rows,
      series,
      plot,
      xAt: (timestamp) => xScale(timestamp, { position: "middle" }),
      yAt: (value) => yScale(value),
      stackOffset,
      mode,
    })
  }, [rows, series, plot, xScale, yScale, stackOffset, mode])

  if (!plot || paths.length === 0) return null

  const dense = rows.length > 0 && plot.width / rows.length < 2
  const animate = isAnimationActive !== false && rows.length <= MAX_ANIMATED_BAR_ROWS
  const bottom = plot.y + plot.height

  return (
    <ZIndexLayer zIndex={300}>
      <defs>
        {series.map(({ dataKey, fill, pattern }) =>
          pattern && pattern !== "solid" ? (
            <Pattern key={dataKey} id={clipId + dataKey} color={fill} pattern={pattern} />
          ) : null,
        )}
        <clipPath id={clipId}>
          <rect x={plot.x} y={plot.y} width={plot.width} height={plot.height} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <g
          key={animationKey ?? "static"}
          className={animate ? "chart-bars-rise" : undefined}
          style={animate ? { transformOrigin: `0px ${bottom}px` } : undefined}
        >
          {paths.map((item, index) => (
            <g
              key={item.dataKey}
              className="recharts-layer recharts-bar"
              data-bar-count={item.count}
            >
              {item.d ? (
                <path
                  d={item.d}
                  fill={
                    series[index].pattern && series[index].pattern !== "solid"
                      ? `url(#${clipId + item.dataKey})`
                      : item.fill
                  }
                  stroke={spacer?.stroke}
                  strokeWidth={spacer?.strokeWidth}
                  shapeRendering={dense ? "crispEdges" : undefined}
                />
              ) : null}
            </g>
          ))}
        </g>
      </g>
    </ZIndexLayer>
  )
}
