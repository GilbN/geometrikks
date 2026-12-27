/**
 * Geo Logs route: geo events grouped by (location, IP) with an embedded map,
 * stat cards, time-series chart, top-10 lists and a paginated table, all
 * honoring one shared filter set.
 *
 * The filter/pagination state lives in the URL search params so filtered
 * views are shareable links; the search schema and the codec that maps it to
 * GeoLogFiltersContext live in lib/geo-logs-search.ts. The date range stays
 * global via TimeRangeProvider and is deliberately not in the URL.
 */
import { GEO_LOGS_DOCS_URL } from "@/lib/docs-links"
import { lazy, Suspense, useCallback } from "react"
import { createFileRoute } from "@tanstack/react-router"
import { PageHeader } from "@/components/page-header"
import { ChartBucketsMenu } from "@/components/chart-buckets-menu"
import { CardChartsSwitch } from "@/components/dashboard/card-charts-switch"
import { JumpBar, JumpTarget, type JumpSection } from "@/components/jump-bar"
import { SignalPanel } from "@/components/data/signal-panel"
import { GeoLogsMutedNote } from "@/components/geo-logs/geo-logs-muted-note"
import { GeoLogsFilterBar } from "@/components/geo-logs/geo-logs-filter-bar"
import { GeoLogsStats } from "@/components/geo-logs/geo-logs-stats"
import { GeoLogsChart } from "@/components/geo-logs/geo-logs-chart"
import { GeoTopIpsTable } from "@/components/geo-logs/geo-top-ips-table"
import { GeoTopCountriesCities } from "@/components/geo-logs/geo-top-countries-cities"
import { GeoLogsTable } from "@/components/geo-logs/geo-logs-table"
import { RowFilterProvider } from "@/components/ip-actions/row-filter-provider"
import { GeoLogFiltersProvider } from "@/lib/geo-log-filters-context"
import { useUrlFilters } from "@/hooks/use-url-filters"
import { dropDefault } from "@/lib/url-filters"
import { useMutedPage } from "@/lib/use-muted-page"
import {
  decodeGeoLogsSearch,
  encodeGeoLogFilters,
  GEO_LOGS_RESET_ON_CHANGE,
  geoLogsSearchSchema,
  type GeoLogsSearch,
} from "@/lib/geo-logs-search"
import { useCrowdsecLiveUpdates } from "@/lib/queries"
import type { GeoLogSortField, GeoLogSortOrder } from "@/lib/api"

const GeoLogsMap = lazy(() => import("@/components/geo-logs/geo-logs-map"))

export const Route = createFileRoute("/geo-logs")({
  validateSearch: (search: Record<string, unknown>): GeoLogsSearch =>
    geoLogsSearchSchema.parse(search),
  staticData: {
    docsUrl: GEO_LOGS_DOCS_URL,
    timeRange: true,
    chartBuckets: true,
    cardCharts: "geo-logs",
  },
  component: GeoLogsPage,
})

const SECTIONS: readonly JumpSection[] = [
  { id: "map", label: "Map" },
  { id: "over-time", label: "Over time" },
  { id: "top-ips", label: "Top IPs" },
  { id: "locations", label: "Locations" },
  { id: "events", label: "Events" },
]

function GeoLogsPage() {
  const search = Route.useSearch({
    // The inspector and the record live in the URL too; leaving them out keeps
    // the page from re-rendering when either opens.
    select: ({ inspect: _inspect, record: _record, at: _at, ...routeSearch }) => routeSearch,
    structuralSharing: true,
  })
  const navigate = Route.useNavigate()
  // Keep banned badges (Top IPs card + geo-logs table) in sync with external
  // cscli/console decisions; one subscription for the whole page.
  useCrowdsecLiveUpdates()

  const { filters, setFilters, patchSearch } = useUrlFilters({
    search,
    navigate,
    decode: decodeGeoLogsSearch,
    encode: encodeGeoLogFilters,
    resetOnChange: GEO_LOGS_RESET_ON_CHANGE,
  })

  const { muted, toggleMuted } = useMutedPage(filters.ips.length > 0, patchSearch)
  const onPageChange = useCallback(
    (next: number) => patchSearch({ page: dropDefault(next, 1) }),
    [patchSearch],
  )

  const page = search.page ?? 1
  const pageSize = search.pageSize ?? 50
  const sortBy: GeoLogSortField = search.sortBy ?? "eventCount"
  const sort: GeoLogSortOrder = search.sort ?? "desc"

  const content = (
    <GeoLogFiltersProvider
      filters={filters}
      setFilters={setFilters}
      muted={muted}
      toggleMuted={toggleMuted}
    >
      <div className="p-4 space-y-4">
        <PageHeader subtitle="Trace where traffic originates, how locations change over time, and which clients recur." />
        <JumpBar sections={SECTIONS} />
        {/* Phones set buckets and card charts in the range drawer; wide screens put both in the bar. */}
        <GeoLogsFilterBar
          trailing={
            <>
              <ChartBucketsMenu />
              <CardChartsSwitch page="geo-logs" />
            </>
          }
        />
        <p className="text-sm text-muted-foreground">
          Geo Logs includes only requests GeoLite2 could locate. Totals can differ from Access Logs.
        </p>
        <GeoLogsMutedNote scope={muted} />
        <GeoLogsStats />
        <div className="grid gap-4 lg:grid-cols-2">
          <JumpTarget id="map">
            <Suspense
              fallback={
                <SignalPanel
                  title="Spatial preview"
                  description="Request locations in the selected range."
                  state="loading"
                  bodyClassName="min-h-[320px]"
                />
              }
            >
              <GeoLogsMap />
            </Suspense>
          </JumpTarget>
          <JumpTarget id="over-time">
            <GeoLogsChart />
          </JumpTarget>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <JumpTarget id="top-ips">
            <GeoTopIpsTable />
          </JumpTarget>
          <JumpTarget id="locations">
            <GeoTopCountriesCities />
          </JumpTarget>
        </div>
        <JumpTarget id="events">
          <GeoLogsTable
            page={page}
            pageSize={pageSize}
            sortField={sortBy}
            sortOrder={sort}
            onPageChange={onPageChange}
            onPageSizeChange={(next) =>
              patchSearch({ pageSize: dropDefault(next, 50), page: undefined })
            }
            onSortChange={(nextField, nextOrder) =>
              patchSearch({
                sortBy: dropDefault(nextField, "eventCount"),
                sort: dropDefault(nextOrder, "desc"),
                page: undefined,
              })
            }
          />
        </JumpTarget>
      </div>
    </GeoLogFiltersProvider>
  )
  return <RowFilterProvider filters={filters}>{content}</RowFilterProvider>
}
