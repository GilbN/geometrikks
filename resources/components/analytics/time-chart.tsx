/**
 * The frame the Analytics traffic charts share: a ComposedChart over time
 * buckets with hourly tick labels, and a cursor that follows the pointer.
 * With a mouse the cursor follows hover. On a touch screen it follows a
 * sideways drag or a held finger, and a vertical swipe still scrolls the page.
 */
import { useRequestActions } from "./request-actions"
import { SymbolMark } from "@/components/status-marks"
import type { MarkShape } from "@/lib/color-vision"
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import {
  CartesianGrid,
  ComposedChart,
  usePlotArea,
  useXAxisScale,
  useYAxisScale,
  XAxis,
  YAxis,
} from "recharts"
import { ChartContainer, type ChartConfig } from "@/components/ui/chart"
import { BROWSER_TZ, formatTs } from "@/lib/datetime"
import {
  isLayoutTransitioning,
  measureContentBox,
  observeSettledResize,
} from "@/lib/layout-transition"
import { cn } from "@/lib/utils"
import {
  useChartZoom,
  useCursorBucket,
  useCursorDrag,
  usePinnedBucket,
  type ChartCursor,
} from "./chart-cursor"
import { isIsolated } from "./status-series"
import { dragSelection, hourlyTicks, type DragSelection, type TimeTicks } from "./traffic-series"
import { useReadsRawRows } from "./use-traffic-buckets"

type Row = { timestamp: string }
type TimeRange = { startMs: number; endMs: number }

/**
 * What marks the cursor's bucket. Bars: the other bars dim and a dashed line
 * runs down to the bar's top (`top` gives it in y-axis units). Lines: a
 * dashed line across the plot with a dot on each listed series.
 */
export type CursorMarks =
  | { kind: "bar"; top: (row: Row) => number | null }
  | { kind: "line"; dots: ReadonlyArray<{ key: string; color: string; shape?: MarkShape }> }

/**
 * A line's dot renderer that marks only values with empty buckets on both
 * sides: a line through one point draws nothing, so a lone busy hour would
 * not show at all.
 */
export function isolatedDot(
  values: ReadonlyArray<number | null | undefined>,
  color: string,
  shape?: MarkShape,
) {
  let hasAny = false
  for (let i = 0; i < values.length; i++) {
    if (isIsolated(values, i)) {
      hasAny = true
      break
    }
  }
  if (!hasAny) return false as const
  return function IsolatedDot(props: {
    key?: React.Key | null
    index: number
    cx?: number
    cy?: number
  }) {
    return props.cx != null && props.cy != null && isIsolated(values, props.index) ? (
      <SymbolMark
        key={props.key ?? undefined}
        shape={shape}
        x={props.cx}
        y={props.cy}
        r={3.5}
        color={color}
      />
    ) : (
      <g key={props.key ?? undefined} />
    )
  }
}

export type Geometry = { plotX: number; plotWidth: number; centers: number[] }

const HOUR_MS = 3_600_000
/** Movement before a press becomes a drag. */
const DRAG_START_PX = 4
/** Within one bucket, more: a click that slips on a wide daily bar is not a zoom. */
const DRAG_INSIDE_PX = 12
/** A shorter drag is a click or a slip, not a zoom. */
const MIN_ZOOM_HOURS = 3

/** Held this long without moving, a finger shows the cursor. */
const HOLD_MS = 250
/** Movement that decides between reading the hours and scrolling the page. */
const SLOP_PX = 8

const CURSOR_LINE = {
  stroke: "var(--foreground)",
  strokeOpacity: 0.5,
  strokeDasharray: "3 3",
} as const

function nearestIndex(centers: readonly number[], x: number): number {
  let low = 0
  let high = centers.length - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (centers[mid] < x) low = mid + 1
    else high = mid
  }
  return low > 0 && x - centers[low - 1] < centers[low] - x ? low - 1 : low
}

type CursorLayout = {
  plot: { x: number; y: number; width: number; height: number }
  centers: number[]
  yScale: (value: number) => number | undefined
}

type CursorLayoutStore = {
  get: () => CursorLayout | null
  set: (next: CursorLayout | null) => void
  subscribe: (listener: () => void) => () => void
}

function createCursorLayoutStore(): CursorLayoutStore {
  let current: CursorLayout | null = null
  const listeners = new Set<() => void>()
  return {
    get: () => current,
    set: (next) => {
      if (
        current === next ||
        (current != null &&
          next != null &&
          current.plot.x === next.plot.x &&
          current.plot.y === next.plot.y &&
          current.plot.width === next.plot.width &&
          current.plot.height === next.plot.height &&
          current.centers === next.centers &&
          current.yScale === next.yScale)
      ) {
        return
      }
      current = next
      for (const listener of listeners) listener()
    },
    subscribe: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
}

/**
 * Reads Recharts' plot area and scales without subscribing to cursor state, so
 * pointer moves never re-render or re-rasterize the chart SVG.
 */
function ChartGeometrySync({
  rows,
  geometry,
  layoutStore,
}: {
  rows: readonly Row[]
  geometry: React.RefObject<Geometry | null>
  layoutStore: CursorLayoutStore
}) {
  const plot = usePlotArea()
  const xScale = useXAxisScale()
  const yScale = useYAxisScale()
  const centers = useMemo(
    () =>
      xScale ? rows.map((row) => xScale(row.timestamp, { position: "middle" }) ?? Number.NaN) : [],
    [rows, xScale],
  )
  useLayoutEffect(() => {
    geometry.current = plot ? { plotX: plot.x, plotWidth: plot.width, centers } : null
    layoutStore.set(plot && yScale ? { plot, centers, yScale } : null)
  })
  return null
}

/**
 * Draws hover veils, drag ranges and cursor marks in a sibling composited SVG
 * so hovering or dragging never dirties Recharts' SVG texture.
 */
function CursorOverlay({
  rows,
  cursor,
  marks,
  layoutStore,
}: {
  rows: readonly Row[]
  cursor: ChartCursor
  marks: CursorMarks
  layoutStore: CursorLayoutStore
}) {
  const layout = useSyncExternalStore(layoutStore.subscribe, layoutStore.get, layoutStore.get)
  const times = useMemo(() => rows.map((row) => Date.parse(row.timestamp)), [rows])
  const indexByTime = useMemo(
    () => new Map(rows.map((row, index) => [Date.parse(row.timestamp), index])),
    [rows],
  )
  const bucket = useCursorBucket(cursor)
  const drag = useCursorDrag(cursor)
  const index = bucket == null ? -1 : (indexByTime.get(bucket) ?? -1)
  if (!layout || rows.length === 0) return null
  const { plot, centers, yScale } = layout
  const top = plot.y
  const bottom = plot.y + plot.height
  const step = plot.width / rows.length

  if (drag) {
    const first = times.findIndex((ms) => ms >= drag.from)
    let last = times.length - 1
    while (last >= 0 && times[last] > drag.to) last--
    if (first < 0 || last < first) return null
    if (!Number.isFinite(centers[first]) || !Number.isFinite(centers[last])) return null
    const left = Math.max(plot.x, centers[first] - step / 2)
    const right = Math.min(plot.x + plot.width, centers[last] + step / 2)
    const veil = { y: top, height: plot.height, fill: "var(--card)", fillOpacity: 0.6 }
    return (
      <svg
        aria-hidden
        data-slot="chart-cursor"
        className="pointer-events-none absolute inset-0 size-full [transform:translateZ(0)]"
      >
        {marks.kind === "bar" && (
          <>
            <rect {...veil} x={plot.x} width={Math.max(0, left - plot.x)} />
            <rect {...veil} x={right} width={Math.max(0, plot.x + plot.width - right)} />
          </>
        )}
        <rect
          x={left}
          y={top}
          width={Math.max(0, right - left)}
          height={plot.height}
          fill="var(--primary)"
          fillOpacity={0.13}
        />
        <path
          d={`M${left},${top}V${bottom}M${right},${top}V${bottom}`}
          stroke="var(--primary)"
          strokeWidth={1.5}
        />
      </svg>
    )
  }

  if (index < 0 || !Number.isFinite(centers[index])) return null
  const x = centers[index]
  const clampY = (y: number) => Math.min(Math.max(y, top), bottom)
  const row = rows[index] as Row & Record<string, unknown>

  if (marks.kind === "bar") {
    const value = marks.top(row)
    const barTop = value == null ? bottom : clampY(yScale(value) ?? bottom)
    // Card-colored veils over the other bars read as the other bars dimming.
    const veil = { y: top, height: plot.height, fill: "var(--card)", fillOpacity: 0.45 }
    return (
      <svg
        aria-hidden
        data-slot="chart-cursor"
        className="pointer-events-none absolute inset-0 size-full [transform:translateZ(0)]"
      >
        <rect {...veil} x={plot.x} width={Math.max(0, x - step / 2 - plot.x)} />
        <rect
          {...veil}
          x={x + step / 2}
          width={Math.max(0, plot.x + plot.width - (x + step / 2))}
        />
        {/* A full-height bar, as in Share or under a clipped spike, leaves no room above it. */}
        <path d={`M${x},${top}V${barTop - 3 > top ? barTop - 3 : bottom}`} {...CURSOR_LINE} />
      </svg>
    )
  }

  return (
    <svg
      aria-hidden
      data-slot="chart-cursor"
      className="pointer-events-none absolute inset-0 size-full [transform:translateZ(0)]"
    >
      <path d={`M${x},${top}V${bottom}`} {...CURSOR_LINE} />
      {marks.dots.map(({ key, color, shape }) => {
        const value = row[key]
        const y = typeof value === "number" ? yScale(value) : undefined
        if (y == null || !Number.isFinite(y)) return null
        return (
          <g key={key} stroke="var(--card)" strokeWidth={1}>
            <SymbolMark shape={shape} x={x} y={clampY(y)} r={5} color={color} />
          </g>
        )
      })}
    </svg>
  )
}

function sameTicks(a: TimeTicks | null, b: TimeTicks | null): boolean {
  if (a === b) return true
  if (!a || !b || a.ticks.length !== b.ticks.length) return false
  for (let i = 0; i < a.ticks.length; i++) {
    if (a.ticks[i] !== b.ticks[i]) return false
  }
  return true
}

/**
 * Tracks the hourly x-axis tick list for `frameRef`. Computes ticks during
 * render via `useMemo`, and on resize only updates `width` state once a layout
 * transition settles and the tick set changes.
 */
export function useHourlyTicks(
  frameRef: React.RefObject<HTMLDivElement | null>,
  timestamps: readonly string[],
  granularity: string | undefined,
  yAxisWidth: number,
): TimeTicks | null {
  const [width, setWidth] = useState(0)
  const ticks = useMemo(
    () => hourlyTicks(timestamps, granularity, width - yAxisWidth - 10),
    [timestamps, granularity, width, yAxisWidth],
  )
  const ticksRef = useRef(ticks)
  ticksRef.current = ticks

  useLayoutEffect(() => {
    const node = frameRef.current
    if (!node || granularity !== "hourly" || timestamps.length === 0) return

    const syncWidth = (nextWidth: number) => {
      const nextTicks = hourlyTicks(timestamps, granularity, nextWidth - yAxisWidth - 10)
      if (!sameTicks(ticksRef.current, nextTicks)) setWidth(nextWidth)
    }

    syncWidth(measureContentBox(node).width)
    return observeSettledResize(node, {
      onResize: ({ width: nextWidth }) => syncWidth(nextWidth),
    })
  }, [frameRef, timestamps, granularity, yAxisWidth])

  return ticks
}

type Touch = {
  id: number
  x: number
  y: number
  /** Where the finger is now; a hold reads this bucket, not the one it landed on. */
  lastX: number
  scrubbing: boolean
  timer: number
}

/** The next bucket for a key; with none marked, an arrow marks the latest. */
const STEP_KEYS: Record<string, (index: number, last: number) => number> = {
  ArrowLeft: (index, last) => (index < 0 ? last : Math.max(0, index - 1)),
  ArrowRight: (index, last) => (index < 0 ? last : Math.min(last, index + 1)),
  Home: () => 0,
  End: (_, last) => last,
}

export function stepChartBucket(
  event: React.KeyboardEvent,
  rows: readonly { timestamp: string }[],
  index: number,
  select: (timestamp: string | null) => void,
) {
  // Alt+Left and Cmd+Left take the user back in the browser.
  if (event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key === "Escape") {
    select(null)
    return
  }
  const move = STEP_KEYS[event.key]
  if (!move || !rows.length) return
  event.preventDefault()
  select(rows[move(index, rows.length - 1)].timestamp)
}

/**
 * Whether this series' daily buckets are the rollup's UTC days rather than local days.
 * `readsRaw` overrides the Analytics filters, for a series that always reads raw rows.
 */
function useUtcDays(
  granularity: string | undefined,
  range: TimeRange,
  readsRaw?: boolean,
): boolean {
  const analyticsRaw = useReadsRawRows()
  return (
    granularity === "daily" &&
    !(readsRaw ?? analyticsRaw) &&
    (BROWSER_TZ === "UTC" || range.endMs - range.startMs > 30 * 24 * HOUR_MS)
  )
}

/**
 * A drag's selection in words: "Nov 23, 12:00 AM to Nov 23, 10:00 AM" and "10 hours".
 * Days read inclusive by their axis labels ("Nov 23 to Nov 25", "3 days"), counting the
 * quiet days that have no row. Hours, and days the page's range cuts into, read as
 * times: the start of the selection to its exclusive end.
 */
export function selectionText(
  selection: DragSelection,
  times: readonly number[],
  granularity: string | undefined,
): { when: string; length: string } {
  const span = selection.endMs - selection.startMs
  const inHours = granularity === "hourly" || selection.clipped
  const count = inHours
    ? Number((span / HOUR_MS).toFixed(1))
    : Math.round((times[selection.last] - times[selection.first]) / (24 * HOUR_MS)) + 1
  const size = inHours ? (count === 1 ? "hour" : "hours") : count === 1 ? "day" : "days"
  const format = inHours ? "hourly" : granularity
  const end = inHours ? selection.endMs : times[selection.last]
  return {
    when:
      !inHours && selection.first === selection.last
        ? formatTs(selection.startMs, format)
        : `${formatTs(selection.startMs, format)} to ${formatTs(end, format)}`,
    length: `${count} ${size}`,
  }
}

/** "Nov 23, 12:00 AM to Nov 23, 10:00 AM · 10 hours" over the chart being dragged. */
function DragLabel({
  id,
  rows,
  granularity,
  range,
  cursor,
  geometry,
  frameRef,
  readsRaw,
}: {
  id: string
  rows: readonly Row[]
  granularity?: string
  range: TimeRange
  cursor: ChartCursor
  geometry: React.RefObject<Geometry | null>
  frameRef: React.RefObject<HTMLDivElement | null>
  readsRaw?: boolean
}) {
  const zoom = useChartZoom()
  const drag = useCursorDrag(cursor)
  const label = useRef<HTMLSpanElement>(null)
  const times = useMemo(() => rows.map((row) => Date.parse(row.timestamp)), [rows])
  const shape = geometry.current
  const utcDays = useUtcDays(granularity, range, readsRaw)
  const selection =
    drag && drag.source === id
      ? dragSelection(times, drag.from, drag.to, granularity, range, utcDays)
      : null
  const center =
    shape && selection && shape.centers.length === rows.length
      ? (shape.centers[selection.first] + shape.centers[selection.last]) / 2
      : Number.NaN
  // Centred over the band, but kept inside the card, which clips what sticks out.
  useLayoutEffect(() => {
    const node = label.current
    if (!node || !Number.isFinite(center)) return
    const frameWidth = frameRef.current?.clientWidth ?? 0
    const half = node.offsetWidth / 2
    node.style.left = `${Math.min(Math.max(center, half + 4), Math.max(half + 4, frameWidth - half - 4))}px`
  })
  if (!selection || !Number.isFinite(center)) return null

  const { when, length } = selectionText(selection, times, granularity)
  const fits = zoom?.fits(selection.startMs, selection.endMs) ?? true
  return (
    <span
      ref={label}
      aria-hidden
      className="pointer-events-none absolute top-1.5 z-10 -translate-x-1/2 rounded-[7px] bg-popover px-[9px] py-[3px] text-center text-xs font-medium whitespace-nowrap text-popover-foreground tabular-nums shadow-lg ring-1 ring-border"
    >
      {when}{" "}
      <span className="font-normal text-muted-foreground">
        · {length}
        {!fits && <span className="block">Detailed data for this range has expired</span>}
      </span>
    </span>
  )
}

export function TimeChart({
  id,
  label,
  summary,
  describe,
  config,
  rows,
  granularity,
  range,
  cursor,
  marks,
  yAxis,
  stackOffset,
  className,
  minZoomHours = MIN_ZOOM_HOURS,
  zoomOnClick = false,
  dragLabel = true,
  readsRaw,
  grid = true,
  margin,
  axisHeight,
  geometryRef,
  onResize,
  children,
}: {
  /** Names the chart a drag starts on, which shows the drag's label. */
  id: string
  /** The chart's accessible name, such as "Requests". */
  label: string
  /** What the chart draws and over which time, for a screen reader. */
  summary: string
  /** What a screen reader hears for a bucket picked with the keyboard. */
  describe: (bucketMs: number) => string
  config: ChartConfig
  rows: readonly Row[]
  granularity: string | undefined
  /** The page's range; a drag never selects time outside it. */
  range: TimeRange
  cursor: ChartCursor
  marks: CursorMarks
  yAxis: React.ComponentProps<typeof YAxis> & { width: number }
  stackOffset?: "expand"
  className?: string
  /** A drag shorter than this is a click or a slip, not a zoom. */
  minZoomHours?: number
  /** A click on a bucket zooms to that bucket. */
  zoomOnClick?: boolean
  /** The floating label over a running drag; off when the header shows the span. */
  dragLabel?: boolean
  /** The series always reads raw rows, so its daily buckets are local days. */
  readsRaw?: boolean
  grid?: boolean
  /** The plot's margin, and the time axis' height, when Recharts' defaults are too roomy. */
  margin?: { top?: number; right?: number; bottom?: number; left?: number }
  axisHeight?: number
  /** Receives the plot's bucket centres, for controls drawn over the chart. */
  geometryRef?: React.RefObject<Geometry | null>
  /** Called right before the chart container commits resized dimensions. */
  onResize?: () => void
  children: React.ReactNode
}) {
  const frameRef = useRef<HTMLDivElement>(null)
  const ownGeometry = useRef<Geometry | null>(null)
  const geometry = geometryRef ?? ownGeometry
  const [cursorLayoutStore] = useState(createCursorLayoutStore)
  const touch = useRef<Touch | null>(null)
  // Written straight to the node: state here would redraw the whole chart on every key press.
  const spoken = useRef<HTMLSpanElement>(null)
  const speak = (text: string) => {
    if (spoken.current) spoken.current.textContent = text
  }
  const summaryId = useId()
  // A held finger reads its bucket after HOLD_MS, from the rows of that moment.
  const latestRows = useRef(rows)
  useLayoutEffect(() => {
    latestRows.current = rows
  })
  const zoom = useChartZoom()
  const utcDays = useUtcDays(granularity, range, readsRaw)
  const pinned = usePinnedBucket()
  const actions = useRequestActions(id, rows, granularity, range, utcDays, frameRef)
  /** The bucket a mouse drag started on, the pointer it captured, and where it went down. */
  const dragStart = useRef<{ bucket: number; pointerId: number; x: number } | null>(null)

  const timestamps = useMemo(() => rows.map((row) => row.timestamp), [rows])
  const ticks = useHourlyTicks(frameRef, timestamps, granularity, yAxis.width)

  /** The bucket under `clientX`; off the plot that is null, or the nearest edge with `clamp`. */
  const bucketAt = (clientX: number, clamp = false): number | null => {
    // While the chart is compositor-scaled during a sidebar slide, geometry still
    // reflects the pre-slide width; ignore hits until the layout settles.
    if (isLayoutTransitioning()) return null
    const rows = latestRows.current
    const frame = frameRef.current
    const shape = geometry.current
    if (!frame || !shape || shape.centers.length !== rows.length || rows.length === 0) return null
    const x = clientX - frame.getBoundingClientRect().left
    if (!clamp && (x < shape.plotX || x > shape.plotX + shape.plotWidth)) return null
    return Date.parse(rows[nearestIndex(shape.centers, x)].timestamp)
  }

  const startScrub = (frame: HTMLElement, held: Touch) => {
    held.scrubbing = true
    try {
      frame.setPointerCapture(held.id)
    } catch {
      // The pointer is already gone; its pointerup or pointercancel ends the touch.
    }
  }

  const cancelDrag = () => {
    const started = dragStart.current
    dragStart.current = null
    if (started && frameRef.current?.hasPointerCapture(started.pointerId)) {
      frameRef.current.releasePointerCapture(started.pointerId)
    }
    if (cursor.get().drag?.source === id) cursor.setDrag(null)
  }

  const insideFrame = (clientY: number) => {
    const box = frameRef.current?.getBoundingClientRect()
    return box != null && clientY >= box.top && clientY <= box.bottom
  }

  const finishDrag = (clientX: number, clientY: number) => {
    const drag = cursor.get().drag
    const started = dragStart.current
    cancelDrag()
    if (!drag && started && insideFrame(clientY) && bucketAt(clientX) === started.bucket)
      actions?.pick(started.bucket)
    const times = rows.map((row) => Date.parse(row.timestamp))
    const selection =
      drag?.source === id
        ? dragSelection(times, drag.from, drag.to, granularity, range, utcDays)
        : zoomOnClick && started && insideFrame(clientY) && bucketAt(clientX) === started.bucket
          ? dragSelection(times, started.bucket, started.bucket, granularity, range, utcDays)
          : null
    if (
      selection &&
      zoom &&
      selection.endMs - selection.startMs >= minZoomHours * HOUR_MS &&
      zoom.fits(selection.startMs, selection.endMs)
    ) {
      // The same hour can sit in the zoomed range, where the pointer no longer is.
      cursor.set(null)
      zoom.to(selection.startMs, selection.endMs)
      return
    }
    const box = frameRef.current?.getBoundingClientRect()
    const inside = box != null && clientY >= box.top && clientY <= box.bottom
    cursor.set(inside ? bucketAt(clientX) : null)
  }

  const cancelRef = useRef(cancelDrag)
  useLayoutEffect(() => {
    cancelRef.current = cancelDrag
  })
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && dragStart.current != null) {
        event.preventDefault()
        cancelRef.current()
      }
    }
    document.addEventListener("keydown", onKeyDown)
    return () => {
      document.removeEventListener("keydown", onKeyDown)
      // A drag whose chart goes away, such as on a refresh, would hold the shared cursor.
      if (cursor.get().drag?.source === id) cursor.setDrag(null)
    }
  }, [cursor, id])

  const endTouch = () => {
    if (touch.current) window.clearTimeout(touch.current.timer)
    touch.current = null
    cursor.set(null)
  }

  // A held or sideways finger reads the hours; stop the page scrolling under it.
  // React's touch listeners are passive, so this one is added by hand.
  useEffect(() => {
    const frame = frameRef.current
    if (!frame) return
    const onTouchMove = (event: TouchEvent) => {
      // A second finger is a pinch, which belongs to the browser.
      if (event.touches.length > 1) {
        if (touch.current) window.clearTimeout(touch.current.timer)
        touch.current = null
        cursor.set(null)
        return
      }
      if (touch.current?.scrubbing && event.cancelable) event.preventDefault()
    }
    frame.addEventListener("touchmove", onTouchMove, { passive: false })
    return () => frame.removeEventListener("touchmove", onTouchMove)
  }, [frameRef, cursor])

  const step = (event: React.KeyboardEvent) => {
    if (event.key === "Escape" && dragStart.current) return
    if (
      event.key === "Enter" &&
      actions?.bucket != null &&
      !event.altKey &&
      !event.ctrlKey &&
      !event.metaKey
    ) {
      event.preventDefault()
      actions.show()
      return
    }
    const current = cursor.get().bucket ?? pinned
    const index = rows.findIndex((row) => Date.parse(row.timestamp) === current)
    stepChartBucket(event, rows, index, (timestamp) => {
      const bucket = timestamp == null ? null : Date.parse(timestamp)
      cursor.set(bucket)
      actions?.pick(bucket)
      speak(bucket == null ? "" : describe(bucket))
    })
  }
  // A chart that unmounts under the pointer, such as on a range change, sends no pointerleave.
  useEffect(
    () => () => {
      window.clearTimeout(touch.current?.timer)
      cursor.set(null)
    },
    [cursor],
  )

  const frame = (
    <div
      ref={frameRef}
      tabIndex={0}
      // The application role keeps screen readers out of browse mode, so the arrow keys reach the chart.
      role="application"
      aria-roledescription="chart"
      aria-describedby={summaryId}
      aria-label={`${label}. Arrow keys read one bucket at a time.`}
      className="relative touch-pan-y touch-pinch-zoom rounded-md outline-none select-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
      onKeyDown={step}
      // A click would focus the chart and take Home, End and the arrows from the page.
      // Whatever had focus still loses it, as on any click outside a control.
      onMouseDown={(event) => {
        if (event.button !== 0) return
        event.preventDefault()
        const focused = document.activeElement
        if (focused instanceof HTMLElement && focused !== event.currentTarget) focused.blur()
      }}
      onBlur={() => {
        cursor.set(null)
        speak("")
      }}
      onPointerMove={(event) => {
        if (event.pointerType === "mouse") {
          const started = dragStart.current
          if (started == null) {
            cursor.set(bucketAt(event.clientX))
            return
          }
          // The button came up where no pointerup reached us, as after a context menu.
          if ((event.buttons & 1) === 0) return cancelDrag()
          const start = started.bucket
          const at = bucketAt(event.clientX, true)
          if (at == null) return
          if (!cursor.get().drag) {
            // Across buckets a few pixels start a drag. Inside one, a wide daily bar,
            // it takes half the bar, so a click that slips does not zoom to that day.
            const shape = geometry.current
            const half = shape ? shape.plotWidth / Math.max(1, rows.length) / 2 : 0
            const inside = Math.max(DRAG_START_PX, Math.min(half, DRAG_INSIDE_PX))
            const moved = Math.abs(event.clientX - started.x)
            if (moved < (at === start ? inside : DRAG_START_PX)) return
          }
          cursor.setDrag({ source: id, from: Math.min(start, at), to: Math.max(start, at) })
          return
        }
        const held = touch.current
        if (!held || held.id !== event.pointerId) return
        held.lastX = event.clientX
        if (!held.scrubbing) {
          const dx = Math.abs(event.clientX - held.x)
          const dy = Math.abs(event.clientY - held.y)
          if (dy > SLOP_PX && dy >= dx) return endTouch()
          if (dx <= SLOP_PX) return
          window.clearTimeout(held.timer)
          startScrub(event.currentTarget, held)
        }
        cursor.set(bucketAt(event.clientX))
      }}
      onPointerLeave={(event) => {
        if (event.pointerType === "mouse") {
          if (dragStart.current == null) cursor.set(null)
        }
        // A pen has no implicit capture, so its pointerup can land outside the chart.
        else if (
          touch.current?.id === event.pointerId &&
          !event.currentTarget.hasPointerCapture(event.pointerId)
        ) {
          endTouch()
        }
      }}
      onPointerDown={(event) => {
        if (event.pointerType === "mouse") {
          if (!zoom || event.button !== 0) return
          const start = bucketAt(event.clientX)
          if (start == null) return
          dragStart.current = { bucket: start, pointerId: event.pointerId, x: event.clientX }
          try {
            event.currentTarget.setPointerCapture(event.pointerId)
          } catch {
            // The pointer is already gone; no drag follows.
            dragStart.current = null
          }
          return
        }
        endTouch()
        if (!event.isPrimary) return
        const { pointerId, clientX, clientY } = event
        const held: Touch = {
          id: pointerId,
          x: clientX,
          y: clientY,
          lastX: clientX,
          scrubbing: false,
          timer: 0,
        }
        const frame = event.currentTarget
        held.timer = window.setTimeout(() => {
          startScrub(frame, held)
          cursor.set(bucketAt(held.lastX))
        }, HOLD_MS)
        touch.current = held
      }}
      onPointerUp={(event) => {
        if (event.pointerType !== "mouse") {
          const held = touch.current
          if (held?.id === event.pointerId) {
            if (
              !held.scrubbing &&
              Math.abs(event.clientX - held.x) <= SLOP_PX &&
              Math.abs(event.clientY - held.y) <= SLOP_PX &&
              insideFrame(event.clientY)
            ) {
              const at = bucketAt(event.clientX)
              if (at != null) actions?.pick(at)
            }
            endTouch()
          }
          return
        }
        if (dragStart.current != null) finishDrag(event.clientX, event.clientY)
      }}
      onPointerCancel={(event) => {
        if (event.pointerType !== "mouse") {
          if (touch.current?.id === event.pointerId) endTouch()
          return
        }
        cancelDrag()
      }}
      onLostPointerCapture={() => {
        if (dragStart.current != null) cancelDrag()
      }}
      // A long press opens the context menu on some phones.
      onContextMenu={(event) => {
        if (touch.current) event.preventDefault()
        if (dragStart.current != null) cancelDrag()
      }}
    >
      {/* The frame handles the pointer; Recharts' own hover state would only draw its active dots. */}
      <ChartContainer
        aria-hidden
        config={config}
        onResize={onResize}
        className={cn("pointer-events-none w-full", className)}
      >
        <ComposedChart
          data={rows as Row[]}
          stackOffset={stackOffset}
          margin={margin}
          accessibilityLayer={false}
        >
          {grid && <CartesianGrid vertical={false} />}
          <XAxis
            dataKey="timestamp"
            // Line-only charts would otherwise run edge to edge; a band puts every
            // chart's hours in the middle of their slots, so the three line up.
            scale="band"
            height={axisHeight}
            tickLine={false}
            axisLine={false}
            ticks={ticks?.ticks}
            interval={ticks ? 0 : "preserveEnd"}
            tickFormatter={(value: string) =>
              ticks ? ticks.format(value) : formatTs(value, granularity)
            }
          />
          <YAxis tickLine={false} axisLine={false} niceTicks="snap125" {...yAxis} />
          {children}
          <ChartGeometrySync rows={rows} geometry={geometry} layoutStore={cursorLayoutStore} />
        </ComposedChart>
      </ChartContainer>
      <CursorOverlay rows={rows} cursor={cursor} marks={marks} layoutStore={cursorLayoutStore} />
      {dragLabel && (
        <DragLabel
          readsRaw={readsRaw}
          id={id}
          range={range}
          frameRef={frameRef}
          rows={rows}
          granularity={granularity}
          cursor={cursor}
          geometry={geometry}
        />
      )}
      <p id={summaryId} className="sr-only">
        {summary} {actions && "Press Enter to show requests for the selected bucket."}
      </p>
      {/* Only keyboard steps speak; hover and touch stay silent. */}
      <span ref={spoken} className="sr-only" aria-live="polite" />
    </div>
  )
  return (
    <>
      {frame}
      {actions?.controls}
    </>
  )
}
