/**
 * Historical access-logs table: server-paginated, newest-first, scoped to the
 * active time range. Sorting and pagination state live on the parent route
 * (URL search params), driven here via props and callbacks; column visibility
 * persists per browser and the open record lives in the URL. Filter values come from AccessLogFiltersContext
 * (search, IP, host, server, source format, status, method, country and
 * city live in access-logs-filter-bar.tsx). Pairs with GET /api/v1/access-logs/.
 */
import { memo, useCallback, useEffect, useMemo } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { HostIcon } from "@/components/host-icon"
import { CountryFlag, CountryLabel } from "@/components/country-flag"
import { TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { useNarrowLayout } from "@/components/data/narrow-layout"
import { useIsMobile } from "@/hooks/use-mobile"
import { sortOptions } from "@/components/data/sort-options"
import { SortableHead } from "@/components/data/sortable-head"
import { TableSortDrawer } from "@/components/data/table-sort-drawer"
import { VirtualTable, VirtualTableBody } from "@/components/data/virtual-table"
import { useTimeRange } from "@/lib/time-range-context"
import { Badge } from "@/components/ui/badge"
import { DataTableFrame } from "@/components/data/data-table-frame"
import {
  selectableRow,
  SelectionCell,
  selectionColumn,
  useRowSelection,
  useSelectionControls,
  type SelectionControls,
} from "@/components/data/row-selection-controls"
import { tableFields } from "./copy-fields"
import { dataState } from "@/components/data/types"
import { AccessLogDetailSheet } from "@/components/access-logs/access-log-detail-sheet"
import { recordStatus } from "@/components/data/detail-sheet"
import {
  ACCESS_LOG_COLUMNS,
  ACCESS_LOG_RENAMED_COLUMN_KEYS,
  combinedAccessLogColumns,
  type AccessLogColumn,
  type AccessLogCombinedColumn,
} from "@/components/access-logs/columns"
import { CombinedSortHead } from "@/components/data/combined-sort-head"
import { TableViewMenu } from "@/components/data/table-view-menu"
import { useFilterBarToolsSlot } from "@/components/data/filter-bar-slot"
import { PaginationFooter } from "@/components/ui/pagination-footer"
import { pageToClamp } from "@/lib/use-muted-page"
import {
  queryKeys,
  useAccessLogLine,
  useAccessLogs,
  useAccessLogTimeline,
  useCrowdsecLiveUpdates,
} from "@/lib/queries"
import { useRecordLink } from "@/hooks/use-record-link"
import { lineRecord, NO_RECORD, parseLineRecord } from "@/lib/record-search"
import { useNavigate } from "@tanstack/react-router"
import { useTheme } from "@/components/theme-provider"
import { accessTimelines, LogTimeline, useTimelineShown } from "@/components/log-timeline"
import { IpActionsMenu, IpFilterTargetsProvider } from "@/components/ip-actions/ip-actions-menu"
import { IpLabel, IpMarksProvider } from "@/components/ip-actions/ip-label"
import { accessLogFilterTargets, type IpRowValues } from "@/lib/ip-filter-targets"
import {
  formatBytes,
  formatDuration,
  type AccessLog,
  type AccessLogSortField,
  type SortOrder,
} from "@/lib/api"
import { cn } from "@/lib/utils"
import { accessLogParams, ACCESS_LOGS_PAGE_SIZES } from "@/lib/access-logs-search"
import { useColumnVisibility } from "@/lib/column-visibility"
import { useAccessLogFilters } from "@/lib/access-log-filters-context"
import { statusBadgeClass } from "@/lib/status-badge"
import { formatDurationOrNa } from "@/lib/timing"
import { formatRowTime } from "@/lib/row-time"
import { TableTime } from "@/components/data/table-time"
import { useTableView, useTimeFormat, type ColumnLayout, type TimeFormat } from "@/lib/table-view"

export const ACCESS_LOGS_TABLE_ID = "access-logs"

function renderCell(
  column: AccessLogColumn,
  r: AccessLog,
  timeFormat: TimeFormat,
): React.ReactNode {
  switch (column.key) {
    case "timestamp":
      return <TableTime value={r.timestamp} format={timeFormat} />
    case "statusCode":
      return (
        <Badge className={cn("tabular-nums border-transparent", statusBadgeClass(r.statusCode))}>
          {r.statusCode}
        </Badge>
      )
    case "method":
      return <span className="font-mono">{r.method ?? "-"}</span>
    case "url":
      return (
        <span className="block truncate font-mono" title={r.url ?? undefined}>
          {r.url ?? "-"}
        </span>
      )
    case "host":
      return (
        <span className="flex min-w-0 items-center gap-1.5 font-mono" title={r.host ?? undefined}>
          {r.host && <HostIcon host={r.host} size={16} />}
          <span className="truncate">{r.host?.trim() || "-"}</span>
        </span>
      )
    case "ipAddress":
      return <IpLabel ip={r.ipAddress} />
    case "bytesSent":
      return <span className="tabular-nums">{formatBytes(r.bytesSent)}</span>
    case "requestTime":
      return <span className="tabular-nums">{formatDurationOrNa(r.requestTime)}</span>
    case "remoteUser":
      return <span className="font-mono">{r.remoteUser ?? "-"}</span>
    case "httpVersion":
      return <span className="font-mono">{r.httpVersion ?? "-"}</span>
    case "referrer":
      return (
        <span className="block truncate font-mono" title={r.referrer ?? undefined}>
          {r.referrer ?? "-"}
        </span>
      )
    case "server":
      return <span className="font-mono">{r.server ?? "-"}</span>
    case "logFormat":
      return <span className="font-mono">{r.logFormat ?? "-"}</span>
    case "userAgent":
      return (
        <span className="block truncate font-mono" title={r.userAgent ?? undefined}>
          {r.userAgent ?? "-"}
        </span>
      )
    case "upstreamResponseTime":
      return (
        <span className="tabular-nums">
          {r.upstreamResponseTime != null ? formatDuration(r.upstreamResponseTime * 1000) : "-"}
        </span>
      )
    case "country":
      return (
        <span className="whitespace-nowrap" title={r.countryName ?? undefined}>
          {r.countryCode ? (
            <CountryLabel code={r.countryCode} name={r.countryName}>
              {r.countryCode}
            </CountryLabel>
          ) : (
            "-"
          )}
        </span>
      )
    case "city":
      return <span className="whitespace-nowrap">{r.city ?? "-"}</span>
    case "asn":
      return (
        <span className="font-mono">
          {r.autonomousSystemNumber != null ? `AS${r.autonomousSystemNumber}` : "-"}
        </span>
      )
    case "asnOrganization":
      return (
        <span className="block truncate" title={r.autonomousSystemOrganization ?? undefined}>
          {r.autonomousSystemOrganization ?? "-"}
        </span>
      )
  }
}

/** A referrer without its scheme, which every row would repeat. */
function shortReferrer(referrer: string): string {
  return referrer.replace(/^https?:\/\//, "")
}

function renderCombinedCell(
  column: AccessLogCombinedColumn,
  r: AccessLog,
  timeFormat: TimeFormat,
  /** The Client flag follows the Country field, which sits in Location. */
  showFlag: boolean,
): React.ReactNode {
  const has = (key: string) => column.fields.some((field) => field.key === key)
  switch (column.key) {
    case "request": {
      const target = `${has("host") ? (r.host ?? "") : ""}${has("url") ? (r.url ?? "") : ""}`
      const title = [has("method") ? r.method : null, target].filter(Boolean).join(" ")
      return (
        <span className="flex min-w-0 items-center gap-1.5 font-mono" title={title || undefined}>
          {has("host") && r.host && <HostIcon host={r.host} size={16} />}
          {has("method") && (
            <span
              className={cn(
                "min-w-[36px] max-w-[22%] shrink-0 truncate text-[11px] font-semibold",
                r.method && r.method !== "GET"
                  ? "text-amber-600 dark:text-amber-400"
                  : "text-muted-foreground",
              )}
            >
              {r.method ?? "-"}
            </span>
          )}
          {has("host") && (
            // The path truncates first; the cap leaves it room beside a very long host.
            <span className="max-w-[45%] shrink-0 truncate text-muted-foreground">
              {r.host?.trim() || "-"}
            </span>
          )}
          {has("url") && <span className="min-w-0 truncate">{r.url ?? "-"}</span>}
        </span>
      )
    }
    case "client":
      return (
        <span className="flex items-center gap-1.5">
          {showFlag && <CountryFlag code={r.countryCode} name={r.countryName} standalone />}
          <IpLabel ip={r.ipAddress} short className={showFlag ? "ml-0" : undefined} />
          <AccessLogIpActions row={r} />
        </span>
      )
    case "location": {
      const city = has("city") ? r.city : null
      const code = has("country") ? r.countryCode : null
      const title = [city, has("country") ? (r.countryName ?? r.countryCode) : null]
        .filter(Boolean)
        .join(", ")
      if (!city && !code) return <span className="text-muted-foreground">-</span>
      // The country code stays whole when a long city name is cut.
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
      return (
        <span
          className="block truncate font-mono text-xs text-muted-foreground"
          title={r.referrer ?? undefined}
        >
          {r.referrer ? shortReferrer(r.referrer) : "-"}
        </span>
      )
    default:
      return renderCell(column.fields[0], r, timeFormat)
  }
}

/** Request sorts by path first, both on a header click and at the top of its field list. */
const SORT_RANK: Partial<Record<AccessLogSortField, number>> = { url: 0, host: 1, method: 2 }
const sortRank = (field: AccessLogSortField) => SORT_RANK[field] ?? 0

const getRowKey = (row: AccessLog) => row.id

const shortcutValues = (row: AccessLog): IpRowValues => ({
  ip: row.ipAddress,
  host: row.host,
  server: row.server,
  countryCode: row.countryCode,
  countryName: row.countryName,
  city: row.city,
  asn: row.autonomousSystemNumber,
  asOrganization: row.autonomousSystemOrganization,
})

/** The filter F applies on a column: its sort field's, when the page filters on that. */
const FILTER_NOUNS: Partial<Record<AccessLogColumn["key"], string>> = {
  ipAddress: "IP",
  host: "host",
  server: "server",
  country: "country",
  asn: "ASN",
  asnOrganization: "ASN",
}

/** A combined column filters on the field its header sorts by first. */
function combinedFilterNoun(column: AccessLogCombinedColumn): string | undefined {
  const sortable = column.fields.filter((field) => field.sortField)
  const main =
    column.key === "request"
      ? [...sortable].sort((a, b) => sortRank(a.sortField!) - sortRank(b.sortField!))[0]
      : (sortable[0] ?? column.fields[0])
  return main ? FILTER_NOUNS[main.key] : undefined
}

const SORT_OPTIONS = sortOptions(ACCESS_LOG_COLUMNS)

function AccessLogIpActions({ row }: { row: AccessLog }) {
  return (
    <IpActionsMenu
      muteToggle
      ip={row.ipAddress}
      host={row.host}
      server={row.server}
      countryCode={row.countryCode}
      countryName={row.countryName}
      city={row.city}
      asn={row.autonomousSystemNumber}
      asOrganization={row.autonomousSystemOrganization}
    />
  )
}

/** A narrow row: what was asked and the answer on top, when and who below. */
function AccessLogNarrowCell({ row, timeFormat }: { row: AccessLog; timeFormat: TimeFormat }) {
  return (
    <TableCell className="py-2.5">
      <div className="flex min-w-0 items-center gap-2">
        <Badge
          className={cn(
            "shrink-0 tabular-nums border-transparent",
            statusBadgeClass(row.statusCode),
          )}
        >
          {row.statusCode}
        </Badge>
        <span
          className="max-w-[16%] shrink-0 truncate font-mono text-xs text-muted-foreground"
          title={row.method ?? undefined}
        >
          {row.method ?? "-"}
        </span>
        {row.host?.trim() && (
          <>
            <HostIcon host={row.host} size={16} />
            <span
              className="max-w-[36%] shrink-0 truncate font-mono text-xs text-muted-foreground"
              title={row.host}
            >
              {row.host}
            </span>
          </>
        )}
        <span className="min-w-0 flex-1 truncate font-mono" title={row.url ?? undefined}>
          {row.url ?? "-"}
        </span>
      </div>
      <div className="mt-1 flex min-w-0 items-center gap-2 text-xs">
        <span className="shrink-0 whitespace-nowrap text-muted-foreground">
          {formatRowTime(row.timestamp, { format: timeFormat })}
        </span>
        <span className="ml-auto flex min-w-0 items-center gap-1.5">
          <CountryFlag code={row.countryCode} name={row.countryName} standalone />
          <IpLabel ip={row.ipAddress} className="ml-0 truncate" />
          <AccessLogIpActions row={row} />
        </span>
      </div>
    </TableCell>
  )
}

const AccessLogTableBody = memo(function AccessLogTableBody({
  rows,
  shownColumns,
  combinedColumns,
  layout,
  narrow,
  timeFormat,
  openedKey,
  onSelect,
  controls,
}: {
  rows: AccessLog[]
  shownColumns: AccessLogColumn[]
  combinedColumns: AccessLogCombinedColumn[]
  layout: ColumnLayout
  narrow: boolean
  timeFormat: TimeFormat
  openedKey: string | number | null
  controls?: SelectionControls
  onSelect: (row: AccessLog) => void
}) {
  const showFlag = shownColumns.some((column) => column.key === "country")
  return (
    <IpMarksProvider>
      <VirtualTableBody
        rows={rows}
        columnCount={
          (narrow ? 1 : layout === "combined" ? combinedColumns.length : shownColumns.length) +
          (controls ? 1 : 0)
        }
        getRowKey={getRowKey}
        shortcutValues={shortcutValues}
        openedKey={openedKey}
        onOpen={onSelect}
      >
        {(row) => (
          <TableRow
            key={row.id}
            data-access-record={row.id}
            aria-label={`Request ${row.id}, ${row.method ?? ""} ${row.url ?? ""}, HTTP ${row.statusCode}`}
            {...selectableRow(controls, getRowKey(row), () => onSelect(row))}
          >
            {controls && (
              <SelectionCell
                controls={controls}
                rowKey={getRowKey(row)}
                label={`Select request ${row.id}`}
              />
            )}
            {narrow ? (
              <AccessLogNarrowCell row={row} timeFormat={timeFormat} />
            ) : layout === "combined" ? (
              combinedColumns.map((c) => (
                <TableCell
                  key={c.key}
                  data-filter-noun={combinedFilterNoun(c)}
                  className={cn(
                    (c.grow || c.width) && "max-w-0 truncate",
                    c.align === "right" && "text-right",
                  )}
                  style={c.minWidth ? { minWidth: c.minWidth } : undefined}
                >
                  {renderCombinedCell(c, row, timeFormat, showFlag)}
                </TableCell>
              ))
            ) : (
              shownColumns.map((c) => (
                <TableCell
                  key={c.key}
                  data-filter-noun={FILTER_NOUNS[c.key]}
                  className={cn(c.grow && "max-w-0 truncate", c.align === "right" && "text-right")}
                >
                  {renderCell(c, row, timeFormat)}
                  {c.key === "ipAddress" && <AccessLogIpActions row={row} />}
                </TableCell>
              ))
            )}
          </TableRow>
        )}
      </VirtualTableBody>
    </IpMarksProvider>
  )
})

interface AccessLogsTableProps {
  page: number
  pageSize: number
  sortField: AccessLogSortField
  sortOrder: SortOrder
  onPageChange: (page: number) => void
  onPageSizeChange: (size: number) => void
  onSortChange: (field: AccessLogSortField, order: SortOrder) => void
}

export function AccessLogsTable({
  page,
  pageSize,
  sortField,
  sortOrder,
  onPageChange,
  onPageSizeChange,
  onSortChange,
}: AccessLogsTableProps) {
  const { patternStyle } = useTheme()
  const { filters, setFilters, muted } = useAccessLogFilters()
  const filterTargetsFor = useMemo(
    () => accessLogFilterTargets(filters, setFilters),
    [filters, setFilters],
  )
  const { range, customRange, refetchInterval } = useTimeRange()
  useCrowdsecLiveUpdates()
  const queryClient = useQueryClient()
  const recordLink = useRecordLink()
  const recordKey = useMemo(() => parseLineRecord(recordLink.search), [recordLink.search])
  const recordQuery = useAccessLogLine(recordKey)
  const openRecord = useCallback(
    (log: AccessLog) => {
      queryClient.setQueryData(queryKeys.records.accessLog(log.id, log.timestamp), log)
      recordLink.open(lineRecord({ id: log.id, at: log.timestamp }))
    },
    [queryClient, recordLink],
  )
  const [layoutRef, narrow] = useNarrowLayout<HTMLDivElement>()
  const isMobile = useIsMobile()
  // Under the filter bar the rows take the height the page has left.
  const fill = useFilterBarToolsSlot() !== null && !narrow

  const { visible, shownColumns, toggleColumn, resetColumns, hasOverrides } = useColumnVisibility(
    "geometrikks-columns-access-logs",
    ACCESS_LOG_COLUMNS,
    ACCESS_LOG_RENAMED_COLUMN_KEYS,
  )
  const { density, layout, setDensity, setLayout, resetView, hasViewOverrides } =
    useTableView(ACCESS_LOGS_TABLE_ID)
  const [timeFormat] = useTimeFormat()
  const combinedColumns = useMemo(() => combinedAccessLogColumns(shownColumns), [shownColumns])

  const resetKey = JSON.stringify([
    page,
    pageSize,
    sortField,
    sortOrder,
    filters,
    range,
    customRange,
    muted.flag,
    muted.version,
  ])
  const selection = useRowSelection(resetKey, narrow)
  const { data, isSuccess, isLoading, isError, isPlaceholderData, dataUpdatedAt } = useAccessLogs({
    paused: selection.paused,
    currentPage: page,
    pageSize,
    ...accessLogParams(filters),
    sortField,
    sortOrder,
    muted,
  })

  const [timelineShown] = useTimelineShown("access-logs")
  const timeline = useAccessLogTimeline(isPlaceholderData ? undefined : data?.sent, dataUpdatedAt, {
    enabled: timelineShown,
  })
  const rows = data?.items ?? []
  const total = data?.total ?? 0
  const pageCount = Math.max(1, Math.ceil(total / pageSize))

  useEffect(() => {
    const target = pageToClamp({ loaded: !!data, placeholder: isPlaceholderData, page, pageCount })
    if (target !== null) onPageChange(target)
  }, [data, isPlaceholderData, page, pageCount, onPageChange])

  const state = dataState(isLoading, isError, rows.length)
  const displayColumns = layout === "combined" ? combinedColumns : shownColumns
  const picking = useSelectionControls(selection, {
    rows,
    getRowKey,
    state,
    isSuccess,
    isPlaceholderData,
    autoRefresh: !!refetchInterval,
    fields: tableFields(
      layout === "combined" ? combinedColumns.flatMap((c) => c.fields) : shownColumns,
    ),
  })

  // A zoom shows the new range from its first page, and closes a record only when it falls outside.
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

  function toggleSort(field: AccessLogSortField) {
    if (sortField === field) {
      onSortChange(field, sortOrder === "asc" ? "desc" : "asc")
    } else {
      onSortChange(field, "desc")
    }
  }

  const viewMenu = (
    <TableViewMenu
      density={density}
      onDensityChange={setDensity}
      layout={layout}
      onLayoutChange={setLayout}
      fields={ACCESS_LOG_COLUMNS}
      visible={visible}
      onToggleField={toggleColumn}
      canReset={hasOverrides || hasViewOverrides}
      onReset={() => {
        resetColumns()
        resetView()
      }}
    />
  )

  const separateHeader = shownColumns.map((c) => {
    if (!c.sortField) {
      return (
        <TableHead key={c.key} className={cn(c.align === "right" && "text-right")}>
          {c.label}
        </TableHead>
      )
    }
    const columnSortField = c.sortField
    return (
      <SortableHead
        key={c.key}
        label={c.label}
        active={sortField === columnSortField}
        sortOrder={sortOrder}
        alignRight={c.align === "right"}
        onToggle={() => toggleSort(columnSortField)}
      />
    )
  })

  const combinedHeader = combinedColumns.map((c) => {
    const options = sortOptions(c.fields)
      .map((option) => (option.field === "url" ? { ...option, label: "Path" } : option))
      .sort((a, b) => sortRank(a.field) - sortRank(b.field))
    if (options.length > 1) {
      return (
        <CombinedSortHead
          key={c.key}
          label={c.label}
          options={options}
          sortField={sortField}
          sortOrder={sortOrder}
          onSortChange={onSortChange}
        />
      )
    }
    if (options.length === 1) {
      const columnSortField = options[0].field
      return (
        <SortableHead
          key={c.key}
          label={c.label}
          active={sortField === columnSortField}
          sortOrder={sortOrder}
          alignRight={c.align === "right"}
          onToggle={() => toggleSort(columnSortField)}
        />
      )
    }
    return (
      <TableHead key={c.key} className={cn(c.align === "right" && "text-right")}>
        {c.label}
      </TableHead>
    )
  })

  return (
    <IpFilterTargetsProvider targetsFor={filterTargetsFor}>
      {/* Around the sheet too, so its IP actions menu gets the page's filters. */}
      <div
        ref={layoutRef}
        data-table-fill={fill || undefined}
        className={cn(fill && "flex min-h-0 flex-col")}
      >
        <DataTableFrame
          ref={picking.frame}
          fill={fill}
          title="Request history"
          description="Requests captured in the selected time range. Select a row for the complete record."
          count={data ? total : undefined}
          stickyHeader={narrow && isMobile}
          tools={
            narrow ? (
              <TableSortDrawer
                options={SORT_OPTIONS}
                sortField={sortField}
                sortOrder={sortOrder}
                onSortChange={onSortChange}
              />
            ) : (
              <>
                {picking.button}
                {viewMenu}
              </>
            )
          }
          state={state}
          refreshFailed={isError}
          error="Failed to load access logs."
          empty={
            filters.listed
              ? "No requests match these filters. Listed needs a loaded Spamhaus DROP network list or a current local AbuseIPDB blacklist."
              : "No access logs match these filters."
          }
          beforeBody={
            isError && !data ? undefined : (
              <LogTimeline
                query={timeline}
                onRangeChange={onTimelineRange}
                config={accessTimelines[patternStyle]}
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
                pageSizes={ACCESS_LOGS_PAGE_SIZES}
                onPageSizeChange={onPageSizeChange}
              />
            </>
          }
        >
          <VirtualTable
            narrow={narrow}
            fill={fill}
            density={density}
            columns={picking.controls ? [selectionColumn, ...displayColumns] : displayColumns}
            rowCount={rows.length}
            resetKey={resetKey}
          >
            {!narrow && (
              <TableHeader>
                <TableRow>
                  {picking.header}
                  {layout === "combined" ? combinedHeader : separateHeader}
                </TableRow>
              </TableHeader>
            )}
            <AccessLogTableBody
              key={narrow ? "narrow" : "wide"}
              rows={rows}
              shownColumns={shownColumns}
              combinedColumns={combinedColumns}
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

      <AccessLogDetailSheet
        open={recordKey !== null}
        entry={recordQuery.data ?? null}
        status={recordStatus(recordQuery)}
        onOpenChange={(open) => !open && recordLink.close()}
      />
    </IpFilterTargetsProvider>
  )
}
