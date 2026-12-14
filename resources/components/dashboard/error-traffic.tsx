import { useMemo, useState, type ReactNode } from "react"
import { useReadsRawRows } from "@/components/analytics/use-traffic-buckets"
import { Skeleton } from "@/components/ui/skeleton"
import { formatNumber, type ProblemSummary } from "@/lib/api"
import { useCardCharts } from "@/lib/card-charts"
import { BROWSER_TZ } from "@/lib/datetime"
import type { MutedScope } from "@/lib/muted-ips"
import { useOverviewErrors, type useOverviewSeries } from "@/lib/queries"
import { LocalError, trend } from "./panels"
import { errorPoints, usesUtcDays, type OpenPreview } from "./traffic-series"
import { ErrorLogsLink, TrafficPlot } from "./traffic-plot"

type Series = ReturnType<typeof useOverviewSeries>
type Reading = ReturnType<typeof useOverviewErrors>

function partial(read: Reading) {
  return !!read.data && read.data.start < Date.parse(read.data.keptSince)
}

function coverage(read: Reading, muted: MutedScope) {
  return [muted.flag && "Muted IPs hidden", partial(read) && "Older lines may have expired"]
    .filter(Boolean)
    .join(" · ")
}

export function useRequestErrors(series: Series, muted?: MutedScope) {
  const [visible, setVisible] = useCardCharts("request-errors")
  const { window, access, shown, granularity } = series
  const utc = usesUtcDays(
    Date.parse(window.startDate),
    Date.parse(window.endDate),
    BROWSER_TZ,
    granularity === "hourly",
    useReadsRawRows(),
  )
  const draw = !!muted && shown
  const count = useOverviewErrors(
    window,
    muted,
    "count",
    visible && draw ? granularity : undefined,
    utc ? "UTC" : BROWSER_TZ,
  )
  const data =
    visible && draw && count.isSuccess && !count.isPlaceholderData && access.current
      ? count.data
      : undefined
  // Keep the last matching curves together while a poll replaces the two readings in turn.
  const [pair, setPair] = useState<Pick<Series, "access" | "previous">>()
  const matched =
    data &&
    access.current &&
    data.refresh === access.refresh &&
    data.start === Date.parse(access.current.startDate) &&
    data.end === Date.parse(access.current.endDate)
  if (matched && pair?.access.refresh !== access.refresh)
    setPair({ access, previous: series.previous })
  else if (!data && pair) setPair(undefined)
  const saved = data && !matched && pair?.access.refresh === data.refresh ? pair : undefined
  const reading = matched || saved ? data : undefined
  const points = useMemo(
    () =>
      reading && !reading.sparse ? errorPoints(reading.buckets, reading, granularity, utc) : [],
    [reading, granularity, utc],
  )
  const overlay = draw
    ? {
        visible,
        setVisible,
        points,
        sparse: reading?.sparse,
        keptSince: reading && Date.parse(reading.keptSince),
      }
    : undefined
  return { count, overlay, saved }
}

export function ErrorCount({
  count,
  muted,
  open,
}: {
  count: Reading
  muted: MutedScope
  open: () => void
}) {
  if (count.isPending) return <Skeleton className="h-12 w-24 phone:ml-auto" />
  if (count.isError)
    return <LocalError title="Error line count unavailable" retry={count.refetch} />
  const note = coverage(count, muted)
  return (
    <button
      type="button"
      className="tap-area text-left phone:ml-auto phone:text-[11px]"
      onClick={open}
    >
      <strong className="mb-1 block text-2xl font-semibold tracking-tight text-foreground phone:text-xl">
        {formatNumber(count.data.total)}
      </strong>
      <span className="hover:underline">Error log lines</span>
      {note && <span className="block max-w-40 text-[11px]">{note}</span>}
    </button>
  )
}

export function ErrorTraffic({
  series,
  muted,
  phone,
  preview,
  problem,
  chartSettings,
}: {
  series: Series
  muted: MutedScope
  phone: boolean
  preview: OpenPreview
  problem?: ProblemSummary
  chartSettings: ReactNode
}) {
  const { window, granularity, shown } = series
  const current = useOverviewErrors(window, muted, "details", shown ? granularity : undefined)
  if (current.isPending) return <Skeleton className={shown ? "h-80 phone:h-64" : "h-16"} />
  if (current.isError)
    return (
      <>
        <LocalError title="Error log totals unavailable" retry={current.refetch} />
        <ErrorLogsLink />
      </>
    )
  const { total, problems, clients, buckets, previous, sparse } = current.data
  const note = coverage(current, muted)
  const baseline =
    previous && previous.start >= Date.parse(previous.keptSince) ? previous.total : undefined
  const delta = trend(baseline ? ((total - baseline) * 100) / baseline : null, baseline)
  const points = errorPoints(buckets, current.data, granularity)
  const prior =
    baseline && previous && !previous.sparse
      ? errorPoints(previous.buckets, previous, granularity).filter(
          (p) => p.covered.end <= current.data.start,
        )
      : []
  const comparisonError = previous === null && (
    <LocalError title="Error log comparison unavailable" retry={current.refetch} />
  )
  const canPlot = shown && total > 0 && points.length > 0 && !sparse
  return (
    <>
      <div className="flex flex-wrap items-end gap-x-6 gap-y-2 text-xs text-muted-foreground phone:justify-between phone:gap-x-2 phone:text-[11px]">
        <div>
          <strong className="mb-1 block text-[clamp(1.7rem,4cqi,2.5rem)] leading-tight font-semibold tracking-tight text-foreground">
            {formatNumber(total)}
          </strong>
          Error log lines
          {delta && (
            <span className="whitespace-nowrap">
              {" "}
              ·{" "}
              <span
                className={
                  delta.startsWith("+") ? "font-medium text-[var(--pulse-danger)]" : undefined
                }
              >
                {delta}
              </span>
              <span className="sr-only"> vs previous period</span>
            </span>
          )}
        </div>
        <div>
          <strong className="mb-1 block text-2xl font-semibold tracking-tight text-foreground phone:text-xl">
            {formatNumber(problems ?? 0)}
          </strong>
          {phone ? "Problems" : "Distinct problems"}
        </div>
        <div>
          <strong className="mb-1 block text-2xl font-semibold tracking-tight text-foreground phone:text-xl">
            {formatNumber(clients ?? 0)}
          </strong>
          {phone ? "Clients" : "Affected clients"}
        </div>
      </div>
      {note && <p className="text-xs text-muted-foreground">{note}</p>}
      {canPlot ? (
        <TrafficPlot
          start={current.data.start}
          end={current.data.end}
          metric="logs"
          points={points}
          prior={prior}
          previousStart={previous?.start}
          comparisonError={comparisonError}
          problem={problem}
          preview={(point) =>
            preview({
              start: point.start,
              end: point.end,
              errorLines: {
                muted,
                toTimestamp:
                  point.covered.end > current.data.end
                    ? current.data.endDate
                    : new Date(point.end - 1).toISOString().replace("Z", "999Z"),
              },
            })
          }
        />
      ) : (
        <>
          {!shown && chartSettings}
          {sparse && (
            <p className="text-sm text-muted-foreground">
              Choose a shorter range to see the trend.
            </p>
          )}
          {total === 0 && (
            <p className="my-auto text-sm text-muted-foreground">
              {partial(current)
                ? "No retained error lines in this range."
                : "No error lines in this range."}
            </p>
          )}
          {comparisonError}
          <div className="ml-auto">
            <ErrorLogsLink />
          </div>
        </>
      )}
    </>
  )
}
