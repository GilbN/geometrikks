import { createFileRoute } from "@tanstack/react-router"
import { HostIconEntry } from "@/components/settings/host-icon-entry"
import { AppearancePage } from "@/components/settings/appearance-page"
import { SettingsPage } from "@/components/settings/settings-page"
import { APPEARANCE_DOCS_URL } from "@/lib/docs-links"

export const Route = createFileRoute("/settings/appearance")({
  staticData: { docsUrl: APPEARANCE_DOCS_URL },
  component: () => (
    <SettingsPage subtitle="Choose the color scheme and theme used in this browser.">
      <div className="space-y-8">
        <AppearancePage />
        <HostIconEntry />
      </div>
    </SettingsPage>
  ),
})
