import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import { Summary } from "@/components/dashboard/summary"

export const Route = createFileRoute("/")({
  staticData: { timeRange: true, chartBuckets: true, cardCharts: "overview" },
  validateSearch: z.object({ view: z.literal("metrics").optional().catch(undefined) }),
  component: SummaryPage,
})

function SummaryPage() {
  const metrics = Route.useSearch({ select: (search) => search.view === "metrics" })
  const navigate = Route.useNavigate()
  return (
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
  )
}
