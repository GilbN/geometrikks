/**
 * The Error Logs Problems tab: the timeline with new-problem markers, one row
 * per problem with lines in scope, and the problem dock (`?record=<key>`),
 * which J and K step through the rows. Pairs with GET /api/v1/error-logs/problems.
 */
import { memo, useCallback, useEffect, useMemo } from "react"
import { useNavigate, useSearch } from "@tanstack/react-router"
import { ArrowDown } from "lucide-react"
import { DataTableFrame } from "@/components/data/data-table-frame"
import { useFilterBarToolsSlot } from "@/components/data/filter-bar-slot"
import { NARROW_TABLE_WIDTH, useNarrowLayout } from "@/components/data/narrow-layout"
import { rowActivation } from "@/components/data/row-activation"
import { SortableHead } from "@/components/data/sortable-head"
import { TableViewMenu } from "@/components/data/table-view-menu"
import { dataState } from "@/components/data/types"
import { VirtualTable, VirtualTableBody } from "@/components/data/virtual-table"
import { recordStatus } from "@/components/data/detail-sheet"
import { LogTimeline, useTimelineShown } from "@/components/access-logs/log-timeline"
import { LevelBadge, NewBadge } from "@/components/error-logs/level-badge"
import { ProblemDock, type LinesFilter } from "@/components/error-logs/problem-dock"
import { SignatureText } from "@/components/error-logs/signature-text"
import {
  ERROR_TIMELINE_CONFIG,
  levelColor,
  problemMarkers,
} from "@/components/error-logs/timeline-config"
import {
  BEFORE_RANGE,
  firstSeenText,
  firstWithMore,
  lastSeenText,
  PROBLEM_COLUMNS,
  PROBLEM_VIEW_FIELDS,
  problemColumns,
  problemTableMinRem,
  upstreamLabel,
  type ProblemColumn,
} from "@/components/error-logs/columns"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { PaginationFooter } from "@/components/ui/pagination-footer"
import { useRecordLink } from "@/hooks/use-record-link"
import { useIsMobile } from "@/hooks/use-mobile"
import { formatNumber, parseTimeRange, type ProblemSummary } from "@/lib/api"
import { useColumnVisibility } from "@/lib/column-visibility"
import { useErrorLogFilters } from "@/lib/error-log-filters-context"
import { useIpInspectorDock } from "@/lib/ip-inspector"
import { PROBLEM_PAGE_SIZES, type ProblemSort } from "@/lib/error-logs-search"
import {
  errorLogFilterFields,
  useErrorLogTimeline,
  useErrorProblem,
  useErrorProblems,
} from "@/lib/queries"
import { useTableView, useTimeFormat, type TimeFormat } from "@/lib/table-view"
import { useTimeRange } from "@/lib/time-range-context"
import { timeRangeName } from "@/lib/time-range-label"
import { pageToClamp } from "@/lib/use-muted-page"
import { cn } from "@/lib/utils"

export const PROBLEMS_TABLE_ID = "error-logs-problems"

function remPx(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
}

const SORT_LABELS: Record<ProblemSort, string> = { lastSeen: "Last seen", lines: "Lines" }

const getRowKey = (problem: ProblemSummary) => problem.key
const noShortcutValues = () => null

/** Lines per bucket over the range, in the problem's level color. */
function Sparkline({ counts, level }: { counts: number[]; level: string }) {
  const max = Math.max(1, ...counts)
  const color = levelColor(level)
  return (
    <svg
      aria-hidden="true"
      viewBox={`0 0 ${Math.max(1, counts.length)} 20`}
      preserveAspectRatio="none"
      className="block h-5 w-full"
    >
      <line
        x1={0}
        x2={counts.length}
        y1={19.5}
        y2={19.5}
        stroke="var(--border)"
        strokeDasharray="1 1"
        vectorEffect="non-scaling-stroke"
      />
      {counts.map((count, index) =>
        count > 0 ? (
          <rect
            key={index}
            x={index + 0.15}
            width={0.7}
            y={20 - Math.max(2, (count / max) * 20)}
            height={Math.max(2, (count / max) * 20)}
            fill={color}
          />
        ) : null,
      )}
    </svg>
  )
}

function joinedHosts(problem: ProblemSummary): { text: string; more: number } {
  return {
    text: problem.topHosts.map((host) => host.value).join(", "),
    more: Math.max(0, problem.hostCount - problem.topHosts.length),
  }
}

function More({ count }: { count: number }) {
  return count > 0 ? <span className="shrink-0 text-muted-foreground">+{count}</span> : null
}

function renderCell(
  column: ProblemColumn,
  problem: ProblemSummary,
  rangeStartMs: number,
  timeFormat: TimeFormat,
): React.ReactNode {
  switch (column.key) {
    case "problem":
      return (
        <span className="flex min-w-0 items-center gap-2">
          <LevelBadge level={problem.level} className="shrink-0" />
          {problem.isNew && <NewBadge className="shrink-0" />}
          <SignatureText signature={problem.signature} className="min-w-0 truncate" />
          <span className="shrink-0 text-[11px] text-muted-foreground">{problem.logFormat}</span>
        </span>
      )
    case "trend":
      return <Sparkline counts={problem.counts} level={problem.level} />
    case "lines":
      return <span className="tabular-nums">{formatNumber(problem.lines)}</span>
    case "clients":
      return (
        <span className="tabular-nums">
          {problem.clients > 0 ? formatNumber(problem.clients) : "-"}
        </span>
      )
    case "hosts": {
      const { text, more } = joinedHosts(problem)
      if (!text) return <span className="text-muted-foreground">-</span>
      return (
        <span className="flex min-w-0 gap-1.5 font-mono text-xs" title={text}>
          <span className="min-w-0 truncate">{text}</span>
          <More count={more} />
        </span>
      )
    }
    case "upstream": {
      const { first, more } = firstWithMore(problem.topUpstreams, problem.upstreamCount)
      if (first === null) return <span className="text-muted-foreground">-</span>
      return (
        <span className="flex min-w-0 gap-1.5 font-mono text-xs" title={first}>
          <span className="min-w-0 truncate">{upstreamLabel(first)}</span>
          <More count={more} />
        </span>
      )
    }
    case "firstSeen": {
      const text = firstSeenText(problem.firstSeen, rangeStartMs, timeFormat)
      return (
        <span
          className={cn("whitespace-nowrap", text === BEFORE_RANGE && "text-muted-foreground")}
          title={new Date(problem.firstSeen).toLocaleString()}
        >
          {text}
        </span>
      )
    }
    case "lastSeen":
      return (
        <span
          className="whitespace-nowrap text-muted-foreground"
          title={new Date(problem.lastSeen).toLocaleString()}
        >
          {lastSeenText(problem.lastSeen)}
        </span>
      )
  }
}

/** A phone row: what went wrong on top; its trend, count, host and age below. */
function ProblemNarrowCell({ problem }: { problem: ProblemSummary }) {
  const host = firstWithMore(problem.topHosts, problem.hostCount)
  return (
    <TableCell className="py-2.5 whitespace-normal">
      <div className="flex min-w-0 items-start gap-2">
        <LevelBadge level={problem.level} className="mt-px shrink-0" />
        <span className="min-w-0 break-words">
          {problem.isNew && <span className="font-medium text-primary">New · </span>}
          <SignatureText signature={problem.signature} />
        </span>
      </div>
      <div className="mt-1 flex min-w-0 items-center gap-2 text-xs">
        <span className="w-21 shrink-0">
          <Sparkline counts={problem.counts} level={problem.level} />
        </span>
        <span className="shrink-0 tabular-nums">
          {formatNumber(problem.lines)} <span className="text-muted-foreground">lines</span>
        </span>
        <span className="ml-auto flex min-w-0 gap-1 font-mono text-muted-foreground">
          {host.first && <span className="min-w-0 truncate">{host.first}</span>}
          <More count={host.more} />
        </span>
        <span className="shrink-0 whitespace-nowrap text-muted-foreground">
          {lastSeenText(problem.lastSeen)}
        </span>
      </div>
    </TableCell>
  )
}

const ProblemsTableBody = memo(function ProblemsTableBody({
  rows,
  columns,
  narrow,
  rangeStartMs,
  timeFormat,
  openedKey,
  onSelect,
}: {
  rows: ProblemSummary[]
  columns: readonly ProblemColumn[]
  narrow: boolean
  rangeStartMs: number
  timeFormat: TimeFormat
  openedKey: string | null
  onSelect: (problem: ProblemSummary) => void
}) {
  return (
    <VirtualTableBody
      rows={rows}
      columnCount={narrow ? 1 : columns.length}
      getRowKey={getRowKey}
      shortcutValues={noShortcutValues}
      openedKey={openedKey}
      onOpen={onSelect}
    >
      {(problem) => (
        <TableRow
          key={problem.key}
          aria-label={`${problem.level} problem, ${problem.signature}, ${formatNumber(problem.lines)} lines`}
          {...rowActivation<HTMLTableRowElement>(() => onSelect(problem))}
        >
          {narrow ? (
            <ProblemNarrowCell problem={problem} />
          ) : (
            columns.map((column) => (
              <TableCell
                key={column.key}
                className={cn(
                  (column.grow || column.width) && "max-w-0",
                  column.align === "right" && "text-right",
                )}
              >
                {renderCell(column, problem, rangeStartMs, timeFormat)}
              </TableCell>
            ))
          )}
        </TableRow>
      )}
    </VirtualTableBody>
  )
})

function PhoneSortMenu({
  sort,
  onSortChange,
}: {
  sort: ProblemSort
  onSortChange: (sort: ProblemSort) => void
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="h-8"
          aria-label={`Sort by ${SORT_LABELS[sort]}`}
        >
          <ArrowDown />
          {SORT_LABELS[sort]}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Sort by</DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={sort}
          onValueChange={(value) => onSortChange(value as ProblemSort)}
        >
          <DropdownMenuRadioItem value="lastSeen">Last seen</DropdownMenuRadioItem>
          <DropdownMenuRadioItem value="lines">Lines</DropdownMenuRadioItem>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

interface ProblemsTableProps {
  page: number
  pageSize: number
  sort: ProblemSort
  onPageChange: (page: number) => void
  onPageSizeChange: (size: number) => void
  onSortChange: (sort: ProblemSort) => void
  /** Moves to Lines with a filter, such as one problem. */
  onShowLines: (filter: LinesFilter) => void
}

export function ProblemsTable({
  page,
  pageSize,
  sort,
  onPageChange,
  onPageSizeChange,
  onSortChange,
  onShowLines,
}: ProblemsTableProps) {
  const { filters, muted } = useErrorLogFilters()
  const filterFields = useMemo(() => errorLogFilterFields(filters), [filters])
  const { range, customRange } = useTimeRange()
  const recordLink = useRecordLink()
  const openedKey = recordLink.search.record === undefined ? null : String(recordLink.search.record)
  const problemQuery = useErrorProblem(openedKey, filterFields, muted)
  const openRecord = useCallback(
    (problem: ProblemSummary) => recordLink.open({ record: problem.key, at: undefined }),
    [recordLink],
  )

  const { visible, toggleColumn, resetColumns, hasOverrides } = useColumnVisibility(
    "geometrikks-columns-error-logs-problems",
    PROBLEM_COLUMNS,
  )
  // Beside a docked record, a table without the room for the user's columns drops the secondary ones.
  const fullWidthPx = useMemo(
    () => problemTableMinRem(problemColumns({ visible, docked: false, cramped: false })) * remPx(),
    [visible],
  )
  const [layoutRef, narrow] = useNarrowLayout<HTMLDivElement>(NARROW_TABLE_WIDTH)
  const [roomRef, cramped] = useNarrowLayout<HTMLDivElement>(fullWidthPx)
  const attachLayout = useCallback(
    (element: HTMLDivElement | null) => {
      layoutRef(element)
      roomRef(element)
    },
    [layoutRef, roomRef],
  )
  const dock = useIpInspectorDock()
  const inspecting = useSearch({
    strict: false,
    select: (search) => typeof search.inspect === "string" && search.inspect !== "",
  })
  const docked = dock.docked && (openedKey !== null || inspecting)
  const columns = useMemo(
    () => problemColumns({ visible, docked, cramped }),
    [visible, docked, cramped],
  )
  const isMobile = useIsMobile()
  const fill = useFilterBarToolsSlot() !== null && !narrow
  const { density, setDensity, resetView, hasViewOverrides } = useTableView(PROBLEMS_TABLE_ID)
  const [timeFormat] = useTimeFormat()

  const { data, isLoading, isError, isPlaceholderData, dataUpdatedAt } = useErrorProblems({
    filters: filterFields,
    currentPage: page,
    pageSize,
    orderBy: sort,
    muted,
  })
  const [timelineShown] = useTimelineShown("error-logs")
  const timeline = useErrorLogTimeline(isPlaceholderData ? undefined : data?.sent, dataUpdatedAt, {
    enabled: timelineShown,
  })
  const markers = useMemo(() => problemMarkers(timeline.data?.markers), [timeline.data])
  const rows = data?.items ?? []
  const total = data?.totalProblems ?? 0
  const pageCount = Math.max(1, Math.ceil(total / pageSize))
  const rangeStartMs = data
    ? Date.parse(data.sent.fromTimestamp)
    : Date.parse(parseTimeRange(range, Date.now(), customRange).startDate)

  useEffect(() => {
    const target = pageToClamp({ loaded: !!data, placeholder: isPlaceholderData, page, pageCount })
    if (target !== null) onPageChange(target)
  }, [data, isPlaceholderData, page, pageCount, onPageChange])

  // A problem is not tied to a moment, so a zoom keeps the dock and only goes back to page one.
  const navigate = useNavigate()
  const onTimelineRange = useCallback(() => {
    void navigate({
      to: ".",
      search: (prev: Record<string, unknown>) => ({ ...prev, page: undefined }),
      replace: true,
    })
  }, [navigate])

  const trendLabel = range === "custom" ? "Range" : timeRangeName(range)
  const header = columns.map((column) => {
    const label = column.key === "trend" ? trendLabel : column.label
    if (!column.sort) {
      return (
        <TableHead key={column.key} className={cn(column.align === "right" && "text-right")}>
          {label}
        </TableHead>
      )
    }
    const field = column.sort
    return (
      <SortableHead
        key={column.key}
        label={label}
        active={sort === field}
        sortOrder="desc"
        oneWay
        alignRight={column.align === "right"}
        onToggle={() => onSortChange(field)}
      />
    )
  })

  const summary = data
    ? `${formatNumber(total)} ${total === 1 ? "problem" : "problems"} · ${formatNumber(data.totalLines)} ${data.totalLines === 1 ? "line" : "lines"}${pageCount > 1 ? ` · page ${page} of ${pageCount}` : ""}`
    : undefined

  return (
    <>
      <div
        ref={attachLayout}
        data-table-fill={fill || undefined}
        className={cn(fill && "flex min-h-0 flex-col")}
      >
        <DataTableFrame
          fill={fill}
          title="Problems"
          description="Error lines grouped by what went wrong, in the selected time range. Select a problem for its details."
          count={data ? total : undefined}
          stickyHeader={narrow && isMobile}
          tools={
            narrow ? (
              <PhoneSortMenu sort={sort} onSortChange={onSortChange} />
            ) : (
              <TableViewMenu
                density={density}
                onDensityChange={setDensity}
                fields={PROBLEM_VIEW_FIELDS}
                visible={visible}
                onToggleField={toggleColumn}
                canReset={hasOverrides || hasViewOverrides}
                onReset={() => {
                  resetColumns()
                  resetView()
                }}
              />
            )
          }
          state={dataState(isLoading, isError, rows.length)}
          error="Failed to load problems."
          empty="No error lines match these filters in this range."
          beforeBody={
            isError && !data ? undefined : (
              <LogTimeline
                query={timeline}
                onRangeChange={onTimelineRange}
                config={ERROR_TIMELINE_CONFIG}
                markers={markers}
              />
            )
          }
          footer={
            <PaginationFooter
              page={page}
              pageCount={pageCount}
              total={total}
              summary={summary}
              onPageChange={onPageChange}
              disabled={isPlaceholderData}
              pageSize={pageSize}
              pageSizes={PROBLEM_PAGE_SIZES}
              onPageSizeChange={onPageSizeChange}
            />
          }
        >
          <VirtualTable
            narrow={narrow}
            fill={fill}
            density={density}
            columns={columns}
            rowCount={rows.length}
            style={{ minWidth: narrow ? undefined : `${problemTableMinRem(columns)}rem` }}
            resetKey={JSON.stringify([
              page,
              pageSize,
              sort,
              filters,
              range,
              customRange,
              muted.flag,
              muted.version,
            ])}
          >
            {!narrow && (
              <TableHeader>
                <TableRow>{header}</TableRow>
              </TableHeader>
            )}
            <ProblemsTableBody
              key={narrow ? "narrow" : "wide"}
              rows={rows}
              columns={columns}
              narrow={narrow}
              rangeStartMs={rangeStartMs}
              timeFormat={timeFormat}
              openedKey={openedKey}
              onSelect={openRecord}
            />
          </VirtualTable>
        </DataTableFrame>
      </div>

      <ProblemDock
        open={openedKey !== null}
        problem={problemQuery.data ?? null}
        status={recordStatus(problemQuery)}
        stale={problemQuery.isPlaceholderData}
        onShowLines={onShowLines}
        onOpenChange={(open) => !open && recordLink.close()}
      />
    </>
  )
}
