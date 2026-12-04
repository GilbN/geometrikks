/**
 * The Error Logs Lines tab: the timeline, one row per error line in the
 * range, and the line dock (`?tab=lines&record=<id>&at=<time>`), which J and
 * K step through the rows. Pairs with GET /api/v1/error-logs.
 */
import { memo, useCallback, useEffect, useMemo } from "react"
import { useNavigate, useSearch } from "@tanstack/react-router"
import { CountryFlag } from "@/components/country-flag"
import { LogTimeline, useTimelineShown } from "@/components/access-logs/log-timeline"
import { DataTableFrame } from "@/components/data/data-table-frame"
import { recordStatus } from "@/components/data/detail-sheet"
import { useFilterBarToolsSlot } from "@/components/data/filter-bar-slot"
import { NARROW_TABLE_WIDTH, useNarrowLayout } from "@/components/data/narrow-layout"
import { rowActivation } from "@/components/data/row-activation"
import { SortableHead } from "@/components/data/sortable-head"
import { TableSortDrawer } from "@/components/data/table-sort-drawer"
import { TableTime } from "@/components/data/table-time"
import { TableViewMenu } from "@/components/data/table-view-menu"
import { dataState } from "@/components/data/types"
import { VirtualTable, VirtualTableBody } from "@/components/data/virtual-table"
import {
  LINE_COLUMNS,
  LINE_SORT_OPTIONS,
  LINE_VIEW_FIELDS,
  lineColumns,
  tableMinRem,
  upstreamLabel,
  type LineColumn,
} from "@/components/error-logs/columns"
import { LevelBadge } from "@/components/error-logs/level-badge"
import { LineDock } from "@/components/error-logs/line-dock"
import { ERROR_TIMELINE_CONFIG } from "@/components/error-logs/timeline-config"
import { IpLabel } from "@/components/ip-actions/ip-label"
import { PaginationFooter } from "@/components/ui/pagination-footer"
import { TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useIsMobile } from "@/hooks/use-mobile"
import { useRecordLink } from "@/hooks/use-record-link"
import type { ErrorLogLine, SortOrder } from "@/lib/api"
import { useColumnVisibility } from "@/lib/column-visibility"
import { useErrorLogFilters } from "@/lib/error-log-filters-context"
import { LINE_PAGE_SIZES, type LineSort } from "@/lib/error-logs-search"
import { useIpInspectorDock } from "@/lib/ip-inspector"
import {
  errorLogFilterFields,
  useErrorLogLines,
  useErrorLogRecord,
  useErrorLogTimeline,
} from "@/lib/queries"
import { lineRecord, NO_RECORD, parseLineRecord } from "@/lib/record-search"
import { formatRowTime } from "@/lib/row-time"
import { useTableView, useTimeFormat, type TimeFormat } from "@/lib/table-view"
import { useTimeRange } from "@/lib/time-range-context"
import { pageToClamp } from "@/lib/use-muted-page"
import { cn } from "@/lib/utils"

export const LINES_TABLE_ID = "error-logs-lines"

function remPx(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
}

const getRowKey = (line: ErrorLogLine) => line.id
const noShortcutValues = () => null

function Dash() {
  return <span className="text-muted-foreground">-</span>
}

function RequestText({ line }: { line: ErrorLogLine }) {
  if (!line.method && !line.host && !line.url) return <Dash />
  const target = `${line.host ?? ""}${line.url ?? ""}`
  return (
    <span
      className="flex min-w-0 items-baseline gap-2 font-mono text-xs"
      title={[line.method, target].filter(Boolean).join(" ") || undefined}
    >
      {line.method && (
        <span
          className={cn(
            "shrink-0 text-[11px] font-semibold",
            line.method !== "GET" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground",
          )}
        >
          {line.method}
        </span>
      )}
      {line.host && (
        // The path truncates first; the cap leaves it room beside a very long host.
        <span className="max-w-[60%] shrink-0 truncate text-muted-foreground">{line.host}</span>
      )}
      {line.url && <span className="min-w-0 truncate">{line.url}</span>}
    </span>
  )
}

function renderCell(column: LineColumn, line: ErrorLogLine, timeFormat: TimeFormat) {
  switch (column.key) {
    case "time":
      return <TableTime value={line.timestamp} format={timeFormat} />
    case "level":
      return <LevelBadge level={line.level} />
    case "message":
      return (
        <span className="block truncate" title={line.message}>
          {line.message}
        </span>
      )
    case "request":
      return <RequestText line={line} />
    case "client":
      return line.clientIp ? (
        <span className="flex items-center gap-1.5">
          <CountryFlag code={line.countryCode} name={line.countryName} standalone />
          <IpLabel ip={line.clientIp} short />
        </span>
      ) : (
        <Dash />
      )
    case "upstream":
      return line.upstream ? (
        <span
          className="whitespace-nowrap font-mono text-xs text-muted-foreground"
          title={line.upstream}
        >
          {upstreamLabel(line.upstream)}
        </span>
      ) : (
        <Dash />
      )
    case "server":
      return line.server ? (
        <span className="whitespace-nowrap font-mono text-xs text-muted-foreground">
          {line.server}
        </span>
      ) : (
        <Dash />
      )
  }
}

/** A phone row: the level and message on top; when, where to and who below. */
function LineNarrowCell({ line, timeFormat }: { line: ErrorLogLine; timeFormat: TimeFormat }) {
  const target = `${line.host ?? ""}${line.url ?? ""}`
  return (
    <TableCell className="py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <LevelBadge level={line.level} className="shrink-0" />
        <span className="min-w-0 flex-1 truncate" title={line.message}>
          {line.message}
        </span>
      </div>
      <div className="mt-1 flex min-w-0 items-center gap-2 text-xs">
        <span className="shrink-0 whitespace-nowrap text-muted-foreground">
          {formatRowTime(line.timestamp, { format: timeFormat })}
        </span>
        {target && (
          <span className="min-w-0 truncate font-mono text-muted-foreground" title={target}>
            {target}
          </span>
        )}
        {line.clientIp && (
          <span className="ml-auto flex min-w-0 shrink-0 items-center gap-1.5">
            <CountryFlag code={line.countryCode} name={line.countryName} standalone />
            <IpLabel ip={line.clientIp} short />
          </span>
        )}
      </div>
    </TableCell>
  )
}

const LinesTableBody = memo(function LinesTableBody({
  rows,
  columns,
  narrow,
  timeFormat,
  openedKey,
  onSelect,
}: {
  rows: ErrorLogLine[]
  columns: readonly LineColumn[]
  narrow: boolean
  timeFormat: TimeFormat
  openedKey: number | null
  onSelect: (line: ErrorLogLine) => void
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
      {(line) => (
        <TableRow
          key={line.id}
          aria-label={`Error line ${line.id}, ${line.level}, ${line.message}`}
          {...rowActivation<HTMLTableRowElement>(() => onSelect(line))}
        >
          {narrow ? (
            <LineNarrowCell line={line} timeFormat={timeFormat} />
          ) : (
            columns.map((column) => (
              <TableCell
                key={column.key}
                className={cn(column.grow && "max-w-0")}
                style={column.grow ? { minWidth: `${column.minRem}rem` } : undefined}
              >
                {renderCell(column, line, timeFormat)}
              </TableCell>
            ))
          )}
        </TableRow>
      )}
    </VirtualTableBody>
  )
})

interface LinesTableProps {
  page: number
  pageSize: number
  sort: LineSort
  order: SortOrder
  onPageChange: (page: number) => void
  onPageSizeChange: (size: number) => void
  onSortChange: (sort: LineSort, order: SortOrder) => void
  /** Docks a problem on the Problems tab, same range. */
  onOpenProblem: (key: string) => void
}

export function LinesTable({
  page,
  pageSize,
  sort,
  order,
  onPageChange,
  onPageSizeChange,
  onSortChange,
  onOpenProblem,
}: LinesTableProps) {
  const { filters, muted } = useErrorLogFilters()
  const filterFields = useMemo(() => errorLogFilterFields(filters), [filters])
  const { range, customRange } = useTimeRange()
  const recordLink = useRecordLink()
  const recordKey = useMemo(() => parseLineRecord(recordLink.search), [recordLink.search])
  const recordQuery = useErrorLogRecord(recordKey)
  const openRecord = useCallback(
    (line: ErrorLogLine) => recordLink.open(lineRecord({ id: line.id, at: line.timestamp })),
    [recordLink],
  )

  const { visible, toggleColumn, resetColumns, hasOverrides } = useColumnVisibility(
    "geometrikks-columns-error-logs-lines",
    LINE_COLUMNS,
  )
  // Beside a docked record, a table without the room for the user's columns drops Server. The
  // room is the scroll box's, which a classic vertical scrollbar narrows.
  const fullWidthPx = useMemo(
    () => tableMinRem(lineColumns({ visible, docked: false, cramped: false })) * remPx(),
    [visible],
  )
  const [layoutRef, narrow] = useNarrowLayout<HTMLDivElement>(NARROW_TABLE_WIDTH)
  const [roomRef, cramped] = useNarrowLayout<HTMLDivElement>(fullWidthPx)
  const dock = useIpInspectorDock()
  const inspecting = useSearch({
    strict: false,
    select: (search) => typeof search.inspect === "string" && search.inspect !== "",
  })
  const docked = dock.docked && (recordKey !== null || inspecting)
  const columns = useMemo(
    () => lineColumns({ visible, docked, cramped }),
    [visible, docked, cramped],
  )
  const isMobile = useIsMobile()
  const fill = useFilterBarToolsSlot() !== null && !narrow
  const { density, setDensity, resetView, hasViewOverrides } = useTableView(LINES_TABLE_ID)
  const [timeFormat] = useTimeFormat()

  const { data, isLoading, isError, isPlaceholderData, dataUpdatedAt } = useErrorLogLines({
    filters: filterFields,
    currentPage: page,
    pageSize,
    sort,
    order,
    muted,
  })
  const [timelineShown] = useTimelineShown("error-logs")
  const timeline = useErrorLogTimeline(isPlaceholderData ? undefined : data?.sent, dataUpdatedAt, {
    enabled: timelineShown,
  })
  const rows = data?.items ?? []
  const total = data?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  useEffect(() => {
    const target = pageToClamp({ loaded: !!data, placeholder: isPlaceholderData, page, pageCount })
    if (target !== null) onPageChange(target)
  }, [data, isPlaceholderData, page, pageCount, onPageChange])

  // A zoom shows the new range from its first page, and closes a line only when it falls outside.
  const navigate = useNavigate()
  const recordAt = recordKey ? Date.parse(recordKey.at) : null
  const onTimelineRange = useCallback(
    (startMs: number, endMs: number) => {
      const outside = recordAt != null && (recordAt < startMs || recordAt > endMs)
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({
          ...prev,
          page: undefined,
          ...(outside ? NO_RECORD : {}),
        }),
        replace: true,
      })
    },
    [navigate, recordAt],
  )

  const header = columns.map((column) => {
    const field = column.sortField
    if (!field) return <TableHead key={column.key}>{column.label}</TableHead>
    return (
      <SortableHead
        key={column.key}
        label={column.label}
        active={sort === field}
        sortOrder={order}
        onToggle={() =>
          onSortChange(field, sort === field ? (order === "asc" ? "desc" : "asc") : "desc")
        }
      />
    )
  })

  return (
    <>
      <div
        ref={layoutRef}
        data-table-fill={fill || undefined}
        className={cn(fill && "flex min-h-0 flex-col")}
      >
        <DataTableFrame
          fill={fill}
          title="Error lines"
          description="Proxy error log lines in the selected time range. Select a line for its details."
          count={data ? total : undefined}
          stickyHeader={narrow && isMobile}
          tools={
            narrow ? (
              <TableSortDrawer
                options={LINE_SORT_OPTIONS}
                sortField={sort}
                sortOrder={order}
                onSortChange={onSortChange}
              />
            ) : (
              <TableViewMenu
                density={density}
                onDensityChange={setDensity}
                fields={LINE_VIEW_FIELDS}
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
          error="Failed to load error lines."
          empty="No error lines match these filters in this range."
          beforeBody={
            isError && !data ? undefined : (
              <LogTimeline
                query={timeline}
                onRangeChange={onTimelineRange}
                config={ERROR_TIMELINE_CONFIG}
              />
            )
          }
          footer={
            <PaginationFooter
              page={page}
              pageCount={pageCount}
              total={total}
              onPageChange={onPageChange}
              disabled={isPlaceholderData}
              pageSize={pageSize}
              pageSizes={LINE_PAGE_SIZES}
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
            onScrollElement={roomRef}
            style={{ minWidth: narrow ? undefined : `${tableMinRem(columns)}rem` }}
            resetKey={JSON.stringify([
              page,
              pageSize,
              sort,
              order,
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
            <LinesTableBody
              key={narrow ? "narrow" : "wide"}
              rows={rows}
              columns={columns}
              narrow={narrow}
              timeFormat={timeFormat}
              openedKey={recordKey?.id ?? null}
              onSelect={openRecord}
            />
          </VirtualTable>
        </DataTableFrame>
      </div>

      <LineDock
        open={recordKey !== null}
        record={recordQuery.data ?? null}
        status={recordStatus(recordQuery)}
        stale={recordQuery.isPlaceholderData}
        onOpenProblem={onOpenProblem}
        onOpenChange={(open) => !open && recordLink.close()}
      />
    </>
  )
}
