import { useTrafficPoint } from "@/hooks/use-request-preview"
import type { MutedScope } from "@/lib/muted-ips"
import { ErrorTraffic, ErrorCount, useRequestErrors } from "./error-traffic"
import { TrafficPlot, trafficNumber, type RequestOverlay } from "./traffic-plot"
import { useMemo, useRef, useState } from "react"
import { BarChart3 } from "lucide-react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useKeptSinceMs, useReadsRawRows } from "@/components/analytics/use-traffic-buckets"
import { Skeleton } from "@/components/ui/skeleton"
import { formatBytes, formatNumber, type TimeSeriesResponse, type ProblemSummary } from "@/lib/api"
import { BROWSER_TZ } from "@/lib/datetime"
import { setCardCharts } from "@/lib/card-charts"
import { cn } from "@/lib/utils"
import { metrics, plotSeries, type Metric, type OpenPreview } from "./traffic-series"
import { ReadError, SnapshotTime, MissingTraffic } from "./availability"
import { Jump, Panel, Responses, trend } from "./panels"
import { timingNote } from "./summary-sections"
import type { useOverviewSeries, useOverviewData } from "@/lib/queries"

function Plot({
  refresh,
  current,
  previous,
  comparisonError,
  overlay,
  metric,
  preview,
  problem,
}: {
  refresh: number
  current: TimeSeriesResponse
  previous?: TimeSeriesResponse
  comparisonError: React.ReactNode
  overlay?: RequestOverlay
  metric: Metric
  preview?: OpenPreview
  problem?: ProblemSummary
}) {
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
  return (
    <TrafficPlot
      granularity={current.granularity === "hourly" ? "hourly" : "daily"}
      {...{ start, end, points, prior, metric, problem, comparisonError, overlay, readsRaw }}
      previousStart={previous && Date.parse(previous.startDate)}
      preview={
        preview &&
        ((point) =>
          preview({
            start: point.start,
            end: point.end,
            clipped: point.clipped,
            status: metric === "status5xx" ? 5 : undefined,
            slowest: metric === "avgRequestTime",
          }))
      }
    />
  )
}

export function TrafficPanel({
  scope,
  totals,
  series,
  phone,
  preview,
  errorPreview,
  errorScope,
  problem,
  settings,
}: {
  scope: string
  totals: ReturnType<typeof useOverviewData>["summary"]
  series: ReturnType<typeof useOverviewSeries>
  phone: boolean
  preview?: OpenPreview
  problem?: ProblemSummary
  errorPreview: OpenPreview
  errorScope?: MutedScope
  settings: () => void
}) {
  const errorTab = useRef<HTMLButtonElement>(null)
  const { point, select } = useTrafficPoint()
  const [chosen, setTab] = useState<Metric | "logs">(point?.metric ?? "totalRequests")
  const tab = chosen === "logs" && !errorScope ? "totalRequests" : chosen
  const [linkedMetric, setLinkedMetric] = useState(point?.metric)
  if (linkedMetric !== point?.metric) {
    setLinkedMetric(point?.metric)
    if (point) setTab(point.metric)
  }
  function changeTab(value: typeof tab) {
    if (point) select()
    setTab(value)
  }
  const metric = tab === "logs" ? "totalRequests" : tab
  const { access, previous, shown, drawable } = series
  const { data: summary, failed } = totals
  const errors = useRequestErrors(
    series,
    tab === "totalRequests" && (summary || access.current) ? errorScope : undefined,
  )
  const plotPrevious = errors.saved
    ? errors.saved.previous
    : access.current && access.refresh === previous.refresh
      ? previous.current
      : undefined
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
  const missing = failed && !summary && (!shown || (access.failed && !access.data))
  if (missing && !errorScope) {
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
  const tabClass = errorScope
    ? "phone:px-1 phone:text-[13px] max-[350px]:px-0.5 max-[350px]:text-xs"
    : "max-[350px]:px-1 max-[350px]:text-xs"
  const controls = (
    <TabsList aria-label="Traffic metric" className={errorScope ? "max-[500px]:w-full" : undefined}>
      {keys.map((key) => (
        <TabsTrigger key={key} value={key} className={tabClass}>
          {metrics[key].label}
        </TabsTrigger>
      ))}
      {errorScope && (
        <TabsTrigger ref={errorTab} value="logs" className={tabClass}>
          Error logs
        </TabsTrigger>
      )}
    </TabsList>
  )
  const chartSettings = (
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
  )
  const errorCount = errorScope && tab === "totalRequests" && (
    <ErrorCount
      count={errors.count}
      muted={errorScope}
      open={() => {
        changeTab("logs")
        errorTab.current?.focus()
      }}
    />
  )
  const content = (
    <>
      {missing && <MissingTraffic />}
      {totalsError}
      {failed && summary && (
        <SnapshotTime label={sameSnapshot ? "As of" : "Totals from"} at={totals.refresh} />
      )}
      {cur ? (
        <div className="flex flex-wrap items-end gap-x-6 gap-y-2 text-xs text-muted-foreground has-[[data-coverage-note]]:pb-4">
          <div>
            <strong className="mb-1 block text-[clamp(1.7rem,4cqi,2.5rem)] leading-tight font-semibold tracking-tight text-foreground">
              {trafficNumber(cur[metric], metric)}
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
          {errorCount}
        </div>
      ) : (
        !failed && <Skeleton className="h-16" />
      )}
      {!cur && failed && access.current && errorCount && (
        <div className="text-xs text-muted-foreground has-[[data-coverage-note]]:pb-4">
          {errorCount}
        </div>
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
              refresh={errors.saved?.refresh ?? access.refresh}
              comparisonError={comparisonError}
              overlay={errors.overlay}
              current={errors.saved?.current ?? access.data}
              previous={preview && base ? plotPrevious : undefined}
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
          {chartSettings}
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
    <Tabs value={tab} onValueChange={(value) => changeTab(value as typeof tab)} className="min-w-0">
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
        {errorScope && (
          <TabsContent
            tabIndex={-1}
            value="logs"
            className="min-w-0 flex-col gap-4 data-[state=active]:flex phone:gap-3"
          >
            <ErrorTraffic
              key={scope + series.granularity}
              series={series}
              muted={errorScope}
              phone={phone}
              problem={problem}
              preview={errorPreview}
              chartSettings={chartSettings}
            />
          </TabsContent>
        )}
      </Panel>
    </Tabs>
  )
}
