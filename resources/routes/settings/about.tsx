import { createFileRoute } from "@tanstack/react-router"
import { AboutPage } from "@/components/settings/about-page"
import { SettingsPage } from "@/components/settings/settings-page"
import { ABOUT_DOCS_URL } from "@/lib/docs-links"

export const Route = createFileRoute("/settings/about")({
  staticData: { docsUrl: ABOUT_DOCS_URL },
  component: () => (
    <SettingsPage subtitle="Review this installation, runtime, and data services.">
      <AboutPage />
    </SettingsPage>
  ),
})
