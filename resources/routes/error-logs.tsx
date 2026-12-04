/**
 * Error Logs route: proxy error log lines grouped into problems, with a
 * Problems tab and a Lines tab. The tab, the filters and the docked record
 * live in the URL; the time range stays global, as on Access Logs.
 */
import { createFileRoute } from "@tanstack/react-router"
import { PageHeader } from "@/components/page-header"
import { errorLogsSearchSchema, type ErrorLogsSearch } from "@/lib/error-logs-search"

export const Route = createFileRoute("/error-logs")({
  validateSearch: (search: Record<string, unknown>): ErrorLogsSearch =>
    errorLogsSearchSchema.parse(search),
  staticData: { timeRange: true },
  component: ErrorLogsPage,
})

function ErrorLogsPage() {
  return (
    <div className="flex min-h-full flex-col gap-4 p-4">
      <PageHeader subtitle="Review proxy errors grouped into problems, and the lines behind them." />
    </div>
  )
}
