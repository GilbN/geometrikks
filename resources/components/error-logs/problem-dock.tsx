/**
 * One problem under the page's range and filters, opened from its row: what
 * it says, when it started, its lines per bucket, who hit it, the status
 * their requests got in Access Logs, and the latest line as read.
 */
import { Bar, BarChart, ReferenceLine, XAxis } from "recharts"
import { FileText, List } from "lucide-react"
import { CountryFlag } from "@/components/country-flag"
import {
  DetailField,
  DetailSheet,
  RecordPending,
  type RecordStatus,
  useRecordWhileClosing,
} from "@/components/data/detail-sheet"
import { markerBucket, titleText } from "@/components/access-logs/log-timeline"
import { firstWithMore, lastSeenText, upstreamLabel } from "@/components/error-logs/columns"
import { LevelBadge, NewBadge } from "@/components/error-logs/level-badge"
import { SignatureText } from "@/components/error-logs/signature-text"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ChartContainer, type ChartConfig } from "@/components/ui/chart"
import { useRecordLink } from "@/hooks/use-record-link"
import { formatNumber, type ProblemDetail, type ProblemTop } from "@/lib/api"
import { accessLogsForStatusSearch } from "@/lib/error-log-links"
import { useErrorLogFilters } from "@/lib/error-log-filters-context"
import { STATUS_LINE_NOTE, statusLine, statusSegments, topStatus } from "@/lib/problem-status"
import { formatRowTime } from "@/lib/row-time"
import { statusBadgeClass } from "@/lib/status-badge"
import { useTimeFormat } from "@/lib/table-view"
import { useTimeRange } from "@/lib/time-range-context"
import { timeRangeName } from "@/lib/time-range-label"
import { cn } from "@/lib/utils"

const SECTION_TITLE = "text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase"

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
  const max = Math.max(...rows.map((row) => row.lines))
  return (
    <section className="space-y-1.5">
      <h3 className={SECTION_TITLE}>{title}</h3>
      <ul className="space-y-1">
        {rows.map((row) => (
          <li
            key={row.key}
            className="relative flex items-center gap-3 overflow-hidden rounded-md px-2 py-1 font-mono text-xs"
          >
            <span
              aria-hidden="true"
              className="absolute inset-y-0 left-0 rounded-md bg-primary/20"
              style={{ width: `${(row.lines / max) * 100}%` }}
            />
            <span className="relative flex min-w-0 flex-1 items-center gap-1.5">{row.label}</span>
            <span className="relative shrink-0 tabular-nums text-muted-foreground">
              {formatNumber(row.lines)}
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

function ProblemChart({ problem }: { problem: ProblemDetail }) {
  const rows = problem.buckets.map((timestamp, index) => ({
    timestamp,
    lines: problem.counts[index] ?? 0,
  }))
  const firstBucket = markerBucket(
    { timestamp: problem.firstSeen, label: "" },
    problem.buckets,
    Date.parse(problem.buckets[0] ?? ""),
    Date.now(),
  )
  const color = problem.level === "warn" ? "var(--chart-3)" : "var(--destructive)"
  const config = { lines: { label: "Lines", color } } satisfies ChartConfig
  // Hourly buckets tick once a day, at the browser's midnight.
  const ticks =
    problem.granularity === "daily"
      ? undefined
      : problem.buckets.filter((timestamp) => new Date(timestamp).getHours() === 0)
  const dayTick = (value: string) =>
    new Date(value).toLocaleDateString(undefined, { month: "short", day: "numeric" })
  return (
    <section className="space-y-1">
      <h3 className={SECTION_TITLE}>{titleText({ other: "lines" }, problem.granularity)}</h3>
      <ChartContainer config={config} className="aspect-auto h-24 w-full" aria-hidden="true">
        <BarChart data={rows} margin={{ top: 2, right: 0, bottom: 0, left: 0 }} barCategoryGap={1}>
          <XAxis
            dataKey="timestamp"
            ticks={ticks}
            tickFormatter={dayTick}
            tickLine={false}
            axisLine={false}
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

function ClientsGot({ problem }: { problem: ProblemDetail }) {
  if (problem.accessMatches.length === 0)
    return <span className="text-muted-foreground">{statusLine([])}</span>
  return (
    <span className="leading-6" aria-label={statusLine(problem.accessMatches)}>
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

export function ProblemDock({
  open,
  problem: liveProblem,
  status: liveStatus,
  rangeStartMs,
  onShowLines,
  onOpenChange,
}: {
  open: boolean
  problem: ProblemDetail | null
  status: RecordStatus
  rangeStartMs: number
  onShowLines: (key: string) => void
  onOpenChange: (open: boolean) => void
}) {
  const problem = useRecordWhileClosing(liveProblem, open)
  const status = useRecordWhileClosing(liveStatus, open)
  const { filters } = useErrorLogFilters()
  const { range } = useTimeRange()
  const [timeFormat] = useTimeFormat()
  const recordLink = useRecordLink()
  const rangeNoun =
    range === "custom"
      ? "in range"
      : timeRangeName(range)
          .replace(/^Last /, "")
          .toLowerCase()

  const topHost = problem ? firstWithMore(problem.hosts, problem.hosts.length).first : null
  const top = problem ? topStatus(problem.accessMatches) : null
  const showLines = problem && (
    <Button
      variant="outline"
      className="min-w-0 flex-1"
      aria-label={`Show ${formatNumber(problem.lines)} lines`}
      onClick={() => onShowLines(problem.key)}
    >
      <List />
      <span className="phone:hidden">Show {formatNumber(problem.lines)} lines</span>
      <span className="hidden phone:inline">Lines</span>
    </Button>
  )
  const accessLogs = top && (
    <Button
      variant="outline"
      className="min-w-0 flex-1"
      aria-label={`${top.status}s in Access Logs`}
      onClick={() =>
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
              {problem.isNew && <NewBadge />}
              <span>
                First seen{" "}
                {Date.parse(problem.firstSeen) < rangeStartMs
                  ? new Date(problem.firstSeen).toLocaleString()
                  : formatRowTime(problem.firstSeen, { seconds: false, format: timeFormat })}
              </span>
            </div>
          </div>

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
            <DetailField label="Clients got" value={<ClientsGot problem={problem} />} />
          </dl>

          <BarList
            title="Paths"
            rows={problem.topPaths.map((path) => ({
              key: path.value,
              label: <span className="truncate">{path.value}</span>,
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
              <pre className="rounded-md border border-border/60 bg-muted/30 p-3 font-mono text-xs break-all whitespace-pre-wrap">
                {problem.latestRawLine}
              </pre>
            </section>
          )}
        </div>
      )}
    </DetailSheet>
  )
}
