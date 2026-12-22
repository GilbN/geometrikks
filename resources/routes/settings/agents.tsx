import { createFileRoute } from "@tanstack/react-router"
import { AgentsOverview } from "@/components/settings/agents-overview"
import { instanceSearchValue } from "@/components/settings/agents-logic"
import { SettingsPage } from "@/components/settings/settings-page"
import { AGENTS_STATUS_DOCS_URL } from "@/lib/docs-links"

type AgentsSearch = { instance?: string }

export const Route = createFileRoute("/settings/agents")({
  staticData: { docsUrl: AGENTS_STATUS_DOCS_URL },
  validateSearch: (search: Record<string, unknown>): AgentsSearch => {
    const instance = instanceSearchValue(search.instance)
    return instance === undefined ? {} : { instance }
  },
  component: AgentsRoute,
})

function AgentsRoute() {
  const { instance } = Route.useSearch()
  return (
    <SettingsPage subtitle="Check which instances write to this database and what each one reports.">
      <AgentsOverview focusInstance={instance} />
    </SettingsPage>
  )
}
