import { createFileRoute } from "@tanstack/react-router"
import { SettingsPage } from "@/components/settings/settings-page"
import { HostIconsPage } from "@/components/settings/host-icons-page"

export const Route = createFileRoute("/settings/appearance_/host-icons")({
  component: () => (
    <SettingsPage subtitle="Choose the icons this browser shows in Access Logs.">
      <HostIconsPage />
    </SettingsPage>
  ),
})
