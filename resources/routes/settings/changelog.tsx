import { createFileRoute } from "@tanstack/react-router"
import { ChangelogPage } from "@/components/settings/changelog-page"
import { SettingsPage } from "@/components/settings/settings-page"
import { CHANGELOG_DOCS_URL } from "@/lib/docs-links"

export const Route = createFileRoute("/settings/changelog")({
  staticData: { docsUrl: CHANGELOG_DOCS_URL },
  component: () => (
    <SettingsPage subtitle="What changed in each release, and which one this install is running.">
      <ChangelogPage />
    </SettingsPage>
  ),
})
