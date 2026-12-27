/**
 * Error Logs links keep the tab, filters and docked record.
 * A linked interval overrides the global range on both tabs.
 */
import { ERROR_LOGS_DOCS_URL } from "@/lib/docs-links"
import { LogWindowChip } from "@/components/log-window-chip"
import { useCallback, useLayoutEffect, useRef } from "react"
import { createFileRoute } from "@tanstack/react-router"
import { Layers, List } from "lucide-react"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { PageHeader } from "@/components/page-header"
import { CardChartsSwitch } from "@/components/dashboard/card-charts-switch"
import { FilterBarToolsProvider } from "@/components/data/filter-bar-slot"
import { ErrorLogsFilterBar } from "@/components/error-logs/error-logs-filter-bar"
import type { LinesFilter } from "@/components/error-logs/problem-dock"
import { LinesTable } from "@/components/error-logs/lines-table"
import { ProblemsTable } from "@/components/error-logs/problems-table"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { useUrlFilters } from "@/hooks/use-url-filters"
import { RowFilterProvider } from "@/components/ip-actions/row-filter-provider"
import { ErrorLogFiltersProvider } from "@/lib/error-log-filters-context"
import {
  decodeErrorLogsSearch,
  encodeErrorLogFilters,
  ERROR_LOGS_RESET_ON_CHANGE,
  errorLogsSearchSchema,
  stripLinesFilterOverlap,
  switchTab,
  tabParams,
  type ErrorLogsSearch,
  type ErrorLogsTab,
  type LineSort,
  type ProblemSort,
} from "@/lib/error-logs-search"
import type { SortOrder } from "@/lib/api"
import { dropDefault } from "@/lib/url-filters"
import { useMutedPage } from "@/lib/use-muted-page"

const DEFAULT_PROBLEM_SORT: ProblemSort = "lastSeen"
const DEFAULT_LINE_SORT: LineSort = "timestamp"
const DEFAULT_LINE_ORDER: SortOrder = "desc"
const DEFAULT_PAGE_SIZE = 50
const SUBTITLE = "Review proxy errors grouped into problems, and the lines behind them."

export const Route = createFileRoute("/error-logs")({
  validateSearch: (search: Record<string, unknown>): ErrorLogsSearch =>
    errorLogsSearchSchema.parse(search),
  staticData: { docsUrl: ERROR_LOGS_DOCS_URL, timeRange: true, chartBuckets: true },
  component: ErrorLogsPage,
})

function ErrorLogsPage() {
  const search = Route.useSearch({
    // The inspector and the record live in the URL too; leaving them out keeps
    // the page from re-rendering when either opens.
    select: ({ inspect: _inspect, record: _record, at: _at, ...routeSearch }) => routeSearch,
    structuralSharing: true,
  })
  const navigate = Route.useNavigate()
  const phone = usePhoneLayout()
  const tab: ErrorLogsTab = search.tab ?? "problems"

  const { filters, setFilters, patchSearch } = useUrlFilters({
    search,
    navigate,
    decode: decodeErrorLogsSearch,
    encode: encodeErrorLogFilters,
    resetOnChange: ERROR_LOGS_RESET_ON_CHANGE,
  })
  const { muted, toggleMuted } = useMutedPage(filters.ips.length > 0, patchSearch)

  const params = tabParams(search)
  const page = search.page ?? 1
  const problemSort = (params.sort as ProblemSort | undefined) ?? DEFAULT_PROBLEM_SORT
  const pageSize = params.pageSize ?? DEFAULT_PAGE_SIZE
  const lineSort = (params.sort as LineSort | undefined) ?? DEFAULT_LINE_SORT
  const lineOrder = params.order ?? DEFAULT_LINE_ORDER

  const onPageChange = useCallback(
    (next: number) => patchSearch({ page: dropDefault(next, 1) }),
    [patchSearch],
  )
  const onPageSizeChange = useCallback(
    (next: number) =>
      patchSearch({ pageSize: dropDefault(next, DEFAULT_PAGE_SIZE), page: undefined }),
    [patchSearch],
  )
  const onProblemSortChange = useCallback(
    (next: ProblemSort) =>
      patchSearch({ sort: dropDefault(next, DEFAULT_PROBLEM_SORT), page: undefined }),
    [patchSearch],
  )
  const onLineSortChange = useCallback(
    (next: LineSort, order: SortOrder) =>
      patchSearch({
        sort: dropDefault(next, DEFAULT_LINE_SORT),
        order: dropDefault(order, DEFAULT_LINE_ORDER),
        page: undefined,
      }),
    [patchSearch],
  )

  // The tabs move between the filter bar and a row of their own, so a
  // keyboard switch has to put the focus back on the tab it landed on.
  const tabsRef = useRef<HTMLDivElement>(null)
  const refocusTab = useRef(false)
  // The dock's button or menu item that asked for the lines unmounts with the Problems tab.
  // It pushes, like onOpenProblem, so Back returns to the docked problem.
  const onShowLines = useCallback(
    (filter: LinesFilter) => {
      refocusTab.current = true
      void navigate({
        search: (prev) => ({
          ...prev,
          ...switchTab("lines"),
          ...filter,
          ...stripLinesFilterOverlap(prev, filter),
        }),
      })
    },
    [navigate],
  )
  // The line dock's problem link unmounts with the Lines tab. It pushes with no overlay state, as
  // openOnRoute does: Back returns to the line, and closing the problem only drops the record.
  const onOpenProblem = useCallback(
    (key: string) => {
      refocusTab.current = true
      void navigate({ search: (prev) => ({ ...prev, ...switchTab("problems"), record: key }) })
    },
    [navigate],
  )
  useLayoutEffect(() => {
    const focusActiveTab = () =>
      tabsRef.current?.querySelector<HTMLElement>('[role="tab"][data-state="active"]')?.focus()
    if (!refocusTab.current) {
      // Back and Forward change the tab without a click, and would leave the focus on the old one.
      if (tabsRef.current?.contains(document.activeElement)) focusActiveTab()
      return
    }
    refocusTab.current = false
    focusActiveTab()
    // The record's overlay sheet unmounts in the same commit, and its focus trap pulls that focus
    // back into the leaving sheet, which drops it on the body.
    const retry = setTimeout(() => {
      if (document.activeElement === document.body) focusActiveTab()
    })
    return () => clearTimeout(retry)
  }, [tab])
  const tabs = (
    <TabsList ref={tabsRef} aria-label="Error Logs views">
      <TabsTrigger value="problems">
        <Layers className="h-4 w-4 max-[375px]:hidden" /> Problems
      </TabsTrigger>
      <TabsTrigger value="lines">
        <List className="h-4 w-4 max-[375px]:hidden" /> Lines
      </TabsTrigger>
    </TabsList>
  )
  const body = (
    <>
      <p className="shrink-0 text-sm text-muted-foreground">
        The Problems tab groups repeated proxy errors. The Lines tab shows each entry on its own.
      </p>
      <LogWindowChip
        window={search.logWindow}
        clear={() => patchSearch({ logWindow: undefined, page: undefined })}
      />
      <TabsContent value="problems" tabIndex={-1} className="flex min-h-0 flex-col text-base">
        <ProblemsTable
          page={page}
          pageSize={pageSize}
          sort={problemSort}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
          onSortChange={onProblemSortChange}
          onShowLines={onShowLines}
        />
      </TabsContent>
      <TabsContent value="lines" tabIndex={-1} className="flex min-h-0 flex-col text-base">
        <LinesTable
          page={page}
          pageSize={pageSize}
          sort={lineSort}
          order={lineOrder}
          onPageChange={onPageChange}
          onPageSizeChange={onPageSizeChange}
          onSortChange={onLineSortChange}
          onOpenProblem={onOpenProblem}
        />
      </TabsContent>
    </>
  )
  // The panels sit below the filter bar that holds the triggers, so one Tabs root spans both.
  const onTabChange = (value: string) => {
    refocusTab.current = tabsRef.current?.contains(document.activeElement) ?? false
    patchSearch(switchTab(value as ErrorLogsTab))
  }

  const content = (
    <ErrorLogFiltersProvider
      filters={filters}
      setFilters={setFilters}
      muted={muted}
      toggleMuted={toggleMuted}
    >
      {phone ? (
        <Tabs value={tab} onValueChange={onTabChange} className="block space-y-4 p-4">
          <PageHeader subtitle={SUBTITLE} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            {tabs}
            <ErrorLogsFilterBar />
          </div>
          {body}
        </Tabs>
      ) : (
        <FilterBarToolsProvider>
          {/* Held to the window only while the rows fill it; narrow rows scroll the page. */}
          <Tabs
            value={tab}
            onValueChange={onTabChange}
            className="flex min-h-full flex-col gap-4 p-4 has-[[data-table-fill]]:h-full has-[[data-table-fill]]:min-h-[22rem]"
          >
            <PageHeader subtitle={SUBTITLE} />
            <ErrorLogsFilterBar
              leading={tabs}
              trailing={<CardChartsSwitch page="error-logs" label="Timeline" />}
            />
            {body}
          </Tabs>
        </FilterBarToolsProvider>
      )}
    </ErrorLogFiltersProvider>
  )
  return (
    <RowFilterProvider filters={filters} view={tab}>
      {content}
    </RowFilterProvider>
  )
}
