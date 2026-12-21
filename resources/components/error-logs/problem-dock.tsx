/**
 * One problem under the page's range and filters, opened from its row: what
 * it says, when it started, its lines per bucket, who hit it, the status
 * their requests got in Access Logs, and the latest line as read.
 */
import { problemRecordFields } from "./copy-fields"
import { recordCopies } from "@/components/data/record-copy-menu"
import { useCallback, useState } from "react"
import { Bar, BarChart, ReferenceLine, XAxis } from "recharts"
import { EllipsisVertical, FileText, List } from "lucide-react"
import { CountryFlag } from "@/components/country-flag"
import {
  DetailField,
  DetailSheet,
  RecordPending,
  type RecordStatus,
  useRecordWhileClosing,
} from "@/components/data/detail-sheet"
import { titleText } from "@/components/log-timeline"
import { firstWithMore, lastSeenText, upstreamLabel } from "@/components/error-logs/columns"
import { AcknowledgementButton } from "@/components/error-logs/acknowledgement-button"
import { LevelBadge, NewBadge } from "@/components/error-logs/level-badge"
import { problemMenuItems, type ProblemMenuItem } from "@/components/error-logs/problem-actions"
import { linesText } from "@/components/error-logs/line-record"
import { firstSeenBucket, problemAxisTicks } from "@/components/error-logs/problem-chart"
import { SignatureText } from "@/components/error-logs/signature-text"
import { SECTION_TITLE, STALE_BUTTON } from "@/components/error-logs/record-styles"
import { levelColor } from "@/components/error-logs/timeline-config"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ChartContainer, type ChartConfig } from "@/components/ui/chart"
import { measureContentBox, observeSettledResize } from "@/lib/layout-transition"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useRecordLink } from "@/hooks/use-record-link"
import {
  formatNumber,
  type ErrorProblemDetail,
  type ProblemTop,
  type TimeRangeValue,
} from "@/lib/api"
import { copyWithToast } from "@/lib/copy-with-toast"
import { accessLogsForStatusSearch } from "@/lib/error-log-links"
import { useErrorLogFilters } from "@/lib/error-log-filters-context"
import type { ErrorLogsSearch } from "@/lib/error-logs-search"
import { STATUS_LINE_NOTE, statusSegments, topStatus } from "@/lib/problem-status"
import { formatRowTime } from "@/lib/row-time"
import { statusBadgeClass } from "@/lib/status-badge"
import { useTimeFormat } from "@/lib/table-view"
import { timeRangeName } from "@/lib/time-range-label"
import { cn } from "@/lib/utils"

function Stat({ label, value, note }: { label: string; value: string; note: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-border/60 bg-muted/20 px-3 py-2">
      <div className={SECTION_TITLE}>{label}</div>
      <div className="text-xl font-semibold tabular-nums">{value}</div>
      <div className="truncate text-xs text-muted-foreground">{note}</div>
    </div>
  )
}

/** Rows with a bar behind each label, sized to its share of the top count. */
function BarList({
  title,
  rows,
}: {
  title: string
  rows: Array<{ key: string; label: React.ReactNode; lines: number }>
}) {
  if (rows.length === 0) return null
  const max = Math.max(1, ...rows.map((row) => row.lines))
  return (
    <section className="space-y-1.5">
      <h3 className={SECTION_TITLE}>{title}</h3>
      <ul className="flex flex-col gap-[9px]">
        {rows.map((row) => (
          <li key={row.key} className="min-w-0 py-0.5 text-[13px]">
            <span className="flex min-w-0 items-baseline gap-1.5">
              <span className="flex min-w-0 flex-1 items-center gap-1.5 font-mono text-[12.5px]">
                {row.label}
              </span>
              <span className="shrink-0 font-semibold tabular-nums">{formatNumber(row.lines)}</span>
            </span>
            <span
              aria-hidden="true"
              className="mt-1 block h-1 rounded-full bg-[color-mix(in_oklab,var(--muted-foreground)_14%,transparent)]"
            >
              <span
                className="block h-full min-w-1 rounded-full bg-chart-5"
                style={{ width: `${(row.lines / max) * 100}%` }}
              />
            </span>
          </li>
        ))}
      </ul>
    </section>
  )
}

function joined(values: readonly ProblemTop[], label: (value: string) => string = String) {
  return values.length > 0 ? values.map((top) => label(top.value)).join(", ") : null
}

function ProblemChart({ problem }: { problem: ErrorProblemDetail }) {
  const [plotWidth, setPlotWidth] = useState(0)
  const measure = useCallback((node: HTMLDivElement | null) => {
    if (!node) return
    setPlotWidth(measureContentBox(node).width)
    return observeSettledResize(node, {
      onResize: ({ width }) => setPlotWidth(width),
    })
  }, [])
  const rows = problem.buckets.map((timestamp, index) => ({
    timestamp,
    lines: problem.counts[index] ?? 0,
  }))
  const firstBucket = firstSeenBucket(problem.firstSeen, problem.buckets, problem.sent)
  const config = {
    lines: { label: "Lines", color: levelColor(problem.level) },
  } satisfies ChartConfig
  const axis = problemAxisTicks(problem.buckets, problem.granularity, plotWidth)
  return (
    <section className="space-y-1">
      <h3 className={SECTION_TITLE}>{titleText({ other: "lines" }, problem.granularity)}</h3>
      <ChartContainer
        ref={measure}
        config={config}
        className="aspect-auto h-24 w-full"
        aria-hidden="true"
      >
        <BarChart data={rows} margin={{ top: 2, right: 0, bottom: 0, left: 0 }} barCategoryGap={1}>
          <XAxis
            dataKey="timestamp"
            ticks={axis.ticks}
            interval={axis.ticks ? 0 : "preserveEnd"}
            tickFormatter={axis.format}
            tickLine={false}
            axisLine={{ stroke: "var(--border)" }}
            minTickGap={24}
            fontSize={10}
          />
          <Bar dataKey="lines" fill="var(--color-lines)" isAnimationActive={false} />
          {firstBucket && (
            <ReferenceLine x={firstBucket} stroke="var(--primary)" strokeDasharray="2 2" />
          )}
        </BarChart>
      </ChartContainer>
    </section>
  )
}

function ClientsGot({ problem }: { problem: ErrorProblemDetail }) {
  return (
    <span className="leading-6">
      {statusSegments(problem.accessMatches).map((segment, index) => (
        <span key={segment.status}>
          {index > 0 && ", "}
          <Badge
            className={cn("tabular-nums border-transparent", statusBadgeClass(segment.status))}
          >
            {segment.status}
          </Badge>
          {segment.after}
        </span>
      ))}{" "}
      <span className="text-muted-foreground">{STATUS_LINE_NOTE}</span>
    </span>
  )
}

/** Lines filters the dock's buttons and menu switch to. */
export type LinesFilter = Partial<Pick<ErrorLogsSearch, "problem" | "host" | "upstream">>

function ProblemMenu({
  problem,
  stale,
  onShowLines,
}: {
  problem: ErrorProblemDetail
  stale: boolean
  onShowLines: (filter: LinesFilter) => void
}) {
  const items = problemMenuItems(problem)
  const copies = items.filter(
    (item) => item.kind === "copySignature" || item.kind === "copyLatestLine",
  )
  const filters = items.filter(
    (item) => item.kind === "filterHost" || item.kind === "filterUpstream",
  )
  const run = async (item: ProblemMenuItem, source: HTMLElement) => {
    if ("value" in item) {
      onShowLines(item.kind === "filterHost" ? { host: [item.value] } : { upstream: [item.value] })
      return
    }
    await copyWithToast(
      item.text,
      item.kind === "copySignature" ? "Copied the signature" : "Copied the latest line",
      source,
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon" className="shrink-0" aria-label="More actions">
          <EllipsisVertical />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8} className="w-auto">
        {recordCopies(problemRecordFields, problem).map((action) => (
          <DropdownMenuItem
            key={action.key}
            disabled={stale}
            onSelect={(event) => action.run(event.currentTarget as HTMLElement)}
          >
            {action.label}
          </DropdownMenuItem>
        ))}
        {copies.map((item) => (
          <DropdownMenuItem
            key={item.kind}
            onSelect={(event) => void run(item, event.currentTarget as HTMLElement)}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
        {filters.length > 0 && <DropdownMenuSeparator />}
        {filters.map((item) => (
          <DropdownMenuItem
            key={item.kind}
            disabled={stale}
            onSelect={(event) => void run(item, event.currentTarget as HTMLElement)}
          >
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** A problem as the dock query returns it, with the range its line count covers. */
export type DockedProblem = ErrorProblemDetail & { countedRange: TimeRangeValue }

export function ProblemDock({
  open,
  problem: liveProblem,
  status: liveStatus,
  stale: liveStale,
  onShowLines,
  onOpenChange,
}: {
  open: boolean
  problem: DockedProblem | null
  status: RecordStatus
  /** The detail on screen is the previous range's, kept while the new one loads. */
  stale: boolean
  onShowLines: (filter: LinesFilter) => void
  onOpenChange: (open: boolean) => void
}) {
  const problem = useRecordWhileClosing(liveProblem, open)
  const status = useRecordWhileClosing(liveStatus, open)
  const stale = useRecordWhileClosing(liveStale, open)
  const { filters } = useErrorLogFilters()
  const [timeFormat] = useTimeFormat()
  const recordLink = useRecordLink()
  // The count's own range: a range change keeps the old count on screen until the new one loads.
  const countedRange = problem?.countedRange
  const rangeNoun =
    countedRange === undefined
      ? ""
      : countedRange === "custom"
        ? "in range"
        : timeRangeName(countedRange)
            .replace(/^Last /, "")
            .toLowerCase()

  const topHost = problem ? firstWithMore(problem.hosts, problem.hosts.length).first : null
  const top = problem ? topStatus(problem.accessMatches) : null
  const showLines = problem && (
    <Button
      variant="outline"
      className={cn("min-w-0 flex-1", STALE_BUTTON)}
      aria-label={`Show ${linesText(problem.lines)}`}
      aria-disabled={stale || undefined}
      onClick={() => !stale && onShowLines({ problem: [problem.key] })}
    >
      <List />
      <span className="phone:hidden">Show {linesText(problem.lines)}</span>
      <span className="hidden phone:inline">Lines</span>
    </Button>
  )
  const accessLogs = top && (
    <Button
      variant="outline"
      className={cn("min-w-0 flex-1", STALE_BUTTON)}
      aria-label={`${top.status}s in Access Logs`}
      aria-disabled={stale || undefined}
      onClick={() =>
        !stale &&
        recordLink.openOnRoute("/access-logs", accessLogsForStatusSearch(top, filters.ips))
      }
    >
      <FileText />
      <span className="phone:hidden">{top.status}s in Access Logs</span>
      <span className="hidden phone:inline">{top.status}s</span>
    </Button>
  )

  return (
    <DetailSheet
      open={open}
      onOpenChange={onOpenChange}
      historyEntry={false}
      dock={{ label: "Problem" }}
      title="Problem"
      description={problem ? [problem.logFormat, topHost].filter(Boolean).join(" · ") : undefined}
      footer={
        problem && (
          <div className="flex gap-2">
            {showLines}
            {accessLogs}
            <ProblemMenu problem={problem} stale={stale} onShowLines={onShowLines} />
          </div>
        )
      }
    >
      {!problem && <RecordPending status={status} noun="problem" />}
      {problem && (
        <div className="space-y-5">
          <div className="space-y-2">
            <p className="text-base font-medium break-words">
              <SignatureText signature={problem.signature} />
            </p>
            <div className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <LevelBadge level={problem.level} />
              {problem.isNew && !problem.acknowledgedAt && <NewBadge />}
              <span>
                First seen{" "}
                {formatRowTime(problem.firstSeen, { seconds: false, format: timeFormat })}
              </span>
            </div>
          </div>

          {(problem.acknowledgedAt || problem.alertInScope) && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2">
              <span className="min-w-0 flex-1 basis-32 text-xs text-muted-foreground">
                {problem.acknowledgedAt
                  ? "Acknowledged " + formatRowTime(problem.acknowledgedAt, { format: timeFormat })
                  : problem.returnedAt
                    ? "Returned " + formatRowTime(problem.returnedAt, { format: timeFormat })
                    : "Overview alert"}
                <span className="block">All hosts and devices</span>
              </span>
              <AcknowledgementButton problem={problem} disabled={stale || !open} />
            </div>
          )}
          <ProblemChart problem={problem} />

          <div className="grid grid-cols-3 gap-2">
            <Stat label="Lines" value={formatNumber(problem.lines)} note={rangeNoun} />
            <Stat label="Clients" value={formatNumber(problem.clients)} note="distinct IPs" />
            <Stat
              label="Last seen"
              value={problem.lastSeenInScope ? lastSeenText(problem.lastSeenInScope) : "-"}
              note={
                problem.lastSeenInScope
                  ? formatRowTime(problem.lastSeenInScope, { format: timeFormat })
                  : "no lines in range"
              }
            />
          </div>

          <dl>
            <DetailField label="Host" value={joined(problem.hosts)} mono />
            <DetailField label="Upstream" value={joined(problem.upstreams, upstreamLabel)} mono />
            <DetailField label="Server" value={joined(problem.servers)} mono />
            {top && <DetailField label="Clients got" value={<ClientsGot problem={problem} />} />}
          </dl>

          <BarList
            title="Paths"
            rows={problem.topPaths.map((path) => ({
              key: path.value,
              label: <span className="min-w-0 break-words">{path.value}</span>,
              lines: path.lines,
            }))}
          />
          <BarList
            title="Clients"
            rows={problem.topClients.map((client) => ({
              key: client.ip,
              label: (
                <>
                  <CountryFlag code={client.countryCode} name={client.countryName} standalone />
                  <span className="truncate">{client.ip}</span>
                </>
              ),
              lines: client.lines,
            }))}
          />

          {problem.latestRawLine && (
            <section className="space-y-1.5">
              <h3 className={SECTION_TITLE}>Latest line</h3>
              <pre className="rounded-md border border-border/60 bg-muted/30 p-3 font-mono text-xs break-words whitespace-pre-wrap">
                {problem.latestRawLine}
              </pre>
            </section>
          )}
        </div>
      )}
    </DetailSheet>
  )
}
