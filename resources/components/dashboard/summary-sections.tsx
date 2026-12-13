import { formatBytes, formatNumber, type PeriodSummary, type SummaryResponse } from "@/lib/api"
import { rangeCompareLabel, rangeSubtitle } from "@/lib/time-range-labels"
import { useTimeRange } from "@/lib/time-range-context"
import { deltaDirection } from "@/lib/stat-delta"
import { formatDurationOrNa, timingCoverage, TIMING_HINT } from "@/lib/timing"
import type { OverviewSparklines } from "@/lib/sparklines"
import { ChevronRight } from "lucide-react"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"

import { MetricRow, Panel, share, trend } from "./panels"
import { statuses } from "./traffic-series"

const trendColors = {
  requests: "text-[#008779] dark:text-[#00ddc2]",
  uniqueCountries: "text-[#326cd2] dark:text-[#579eff]",
  uniqueIps: "text-[#7643cd] dark:text-[#b192ff]",
  avgRequestTime: "text-[#ac7000] dark:text-[#fbbd40]",
  maxRequestTime: "text-[#d55213] dark:text-[#ff874b]",
  bytesSent: "text-[#0087a4] dark:text-[#28d4ed]",
  avgRequestSize: "text-[#3981bf] dark:text-[#81bfff]",
}

const statusColors = {
  status2xx: { color: "text-(color:--status-2xx-text)", lineColor: "text-(color:--status-2xx)" },
  status3xx: { color: "text-(color:--status-3xx-text)", lineColor: "text-(color:--status-3xx)" },
  status4xx: { color: "text-(color:--status-4xx-text)", lineColor: "text-(color:--status-4xx)" },
  status5xx: { color: "text-(color:--status-5xx-text)", lineColor: "text-(color:--status-5xx)" },
}

export function timingNote(cur: PeriodSummary) {
  const coverage = timingCoverage(cur.timedRequests, cur.totalRequests)
  if (coverage.state === "partial") return share(cur.timedRequests, cur.totalRequests) + " measured"
  if (coverage.state === "none") return TIMING_HINT
  if (coverage.state === "empty") return "No requests"
  return ""
}

function geoDifference(period: PeriodSummary) {
  const difference = period.totalGeoEvents - period.totalRequests
  if (!difference) return "Same as requests"
  return (
    formatNumber(Math.abs(difference)) + (difference < 0 ? " fewer" : " more") + " than requests"
  )
}

export function AllMetrics({
  summary,
  lines,
}: {
  summary?: SummaryResponse
  lines: Partial<OverviewSparklines>
}) {
  const { range } = useTimeRange()
  const cur = summary?.currentPeriod,
    prev = summary?.previousPeriod,
    chg = summary?.percentChanges
  const delta = (
    change: number | null | undefined,
    baseline: number | null | undefined,
    fallback: string,
    lowerIsBetter = false,
  ) => {
    const text = trend(change, baseline)
    if (!text) return fallback
    const label = rangeCompareLabel(range)
    if (!lowerIsBetter || change == null || deltaDirection(change) === "flat")
      return text + " " + label
    return (
      <>
        <span className={change > 0 ? "text-(color:--status-5xx-text)" : "text-primary"}>
          {text}
        </span>{" "}
        {label}
      </>
    )
  }
  const timing = cur && timingNote(cur)
  const latencyDelta = delta(chg?.avgRequestTime, prev?.avgRequestTime, "", true)
  const loading = <Skeleton className="h-52" />
  return (
    <>
      <Panel title="Traffic" className="@container gap-0">
        {cur ? (
          <>
            <Collapsible className="grid grow grid-cols-[minmax(0,1fr)_fit-content(63%)] gap-x-4 border-b @min-[480px]:grid-cols-[32%_minmax(0,1fr)_fit-content(45%)]">
              <MetricRow
                name={
                  <CollapsibleTrigger
                    aria-label="Requests and geo events"
                    className="group flex items-center gap-1 rounded-sm after:absolute after:inset-0 after:z-[1]"
                  >
                    Requests
                    <ChevronRight
                      aria-hidden
                      className="size-4 text-muted-foreground group-hover:text-foreground group-data-[state=open]:rotate-90"
                    />
                  </CollapsibleTrigger>
                }
                value={formatNumber(cur.totalRequests)}
                valueDetail={
                  formatNumber(cur.totalGeoEvents) +
                  (cur.totalGeoEvents === 1 ? " geo event" : " geo events")
                }
                detail={delta(chg?.logRecords, prev?.totalRequests, rangeSubtitle(range))}
                values={lines.requests}
                lineColor={trendColors.requests}
              />
              <CollapsibleContent className="col-span-full grid-cols-subgrid border-t border-dashed data-[state=open]:grid">
                <MetricRow
                  name="Geo events"
                  value={formatNumber(cur.totalGeoEvents)}
                  valueDetail={geoDifference(cur)}
                  detail={delta(chg?.geoRecords, prev?.totalGeoEvents, "With a location")}
                  values={lines.geoEvents}
                  lineColor={trendColors.requests}
                />
              </CollapsibleContent>
            </Collapsible>
            <MetricRow
              name="Unique countries"
              lineColor={trendColors.uniqueCountries}
              value={formatNumber(cur.uniqueCountries)}
              detail="From geo events"
              values={lines.uniqueCountries}
            />
            <MetricRow
              name="Unique IPs"
              lineColor={trendColors.uniqueIps}
              value={formatNumber(cur.uniqueIps)}
              detail={delta(chg?.uniqueIps, prev?.uniqueIps, "From geo events")}
              values={lines.uniqueIps}
            />
            <MetricRow
              name="Malformed requests"
              value={formatNumber(cur.malformedRequests)}
              values={lines.malformedRequests}
              lineColor="text-(color:--data-error)"
              detail={
                <>
                  By storage time ·{" "}
                  {delta(chg?.malformedRate, prev?.malformedRequests, rangeSubtitle(range), true)}
                </>
              }
            />
          </>
        ) : (
          loading
        )}
      </Panel>
      <Panel title="HTTP status codes" className="@container gap-0">
        {cur
          ? statuses.map(({ code, key, label }) => (
              <MetricRow
                key={code}
                name={label + " (" + code + "xx)"}
                {...statusColors[key]}
                value={formatNumber(cur[key])}
                detail={
                  (cur.totalRequests
                    ? share(cur[key], cur.totalRequests) + " of requests"
                    : "No requests") +
                  (code === 2 && (lines.successRate?.length ?? 0) > 1
                    ? " · Success rate trend"
                    : "")
                }
                values={lines[key === "status2xx" ? "successRate" : key]}
              />
            ))
          : loading}
      </Panel>
      <Panel title="Performance and bandwidth" className="@container gap-0">
        {cur ? (
          <>
            <MetricRow
              name="Avg request time"
              lineColor={trendColors.avgRequestTime}
              value={formatDurationOrNa(cur.avgRequestTime)}
              detail={
                <>
                  {timing}
                  {timing && latencyDelta && " · "}
                  {latencyDelta}
                </>
              }
              values={lines.avgRequestTime}
            />
            <MetricRow
              name="Max request time"
              lineColor={trendColors.maxRequestTime}
              value={formatDurationOrNa(cur.maxRequestTime)}
              detail={timing || "Peak latency"}
              values={lines.maxRequestTime}
            />
            <MetricRow
              name="Total bandwidth"
              lineColor={trendColors.bytesSent}
              value={formatBytes(cur.totalBytesSent)}
              detail={delta(chg?.bytesSent, prev?.totalBytesSent, "Data transferred")}
              values={lines.bytesSent}
            />
            <MetricRow
              name="Avg request size"
              lineColor={trendColors.avgRequestSize}
              value={cur.totalRequests ? formatBytes(cur.avgBytesPerRequest) : "n/a"}
              detail="Per request"
              values={lines.avgRequestSize}
            />
          </>
        ) : (
          loading
        )}
      </Panel>
    </>
  )
}
