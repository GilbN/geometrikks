import { createFileRoute } from "@tanstack/react-router"
import { SettingsPage } from "@/components/settings/settings-page"
import { HostIconsPage } from "@/components/settings/host-icons-page"
import { HOST_ICONS_DOCS_URL } from "@/lib/docs-links"

export const Route = createFileRoute("/settings/appearance_/host-icons")({
  staticData: { docsUrl: HOST_ICONS_DOCS_URL },
  component: () => (
    <SettingsPage subtitle="Choose icons for Access Logs, Analytics and Host filters.">
      <p className="text-sm leading-normal text-muted-foreground">
        Choosing an icon saves it immediately for everyone. Uploaded images and filenames are also
        shared.
      </p>
      <HostIconsPage />
    </SettingsPage>
  ),
})
