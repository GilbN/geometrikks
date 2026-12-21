import { OVERVIEW_DOCS_URL } from "@/lib/docs-links"
import { overviewTrafficSearch } from "@/lib/request-investigation"
import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import { AnalyticsFiltersProvider, EMPTY_FILTERS } from "@/lib/analytics-filters-context"
import { useMutedPage } from "@/lib/use-muted-page"
import { Summary } from "@/components/dashboard/summary"

export const Route = createFileRoute("/")({
  staticData: {
    docsUrl: OVERVIEW_DOCS_URL,
    timeRange: true,
    chartBuckets: true,
    cardCharts: "overview",
  },
  validateSearch: z.object({
    ...overviewTrafficSearch,
    view: z.literal("metrics").optional().catch(undefined),
  }),
  component: SummaryPage,
})

function SummaryPage() {
  const metrics = Route.useSearch({ select: (search) => search.view === "metrics" })
  const navigate = Route.useNavigate()
  const muted = useMutedPage(false)
  return (
    <AnalyticsFiltersProvider filters={EMPTY_FILTERS} setFilters={() => {}} {...muted}>
      <Summary
        metrics={metrics}
        changeView={(show) =>
          void navigate({
            search: (prev) => ({ ...prev, view: show ? "metrics" : undefined }),
            replace: true,
            resetScroll: false,
          })
        }
      />
    </AnalyticsFiltersProvider>
  )
}
