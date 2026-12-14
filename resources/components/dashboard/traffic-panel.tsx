import { useId, useMemo, useState, type PointerEvent } from "react"
import { BarChart3 } from "lucide-react"
import { Area, AreaChart, CartesianGrid, ReferenceLine, XAxis, YAxis } from "recharts"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { Button } from "@/components/ui/button"
import { ChartContainer } from "@/components/ui/chart"
import { useKeptSinceMs, useReadsRawRows } from "@/components/analytics/use-traffic-buckets"
import { Skeleton } from "@/components/ui/skeleton"
import { formatBytes, formatNumber, type TimeSeriesResponse, type ProblemSummary } from "@/lib/api"
import { BROWSER_TZ } from "@/lib/datetime"
import { setCardCharts } from "@/lib/card-charts"
import { useTimeRange } from "@/lib/time-range-context"
import { rangeSubtitle } from "@/lib/time-range-labels"
import { cn } from "@/lib/utils"
import {
  bucketLabel as label,
  metrics,
  plotSeries,
  type Metric,
  type OpenPreview,
} from "./traffic-series"
import { ReadError, SnapshotTime, MissingTraffic } from "./availability"
import { Jump, Panel, Responses, trend } from "./panels"
import { timingNote } from "./summary-sections"
import type { useOverviewSeries, useOverviewData } from "@/lib/queries"

const compact = new Intl.NumberFormat(undefined, { notation: "compact", maximumFractionDigits: 1 })
const time = new Intl.DateTimeFormat(undefined, {
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
})
const date = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric" })
const number = (value: number | null, metric: Metric) =>
  value == null
    ? "n/a"
    : metric === "avgRequestTime"
      ? formatNumber(Math.round(value * 1000)) + " ms"
      : formatNumber(value)

function bucketValue(value: number | null, metric: Metric) {
  const formatted = number(value, metric)
  if (value == null || metric === "avgRequestTime") return formatted
  const unit = metric === "status5xx" ? "server error" : "request"
  return formatted + " " + unit + (value === 1 ? "" : "s") + (value === 0 ? " recorded" : "")
}

function Plot({
  refresh,
  current,
  previous,
  comparisonError,
  metric,
  preview,
  problem,
}: {
  refresh: number
  current: TimeSeriesResponse
  previous?: TimeSeriesResponse
  comparisonError: React.ReactNode
  metric: Metric
  preview?: OpenPreview
  problem?: ProblemSummary
}) {
  const id = useId().replaceAll(":", "")
  const { range } = useTimeRange()
  const kept = useKeptSinceMs()
  const readsRaw = useReadsRawRows()
  const start = Date.parse(current.startDate),
    end = Date.parse(current.endDate)
  const points = useMemo(
    () => plotSeries(current, metric, kept, BROWSER_TZ, refresh, readsRaw),
    [current, metric, kept, refresh, readsRaw],
  )
  const prior = useMemo(
    () =>
      previous
        ? plotSeries(previous, metric, kept, BROWSER_TZ, refresh, readsRaw).filter(
            (p) => p.covered.end <= start,
          )
        : [],
    [previous, metric, kept, start, refresh, readsRaw],
  )
  const [hover, setHover] = useState<number | null>(null)
  const [selected, setSelected] = useState<number | null>(null)
  const active = points.find((p) => p.timestamp === (hover ?? selected))
  const comparison =
    active && previous
      ? prior.find((p) => {
          const at = Date.parse(previous.startDate) + (active.start + active.end) / 2 - start
          return at >= p.start && at < p.end
        })
      : undefined
  // A native slider spaces its steps evenly. Partial days, expired hours and DST do not.
  function bucketAt(event: PointerEvent<HTMLInputElement>) {
    const bounds = event.currentTarget.getBoundingClientRect()
    const fraction = Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width))
    const at = Math.min(end - 1, start + fraction * (end - start))
    return points.find((point) => point.start <= at && at < point.end)?.timestamp ?? null
  }
  const color = metrics[metric].color
  const incident = problem ? Date.parse(problem.returnedAt ?? problem.firstSeen) : NaN
  const open = () => {
    if (active && preview)
      preview({
        start: active.start,
        end: active.end,
        clipped: active.clipped,
        status: metric === "status5xx" ? 5 : undefined,
        slowest: metric === "avgRequestTime",
      })
  }
  if (!points.some((p) => p.value != null))
    return (
      <div className="my-auto py-8 text-sm text-muted-foreground">
        {metric === "avgRequestTime"
          ? "No measured request times."
          : "No traffic data for this range."}
        {comparisonError}
      </div>
    )
  const compared = prior.some((p) => p.value != null)
  const width = metric === "avgRequestTime" ? 54 : 42
  const axis = end - start <= 86400000 ? time : date
  const marker =
    incident >= start && incident < end ? (incident - start) / (end - start) : undefined
  const readout = active
    ? label(active.timestamp) + " · " + bucketValue(active.value, metric)
    : "Select a bucket with the arrow keys"
  return (
    <>
      {!readsRaw && (
        <div className="sr-only">
          Chart values include whole buckets. Request previews stay within the selected range.
        </div>
      )}
      <div className="relative mt-auto pt-5">
        {marker != null && (
          <span
            className="pointer-events-none absolute top-0 z-10 whitespace-nowrap rounded-md bg-card px-1.5 text-[11px] font-medium text-[var(--pulse-danger)]"
            style={{ left: "clamp(0px," + marker * 100 + "% - 55px,100% - 182px)" }}
          >
            {axis === date && date.format(incident) + " "}
            {time.format(incident)} · {problem?.returnedAt ? "Returned" : "New problem"}
          </span>
        )}
        <ChartContainer config={{}} className="aspect-auto h-56 w-full phone:h-44" aria-hidden>
          <AreaChart accessibilityLayer={false} margin={{ left: 0, right: 8, bottom: 0, top: 4 }}>
            <defs>
              <linearGradient id={id} x1="0" x2="0" y1="0" y2="1">
                <stop offset="0%" stopColor={color} stopOpacity=".32" />
                <stop offset="100%" stopColor={color} stopOpacity=".02" />
              </linearGradient>
            </defs>
            <CartesianGrid vertical={false} strokeDasharray="3 4" />
            <XAxis
              dataKey="position"
              type="number"
              domain={[0, 1]}
              allowDataOverflow
              ticks={[0, 0.25, 0.5, 0.75, 1]}
              axisLine={false}
              tickLine={false}
              tickMargin={9}
              tickFormatter={(x) => axis.format(start + x * (end - start))}
            />
            <YAxis
              width={width}
              tickLine={false}
              axisLine={false}
              tickFormatter={(n) =>
                metric === "avgRequestTime" ? compact.format(n * 1000) + "ms" : compact.format(n)
              }
            />
            {compared && (
              <Area
                data={prior}
                type="monotone"
                dataKey="value"
                stroke="var(--muted-foreground)"
                strokeDasharray="4 4"
                fill="none"
                isAnimationActive={false}
                dot={false}
              />
            )}
            <Area
              data={points}
              type="monotone"
              dataKey="value"
              stroke={color}
              fill={"url(#" + id + ")"}
              fillOpacity={1}
              strokeWidth={2}
              dot={
                metric === "avgRequestTime"
                  ? ({ cx, cy, index }) =>
                      points[index]?.value != null &&
                      points[index - 1]?.value == null &&
                      points[index + 1]?.value == null ? (
                        <circle key={index} cx={cx} cy={cy} r={3} fill={color} />
                      ) : (
                        <></>
                      )
                  : points.length === 1
              }
              isAnimationActive={false}
            />
            {marker != null && (
              <ReferenceLine x={marker} stroke="var(--pulse-danger)" strokeDasharray="4 3" />
            )}
            {active && <ReferenceLine x={active.position} stroke={color} />}
          </AreaChart>
        </ChartContainer>
        <input
          type="range"
          aria-label={metrics[metric].label + " by bucket"}
          min={0}
          max={points.length - 1}
          value={active ? points.indexOf(active) : 0}
          aria-valuetext={
            compared && comparison
              ? readout +
                ", previous " +
                label(comparison.timestamp) +
                ", " +
                bucketValue(comparison.value, metric)
              : readout
          }
          className="absolute inset-y-5 right-2 cursor-crosshair touch-pan-y appearance-none bg-transparent opacity-0"
          style={{ left: width, width: "calc(100% - " + (width + 8) + "px)" }}
          onFocus={() => {
            setHover(null)
            setSelected(active?.timestamp ?? points[0].timestamp)
          }}
          onChange={(event) => setSelected(points[event.currentTarget.valueAsNumber].timestamp)}
          onPointerDown={(event) => {
            if (!event.isPrimary || event.button !== 0) return
            event.preventDefault()
            event.currentTarget.setPointerCapture(event.pointerId)
            setHover(null)
            if (event.pointerType === "mouse") {
              event.currentTarget.focus({ preventScroll: true })
              setSelected(bucketAt(event))
            }
          }}
          onPointerUp={(event) => {
            if (!event.currentTarget.hasPointerCapture(event.pointerId)) return
            event.currentTarget.focus({ preventScroll: true })
            setSelected(bucketAt(event))
          }}
          onPointerLeave={() => setHover(null)}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) {
              setSelected(bucketAt(event))
            } else if (event.pointerType === "mouse" && !event.buttons && selected === null) {
              setHover(bucketAt(event))
            }
          }}
          onKeyDown={(event) => {
            setHover(null)
            if (event.key === "Enter") {
              // The sheet focuses Close immediately. The same Enter can activate it.
              event.preventDefault()
              open()
            }
            if (event.key === "Escape") setSelected(null)
          }}
        />
        {active && hover !== null && (
          <div
            className="pointer-events-none absolute top-8 z-20 rounded-md border bg-popover p-2 text-xs text-popover-foreground shadow-sm"
            style={active.position > 0.5 ? { left: 42 } : { right: 8 }}
          >
            <b>{readout}</b>
            {!readsRaw && " · Whole bucket"}
            {compared && comparison && (
              <div>
                Previous · {label(comparison.timestamp)} · {bucketValue(comparison.value, metric)}
              </div>
            )}
            <div className="mt-1 text-muted-foreground">Click to select a bucket</div>
          </div>
        )}
      </div>
      {active && hover === null && (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted p-2 text-xs">
          <div>
            <b>{readout}</b>
            {!readsRaw && " · Whole bucket"}
            {compared && comparison && (
              <div>
                Previous · {label(comparison.timestamp)} · {bucketValue(comparison.value, metric)}
              </div>
            )}
            {active.clipped && (
              <p>
                Preview only covers {label(active.start)} to {label(active.end)}.
              </p>
            )}
          </div>
          <Button
            variant="outline"
            size="sm"
            disabled={!preview}
            className="phone:h-11 phone:w-full"
            onClick={open}
          >
            Show requests
          </Button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-4 text-xs text-muted-foreground">
        <span className="flex items-center gap-1.5">
          <i className="w-4 border-t-2" style={{ borderColor: color }} />
          {rangeSubtitle(range)}
        </span>
        {compared && (
          <span className="flex items-center gap-1.5">
            <i className="w-4 border-t-2 border-dashed border-muted-foreground" />
            Previous period
          </span>
        )}
        {comparisonError}
        <span className="ml-auto">
          <Jump to="/analytics">Analytics</Jump>
        </span>
      </div>
    </>
  )
}

export function TrafficPanel({
  scope,
  totals,
  series,
  phone,
  preview,
  problem,
  settings,
}: {
  scope: string
  totals: ReturnType<typeof useOverviewData>["summary"]
  series: ReturnType<typeof useOverviewSeries>
  phone: boolean
  preview?: OpenPreview
  problem?: ProblemSummary
  settings: () => void
}) {
  const [metric, setMetric] = useState<Metric>("totalRequests")
  const { access, previous, shown, drawable } = series
  const { data: summary, failed } = totals
  const sameSnapshot =
    failed && summary && access.failed && access.data && totals.refresh === access.refresh
  const totalsError = failed && (
    <ReadError
      source="totals"
      quiet={!!summary || !access.data}
      saved={!!summary}
      retry={totals.retry}
    />
  )
  const trendError = access.failed && (
    <ReadError
      source="access"
      quiet={!!access.data || !summary}
      saved={!!access.data}
      retry={access.retry}
    />
  )
  const comparisonError = previous.failed && (
    <ReadError source="previous" quiet={!access.data} retry={previous.retry} />
  )
  if (failed && !summary && (!shown || (access.failed && !access.data))) {
    return (
      <Panel title="Traffic" icon={BarChart3}>
        <MissingTraffic />
        {totalsError}
        {trendError}
        {comparisonError}
      </Panel>
    )
  }
  const cur = summary?.currentPeriod,
    base = summary?.previousPeriod?.[metric]
  const delta = trend(
    cur && cur[metric] != null && base ? ((cur[metric] - base) * 100) / base : null,
    base,
  )
  const keys = Object.keys(metrics) as Metric[]
  const controls = (
    <TabsList aria-label="Traffic metric">
      {keys.map((key) => (
        <TabsTrigger key={key} value={key} className="max-[350px]:px-1 max-[350px]:text-xs">
          {metrics[key].label}
        </TabsTrigger>
      ))}
    </TabsList>
  )
  const content = (
    <>
      {totalsError}
      {failed && summary && (
        <SnapshotTime label={sameSnapshot ? "As of" : "Totals from"} at={totals.refresh} />
      )}
      {cur ? (
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2 text-xs text-muted-foreground">
          <div>
            <strong className="mb-1 block text-[clamp(1.7rem,4cqi,2.5rem)] leading-tight font-semibold tracking-tight text-foreground">
              {number(cur[metric], metric)}
            </strong>
            <span>{metrics[metric].title}</span>
            {delta && (
              <span className="whitespace-nowrap">
                <span aria-hidden> · </span>
                <span
                  className={cn(
                    "font-medium",
                    metric === "status5xx" && delta.startsWith("+") && "text-[var(--pulse-danger)]",
                  )}
                >
                  {delta}
                </span>
                <span className="sr-only"> vs previous period</span>
              </span>
            )}
            {metric === "avgRequestTime" && timingNote(cur) && " · " + timingNote(cur)}
          </div>
          {!phone && (
            <>
              <div>
                <strong className="mb-1 block text-2xl font-semibold tracking-tight text-foreground">
                  {formatNumber(cur.uniqueIps)}
                </strong>
                Unique IPs with location
              </div>
              <div>
                <strong className="mb-1 block text-2xl font-semibold tracking-tight text-foreground">
                  {formatBytes(cur.totalBytesSent)}
                </strong>
                Bandwidth
              </div>
            </>
          )}
        </div>
      ) : (
        !failed && <Skeleton className="h-16" />
      )}
      {trendError}
      {!access.data && comparisonError}
      {shown ? (
        access.data ? (
          <>
            {access.failed && !sameSnapshot && (
              <SnapshotTime label="Trend from" at={access.refresh} />
            )}
            <Plot
              key={scope + series.granularity + metric}
              refresh={access.refresh}
              comparisonError={comparisonError}
              current={access.data}
              previous={
                preview && access.current && base && access.refresh === previous.refresh
                  ? previous.current
                  : undefined
              }
              problem={access.current ? problem : undefined}
              metric={metric}
              preview={access.current ? preview : undefined}
            />
          </>
        ) : (
          !access.failed && <Skeleton className="h-56" />
        )
      ) : (
        <>
          <div className="flex flex-wrap justify-between gap-2 rounded-md bg-muted p-3 text-xs">
            {drawable ? "Card charts are off." : "Too few buckets to draw a trend."}
            <button
              className="tap-area font-medium text-primary"
              data-overview-charts
              onClick={(event) => {
                if (!phone && drawable) {
                  setCardCharts("overview", true)
                  document.getElementById("overview-card-charts")?.focus()
                } else {
                  event.currentTarget.focus()
                  settings()
                }
              }}
            >
              {!phone && drawable ? "Show charts" : "Chart settings"}
            </button>
          </div>
          {!phone && cur && summary && (
            <Responses
              period={cur}
              range={{ start: Date.parse(summary.startDate), end: Date.parse(summary.endDate) }}
              preview={preview}
            />
          )}
          <Jump to="/analytics">Analytics</Jump>
        </>
      )}
    </>
  )
  return (
    <Tabs value={metric} onValueChange={(value) => setMetric(value as Metric)} className="min-w-0">
      <Panel title="Traffic" icon={BarChart3} action={controls} className="flex-1">
        {keys.map((key) => (
          <TabsContent
            tabIndex={-1}
            key={key}
            value={key}
            className="min-w-0 flex-col gap-4 data-[state=active]:flex phone:gap-3"
          >
            {content}
          </TabsContent>
        ))}
      </Panel>
    </Tabs>
  )
}
