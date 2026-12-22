import { createFileRoute } from "@tanstack/react-router"
import { useNarrowLayout } from "@/components/data/narrow-layout"
import { MutedIpsOverview } from "@/components/settings/muted-ips-overview"
import { SettingsPage } from "@/components/settings/settings-page"
import { MUTED_IPS_DOCS_URL } from "@/lib/docs-links"

export const Route = createFileRoute("/settings/muted-ips")({
  staticData: { docsUrl: MUTED_IPS_DOCS_URL },
  component: MutedIpsRoute,
})

function MutedIpsRoute() {
  const [layoutRef, narrow] = useNarrowLayout<HTMLDivElement>()
  return (
    <SettingsPage subtitle="Filter traffic in Overview, Analytics, Access Logs History, Error Logs and Geo Logs.">
      <div ref={layoutRef}>
        <MutedIpsOverview narrow={narrow} />
      </div>
    </SettingsPage>
  )
}
