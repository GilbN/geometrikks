import { useState, useEffect, useRef, type ReactNode } from "react"
import { Link } from "@tanstack/react-router"
import { Activity, ChevronRight, CircleAlert, FileText, SlidersHorizontal } from "lucide-react"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { useServiceStatus } from "@/hooks/use-service-status"
import { errorLogsVisible } from "@/hooks/use-error-logs-status"
import { AcknowledgementButton } from "@/components/error-logs/acknowledgement-button"
import { PageHeader } from "@/components/page-header"
import { runShortcut } from "@/components/shortcuts/keyboard-shortcuts"
import { ChartBucketsMenu } from "@/components/chart-buckets-menu"
import { agentSummary } from "@/components/settings/agents-logic"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { TooltipProvider } from "@/components/ui/tooltip"
import { formatNumber, type ProblemSummary, type PeriodSummary } from "@/lib/api"
import { useTimeRange } from "@/lib/time-range-context"
import { useCardCharts } from "@/lib/card-charts"

import { useKeptSinceMs } from "@/components/analytics/use-traffic-buckets"
import { MutedIpsButton } from "@/components/data/muted-ips-button"
import { MutedRetentionNote } from "@/components/data/muted-retention-note"
import { useAnalyticsFilters, useMutedScope } from "@/lib/analytics-filters-context"
import type { MutedScope } from "@/lib/muted-ips"
import { useMutedRetention } from "@/lib/use-muted-retention"
import {
  buildOverviewSparklines,
  malformedSparkline,
  type OverviewSparklines,
} from "@/lib/sparklines"
import { formatDurationOrNa } from "@/lib/timing"
import { errorProblemSearch } from "@/lib/error-log-links"
import { EMPTY_ERROR_LOG_FILTERS } from "@/lib/error-logs-search"
import {
  overviewReadFailed,
  useErrorLogStatusQuery,
  useErrorProblems,
  useOverviewData,
  useInstances,
  errorLogFilterFields,
} from "@/lib/queries"
import { CardChartsSwitch } from "./card-charts-switch"
import { DateTimeRange } from "./date-time-range"
import { AllMetrics, timingNote } from "./summary-sections"
import { TrafficOriginStats } from "./traffic-origin-stats"
import { ThreatIntelligence } from "./threat-intelligence"
import { useOriginsPanel } from "./traffic-origins"
import { TrafficPanel } from "./traffic-panel"
import { RequestPreview } from "./request-preview"
import { CrowdsecPanel, useCrowdsecRecovery, useOverviewSecurity } from "./crowdsec-panel"
import { Availability, ReadError, SnapshotTime, MissingTraffic } from "./availability"
import { Panel, Responses, Jump, share } from "./panels"
import { StatSparkline } from "./stat-sparkline"
import type { Preview, Interval, OpenPreview } from "./traffic-series"
import "./overview.css"

function settings() {
  runShortcut("time-range")
}

export function Summary({
  metrics,
  changeView,
}: {
  metrics: boolean
  changeView: (metrics: boolean) => void
}) {
  const phone = usePhoneLayout()
  const [charts] = useCardCharts("overview")
  const { window, summary, series } = useOverviewData(metrics, charts)
  const recovery = useCrowdsecRecovery()
  const origins = useOriginsPanel(window.scope, metrics)
  const { access, geo, malformed } = series
  const { muted, toggleMuted } = useAnalyticsFilters()
  const retention = useMutedRetention(muted)
  const keptSince = useKeptSinceMs()
  const [selection, setSelection] = useState<Preview | null>(null)
  const scope = JSON.stringify([window.scope, metrics, series.granularity])
  const [selectedScope, setSelectedScope] = useState(scope)
  if (selectedScope !== scope) {
    setSelectedScope(scope)
    setSelection(null)
  }
  const lines: Partial<OverviewSparklines> = {}
  if (summary.current && malformed.current) {
    lines.malformedRequests = malformedSparkline(
      malformed.current,
      summary.current.currentPeriod.malformedRequests,
      window.refresh,
    )
  }
  if (summary.current && (access.current || geo.current)) {
    const { geoEvents, uniqueCountries, uniqueIps, ...requests } = buildOverviewSparklines(
      access.current,
      geo.current,
      Date.parse(window.startDate),
      Math.max(Date.parse(window.startDate), Math.min(window.refresh, Date.parse(window.endDate))),
      muted.flag ? keptSince : undefined,
    )
    if (access.current) Object.assign(lines, requests)
    if (geo.current) Object.assign(lines, { geoEvents, uniqueCountries, uniqueIps })
  }
  return (
    <TooltipProvider>
      <div className="overview @container space-y-4 px-6 py-4 tabular-nums phone:space-y-3 phone:px-3 phone:py-3 phone-side:px-4">
        <PageHeader
          subtitle="Review traffic, new problems and security activity."
          meta={<DateTimeRange start={window.startDate} end={window.endDate} />}
        />
        <Tabs
          value={metrics ? "metrics" : "summary"}
          onValueChange={(view) => changeView(view === "metrics")}
          className="gap-4 phone:gap-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <TabsList id="overview-views" aria-label="Overview">
              <TabsTrigger value="summary">Summary</TabsTrigger>
              <TabsTrigger value="metrics">All metrics</TabsTrigger>
            </TabsList>
            <div className="ml-auto flex flex-wrap items-center gap-5 phone:gap-3">
              <MutedIpsButton scope={muted} onToggle={toggleMuted} />
              {phone ? (
                <button
                  aria-label="Charts"
                  className="tap-area flex min-h-10 min-w-10 items-center justify-center gap-1 text-[13px] font-medium text-primary"
                  data-overview-charts
                  onClick={(event) => {
                    event.currentTarget.focus()
                    settings()
                  }}
                >
                  <SlidersHorizontal className="size-4" />{" "}
                  <span className={muted.chip !== "none" ? "max-[350px]:hidden" : undefined}>
                    Charts
                  </span>
                </button>
              ) : (
                <>
                  <ChartBucketsMenu />
                  <CardChartsSwitch page="overview" label="Card charts" />
                </>
              )}
            </div>
          </div>
          {retention.previous && (
            <MutedRetentionNote
              items={
                retention.active
                  ? [
                      "request and geo totals",
                      "their charts",
                      "traffic by location and network",
                      "period comparisons",
                    ]
                  : ["the comparison with the previous period"]
              }
              days={retention.days}
            />
          )}
          <Availability
            range={window.scope}
            scope={JSON.stringify([scope, window.refresh, charts])}
            metrics={metrics}
          >
            <TabsContent tabIndex={-1} value="metrics" className="space-y-4 phone:space-y-3">
              {summary.failed && (
                <ReadError source="totals" quiet retry={summary.retry} saved={!!summary.data} />
              )}
              {summary.failed && summary.data && (
                <SnapshotTime at={summary.refresh} label="Totals from" />
              )}
              {access.failed && <ReadError source="access" quiet retry={access.retry} />}
              {geo.failed && <ReadError source="geo" quiet retry={geo.retry} />}
              {malformed.failed && <ReadError source="malformed" quiet retry={malformed.retry} />}
              <div className="grid gap-4 @min-[820px]:grid-cols-2">
                {summary.failed && !summary.data ? (
                  <Panel title="Traffic">
                    <MissingTraffic />
                  </Panel>
                ) : (
                  <AllMetrics summary={summary.data} lines={lines} />
                )}
                <TrafficOriginStats scope={window.scope} />
              </div>
            </TabsContent>
            <TabsContent tabIndex={-1} value="summary" className="space-y-4 phone:space-y-3">
              <Overview
                phone={phone}
                recovery={recovery}
                origins={origins}
                series={series}
                lines={lines}
                summary={summary}
                showMetrics={() => changeView(true)}
                preview={setSelection}
                scope={window.scope}
              />
            </TabsContent>
          </Availability>
        </Tabs>
        <RequestPreview selection={selection} close={() => setSelection(null)} />
      </div>
    </TooltipProvider>
  )
}

type Sections = {
  origins: ReactNode
  phone: boolean
  recovery: ReturnType<typeof useCrowdsecRecovery>
  series: ReturnType<typeof useOverviewData>["series"]
  summary: ReturnType<typeof useOverviewData>["summary"]
  lines: Partial<OverviewSparklines>
  showMetrics: () => void
  preview: OpenPreview
  scope: string
}
function Overview(props: Sections) {
  const status = useErrorLogStatusQuery()
  const { lastRefresh } = useTimeRange()
  const previous = useRef(lastRefresh)
  const { refetch } = status
  useEffect(() => {
    if (previous.current !== lastRefresh) {
      previous.current = lastRefresh
      void refetch()
    }
  }, [lastRefresh, refetch])
  const visible = status.isSuccess && errorLogsVisible(status.data)
  const muted = useMutedScope()
  const query = useErrorProblems({
    filters: errorLogFilterFields(EMPTY_ERROR_LOG_FILTERS),
    currentPage: 1,
    pageSize: 1,
    attentionOnly: true,
    orderBy: "lastSeen",
    muted,
    enabled: visible,
  })
  const first =
    visible && query.isSuccess && !query.isPlaceholderData ? query.data.items[0] : undefined
  const problem = !first?.acknowledgedAt && (first?.isNew || first?.returnedAt) ? first : undefined
  const host = problem?.topHosts[0]?.value
  return (
    <>
      {overviewReadFailed(status) && <ReadError source="logStatus" quiet retry={refetch} />}
      {status.isPending && !overviewReadFailed(status) && <Skeleton className="h-10" />}
      {visible && overviewReadFailed(query) && (
        <ReadError source="problems" quiet retry={query.refetch} />
      )}
      {problem && (
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-(--data-error)/30 bg-(--data-error)/5 px-4 py-3 text-sm">
          <Link
            className="flex min-w-0 flex-1 basis-96 flex-wrap items-center gap-3 hover:[&_strong]:underline"
            to="/error-logs"
            search={errorProblemSearch(problem.key)}
          >
            <CircleAlert className="size-5 shrink-0 text-[var(--pulse-danger)]" />
            <span className="min-w-0 flex-1 basis-40 wrap-anywhere">
              <strong className="font-semibold">
                {problem.returnedAt && (
                  <span className="text-[var(--pulse-danger)]">Returned · </span>
                )}
                {problem.signature}
              </strong>
              <span className="block text-xs text-muted-foreground">
                {host &&
                  host + (problem.hostCount > 1 ? " +" + (problem.hostCount - 1) : "") + " · "}
                {formatNumber(problem.lines)} {problem.lines === 1 ? "error line" : "error lines"} ·{" "}
                {formatNumber(problem.clients)} {problem.clients === 1 ? "client" : "clients"}
              </span>
            </span>
            <span className="ml-auto inline-flex items-center gap-1 font-medium text-[var(--pulse-danger)] phone:ml-8 phone:basis-full">
              Inspect problem <ChevronRight className="size-4" />
            </span>
          </Link>
          <AcknowledgementButton
            key={problem.key + ":" + problem.ackRevision}
            problem={problem}
            overview
          />
        </div>
      )}
      <SectionsGrid
        {...props}
        problem={problem}
        errorScope={errorLogsVisible(status.data) ? muted : undefined}
      />
    </>
  )
}

function SectionsGrid({
  origins,
  phone,
  recovery,
  summary,
  lines,
  preview,
  series,
  problem,
  errorScope,
  showMetrics,
  scope,
}: Sections & { problem?: ProblemSummary; errorScope?: MutedScope }) {
  const missing = summary.failed && !summary.data
  const security = useOverviewSecurity(
    phone,
    recovery,
    summary.data || series.access.data
      ? "ready"
      : missing && (!series.shown || series.access.failed)
        ? "missing"
        : "loading",
  )
  const staleAt = summary.failed && summary.data ? summary.refresh : undefined
  const { data, current } = summary
  const range = data && { start: Date.parse(data.startDate), end: Date.parse(data.endDate) }
  const period = data?.currentPeriod
  const actions = current ? preview : undefined
  const crowdsec = !security.disabled && <CrowdsecPanel key="crowdsec" security={security} />
  const health = (
    <Health
      key="health"
      {...{ period, range, lines, phone, showMetrics }}
      failed={summary.failed}
      staleAt={staleAt}
      preview={actions}
      expanded={!series.shown || security.disabled}
    />
  )
  const traffic = (
    <TrafficPanel
      scope={scope}
      totals={summary}
      series={series}
      phone={phone}
      preview={actions}
      errorPreview={preview}
      errorScope={errorScope}
      problem={problem}
      settings={settings}
    />
  )
  const responses = period && range && (
    <Panel
      title="HTTP responses"
      icon={FileText}
      action={<Jump to="/access-logs">Access Logs</Jump>}
    >
      {staleAt && <SnapshotTime at={staleAt} />}
      <Responses period={period} range={range} preview={actions} />
    </Panel>
  )
  if (phone)
    return (
      <>
        {!missing && health}
        {security.first && crowdsec}
        {traffic}
        {!security.first && crowdsec}
        <ThreatIntelligence key={"threats-" + scope} />
        {origins}
        {missing && health}
        {responses}
      </>
    )
  return (
    <div className="grid gap-4 @min-[900px]:grid-cols-[minmax(0,1.66fr)_minmax(0,1fr)]">
      {traffic}
      {security.disabled ? health : crowdsec}
      <ThreatIntelligence key={"threats-" + scope} />
      {origins}
      {security.disabled ? (
        series.shown ? (
          responses
        ) : (
          <TrafficOriginStats scope={scope} compact />
        )
      ) : (
        health
      )}
    </div>
  )
}

function Health({
  failed,
  staleAt,
  period,
  range,
  lines,
  phone,
  showMetrics,
  preview,
  expanded,
}: {
  failed: boolean
  staleAt?: number
  period?: PeriodSummary
  range?: Interval
  lines: Partial<OverviewSparklines>
  phone: boolean
  showMetrics: () => void
  preview?: OpenPreview
  expanded: boolean
}) {
  const status = useServiceStatus()
  const instances = useInstances()
  const agents = instances.isSuccess && agentSummary(instances.data)
  function reading(
    label: string,
    value: ReactNode,
    action: (() => void) | undefined,
    values?: number[],
    color?: string,
  ) {
    return (
      <button
        disabled={!action}
        className="pulse-action group/reading @container flex-1"
        onClick={action}
      >
        <span className="max-w-[60%] shrink-0 phone:max-w-full">
          <span className="text-[13px] text-muted-foreground group-enabled/reading:group-hover/reading:text-foreground">
            {label}
          </span>
          <span className="mt-1 block text-xl font-semibold tracking-tight wrap-anywhere">
            {value}
          </span>
        </span>
        {!phone && (
          <>
            {values && values.length > 1 && (
              <StatSparkline
                values={values}
                className={
                  "ml-auto h-9 w-[min(68%,calc(100%-10rem))] min-w-0 @min-[480px]:h-14 " + color
                }
              />
            )}
            <ChevronRight className="size-4 shrink-0" />
          </>
        )}
      </button>
    )
  }
  const readings =
    period && range ? (
      <>
        {reading(
          "Server errors",
          <>
            {formatNumber(period.status5xx)}{" "}
            <small className="text-xs font-normal text-muted-foreground">
              {share(period.status5xx, period.totalRequests)}
            </small>
          </>,
          preview ? () => preview({ ...range, status: 5 }) : undefined,
          lines.status5xx,
          "text-(color:--status-5xx)",
        )}
        {reading(
          "Avg request time",
          formatDurationOrNa(period.avgRequestTime),
          showMetrics,
          lines.avgRequestTime,
          "text-chart-1",
        )}
      </>
    ) : failed ? (
      <div className="my-auto flex items-start gap-3 rounded-lg bg-muted/40 p-4 text-[13px] leading-relaxed text-muted-foreground">
        <Activity aria-hidden className="mt-0.5 size-5 shrink-0" />
        Error rates and response times will return when traffic totals load.
      </div>
    ) : (
      <Skeleton className="h-28" />
    )
  const stamp = staleAt && <SnapshotTime at={staleAt} label="Figures from" />
  if (phone && period)
    return (
      <div className="space-y-1">
        {stamp}
        <div className="grid grid-cols-2 gap-3">{readings}</div>
      </div>
    )
  if (phone && !failed) return readings
  return (
    <Panel
      title="Service health"
      icon={Activity}
      className="gap-2"
      action={
        <Link
          className="tap-area flex items-center gap-2 text-xs hover:underline"
          to={status.statusRoute}
        >
          <span className={"size-2 rounded-full " + status.color} />
          {status.healthKnown ? status.label : "Checking…"}
        </Link>
      }
    >
      {agents && <p className="text-xs text-muted-foreground">{agents.line}</p>}
      {readings}
      {stamp}
      {period && timingNote(period) && (
        <p className="text-xs text-muted-foreground">{timingNote(period)}</p>
      )}
      {period && expanded && (
        <div className="grid gap-3 border-t pt-3 text-[13px]">
          <div>
            Max request time{" "}
            <b className="float-right">{formatDurationOrNa(period.maxRequestTime)}</b>
          </div>
          <div>
            Malformed requests{" "}
            <b className="float-right">{formatNumber(period.malformedRequests)}</b>
          </div>
        </div>
      )}
      {period && range && !expanded && (
        <Responses compact period={period} range={range} preview={preview} />
      )}
    </Panel>
  )
}
