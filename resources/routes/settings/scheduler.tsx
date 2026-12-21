import { createFileRoute } from "@tanstack/react-router"
import { SchedulerOverview } from "@/components/settings/scheduler-overview"
import { SettingsPage } from "@/components/settings/settings-page"
import { SCHEDULER_DOCS_URL } from "@/lib/docs-links"

export const Route = createFileRoute("/settings/scheduler")({
  staticData: { docsUrl: SCHEDULER_DOCS_URL },
  component: () => (
    <SettingsPage subtitle="Inspect background tasks, recent runs, and the next scheduled execution.">
      <SchedulerOverview />
    </SettingsPage>
  ),
})
