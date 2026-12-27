/**
 * Access Logs route: a History tab with the paginated access-logs table and
 * a Live tail tab.
 *
 * Links keep the filters, sort and page. A linked interval overrides
 * the global range. The tab and visible columns stay local.
 */
import { ACCESS_LOGS_DOCS_URL, LIVE_TAIL_DOCS_URL } from "@/lib/docs-links"
import { LogWindowChip } from "@/components/log-window-chip"
import { defaultPageSize, useTableView } from "@/lib/table-view"
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react"
import { createFileRoute } from "@tanstack/react-router"
import { History, Radio } from "lucide-react"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { PageHeader } from "@/components/page-header"
import { ACCESS_LOGS_TABLE_ID, AccessLogsTable } from "@/components/access-logs/access-logs-table"
import { AccessLogsFilterBar } from "@/components/access-logs/access-logs-filter-bar"
import { LiveTail } from "@/components/access-logs/live-tail"
import { CardChartsSwitch } from "@/components/dashboard/card-charts-switch"
import { useAccessLogsTabRequest } from "@/lib/live-tail-request"
import { NO_RECORD } from "@/lib/record-search"
import { RowFilterProvider } from "@/components/ip-actions/row-filter-provider"
import { AccessLogFiltersProvider } from "@/lib/access-log-filters-context"
import {
  ACCESS_LOGS_RESET_ON_CHANGE,
  accessLogsSearchSchema,
  decodeAccessLogsSearch,
  encodeAccessLogFilters,
  type AccessLogsSearch,
} from "@/lib/access-logs-search"
import { useUrlFilters } from "@/hooks/use-url-filters"
import { dropDefault } from "@/lib/url-filters"
import { useMutedPage } from "@/lib/use-muted-page"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { FilterBarToolsProvider } from "@/components/data/filter-bar-slot"
import type { AccessLogSortField, SortOrder } from "@/lib/api"

const DEFAULT_SORT: AccessLogSortField = "timestamp"
const DEFAULT_ORDER: SortOrder = "desc"

export const Route = createFileRoute("/access-logs")({
  validateSearch: (search: Record<string, unknown>): AccessLogsSearch =>
    accessLogsSearchSchema.parse(search),
  staticData: { docsUrl: ACCESS_LOGS_DOCS_URL, timeRange: true, chartBuckets: true },
  component: AccessLogsPage,
})

type Mode = "history" | "live"

const LIVE_TAIL_GUIDE = { label: "Live tail", url: LIVE_TAIL_DOCS_URL }

function AccessLogsPage() {
  const search = Route.useSearch({
    // The inspector and the record live in the URL too; leaving them out keeps
    // the page from re-rendering when either opens.
    select: ({ inspect: _inspect, record: _record, at: _at, ...routeSearch }) => routeSearch,
    structuralSharing: true,
  })
  const navigate = Route.useNavigate()
  const phone = usePhoneLayout()
  const [mode, setModeState] = useState<Mode>("history")
  // Live tail has no records, so switching to it closes the open one.
  const setMode = useCallback(
    (next: Mode) => {
      setModeState(next)
      if (next === "live")
        void navigate({
          to: ".",
          search: (prev: Record<string, unknown>) => ({ ...prev, ...NO_RECORD }),
          replace: true,
        })
    },
    [navigate],
  )
  useAccessLogsTabRequest(setMode)

  const { filters, setFilters, patchSearch } = useUrlFilters({
    search,
    navigate,
    decode: decodeAccessLogsSearch,
    encode: encodeAccessLogFilters,
    resetOnChange: ACCESS_LOGS_RESET_ON_CHANGE,
  })

  const { muted, toggleMuted } = useMutedPage(filters.ips.length > 0, patchSearch)

  const { density } = useTableView(ACCESS_LOGS_TABLE_ID)
  const defaultSize = defaultPageSize(density)
  const page = search.page ?? 1
  const pageSize = search.pageSize ?? defaultSize
  // A page number means other rows once the default size changes with density.
  const followedSize = useRef(defaultSize)
  useEffect(() => {
    if (followedSize.current === defaultSize) return
    followedSize.current = defaultSize
    if (search.pageSize === undefined && search.page !== undefined) patchSearch({ page: undefined })
  }, [defaultSize, search.pageSize, search.page, patchSearch])
  const sortField = search.sort ?? DEFAULT_SORT
  const sortOrder = search.order ?? DEFAULT_ORDER

  const onPageChange = useCallback(
    (next: number) => patchSearch({ page: dropDefault(next, 1) }),
    [patchSearch],
  )
  const onPageSizeChange = useCallback(
    // Kept in the URL even when it matches the default, which follows density.
    (next: number) => patchSearch({ pageSize: next, page: undefined }),
    [patchSearch],
  )
  const onSortChange = useCallback(
    (field: AccessLogSortField, order: SortOrder) =>
      patchSearch({
        sort: dropDefault(field, DEFAULT_SORT),
        order: dropDefault(order, DEFAULT_ORDER),
        page: undefined,
      }),
    [patchSearch],
  )

  // The tabs move between the filter bar and a row of their own, so a
  // keyboard switch has to put the focus back on the tab it landed on.
  const tabsRef = useRef<HTMLDivElement>(null)
  const refocusTab = useRef(false)
  useLayoutEffect(() => {
    if (!refocusTab.current) return
    refocusTab.current = false
    tabsRef.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')?.focus()
  }, [mode])
  // Back, Forward or the inspector's link back can land on a record from Live
  // tail. Focus left on the Live tail tab moves to History with it, or a later
  // focus return to that tab would switch back.
  const recordOpen = Route.useSearch({ select: (search) => search.record !== undefined })
  const modeRef = useRef(mode)
  useLayoutEffect(() => {
    modeRef.current = mode
  })
  useEffect(() => {
    if (!recordOpen || modeRef.current !== "live") return
    refocusTab.current = tabsRef.current?.contains(document.activeElement) ?? false
    setModeState("history")
  }, [recordOpen])
  const tabs = (
    <Tabs
      value={mode}
      onValueChange={(value) => {
        refocusTab.current = tabsRef.current?.contains(document.activeElement) ?? false
        setMode(value as Mode)
      }}
    >
      <TabsList ref={tabsRef}>
        <TabsTrigger value="history">
          <History className="h-4 w-4 max-[375px]:hidden" /> History
        </TabsTrigger>
        <TabsTrigger value="live">
          <Radio className="h-4 w-4 max-[375px]:hidden" /> Live tail
        </TabsTrigger>
      </TabsList>
    </Tabs>
  )
  const chips = (
    <LogWindowChip
      window={search.logWindow}
      clear={() => patchSearch({ logWindow: undefined, page: undefined })}
    />
  )
  const table = (
    <AccessLogsTable
      page={page}
      pageSize={pageSize}
      sortField={sortField}
      sortOrder={sortOrder}
      onPageChange={onPageChange}
      onPageSizeChange={onPageSizeChange}
      onSortChange={onSortChange}
    />
  )

  const content = (
    <AccessLogFiltersProvider
      filters={filters}
      setFilters={setFilters}
      muted={muted}
      toggleMuted={toggleMuted}
    >
      {phone || mode === "live" ? (
        <div className="p-4 space-y-4">
          <PageHeader
            tabGuide={mode === "live" ? LIVE_TAIL_GUIDE : undefined}
            subtitle="Explore request history or follow new traffic as it arrives."
          />
          <div className="space-y-4 phone:flex phone:flex-wrap phone:items-center phone:justify-between phone:gap-2 phone:space-y-0">
            {tabs}
            {mode === "history" && <AccessLogsFilterBar />}
          </div>
          {mode === "history" && chips}
          {mode === "history" ? table : <LiveTail enabled={mode === "live"} />}
        </div>
      ) : (
        <FilterBarToolsProvider>
          {/* Held to the window only while the rows fill it; narrow rows scroll the page. */}
          <div className="flex min-h-full flex-col gap-4 p-4 has-[[data-table-fill]]:h-full has-[[data-table-fill]]:min-h-[22rem]">
            <PageHeader subtitle="Explore request history or follow new traffic as it arrives." />
            <AccessLogsFilterBar
              leading={tabs}
              trailing={<CardChartsSwitch page="access-logs" label="Timeline" />}
            />
            {chips}
            {table}
          </div>
        </FilterBarToolsProvider>
      )}
    </AccessLogFiltersProvider>
  )
  return (
    <RowFilterProvider filters={filters} view={mode}>
      {content}
    </RowFilterProvider>
  )
}
