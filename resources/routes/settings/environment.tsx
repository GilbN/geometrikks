import { createFileRoute } from "@tanstack/react-router"
import { EnvironmentOverview } from "@/components/settings/environment-overview"
import { SettingsPage } from "@/components/settings/settings-page"
import { ENVIRONMENT_DOCS_URL } from "@/lib/docs-links"

export const Route = createFileRoute("/settings/environment")({
  staticData: { docsUrl: ENVIRONMENT_DOCS_URL },
  component: () => (
    <SettingsPage subtitle="Inspect resolved runtime settings and their environment overrides. Secret values remain hidden.">
      <p className="text-sm leading-normal text-muted-foreground">
        These settings are read-only. To change them, update your environment variables and redeploy
        GeoMetrikks.
      </p>
      <EnvironmentOverview />
    </SettingsPage>
  ),
})
