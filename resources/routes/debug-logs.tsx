/**
 * Debug Logs route: raw/malformed log lines captured by the parser, with
 * stat cards and a filterable, paginated table. Rows open a detail dialog
 * showing the full raw line and any linked access-log context.
 */
import { DEBUG_LOGS_DOCS_URL } from "@/lib/docs-links"
import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import { DebugLogsStats } from "@/components/debug-logs/debug-logs-stats"
import { DebugLogsTable } from "@/components/debug-logs/debug-logs-table"
import { PageHeader } from "@/components/page-header"
import { recordSearchShape } from "@/lib/record-search"

/** Deep-link filters: the IP inspector's "Debug logs" link seeds both. */
const debugLogsSearchSchema = z.object({
  ip: z.string().optional().catch(undefined),
  malformed: z.enum(["all", "malformed", "wellformed"]).optional().catch(undefined),
  ...recordSearchShape,
})

export const Route = createFileRoute("/debug-logs")({
  validateSearch: (search) => debugLogsSearchSchema.parse(search),
  staticData: { docsUrl: DEBUG_LOGS_DOCS_URL, timeRange: true },
  component: DebugLogsPage,
})

function DebugLogsPage() {
  return (
    // Held to the window while the table fills it, so the pager stays on screen.
    <div className="flex min-h-full flex-col gap-4 p-4 has-[[data-table-fill]]:h-full has-[[data-table-fill]]:min-h-[30rem]">
      <PageHeader subtitle="Inspect captured source lines, parse failures, and their linked request context." />
      <p className="shrink-0 text-sm text-muted-foreground">
        By default, Debug Logs stores only parse failures and malformed lines. Set{" "}
        <code className="text-xs wrap-anywhere">LOGPARSER_STORE_DEBUG_LINES=true</code> to store
        every raw line.
      </p>
      <DebugLogsStats />
      <DebugLogsTable />
    </div>
  )
}
