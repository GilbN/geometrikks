import { createFileRoute } from "@tanstack/react-router"
import { LogsOverview } from "@/components/settings/logs-overview"
import { SettingsPage } from "@/components/settings/settings-page"
import { LOGS_DOCS_URL } from "@/lib/docs-links"

export const Route = createFileRoute("/settings/logs")({
  staticData: { docsUrl: LOGS_DOCS_URL },
  component: () => (
    <SettingsPage subtitle="Tail application and login events, inspect full records, and download raw log files.">
      <LogsOverview />
    </SettingsPage>
  ),
})
