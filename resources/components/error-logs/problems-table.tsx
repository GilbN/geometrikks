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
import {
  selectableRow,
  SelectionCell,
  selectionColumn,
  useRowSelection,
  useSelectionControls,
  type SelectionControls,
} from "@/components/data/row-selection-controls"
import { problemTableFields } from "./copy-fields"
import { SortableHead } from "@/components/data/sortable-head"
import { TableViewMenu } from "@/components/data/table-view-menu"
import { dataState } from "@/components/data/types"
import { VirtualTable, VirtualTableBody } from "@/components/data/virtual-table"
import { recordStatus } from "@/components/data/detail-sheet"
import { useTheme } from "@/components/theme-provider"
import { LogTimeline, useTimelineShown } from "@/components/log-timeline"
import { useDockedColumns } from "@/components/error-logs/use-docked-columns"
import { LevelBadge, NewBadge } from "@/components/error-logs/level-badge"
import { lineWord, problemRowLabel } from "@/components/error-logs/line-record"
import { ProblemDock, type LinesFilter } from "@/components/error-logs/problem-dock"
import { SignatureText } from "@/components/error-logs/signature-text"
import { problemTimelines, levelColor } from "@/components/error-logs/timeline-config"
import {
  BEFORE_RANGE,
  firstSeenText,
  firstWithMore,
  lastSeenText,
  PROBLEM_COLUMNS,
  PROBLEM_VIEW_FIELDS,
  problemColumns,
  tableMinRem,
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
import { PROBLEM_PAGE_SIZES, problemRecordKey, type ProblemSort } from "@/lib/error-logs-search"
import {
  errorLogFilterFields,
  useErrorLogTimeline,
  useDockedErrorProblem,
  useErrorProblems,
} from "@/lib/queries"
import { useTableView, useTimeFormat, type TimeFormat } from "@/lib/table-view"
import { useTimeRange } from "@/lib/time-range-context"
import { timeRangeName } from "@/lib/time-range-label"
import { pageToClamp } from "@/lib/use-muted-page"
import { cn } from "@/lib/utils"

export const PROBLEMS_TABLE_ID = "error-logs-problems"

const SORT_LABELS: Record<ProblemSort, string> = { lastSeen: "Last seen", lines: "Lines" }

const getRowKey = (problem: ProblemSummary) => problem.key
const noShortcutValues = () => null

/** Lines per bucket over the range, in the problem's level color. */
function Sparkline({ counts, level }: { counts: number[]; level: string }) {
  const max = Math.max(1, ...counts)
  const color = levelColor(level)
  let path = ""
  for (let index = 0; index < counts.length; index++) {
    const count = counts[index]
    if (count <= 0) continue
    const height = Math.max(2, (count / max) * 20)
    const y = Math.round((20 - height) * 10) / 10
    const h = Math.round(height * 10) / 10
    path += `M${index + 0.15} ${y}h0.7v${h}h-0.7Z`
  }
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
      {path && <path d={path} fill={color} />}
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
          {problem.acknowledgedAt ? (
            <span className="shrink-0 text-xs text-muted-foreground">Acknowledged</span>
          ) : (
            problem.isNew && <NewBadge className="shrink-0" />
          )}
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
          {problem.acknowledgedAt ? (
            <span className="text-muted-foreground">Acknowledged · </span>
          ) : (
            problem.isNew && <span className="font-medium text-primary">New · </span>
          )}
          <SignatureText signature={problem.signature} />
        </span>
      </div>
      <div className="mt-1 flex min-w-0 items-center gap-2 text-xs">
        <span className="w-21 shrink-0">
          <Sparkline counts={problem.counts} level={problem.level} />
        </span>
        <span className="shrink-0 tabular-nums">
          {formatNumber(problem.lines)}{" "}
          <span className="text-muted-foreground">{lineWord(problem.lines)}</span>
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
  controls,
}: {
  rows: ProblemSummary[]
  columns: readonly ProblemColumn[]
  narrow: boolean
  rangeStartMs: number
  timeFormat: TimeFormat
  openedKey: string | null
  controls?: SelectionControls
  onSelect: (problem: ProblemSummary) => void
}) {
  return (
    <VirtualTableBody
      rows={rows}
      columnCount={(narrow ? 1 : columns.length) + (controls ? 1 : 0)}
      getRowKey={getRowKey}
      shortcutValues={noShortcutValues}
      openedKey={openedKey}
      onOpen={onSelect}
    >
      {(problem) => (
        <TableRow
          key={problem.key}
          aria-label={problemRowLabel(problem)}
          {...selectableRow(controls, getRowKey(problem), () => onSelect(problem))}
        >
          {controls && (
            <SelectionCell
              controls={controls}
              rowKey={getRowKey(problem)}
              label={`Select ${problemRowLabel(problem)}`}
            />
          )}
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
  const { range, customRange, refetchInterval } = useTimeRange()
  const recordLink = useRecordLink()
  const tab = useSearch({ strict: false, select: (search) => search.tab })
  const openedKey = problemRecordKey({ tab, record: recordLink.search.record })
  const problemQuery = useDockedErrorProblem(openedKey)
  const openRecord = useCallback(
    (problem: ProblemSummary) => recordLink.open({ record: problem.key, at: undefined }),
    [recordLink],
  )

  const { visible, toggleColumn, resetColumns, hasOverrides } = useColumnVisibility(
    "geometrikks-columns-error-logs-problems",
    PROBLEM_COLUMNS,
  )
  const { layoutRef, roomRef, narrow, columns } = useDockedColumns(
    problemColumns,
    visible,
    openedKey !== null,
  )
  const isMobile = useIsMobile()
  const fill = useFilterBarToolsSlot() !== null && !narrow
  const { density, setDensity, resetView, hasViewOverrides } = useTableView(PROBLEMS_TABLE_ID)
  const [timeFormat] = useTimeFormat()

  const resetKey = JSON.stringify([
    page,
    pageSize,
    sort,
    filters,
    range,
    customRange,
    muted.flag,
    muted.version,
  ])
  const selection = useRowSelection(resetKey, narrow)
  const { data, isSuccess, isLoading, isError, isPlaceholderData, dataUpdatedAt } =
    useErrorProblems({
      paused: selection.paused,
      filters: filterFields,
      currentPage: page,
      pageSize,
      orderBy: sort,
      muted,
    })
  const { patternStyle } = useTheme()
  const [timelineShown] = useTimelineShown("error-logs")
  const timeline = useErrorLogTimeline(isPlaceholderData ? undefined : data?.sent, dataUpdatedAt, {
    enabled: timelineShown,
  })
  const rows = data?.items ?? []
  const state = dataState(isLoading, isError, rows.length)
  const picking = useSelectionControls(selection, {
    rows,
    getRowKey,
    state,
    isSuccess,
    isPlaceholderData,
    autoRefresh: !!refetchInterval,
    fields: problemTableFields(columns),
  })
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
    ? `${formatNumber(total)} ${total === 1 ? "problem" : "problems"} · ${formatNumber(data.totalLines)} ${data.totalLines === 1 ? "line" : "lines"}`
    : undefined

  return (
    <>
      <div
        ref={layoutRef}
        data-table-fill={fill || undefined}
        className={cn(fill && "flex min-h-0 flex-col")}
      >
        <DataTableFrame
          ref={picking.frame}
          fill={fill}
          title="Problems"
          description="Error lines grouped by what went wrong, in the selected time range. Select a problem for its details."
          count={data ? total : undefined}
          stickyHeader={narrow && isMobile}
          tools={
            narrow ? (
              <PhoneSortMenu sort={sort} onSortChange={onSortChange} />
            ) : (
              <>
                {picking.button}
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
              </>
            )
          }
          state={state}
          refreshFailed={isError}
          error="Failed to load problems."
          empty="No error lines match these filters in this range."
          beforeBody={
            isError && !data ? undefined : (
              <LogTimeline
                query={timeline}
                onRangeChange={onTimelineRange}
                config={problemTimelines[patternStyle]}
              />
            )
          }
          footer={
            <>
              {picking.status}
              <PaginationFooter
                replacement={picking.bar}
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
            </>
          }
        >
          <VirtualTable
            narrow={narrow}
            fill={fill}
            density={density}
            columns={picking.controls ? [selectionColumn, ...columns] : columns}
            rowCount={rows.length}
            onScrollElement={roomRef}
            style={{
              minWidth: narrow
                ? undefined
                : `${tableMinRem(columns) + (picking.controls ? 2.25 : 0)}rem`,
            }}
            resetKey={resetKey}
          >
            {!narrow && (
              <TableHeader>
                <TableRow>
                  {picking.header}
                  {header}
                </TableRow>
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
              controls={picking.controls}
              onSelect={openRecord}
            />
          </VirtualTable>
        </DataTableFrame>
      </div>

      <ProblemDock
        open={openedKey !== null}
        problem={problemQuery.data ?? null}
        status={recordStatus(problemQuery)}
        stale={problemQuery.isPlaceholderData || problemQuery.isError}
        onShowLines={onShowLines}
        onOpenChange={(open) => !open && recordLink.close()}
      />
    </>
  )
}
