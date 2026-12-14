/**
 * The timeline counts requests or error lines per hour or day, under the page's filters and
 * over the window the rows were fetched with, so its total is the pager's. With a
 * mouse a drag or a click zooms, through the zoom stack the Analytics charts
 * use. On a phone a drag marks a span, two handles adjust it, and Show these
 * zooms to it.
 */
import { ChartBucketsMenu } from "@/components/chart-buckets-menu"
import { MarkKey, Pattern } from "@/components/status-marks"
import { httpMarks, type Mark } from "@/lib/color-vision"
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react"
import { Area, Line, ReferenceLine } from "recharts"
import type { UseQueryResult } from "@tanstack/react-query"
import { ChevronDown, ChevronUp, RotateCw, Search, Sparkles, ZoomOut } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import type { ChartConfig } from "@/components/ui/chart"
import {
  ChartCursorProvider,
  useChartCursor,
  useChartZoom,
  useCursorBucket,
  useCursorDrag,
  type ChartCursor,
  type ChartZoom,
} from "@/components/analytics/chart-cursor"
import { spokenReadout, useCursorRow, useDraggedRows } from "@/components/analytics/chart-readout"
import { ChartOptionsMenu } from "@/components/analytics/chart-options-menu"
import { barSpacer, ORDERED_CURVE, statusChartConfig } from "@/components/analytics/chart-utils"
import { otherChartConfig, STATUS_KEYS } from "@/components/analytics/status-series"
import { selectionText, TimeChart, type Geometry } from "@/components/analytics/time-chart"
import { StackedBarsLayer } from "@/components/analytics/stacked-bars"
import { chartRangeText, dragSelection } from "@/components/analytics/traffic-series"
import { ZoomOutButton } from "@/components/analytics/zoom-out-button"
import {
  formatNumber,
  parseTimeRange,
  resolveChartGranularity,
  type AccessLogTimeline,
} from "@/lib/api"
import { useCardCharts, type CardChartsPage } from "@/lib/card-charts"
import { useChartZoomStack } from "@/lib/chart-zoom"
import { useChartOptions, type ChartOptionsSpec, type ChartOptionsState } from "@/lib/chart-options"
import { useTimeRange } from "@/lib/time-range-context"
import { formatTs } from "@/lib/datetime"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { measureContentBox, observeSettledResize } from "@/lib/layout-transition"
import { cn } from "@/lib/utils"

const ID = "log-timeline"
const HOUR_MS = 3_600_000
const TIMELINE_OPTIONS = {
  views: [
    { id: "bars", label: "Stacked bars", scales: ["full"] },
    { id: "area", label: "Stacked area", scales: ["full"] },
    { id: "overlay", label: "Area", scales: ["full"] },
    { id: "lines", label: "Lines", scales: ["full"] },
  ],
} satisfies ChartOptionsSpec

/** What a page's timeline counts and how it names it. */
export interface TimelineSeriesConfig<D, K extends string> {
  /** Keeps the page's own shown or hidden choice. */
  page: CardChartsPage
  /** How the screen reader names the series. */
  seriesLabel: string
  /** What one count is, as every count and title in the strip names it. */
  unit: { one: string; other: string }
  /** The stacked series, bottom first. */
  keys: readonly K[]
  /** The series shown with zeros on a range with no counts at all. Others show only when they have some. */
  emptyKeys: readonly K[]
  chartConfig: ChartConfig & Record<K, { label: string; color: string }>
  shortLabels: Record<K, string>
  marks: Record<K, Mark>
  toRows: (data: D) => Array<CountRow<K>>
  /** Moments to mark on the strip, read from the same response as the bars so a held drag holds them too. */
  toMarkers?: (data: D) => TimelineMarker[]
  /** What several markers in one bucket are called, as in "3 new problems". */
  markerNoun?: string
}

export interface TimelineResponse {
  granularity: string
  startDate: string
  endDate: string
  buckets: Array<{ timestamp: string }>
}

export interface TimelineMarker {
  timestamp: string
  label: string
  id?: string
}

export interface PlacedMarker {
  x: string
  /** `at` is the line's place across the plot, from 0 to 1. `insideTopLeft` grows right from the
   *  line, `insideTopRight` grows left. The text is whole; CSS cuts it to the room. */
  label: { text: string; side: "insideTopLeft" | "insideTopRight"; at: number } | null
  markers: TimelineMarker[]
}

/** The gap between a marker's line and its label. */
export const MARKER_LABEL_OFFSET_PX = 5
/** The widest a label grows, so a long one never covers half the strip. */
export const MARKER_LABEL_MAX = "16rem"
/** Room for the label's icon and a few characters; less shows no label. */
export const MARKER_LABEL_MIN_PX = 48

type Counts<K extends string> = { total: number } & Record<K, number>
type CountRow<K extends string> = { timestamp: string } & Counts<K>

const STATUS_COUNT_KEYS = [...STATUS_KEYS, "statusOther"] as const

export const ACCESS_TIMELINE_CONFIG: TimelineSeriesConfig<
  AccessLogTimeline,
  (typeof STATUS_COUNT_KEYS)[number]
> = {
  page: "access-logs",
  seriesLabel: "status class",
  unit: { one: "request", other: "requests" },
  keys: STATUS_COUNT_KEYS,
  emptyKeys: STATUS_KEYS,
  chartConfig: { ...statusChartConfig, ...otherChartConfig },
  marks: httpMarks.solid.bySeries,
  shortLabels: {
    status2xx: "2xx",
    status3xx: "3xx",
    status4xx: "4xx",
    status5xx: "5xx",
    statusOther: "Other",
  },
  toRows: (data) =>
    data.buckets.map((bucket) => ({
      timestamp: bucket.timestamp,
      total: bucket.totalRequests,
      status2xx: bucket.status2xx,
      status3xx: bucket.status3xx,
      status4xx: bucket.status4xx,
      status5xx: bucket.status5xx,
      statusOther: Math.max(
        0,
        bucket.totalRequests -
          bucket.status2xx -
          bucket.status3xx -
          bucket.status4xx -
          bucket.status5xx,
      ),
    })),
}

export const accessTimelines = {
  solid: ACCESS_TIMELINE_CONFIG,
  patterned: { ...ACCESS_TIMELINE_CONFIG, marks: httpMarks.patterned.bySeries },
}

function sum<K extends string>(rows: readonly Counts<K>[], keys: readonly K[]): Counts<K> {
  const counts = Object.fromEntries(
    keys.map((key) => [key, rows.reduce((total, row) => total + row[key], 0)]),
  ) as Record<K, number>
  return { ...counts, total: rows.reduce((total, row) => total + row.total, 0) }
}

/** The series the strip draws: those with counts, or the config's empty-range series when nothing counted. */
export function visibleKeys<K extends string>(
  totals: Counts<K>,
  config: Pick<TimelineSeriesConfig<unknown, K>, "keys" | "emptyKeys">,
): K[] {
  return config.keys.filter(
    (key) => totals[key] > 0 || (totals.total === 0 && config.emptyKeys.includes(key)),
  )
}

/**
 * The row timestamp of the bucket that holds a marker, or null when the marker falls outside the
 * range or before the first bucket. It returns the row's own string because the band XAxis draws a
 * ReferenceLine only when its x equals a row's key exactly, so a "Z" form of a "+00:00" key never
 * shows.
 */
export function markerBucket(
  marker: TimelineMarker,
  bucketTimestamps: readonly string[],
  rangeStartMs: number,
  rangeEndMs: number,
): string | null {
  const at = Date.parse(marker.timestamp)
  if (!(at >= rangeStartMs && at <= rangeEndMs)) return null
  let holding: string | null = null
  for (const timestamp of bucketTimestamps) {
    if (Date.parse(timestamp) > at) break
    holding = timestamp
  }
  return holding
}

/**
 * One entry per bucket that holds markers, in bucket order, for a plot `plotWidthPx` wide. Only the
 * bucket of the first marker in the range gets text, since labels side by side collide on a phone.
 * The text sits on the side of its line with more room. One marker shows its label; several are
 * counted.
 */
export function placeMarkers(
  markers: readonly TimelineMarker[],
  rows: readonly { timestamp: string }[],
  rangeStartMs: number,
  rangeEndMs: number,
  plotWidthPx: number,
  noun = "markers",
): PlacedMarker[] {
  const timestamps = rows.map((row) => row.timestamp)
  const byBucket = new Map<string, TimelineMarker[]>()
  let labelled: string | null = null
  for (const marker of markers) {
    const x = markerBucket(marker, timestamps, rangeStartMs, rangeEndMs)
    if (x == null) continue
    labelled ??= x
    const held = byBucket.get(x)
    if (held) held.push(marker)
    else byBucket.set(x, [marker])
  }
  return timestamps.flatMap((x, index): PlacedMarker[] => {
    const held = byBucket.get(x)
    if (!held) return []
    if (x !== labelled) return [{ x, label: null, markers: held }]
    const at = (index + 0.5) / timestamps.length
    const left = at * plotWidthPx - MARKER_LABEL_OFFSET_PX
    const right = plotWidthPx - at * plotWidthPx - MARKER_LABEL_OFFSET_PX
    if (Math.max(left, right) < MARKER_LABEL_MIN_PX) return [{ x, label: null, markers: held }]
    const text = held.length > 1 ? `${formatNumber(held.length)} ${noun}` : held[0].label
    const side = right >= left ? "insideTopLeft" : "insideTopRight"
    return [{ x, label: { text, side, at }, markers: held }]
  })
}

/** The strip's screen-reader summary, which names every marker since the chart itself is hidden from them. */
export function summaryText(
  config: Pick<TimelineSeriesConfig<unknown, string>, "unit" | "seriesLabel">,
  rows: readonly { timestamp: string }[],
  granularity: string,
  placed: readonly PlacedMarker[],
): string {
  const marked = placed
    .flatMap((entry) => entry.markers)
    .map((marker) => ` ${marker.label}, ${formatTs(marker.timestamp, granularity)}.`)
    .join("")
  return `${capitalized(config.unit.other)} by ${config.seriesLabel}, ${chartRangeText(rows, granularity)}.${marked}`
}

function capitalized(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1)
}

/**
 * A zoom's end, or null when the selection has none. The rows count their end, so where the next
 * bar starts the zoom stops the moment before it, and a zoom that reaches the range's own end
 * keeps it. A bar drawn for lines stamped at that last instant zooms to the instant plus a
 * millisecond, since Analytics and the range picker need an end after the start.
 */
export function zoomEnd(
  startMs: number,
  endMs: number,
  rangeEndMs: number,
  barStarts: ReadonlySet<number>,
): number | null {
  const end = Math.min(barStarts.has(endMs) && endMs < rangeEndMs ? endMs - 1 : endMs, rangeEndMs)
  if (!(end >= startMs)) return null
  return end === startMs ? end + 1 : end
}

const SHORT_HOUR = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
})
const SHORT_DAY = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" })

/** Whether a page's strip is shown. The table reads it too, to fetch the counts only for a shown strip. */
export function useTimelineShown(page: CardChartsPage) {
  return useCardCharts(page)
}

export function LogTimeline<D extends TimelineResponse, K extends string>({
  query,
  onRangeChange,
  config,
}: {
  /** The counts, fetched by the table with the window and filters of its rows. */
  query: UseQueryResult<D>
  /** Runs before a zoom or Zoom out sets the range, with its bounds. */
  onRangeChange: (startMs: number, endMs: number) => void
  config: TimelineSeriesConfig<D, K>
}) {
  const phone = usePhoneLayout()
  const [shown, setShown] = useTimelineShown(config.page)
  const { zoomTo, zoomOut, back, depth } = useChartZoomStack()
  const { range, customRange, granularity, logWindow } = useTimeRange()
  const requestedGranularity = resolveChartGranularity(granularity, range, customRange)
  // The bars on screen, which a drag holds while newer counts arrive. A zoom reads its edges from these.
  const drawn = useRef<D | undefined>(undefined)
  const zoom = useMemo<ChartZoom>(
    () => ({
      // The strip only draws buckets the rows still hold, so any of them can be zoomed to.
      fits: (startMs, endMs) => endMs >= startMs,
      to: (startMs, endMs) => {
        const data = drawn.current
        // While a new range loads, the bars on screen are the last range's; they don't zoom.
        if (data && query.isPlaceholderData) {
          if (data.granularity !== requestedGranularity) return
          const wanted = Date.parse(parseTimeRange(range, Date.now(), customRange).startDate)
          if (Math.abs(Date.parse(data.startDate) - wanted) > HOUR_MS) return
        }
        const end = data
          ? zoomEnd(
              startMs,
              endMs,
              Date.parse(data.endDate),
              new Set(data.buckets.map((bucket) => Date.parse(bucket.timestamp))),
            )
          : endMs
        if (end == null) return
        // Selecting the whole range would freeze a rolling preset without zooming in.
        if (data && startMs === Date.parse(data.startDate) && end === Date.parse(data.endDate))
          return
        const to = { from: new Date(startMs).toISOString(), to: new Date(end).toISOString() }
        if (range === "custom" && customRange?.from === to.from && customRange.to === to.to) return
        if (!logWindow) onRangeChange(startMs, end)
        zoomTo(startMs, end)
      },
    }),
    [
      onRangeChange,
      logWindow,
      zoomTo,
      range,
      customRange,
      requestedGranularity,
      query.isPlaceholderData,
    ],
  )
  const zoomOutTo = () => {
    if (!back) return
    const { startDate, endDate } = parseTimeRange(back.range, Date.now(), back.customRange)
    if (!logWindow) onRangeChange(Date.parse(startDate), Date.parse(endDate))
    zoomOut()
  }

  if (!shown) {
    return phone ? (
      <div data-slot="log-timeline" className="border-b border-border/50 px-4 py-2.5">
        <div className="flex items-center gap-2">
          <Title granularity={requestedGranularity} unit={config.unit} />
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="-my-2.5 ml-auto -mr-2"
            aria-label="Show the timeline"
            aria-expanded={false}
            onClick={() => setShown(true)}
          >
            <ChevronDown />
          </Button>
        </div>
      </div>
    ) : null
  }

  return (
    <ChartCursorProvider zoom={zoom}>
      <TimelineBody
        config={config}
        data={query.data}
        requestedGranularity={requestedGranularity}
        drawn={drawn}
        loading={query.isLoading}
        error={query.isError}
        stale={query.isPlaceholderData}
        retry={() => void query.refetch()}
        phone={phone}
        back={back}
        depth={depth}
        zoomOut={zoomOutTo}
        fold={() => setShown(false)}
      />
    </ChartCursorProvider>
  )
}

export function titleText(unit: { other: string }, granularity: string | undefined): string {
  return `${capitalized(unit.other)} per ${granularity === "daily" ? "day" : "hour"}`
}

function Title({
  granularity,
  unit,
}: {
  granularity: string | undefined
  unit: { other: string }
}) {
  return (
    <h3 className="shrink-0 text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase phone:shrink">
      {titleText(unit, granularity)}
    </h3>
  )
}

function TimelineBody<D extends TimelineResponse, K extends string>({
  config,
  data,
  requestedGranularity,
  drawn,
  loading,
  error,
  stale,
  retry,
  phone,
  back,
  depth,
  zoomOut,
  fold,
}: {
  config: TimelineSeriesConfig<D, K>
  data: D | undefined
  requestedGranularity: "hourly" | "daily"
  drawn: React.RefObject<D | undefined>
  loading: boolean
  error: boolean
  stale: boolean
  retry: () => void
  phone: boolean
  back: ReturnType<typeof useChartZoomStack>["back"]
  depth: number
  zoomOut: () => void
  fold: () => void
}) {
  const cursor = useChartCursor()
  const drag = useCursorDrag(cursor)
  const [touching, setTouching] = useState(false)
  // New counts would move the bars under a pointer or finger, so they wait for it to lift. A marked
  // span on a phone does not wait: it keeps its times while the bars change under it. A failed
  // refetch keeps the last bars.
  const holding = phone ? touching : drag != null && !drag.settled
  const [held, setHeld] = useState(data)
  if (!holding && data && held !== data) setHeld(data)
  const shown = holding ? held : (data ?? held)
  useLayoutEffect(() => {
    drawn.current = shown
  })
  const { keys: countKeys, emptyKeys, toRows, toMarkers } = config
  const rows = useMemo(() => (shown ? toRows(shown) : []), [shown, toRows])
  const options = useChartOptions(`${config.page}-timeline`, TIMELINE_OPTIONS)
  const prefix = useId()
  const markers = useMemo(() => (shown && toMarkers ? toMarkers(shown) : []), [shown, toMarkers])
  const granularity = shown?.granularity ?? requestedGranularity
  const range = useMemo(
    () =>
      shown
        ? { startMs: Date.parse(shown.startDate), endMs: Date.parse(shown.endDate) }
        : { startMs: 0, endMs: 0 },
    [shown],
  )
  const totals = useMemo(() => sum(rows, countKeys), [rows, countKeys])
  // Curves need two points. On an empty range they would draw a colored baseline.
  const view = rows.length > 1 && totals.total > 0 ? options.view.id : "bars"
  const stacked = view === "bars" || view === "area"
  const keys = useMemo(
    () => visibleKeys(totals, { keys: countKeys, emptyKeys }),
    [totals, countKeys, emptyKeys],
  )
  const yMax = useMemo(() => {
    const heights = rows.map((row) =>
      stacked ? row.total : Math.max(...keys.map((key) => row[key])),
    )
    // Leave room above the peak for the stroke and the 5px hover marker.
    return Math.max(1, ...heights) * 1.1
  }, [rows, keys, stacked])
  // The strip has no margins and a hidden Y axis of no width, so the plot is as wide as its wrapper.
  // Only pages with markers read plotWidth, so pages without markers skip the observer. Above
  // 2 * (offset + min) px the marker label fits at every bucket position, so clamping avoids
  // re-rendering the bar chart on desktop resizes that cannot change marker placement.
  const maxLabelPlotWidth = 2 * (MARKER_LABEL_OFFSET_PX + MARKER_LABEL_MIN_PX)
  const [plotWidth, setPlotWidth] = useState(0)
  const hasMarkers = markers.length > 0
  const measurePlot = useCallback(
    (node: HTMLDivElement | null) => {
      if (!node || !hasMarkers) return
      setPlotWidth(Math.min(measureContentBox(node).width, maxLabelPlotWidth))
      return observeSettledResize(node, {
        onResize: ({ width }) => setPlotWidth(Math.min(width, maxLabelPlotWidth)),
      })
    },
    [hasMarkers, maxLabelPlotWidth],
  )
  const placed = useMemo(
    () => placeMarkers(markers, rows, range.startMs, range.endMs, plotWidth, config.markerNoun),
    [markers, rows, range, plotWidth, config.markerNoun],
  )
  const byTime = useMemo(() => new Map(rows.map((row) => [Date.parse(row.timestamp), row])), [rows])
  const series = useMemo(
    () =>
      keys.map((key) => ({
        dataKey: key,
        fill: `var(--color-${key})`,
        pattern: config.marks[key].pattern,
      })),
    [keys, config],
  )
  const barSpacerStyle = useMemo(() => barSpacer(rows.length), [rows.length])
  const geometry = useRef<Geometry | null>(null)
  const [span, setSpan] = useState<{ from: number; to: number } | null>(null)
  // Midnight can start both an hour and a day. A span only makes sense at its original bucket size.
  const previousGranularity = useRef(granularity)
  // When a refresh moves the grid, keep only the part of the span that still has buckets.
  const spanBars =
    phone &&
    span != null &&
    !holding &&
    shown != null &&
    !(byTime.has(span.from) && byTime.has(span.to))
      ? rows
          .map((row) => Date.parse(row.timestamp))
          .filter((ms) => ms >= span.from && ms <= span.to)
      : null
  const spanFrom = spanBars?.[0] ?? null
  const spanTo = spanBars?.at(-1) ?? null
  const spanGone = spanBars != null && spanBars.length === 0
  // A span belongs to the phone layout; a window widened past it drops the span with its controls.
  useEffect(() => {
    if (phone) return
    setSpan(null)
    setTouching(false)
    if (cursor.get().drag?.source === ID) cursor.setDrag(null)
  }, [phone, cursor])
  useLayoutEffect(() => {
    const changed = previousGranularity.current !== granularity
    previousGranularity.current = granularity
    if (changed || spanGone) {
      setSpan(null)
      if (cursor.get().drag?.source === ID) cursor.setDrag(null)
    } else if (spanFrom != null && spanTo != null) {
      setSpan({ from: spanFrom, to: spanTo })
      cursor.setDrag({ source: ID, from: spanFrom, to: spanTo, settled: true })
    }
  }, [granularity, spanGone, spanFrom, spanTo, cursor])

  const header = (
    <Header
      config={config}
      options={options}
      line={view === "lines"}
      cursor={cursor}
      rows={rows}
      totals={totals}
      keys={keys}
      granularity={granularity}
      range={range}
      phone={phone}
      back={back}
      depth={depth}
      zoomOut={zoomOut}
      fold={fold}
      span={span}
      failed={error && shown != null}
      retry={retry}
      clearSpan={() => {
        setSpan(null)
        cursor.setDrag(null)
      }}
    />
  )

  return (
    <div
      data-slot="log-timeline"
      className={cn(
        "@container shrink-0 border-b border-border/50 px-4",
        phone ? "pt-2.5 pb-2.5" : "pt-2.5 pb-1.5",
      )}
    >
      {header}
      {error && !shown ? (
        <div className="flex h-[74px] items-center gap-3 text-[13px] text-muted-foreground">
          Could not load the timeline.
          <Button type="button" variant="outline" size="xs" onClick={retry}>
            Retry
          </Button>
        </div>
      ) : loading || !shown ? (
        <Skeleton className="mt-2 h-[74px] w-full" />
      ) : (
        // After a failed refresh the bars may be another range's, so they only show, they don't zoom.
        <div
          ref={measurePlot}
          onKeyDownCapture={(event) => {
            if (
              phone &&
              span &&
              !event.altKey &&
              !event.ctrlKey &&
              !event.metaKey &&
              ["ArrowLeft", "ArrowRight", "Home", "End", "Escape"].includes(event.key)
            ) {
              setSpan(null)
              cursor.setDrag(null)
            }
          }}
          className={cn(
            "relative mt-2 transition-opacity",
            stale && "opacity-60",
            error && "pointer-events-none opacity-60",
          )}
        >
          <TimeChart
            id={ID}
            label={titleText(config.unit, granularity)}
            summary={summaryText(config, rows, shown.granularity, placed)}
            describe={(bucket) => {
              const row = byTime.get(bucket)
              const stamp = formatTs(bucket, shown.granularity)
              return row
                ? spokenReadout(
                    stamp,
                    readoutItems(config, row, keys),
                    `${formatNumber(row.total)} ${config.unit.other}`,
                  )
                : stamp
            }}
            config={config.chartConfig}
            rows={rows}
            granularity={shown.granularity}
            range={range}
            cursor={cursor}
            marks={
              view === "bars"
                ? {
                    kind: "bar",
                    top: (row) => byTime.get(Date.parse(row.timestamp))?.total ?? null,
                  }
                : {
                    kind: "line",
                    dots: stacked
                      ? []
                      : keys.map((key) => ({
                          key,
                          color: config.chartConfig[key].color,
                          shape: config.marks[key].shape,
                        })),
                  }
            }
            yAxis={{
              width: 0,
              hide: true,
              domain: [0, yMax],
              allowDataOverflow: true,
              niceTicks: "none",
            }}
            minZoomHours={0}
            zoomOnClick
            dragLabel={false}
            readsRaw
            grid={false}
            margin={{ top: 2, right: 0, bottom: 0, left: 0 }}
            axisHeight={20}
            geometryRef={geometry}
            className="h-[74px]"
          >
            {view === "bars" ? (
              <StackedBarsLayer
                rows={rows}
                series={series}
                spacer={barSpacerStyle}
                isAnimationActive={false}
              />
            ) : view === "lines" ? (
              series.map(({ dataKey, fill }) => (
                <Line
                  key={dataKey}
                  dataKey={dataKey}
                  type="monotone"
                  stroke={fill}
                  strokeWidth={2}
                  strokeDasharray={config.marks[dataKey].dash?.join(" ")}
                  dot={false}
                  activeDot={false}
                  isAnimationActive={false}
                />
              ))
            ) : (
              // Recharts stacks in mount order. A newly visible series can belong below an existing one.
              <Fragment key={keys.join(",")}>
                <defs>
                  {series.map(({ dataKey, fill, pattern }) => (
                    <Pattern key={dataKey} id={prefix + dataKey} color={fill} pattern={pattern} />
                  ))}
                </defs>
                {series.map(({ dataKey, fill }) => (
                  <Area
                    key={dataKey}
                    dataKey={dataKey}
                    stackId={stacked ? "s" : undefined}
                    type={stacked ? ORDERED_CURVE : "monotone"}
                    fill={`url(#${prefix + dataKey})`}
                    fillOpacity={0.25}
                    stroke={fill}
                    strokeWidth={1.5}
                    strokeDasharray={config.marks[dataKey].dash?.join(" ")}
                    activeDot={false}
                    isAnimationActive={false}
                  />
                ))}
              </Fragment>
            )}
            {placed.map(({ x }) => (
              <ReferenceLine key={x} x={x} stroke="var(--primary)" strokeDasharray="2 2" />
            ))}
          </TimeChart>
          {!phone && placed.map(({ x, label }) => label && <MarkerLabel key={x} label={label} />)}
          {phone && (
            <SpanPicker
              cursor={cursor}
              rows={rows}
              geometry={geometry}
              span={span}
              setSpan={setSpan}
              setTouching={setTouching}
            />
          )}
        </div>
      )}
      {phone && span && shown && (
        <SpanLine
          breakdown={
            <Breakdown
              line={view === "lines"}
              config={config}
              keys={keys}
              source={sum(
                rows.filter(
                  (row) =>
                    Date.parse(row.timestamp) >= span.from && Date.parse(row.timestamp) <= span.to,
                ),
                config.keys,
              )}
            />
          }
          unit={config.unit}
          rows={rows}
          span={span}
          granularity={shown.granularity}
          range={range}
          disabled={stale || error}
          onShow={() => {
            setSpan(null)
            cursor.setDrag(null)
          }}
        />
      )}
    </div>
  )
}

/** Where a marker's label sits over the strip: beside its line, no wider than the room on that
 *  side or the label maximum. CSS cuts the text to that width. */
export function markerLabelStyle(label: NonNullable<PlacedMarker["label"]>): {
  left?: string
  right?: string
  maxWidth: string
} {
  const line = label.at * 100
  const offset = `${MARKER_LABEL_OFFSET_PX}px`
  const room = (percent: number) => `min(calc(${percent}% - ${offset}), ${MARKER_LABEL_MAX})`
  return label.side === "insideTopLeft"
    ? { left: `calc(${line}% + ${offset})`, maxWidth: room(100 - line) }
    : { right: `calc(${100 - line}% + ${offset})`, maxWidth: room(line) }
}

/** A marker's label over the strip, beside its line. The summary names it for screen readers. */
function MarkerLabel({ label }: { label: NonNullable<PlacedMarker["label"]> }) {
  return (
    <span
      aria-hidden="true"
      data-slot="timeline-marker-label"
      style={markerLabelStyle(label)}
      className="pointer-events-none absolute top-0.5 flex items-center gap-1 rounded-full border border-primary/40 bg-card/90 px-1.5 text-[10px] leading-4 text-foreground"
    >
      <Sparkles className="size-2.5 shrink-0 text-primary" />
      <span className="min-w-0 truncate">{label.text}</span>
    </span>
  )
}

function readoutItems<K extends string>(
  config: Pick<TimelineSeriesConfig<unknown, K>, "chartConfig" | "shortLabels">,
  source: Counts<K>,
  keys: readonly K[],
) {
  return keys.map((key) => ({
    key,
    label: config.shortLabels[key],
    color: config.chartConfig[key].color,
    value: formatNumber(source[key]),
  }))
}

function Breakdown<D, K extends string>({
  config,
  source,
  totals,
  keys,
  line,
}: {
  config: TimelineSeriesConfig<D, K>
  source: Counts<K>
  totals?: Counts<K>
  line: boolean
  keys: readonly K[]
}) {
  return (
    <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] tabular-nums">
      {readoutItems(config, source, keys).map((item) => (
        <span className="inline-flex items-center gap-1" key={item.key}>
          <MarkKey line={line} color={item.color} mark={config.marks[item.key]} />
          {item.label}{" "}
          <b
            className="font-semibold text-foreground"
            style={totals && { minWidth: `${formatNumber(totals[item.key]).length}ch` }}
          >
            {item.value}
          </b>
        </span>
      ))}
    </span>
  )
}

function Header<D, K extends string>({
  config,
  options,
  line,
  cursor,
  rows,
  totals,
  keys,
  granularity,
  range,
  phone,
  back,
  depth,
  zoomOut,
  fold,
  span,
  failed,
  retry,
  clearSpan,
}: {
  config: TimelineSeriesConfig<D, K>
  options: ChartOptionsState
  line: boolean
  failed: boolean
  retry: () => void
  cursor: ChartCursor
  rows: readonly CountRow<K>[]
  totals: Counts<K>
  keys: readonly K[]
  granularity: string | undefined
  range: { startMs: number; endMs: number }
  phone: boolean
  back: ReturnType<typeof useChartZoomStack>["back"]
  depth: number
  zoomOut: () => void
  fold: () => void
  span: { from: number; to: number } | null
  clearSpan: () => void
}) {
  const hovered = useCursorRow(cursor, rows)
  const bucket = useCursorBucket(cursor)
  const drag = useCursorDrag(cursor)
  const dragged = useDraggedRows(cursor, rows)
  const times = useMemo(() => rows.map((row) => Date.parse(row.timestamp)), [rows])
  const selection =
    drag && drag.source === ID ? dragSelection(times, drag.from, drag.to, granularity, range) : null

  const source = dragged ? sum(dragged, config.keys) : failed ? totals : (hovered ?? totals)
  const viewMenu = (
    <ChartOptionsMenu
      title={titleText(config.unit, granularity)}
      spec={TIMELINE_OPTIONS}
      options={options}
      viewOnly
      compactPhone={phone}
    />
  )
  if (phone) {
    return (
      <>
        <div className="flex min-h-5 items-center gap-1 text-[12.5px] text-muted-foreground">
          <Title granularity={granularity} unit={config.unit} />
          {failed && (
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              className="-my-2.5 ml-auto text-foreground"
              aria-label="Could not refresh the timeline. Retry"
              onClick={retry}
            >
              <RotateCw />
            </Button>
          )}
          {span ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className={cn("-my-2.5 text-foreground", !failed && "ml-auto")}
              onClick={clearSpan}
            >
              Clear
            </Button>
          ) : back ? (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              className={cn("-my-2.5 text-foreground", !failed && "ml-auto")}
              onClick={() => {
                cursor.set(null)
                zoomOut()
              }}
            >
              <ZoomOut />
              <span className="@max-[20rem]:sr-only">Zoom out</span>
            </Button>
          ) : failed ? null : (
            <span className="ml-auto">
              <span className="@max-[24rem]:hidden">Drag across to pick a span</span>
              <span className="hidden @min-[19rem]:@max-[24rem]:inline">Drag to pick</span>
            </span>
          )}
          {viewMenu}
          <Button
            type="button"
            variant="ghost"
            size="icon-sm"
            className="-my-2.5 -mr-2"
            aria-label="Hide the timeline"
            aria-expanded
            onClick={fold}
          >
            <ChevronUp />
          </Button>
        </div>
        {!span && (
          <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            {hovered && !failed && <span>{formatTs(hovered.timestamp, granularity)}</span>}
            <strong className="text-foreground">
              {formatNumber(source.total)} {config.unit.other}
            </strong>
            <Breakdown line={line} config={config} source={source} keys={keys} />
          </div>
        )}
      </>
    )
  }

  const span_ = selection ? selectionText(selection, times, granularity) : null
  return (
    <div
      data-reading={span_ != null || (bucket != null && hovered != null) || undefined}
      data-failed={failed || undefined}
      className="group/head flex min-h-6 flex-wrap items-center gap-x-4 gap-y-1 text-[12.5px] text-muted-foreground tabular-nums"
    >
      <Title granularity={granularity} unit={config.unit} />
      {/* Reserve the width of the range counts and timestamp. Rewrapping under
          the pointer moves the bars and can cancel the hover. */}
      <span>
        <b
          className="inline-block font-semibold text-foreground"
          style={{ minWidth: `${formatNumber(totals.total).length}ch` }}
        >
          {formatNumber(source.total)}
        </b>{" "}
        {config.unit.other}
      </span>
      <div className="min-w-0 flex-1 @max-[46rem]:order-last @max-[46rem]:basis-full">
        <Breakdown line={line} config={config} source={source} totals={totals} keys={keys} />
      </div>
      <div className="ml-auto w-56 max-w-full text-right text-xs @max-[60rem]:w-36">
        {failed ? (
          <span className="inline-flex items-center gap-2 text-xs">
            <span className="@max-[46rem]:hidden">Could not refresh the timeline.</span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="-my-1.5"
              aria-label="Could not refresh the timeline. Retry"
              onClick={retry}
            >
              Retry
            </Button>
          </span>
        ) : span_ ? (
          <span className="text-xs font-medium text-foreground">
            {span_.when} <span className="font-normal text-muted-foreground">· {span_.length}</span>
          </span>
        ) : bucket != null && hovered ? (
          <span className="text-xs font-medium text-foreground">
            {formatTs(hovered.timestamp, granularity)}
          </span>
        ) : back ? null : (
          <span className="text-xs @max-[60rem]:hidden">
            Drag to zoom or click one {granularity === "daily" ? "day" : "hour"}
          </span>
        )}
      </div>
      {back && !span_ && (
        <ZoomOutButton
          back={back}
          onClick={() => {
            cursor.set(null)
            zoomOut()
            if (depth === 1) {
              Array.from(document.querySelectorAll<HTMLElement>('button[aria-label^="Time range"]'))
                .find((button) => button.offsetParent !== null)
                ?.focus()
            }
          }}
        />
      )}
      <ChartBucketsMenu />
      {viewMenu}
    </div>
  )
}

function nearestIndex(centers: readonly number[], x: number): number {
  let best = 0
  for (let index = 1; index < centers.length; index++) {
    if (Math.abs(centers[index] - x) < Math.abs(centers[best] - x)) best = index
  }
  return best
}

/** Movement that decides between marking a span and scrolling the page. */
const SLOP_PX = 8

/**
 * Touch layer over the phone chart. A sideways drag marks a span and the two
 * handles move its ends. The span lives in the shared cursor as a drag, so
 * the chart draws it; auto refresh holds only while a finger is down.
 */
function SpanPicker({
  cursor,
  rows,
  geometry,
  span,
  setSpan,
  setTouching,
}: {
  cursor: ChartCursor
  rows: readonly { timestamp: string }[]
  geometry: React.RefObject<Geometry | null>
  span: { from: number; to: number } | null
  setSpan: (span: { from: number; to: number } | null) => void
  setTouching: (touching: boolean) => void
}) {
  const layer = useRef<HTMLDivElement>(null)
  // The handles sit on the chart's bar positions, which move when the strip is resized.
  const [, setWidth] = useState(0)
  useEffect(() => {
    const node = layer.current
    if (!node) return
    let frame = 0
    // A frame later, after the chart has laid out its bars at the new width.
    const observer = new ResizeObserver(([entry]) => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setWidth(entry.contentRect.width))
    })
    observer.observe(node)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])
  const gesture = useRef<{
    id: number
    x: number
    y: number
    /** The end that stays put: where a new span started, or the end opposite a dragged handle. */
    anchor: number | null
    moving: "new" | "handle" | null
  } | null>(null)
  const bucketAt = (clientX: number): number | null => {
    const shape = geometry.current
    const box = layer.current?.getBoundingClientRect()
    if (!shape || !box || shape.centers.length !== rows.length || rows.length === 0) return null
    return Date.parse(rows[nearestIndex(shape.centers, clientX - box.left)].timestamp)
  }
  const mark = (from: number, to: number) => {
    const next = { from: Math.min(from, to), to: Math.max(from, to) }
    setSpan(next)
    cursor.setDrag({ source: ID, ...next })
  }
  const lift = () => {
    gesture.current = null
    setTouching(false)
    const drag = cursor.get().drag
    if (drag?.source === ID && !drag.settled) cursor.setDrag({ ...drag, settled: true })
  }

  const shape = geometry.current
  const times = rows.map((row) => Date.parse(row.timestamp))
  const first = span ? times.indexOf(span.from) : -1
  const last = span ? times.indexOf(span.to) : -1
  const step = shape && rows.length ? shape.plotWidth / rows.length : 0
  const edges =
    shape && first >= 0 && last >= 0 && shape.centers.length === rows.length
      ? { from: shape.centers[first] - step / 2, to: shape.centers[last] + step / 2 }
      : null

  return (
    <div
      ref={layer}
      className="absolute inset-0 touch-pan-y"
      // After a tap moves the chart up, the browser can send its click to Show these.
      onTouchEnd={(event) => {
        if (event.cancelable) event.preventDefault()
      }}
      onPointerDown={(event) => {
        const handle = (event.target as HTMLElement).closest<HTMLElement>("[data-handle]")
        const end = handle?.dataset.handle
        gesture.current = {
          id: event.pointerId,
          x: event.clientX,
          y: event.clientY,
          anchor: span && end ? (end === "from" ? span.to : span.from) : bucketAt(event.clientX),
          moving: span && end ? "handle" : null,
        }
        if (span && end) {
          setTouching(true)
          // Pressed, the span is a running drag again, which holds auto refresh until the lift.
          cursor.setDrag({ source: ID, ...span })
          event.currentTarget.setPointerCapture(event.pointerId)
        }
      }}
      onPointerMove={(event) => {
        const held = gesture.current
        if (!held || held.id !== event.pointerId) return
        if (!held.moving) {
          const dx = Math.abs(event.clientX - held.x)
          const dy = Math.abs(event.clientY - held.y)
          if (dy > SLOP_PX && dy >= dx) {
            gesture.current = null
            return
          }
          if (dx <= SLOP_PX || held.anchor == null) return
          held.moving = "new"
          setTouching(true)
          event.currentTarget.setPointerCapture(event.pointerId)
        }
        const at = bucketAt(event.clientX)
        if (at != null && held.anchor != null) mark(held.anchor, at)
      }}
      onPointerUp={(event) => {
        const held = gesture.current
        if (!held || held.id !== event.pointerId) return
        if (
          !held.moving &&
          held.anchor != null &&
          Math.abs(event.clientX - held.x) <= SLOP_PX &&
          Math.abs(event.clientY - held.y) <= SLOP_PX
        ) {
          cursor.set(null)
          mark(held.anchor, held.anchor)
        }
        lift()
      }}
      onPointerCancel={lift}
    >
      {edges &&
        (["from", "to"] as const).map((end) => (
          <span
            key={end}
            data-handle={end}
            aria-hidden
            // The default button's colors, the dark tint mixed onto the card so the bars don't show through.
            className="absolute top-[28px] grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border border-transparent bg-primary text-primary-foreground shadow-[0_0_0_3px_var(--card)] dark:border-primary/30 dark:bg-[color-mix(in_oklab,var(--primary)_20%,var(--card))] dark:text-primary"
            style={{ left: edges[end] }}
          >
            <svg viewBox="0 0 12 12" className="size-3" aria-hidden>
              <path
                d="M4.5 3 1.5 6l3 3M7.5 3l3 3-3 3"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.5"
              />
            </svg>
          </span>
        ))}
    </div>
  )
}

function SpanLine({
  breakdown,
  unit,
  rows,
  span,
  granularity,
  range,
  disabled,
  onShow,
}: {
  unit: { one: string; other: string }
  breakdown: React.ReactNode
  rows: readonly { timestamp: string; total: number }[]
  span: { from: number; to: number }
  granularity: string
  range: { startMs: number; endMs: number }
  /** The bars may be another range's while new counts load or after they failed. */
  disabled: boolean
  onShow: () => void
}) {
  const cursor = useChartCursor()
  const times = rows.map((row) => Date.parse(row.timestamp))
  const selection = dragSelection(times, span.from, span.to, granularity, range)
  const zoom = useChartZoom()
  if (!selection) return null
  const picked = rows.slice(selection.first, selection.last + 1)
  const counted = picked.reduce((total, row) => total + row.total, 0)
  const { length } = selectionText(selection, times, granularity)
  const format = granularity === "daily" && !selection.clipped ? SHORT_DAY : SHORT_HOUR
  const end = format === SHORT_DAY ? times[selection.last] : selection.endMs
  const when =
    format === SHORT_DAY && selection.first === selection.last
      ? format.format(selection.startMs)
      : `${format.format(selection.startMs)} to ${format.format(end)}`
  const fits = zoom?.fits(selection.startMs, selection.endMs) ?? false
  return (
    <div className="mt-2.5 flex flex-wrap items-center gap-2">
      <div className="min-w-0">
        <div className="truncate text-[13px] font-semibold tabular-nums">{when}</div>
        <div className="truncate text-xs text-muted-foreground tabular-nums">
          {formatNumber(counted)} {counted === 1 ? unit.one : unit.other} in {length}
        </div>
      </div>
      <Button
        type="button"
        className="ml-auto h-10 rounded-[10px] px-3"
        disabled={disabled || !fits}
        onClick={() => {
          cursor.set(null)
          onShow()
          zoom?.to(selection.startMs, selection.endMs)
        }}
      >
        <Search />
        Show these
      </Button>
      <div className="basis-full">{breakdown}</div>
    </div>
  )
}
