/**
 * The Error Logs Lines tab: the timeline, one row per error line in the
 * range, and the line dock (`?tab=lines&record=<id>&at=<time>`), which J and
 * K step through the rows. Pairs with GET /api/v1/error-logs.
 */
import { memo, useCallback, useEffect, useMemo } from "react"
import { useNavigate } from "@tanstack/react-router"
import { CountryFlag, CountryLabel } from "@/components/country-flag"
import { useTheme } from "@/components/theme-provider"
import { LogTimeline, useTimelineShown } from "@/components/log-timeline"
import { CombinedSortHead } from "@/components/data/combined-sort-head"
import { DataTableFrame } from "@/components/data/data-table-frame"
import { recordStatus } from "@/components/data/detail-sheet"
import { useFilterBarToolsSlot } from "@/components/data/filter-bar-slot"
import {
  selectableRow,
  SelectionCell,
  selectionColumn,
  useRowSelection,
  useSelectionControls,
  type SelectionControls,
} from "@/components/data/row-selection-controls"
import { tableFields } from "./copy-fields"
import { sortOptions } from "@/components/data/sort-options"
import { SortableHead } from "@/components/data/sortable-head"
import { TableSortDrawer } from "@/components/data/table-sort-drawer"
import { TableTime } from "@/components/data/table-time"
import { TableViewMenu } from "@/components/data/table-view-menu"
import { dataState } from "@/components/data/types"
import { VirtualTable, VirtualTableBody } from "@/components/data/virtual-table"
import {
  LINE_COLUMNS,
  LINE_RENAMED_COLUMN_KEYS,
  LINE_SORT_OPTIONS,
  LINE_VIEW_FIELDS,
  lineDisplayColumns,
  tableMinRem,
  upstreamLabel,
  type DockedColumnInput,
  type LineColumn,
  type LineDisplayColumn,
} from "@/components/error-logs/columns"
import { useDockedColumns } from "@/components/error-logs/use-docked-columns"
import { LevelBadge } from "@/components/error-logs/level-badge"
import { LineDock } from "@/components/error-logs/line-dock"
import { dockedProblemKey, problemLinkStale } from "@/components/error-logs/line-record"
import { errorTimelines } from "@/components/error-logs/timeline-config"
import { IpFilterTargetsProvider } from "@/components/ip-actions/ip-actions-menu"
import { IpLabel, IpMarksProvider } from "@/components/ip-actions/ip-label"
import { PaginationFooter } from "@/components/ui/pagination-footer"
import { TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useIsMobile } from "@/hooks/use-mobile"
import { useRecordLink } from "@/hooks/use-record-link"
import type { ErrorLogLine, SortOrder } from "@/lib/api"
import { useColumnVisibility } from "@/lib/column-visibility"
import { useErrorLogFilters } from "@/lib/error-log-filters-context"
import { LINE_PAGE_SIZES, type LineSort } from "@/lib/error-logs-search"
import { errorLogFilterTargets } from "@/lib/ip-filter-targets"
import {
  errorLogFilterFields,
  useErrorLogLines,
  useDockedErrorProblem,
  useErrorLogRecord,
  useErrorLogTimeline,
} from "@/lib/queries"
import { lineRecord, NO_RECORD, parseLineRecord } from "@/lib/record-search"
import { formatRowTime } from "@/lib/row-time"
import { useTableView, useTimeFormat, type ColumnLayout, type TimeFormat } from "@/lib/table-view"
import { useTimeRange } from "@/lib/time-range-context"
import { pageToClamp } from "@/lib/use-muted-page"
import { cn } from "@/lib/utils"

export const LINES_TABLE_ID = "error-logs-lines"

const getRowKey = (line: ErrorLogLine) => line.id
// Keep row IP shortcuts off so the `I` key cannot jump straight to IpInspectorSheet past LineDock's ClientIpHint.
const noShortcutValues = () => null

/** Request sorts by path first, both on a header click and at the top of its field list. */
const SORT_RANK: Partial<Record<LineSort, number>> = { url: 0, host: 1, method: 2 }
const sortRank = (field: LineSort) => SORT_RANK[field] ?? 0

function Dash() {
  return <span className="text-muted-foreground">-</span>
}

/** A referrer without its scheme, which every row would repeat in combined mode. */
function shortReferrer(referrer: string): string {
  return referrer.replace(/^https?:\/\//, "")
}

function RequestText({ line, fields }: { line: ErrorLogLine; fields: readonly LineColumn[] }) {
  const has = (key: LineColumn["key"]) => fields.some((field) => field.key === key)
  const method = has("method") ? line.method : null
  const host = has("host") ? line.host : null
  const url = has("url") ? line.url : null
  if (!method && !host && !url) return <Dash />
  const target = `${host ?? ""}${url ?? ""}`
  return (
    <span
      className="flex min-w-0 items-baseline gap-2 font-mono text-xs"
      title={[method, target].filter(Boolean).join(" ") || undefined}
    >
      {method && (
        <span
          className={cn(
            "max-w-[8rem] shrink-0 truncate text-[11px] font-semibold",
            method !== "GET" ? "text-amber-600 dark:text-amber-400" : "text-muted-foreground",
          )}
        >
          {method}
        </span>
      )}
      {host && (
        // The path truncates first; the cap leaves it room beside a very long host.
        <span className="max-w-[60%] shrink-0 truncate text-muted-foreground">{host}</span>
      )}
      {url && <span className="min-w-0 truncate">{url}</span>}
    </span>
  )
}

function renderFieldCell(
  column: LineColumn,
  line: ErrorLogLine,
  timeFormat: TimeFormat,
): React.ReactNode {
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
    case "method":
      return line.method ? (
        <span
          className={cn("font-mono", line.method !== "GET" && "text-amber-600 dark:text-amber-400")}
        >
          {line.method}
        </span>
      ) : (
        <Dash />
      )
    case "host":
      return line.host ? (
        <span className="block truncate font-mono" title={line.host}>
          {line.host}
        </span>
      ) : (
        <Dash />
      )
    case "url":
      return line.url ? (
        <span className="block truncate font-mono" title={line.url}>
          {line.url}
        </span>
      ) : (
        <Dash />
      )
    case "clientIp":
      return line.clientIp ? <IpLabel ip={line.clientIp} /> : <Dash />
    case "upstream":
      return line.upstream ? (
        <span
          className="block truncate font-mono text-xs text-muted-foreground"
          title={line.upstream}
        >
          {upstreamLabel(line.upstream)}
        </span>
      ) : (
        <Dash />
      )
    case "server":
      return line.server ? (
        <span
          className="block truncate font-mono text-xs text-muted-foreground"
          title={line.server}
        >
          {line.server}
        </span>
      ) : (
        <Dash />
      )
    case "logFormat":
      return (
        <span className="block truncate font-mono text-xs" title={line.logFormat}>
          {line.logFormat}
        </span>
      )
    case "context":
      return line.context ? (
        <span className="block truncate font-mono text-xs" title={line.context}>
          {line.context}
        </span>
      ) : (
        <Dash />
      )
    case "httpVersion":
      return line.httpVersion ? <span className="font-mono">{line.httpVersion}</span> : <Dash />
    case "referrer":
      return line.referrer ? (
        <span className="block truncate font-mono" title={line.referrer}>
          {line.referrer}
        </span>
      ) : (
        <Dash />
      )
    case "serverName":
      return line.serverName ? (
        <span className="block truncate font-mono text-xs" title={line.serverName}>
          {line.serverName}
        </span>
      ) : (
        <Dash />
      )
    case "connection":
      return line.connection != null ? (
        <span className="font-mono tabular-nums">*{line.connection}</span>
      ) : (
        <Dash />
      )
    case "pid":
      return line.pid != null ? (
        <span className="font-mono tabular-nums">{line.pid}</span>
      ) : (
        <Dash />
      )
    case "tid":
      return line.tid != null ? (
        <span className="font-mono tabular-nums">{line.tid}</span>
      ) : (
        <Dash />
      )
    case "sourceTimezone":
      return line.sourceTimezone ? (
        <span className="block truncate font-mono text-xs" title={line.sourceTimezone}>
          {line.sourceTimezone}
        </span>
      ) : (
        <Dash />
      )
    case "country":
      return line.countryCode ? (
        <span className="whitespace-nowrap" title={line.countryName ?? undefined}>
          <CountryLabel code={line.countryCode} name={line.countryName}>
            {line.countryCode}
          </CountryLabel>
        </span>
      ) : (
        <Dash />
      )
    case "city":
      return line.city ? (
        <span className="block truncate" title={line.city}>
          {line.city}
        </span>
      ) : (
        <Dash />
      )
    case "asn":
      return line.autonomousSystemNumber != null ? (
        <span className="font-mono">AS{line.autonomousSystemNumber}</span>
      ) : (
        <Dash />
      )
    case "asnOrganization":
      return line.autonomousSystemOrganization ? (
        <span className="block truncate" title={line.autonomousSystemOrganization}>
          {line.autonomousSystemOrganization}
        </span>
      ) : (
        <Dash />
      )
  }
}

function renderCell(
  column: LineDisplayColumn,
  line: ErrorLogLine,
  layout: ColumnLayout,
  timeFormat: TimeFormat,
): React.ReactNode {
  if (layout === "separate") return renderFieldCell(column.fields[0], line, timeFormat)
  switch (column.key) {
    case "request":
      return <RequestText line={line} fields={column.fields} />
    case "client":
      return line.clientIp ? (
        <span className="flex items-center gap-1.5">
          <CountryFlag code={line.countryCode} name={line.countryName} standalone />
          <IpLabel ip={line.clientIp} short className="ml-0" />
        </span>
      ) : (
        <Dash />
      )
    case "location": {
      const has = (key: LineColumn["key"]) => column.fields.some((field) => field.key === key)
      const city = has("city") ? line.city : null
      const code = has("country") ? line.countryCode : null
      const title = [city, has("country") ? (line.countryName ?? line.countryCode) : null]
        .filter(Boolean)
        .join(", ")
      if (!city && !code) return <Dash />
      return (
        <span className="flex min-w-0 text-muted-foreground" title={title || undefined}>
          {city && <span className="min-w-0 truncate">{city}</span>}
          {code && (
            <span className="shrink-0 whitespace-pre">
              {city ? ", " : ""}
              {code}
            </span>
          )}
        </span>
      )
    }
    case "referrer":
      return line.referrer ? (
        <span
          className="block truncate font-mono text-xs text-muted-foreground"
          title={line.referrer}
        >
          {shortReferrer(line.referrer)}
        </span>
      ) : (
        <Dash />
      )
    default:
      return renderFieldCell(column.fields[0], line, timeFormat)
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
            <IpLabel ip={line.clientIp} short className="ml-0" />
          </span>
        )}
      </div>
    </TableCell>
  )
}

const LinesTableBody = memo(function LinesTableBody({
  rows,
  columns,
  layout,
  narrow,
  timeFormat,
  openedKey,
  onSelect,
  controls,
}: {
  rows: ErrorLogLine[]
  columns: readonly LineDisplayColumn[]
  layout: ColumnLayout
  narrow: boolean
  timeFormat: TimeFormat
  openedKey: number | null
  controls?: SelectionControls
  onSelect: (line: ErrorLogLine) => void
}) {
  return (
    <IpMarksProvider>
      <VirtualTableBody
        rows={rows}
        columnCount={(narrow ? 1 : columns.length) + (controls ? 1 : 0)}
        getRowKey={getRowKey}
        shortcutValues={noShortcutValues}
        openedKey={openedKey}
        onOpen={onSelect}
      >
        {(line) => (
          <TableRow
            key={line.id}
            aria-label={`Error line ${line.id}, ${line.level}, ${line.message}`}
            {...selectableRow(controls, getRowKey(line), () => onSelect(line))}
          >
            {controls && (
              <SelectionCell
                controls={controls}
                rowKey={getRowKey(line)}
                label={`Select error line ${line.id}`}
              />
            )}
            {narrow ? (
              <LineNarrowCell line={line} timeFormat={timeFormat} />
            ) : (
              columns.map((column) => (
                <TableCell
                  key={column.key}
                  className={cn(
                    (column.grow || column.width) && "max-w-0 truncate",
                    column.align === "right" && "text-right",
                  )}
                  style={column.grow ? { minWidth: `${column.minRem}rem` } : undefined}
                >
                  {renderCell(column, line, layout, timeFormat)}
                </TableCell>
              ))
            )}
          </TableRow>
        )}
      </VirtualTableBody>
    </IpMarksProvider>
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
  const { filters, setFilters, muted } = useErrorLogFilters()
  const filterTargetsFor = useMemo(
    () => errorLogFilterTargets(filters, setFilters),
    [filters, setFilters],
  )
  const filterFields = useMemo(() => errorLogFilterFields(filters), [filters])
  const { range, customRange, refetchInterval } = useTimeRange()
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
    LINE_RENAMED_COLUMN_KEYS,
  )
  const { density, layout, setDensity, setLayout, resetView, hasViewOverrides } =
    useTableView(LINES_TABLE_ID)
  const columnsFor = useCallback(
    (input: DockedColumnInput) => lineDisplayColumns(input, layout),
    [layout],
  )
  const { layoutRef, roomRef, narrow, columns } = useDockedColumns(
    columnsFor,
    visible,
    recordKey !== null,
  )
  const isMobile = useIsMobile()
  const fill = useFilterBarToolsSlot() !== null && !narrow
  const [timeFormat] = useTimeFormat()

  const resetKey = JSON.stringify([
    page,
    pageSize,
    sort,
    order,
    filters,
    range,
    customRange,
    muted.flag,
    muted.version,
  ])
  const selection = useRowSelection(resetKey, narrow)
  const { data, isSuccess, isLoading, isError, isPlaceholderData, dataUpdatedAt } =
    useErrorLogLines({
      paused: selection.paused,
      filters: filterFields,
      currentPage: page,
      pageSize,
      sort,
      order,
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
    fields: tableFields(columns.flatMap((c) => c.fields)),
  })
  const problemQuery = useDockedErrorProblem(
    dockedProblemKey(recordQuery.data, rows, recordKey?.id ?? null),
  )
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

  const toggleSort = (field: LineSort) =>
    onSortChange(field, sort === field ? (order === "asc" ? "desc" : "asc") : "desc")

  const header = columns.map((column) => {
    const options = sortOptions(column.fields)
      .map((option) => (option.field === "url" ? { ...option, label: "Path" } : option))
      .sort((a, b) => sortRank(a.field) - sortRank(b.field))
    if (options.length > 1) {
      return (
        <CombinedSortHead
          key={column.key}
          label={column.label}
          options={options}
          sortField={sort}
          sortOrder={order}
          onSortChange={onSortChange}
        />
      )
    }
    if (options.length === 1) {
      const field = options[0].field
      return (
        <SortableHead
          key={column.key}
          label={column.label}
          active={sort === field}
          sortOrder={order}
          alignRight={column.align === "right"}
          onToggle={() => toggleSort(field)}
        />
      )
    }
    return (
      <TableHead key={column.key} className={cn(column.align === "right" && "text-right")}>
        {column.label}
      </TableHead>
    )
  })

  return (
    <IpFilterTargetsProvider targetsFor={filterTargetsFor}>
      <div
        ref={layoutRef}
        data-table-fill={fill || undefined}
        className={cn(fill && "flex min-h-0 flex-col")}
      >
        <DataTableFrame
          ref={picking.frame}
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
              <>
                {picking.button}
                <TableViewMenu
                  density={density}
                  onDensityChange={setDensity}
                  layout={layout}
                  onLayoutChange={setLayout}
                  layoutHint="Request, Client, Location"
                  fields={LINE_VIEW_FIELDS}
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
          error="Failed to load error lines."
          empty="No error lines match these filters in this range."
          beforeBody={
            isError && !data ? undefined : (
              <LogTimeline
                query={timeline}
                onRangeChange={onTimelineRange}
                config={errorTimelines[patternStyle]}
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
                onPageChange={onPageChange}
                disabled={isPlaceholderData}
                pageSize={pageSize}
                pageSizes={LINE_PAGE_SIZES}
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
            <LinesTableBody
              key={narrow ? "narrow" : "wide"}
              rows={rows}
              columns={columns}
              layout={layout}
              narrow={narrow}
              timeFormat={timeFormat}
              openedKey={recordKey?.id ?? null}
              controls={picking.controls}
              onSelect={openRecord}
            />
          </VirtualTable>
        </DataTableFrame>
      </div>

      <LineDock
        open={recordKey !== null}
        record={recordQuery.data ?? null}
        status={recordStatus(recordQuery)}
        problemCount={problemQuery.data ?? null}
        stale={problemLinkStale(problemQuery)}
        onOpenProblem={onOpenProblem}
        onOpenChange={(open) => !open && recordLink.close()}
      />
    </IpFilterTargetsProvider>
  )
}
