/**
 * Analytics route: charts and top-lists over the access-log data, all
 * reshaped by one shared filter set.
 *
 * The filter state lives in the URL search params so filtered views are
 * shareable links; this route validates the params (zod, with .catch()
 * fallbacks so mangled URLs degrade to defaults instead of erroring) and
 * feeds them to AnalyticsFiltersContext. The date range stays global via
 * TimeRangeProvider and is deliberately not in the URL, as on geo-logs.
 */
import { ANALYTICS_DOCS_URL, TRAFFIC_FLOW_DOCS_URL } from "@/lib/docs-links"
import { useRef } from "react"
import { TrafficFlow } from "@/components/analytics/flow/traffic-flow"
import { initialFlow } from "@/components/analytics/flow/model"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { ChartNoAxesCombined, Waypoints } from "lucide-react"
import { RequestPreview } from "@/components/dashboard/request-preview"
import { createFileRoute } from "@tanstack/react-router"
import { PageHeader } from "@/components/page-header"
import { SectionHeader } from "@/components/section-header"
import { JumpBar, JumpTarget, type JumpSection } from "@/components/jump-bar"
import { TopUrlsTable } from "@/components/analytics/top-urls-table"
import { TopUserAgentsTable } from "@/components/analytics/top-user-agents-table"
import { TopAsnsTable } from "@/components/analytics/top-asns-table"
import { TrafficOriginCard } from "@/components/analytics/traffic-origin-card"
import { TopIpsTable } from "@/components/analytics/top-ips-table"
import { TopCountriesCities } from "@/components/analytics/top-countries-cities"
import { AnalyticsMutedNote } from "@/components/analytics/analytics-muted-note"
import { AnalyticsFilterBar } from "@/components/analytics/analytics-filter-bar"
import { TrafficSection } from "@/components/analytics/traffic-section"
import { RowFilterProvider } from "@/components/ip-actions/row-filter-provider"
import { AnalyticsFiltersProvider } from "@/lib/analytics-filters-context"
import {
  analyticsSearchSchema,
  decodeAnalyticsSearch,
  encodeAnalyticsFilters,
  type AnalyticsSearch,
} from "@/lib/analytics-search"
import { useUrlFilters } from "@/hooks/use-url-filters"
import { useMutedPage } from "@/lib/use-muted-page"

export const Route = createFileRoute("/analytics")({
  validateSearch: (search: Record<string, unknown>): AnalyticsSearch =>
    analyticsSearchSchema.parse(search),
  staticData: { docsUrl: ANALYTICS_DOCS_URL, timeRange: true, chartBuckets: true },
  component: AnalyticsPage,
})

const SECTIONS: readonly JumpSection[] = [
  { id: "requests", label: "Requests" },
  { id: "bandwidth", label: "Bandwidth" },
  { id: "latency", label: "Latency" },
  { id: "top-ips", label: "Top IPs" },
  { id: "locations", label: "Locations" },
  { id: "urls", label: "URLs" },
  { id: "user-agents", label: "User agents" },
  { id: "origin", label: "Origin" },
  { id: "asns", label: "ASNs" },
]

const TRAFFIC_FLOW_GUIDE = { label: "Traffic flow", url: TRAFFIC_FLOW_DOCS_URL }

function AnalyticsPage() {
  const search = Route.useSearch()
  const lastFlow = useRef(initialFlow)
  const navigate = Route.useNavigate()
  // No pagination on this page, so nothing to reset on a filter change.
  const { filters, setFilters } = useUrlFilters({
    search,
    navigate,
    decode: decodeAnalyticsSearch,
    encode: encodeAnalyticsFilters,
  })

  const { muted, toggleMuted } = useMutedPage(filters.ips.length > 0)

  const content = (
    <AnalyticsFiltersProvider
      filters={filters}
      setFilters={setFilters}
      muted={muted}
      toggleMuted={toggleMuted}
    >
      <Tabs
        className="block space-y-4 p-4"
        value={search.flow ? "flow" : "charts"}
        onValueChange={(value) => {
          if (search.flow) lastFlow.current = search.flow
          const flow = value === "flow" ? lastFlow.current : undefined
          void navigate({
            search: (prev) => ({
              ...prev,
              point: undefined,
              preview: undefined,
              flow,
            }),
            replace: true,
          })
        }}
      >
        <PageHeader
          tabGuide={search.flow ? TRAFFIC_FLOW_GUIDE : undefined}
          subtitle="Inspect request volume, delivery health, and the clients driving traffic."
        />
        {!search.flow && <JumpBar sections={SECTIONS} />}
        <div className="flex flex-wrap items-center justify-between gap-2 sm:gap-3">
          <TabsList aria-label="Analytics views">
            <TabsTrigger value="charts">
              <ChartNoAxesCombined className="size-4 max-[375px]:hidden" /> Charts
            </TabsTrigger>
            <TabsTrigger value="flow">
              <Waypoints className="size-4 max-[375px]:hidden" /> Traffic flow
            </TabsTrigger>
          </TabsList>
          <div className="min-w-0 flex-1 phone:flex-none">
            <AnalyticsFilterBar />
          </div>
        </div>
        <TabsContent value="flow">
          {search.flow && (
            <TrafficFlow
              state={search.flow}
              change={(flow) =>
                void navigate({
                  search: (prev) => ({ ...prev, flow }),
                  replace: true,
                  resetScroll: false,
                })
              }
            />
          )}
        </TabsContent>
        <TabsContent value="charts" className="space-y-4 text-base">
          <AnalyticsMutedNote scope={muted} />
          <TrafficSection />
          <RequestPreview />
          <SectionHeader>Top Lists</SectionHeader>
          <div className="grid gap-4 lg:grid-cols-2">
            <JumpTarget id="top-ips">
              <TopIpsTable />
            </JumpTarget>
            <JumpTarget id="locations">
              <TopCountriesCities />
            </JumpTarget>
          </div>
          <div className="grid gap-4 lg:grid-cols-2">
            <JumpTarget id="urls">
              <TopUrlsTable />
            </JumpTarget>
            <JumpTarget id="user-agents">
              <TopUserAgentsTable />
            </JumpTarget>
          </div>
          <SectionHeader>Traffic Origin</SectionHeader>
          {/* A grid gap, because space-y margins don't apply to JumpTarget's
            display: contents wrapper. */}
          <div className="grid gap-4">
            <JumpTarget id="origin">
              <TrafficOriginCard />
            </JumpTarget>
            <JumpTarget id="asns">
              <TopAsnsTable />
            </JumpTarget>
          </div>
        </TabsContent>
      </Tabs>
    </AnalyticsFiltersProvider>
  )
  return (
    <RowFilterProvider filters={filters} view={Boolean(search.flow)}>
      {content}
    </RowFilterProvider>
  )
}
