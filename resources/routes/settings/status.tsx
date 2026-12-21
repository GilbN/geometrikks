import { createFileRoute } from "@tanstack/react-router"
import { StatusOverview } from "@/components/settings/status-overview"
import { SettingsPage } from "@/components/settings/settings-page"
import { STATUS_DOCS_URL } from "@/lib/docs-links"

export const Route = createFileRoute("/settings/status")({
  staticData: { docsUrl: STATUS_DOCS_URL },
  component: () => (
    <SettingsPage subtitle="Check ingestion, storage, enrichment, integrations, and live services.">
      <StatusOverview />
    </SettingsPage>
  ),
})
