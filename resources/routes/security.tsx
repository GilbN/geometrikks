import { useState } from "react"
import { createFileRoute, useLocation, useNavigate } from "@tanstack/react-router"
import { ShieldBan } from "lucide-react"
import { z } from "zod"
import { Card, CardContent } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { AbuseIpdbReportsTable } from "@/components/security/abuseipdb-reports-table"
import { AlertHistoryUnavailable, AlertsTable } from "@/components/security/alerts-table"
import { CrowdsecUnreachableBanner } from "@/components/security/crowdsec-unreachable-banner"
import { DecisionsTable } from "@/components/security/decisions-table"
import { DropNetworksCard } from "@/components/security/drop-networks-card"
import { LapiPill, SecuritySummary } from "@/components/security/security-summary"
import { ErrorBanner } from "@/components/error-banner"
import { PageHeader } from "@/components/page-header"
import { NO_RECORD, recordSearchShape, type RecordSearch } from "@/lib/record-search"
import {
  SECURITY_DOCS_URL,
  CROWDSEC_DOCS_URL,
  DECISIONS_DOCS_URL,
  ALERTS_DOCS_URL,
  DROP_DOCS_URL,
  REPORTS_DOCS_URL,
} from "@/lib/docs-links"
import { dropNetworksLoaded } from "@/lib/drop-lists"
import {
  useAbout,
  useAbuseIpdbStatus,
  useCrowdsecLiveUpdates,
  useCrowdsecStatus,
} from "@/lib/queries"
import {
  activeSecurityTab,
  availableSecurityTabs,
  DROP_NETWORKS_CARD_ID,
  type SecurityTab,
} from "@/lib/security-tabs"

interface SecuritySearch extends RecordSearch {
  tab?: string
  /** A day of alert history as YYYY-MM-DD; the alerts table checks it. */
  day?: string
}

const securityRecordSchema = z.object({
  record: recordSearchShape.record,
  decision: recordSearchShape.decision,
  decisionIp: recordSearchShape.decisionIp,
})

export const Route = createFileRoute("/security")({
  validateSearch: (search: Record<string, unknown>): SecuritySearch => ({
    ...(typeof search.tab === "string" ? { tab: search.tab } : {}),
    ...(typeof search.day === "string" ? { day: search.day } : {}),
    ...securityRecordSchema.parse(search),
  }),
  staticData: { docsUrl: SECURITY_DOCS_URL },
  component: SecurityPage,
})

const TAB_GUIDES = {
  decisions: { label: "Decisions", url: DECISIONS_DOCS_URL },
  alerts: { label: "Alerts", url: ALERTS_DOCS_URL },
  drop: { label: "DROP", url: DROP_DOCS_URL },
  reports: { label: "Reports", url: REPORTS_DOCS_URL },
} satisfies Record<SecurityTab, { label: string; url: string }>

function SecurityPage() {
  const { data: status, isLoading, isError } = useCrowdsecStatus()
  const { data: abuseIpdbStatus, isLoading: abuseIpdbLoading } = useAbuseIpdbStatus()
  const { data: about, isLoading: aboutLoading } = useAbout()
  // Only the tab: opening an alert puts it in the URL too, and the page needs
  // no re-render for that.
  const requestedTab = Route.useSearch({ select: (search) => search.tab })
  const hash = useLocation({ select: (location) => location.hash })
  const navigate = useNavigate({ from: "/security" })
  useCrowdsecLiveUpdates()

  const crowdsec = status?.enabled === true
  const tabs = availableSecurityTabs({
    crowdsec,
    dropLoaded: about?.dropLists?.enabled === true && dropNetworksLoaded(about.dropLists),
    reporting: abuseIpdbStatus?.reportingEnabled === true,
  })
  const activeTab = activeSecurityTab(requestedTab, hash, tabs)
  // DROP needs About to know it exists. Without waiting, a DROP link opens Decisions first.
  const wantsDrop =
    (requestedTab ?? (hash === DROP_NETWORKS_CARD_ID ? "drop" : undefined)) === "drop"
  // Not while a status loads: the tabs from a partial answer can name the wrong one.
  const settled = !isLoading && !abuseIpdbLoading && !(wantsDrop && aboutLoading)
  // A tab stays mounted once opened, so its search, filters and page survive a visit to another tab.
  const [openedTabs, setOpenedTabs] = useState<readonly SecurityTab[]>([])
  if (settled && activeTab !== null && !openedTabs.includes(activeTab))
    setOpenedTabs([...openedTabs, activeTab])

  // With CrowdSec on, the summary says what the page holds, and the phone
  // shows the LAPI pill on the decisions instead.
  const tabGuide = settled && activeTab ? TAB_GUIDES[activeTab] : undefined
  const header = crowdsec ? (
    <PageHeader
      tabGuide={tabGuide}
      className="items-center phone:sr-only"
      actions={
        <LapiPill status={status} detail className="h-[30px] gap-2 px-3 text-[13px] phone:hidden" />
      }
    />
  ) : (
    <PageHeader
      tabGuide={tabGuide}
      subtitle={
        activeTab === null
          ? "CrowdSec decisions and alerts, cross-referenced with your traffic."
          : undefined
      }
    />
  )

  if (!settled) {
    return (
      <div className="p-4 space-y-4">
        {header}
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  }

  // A failed status request means the GeoMetrikks backend itself is
  // unreachable or erroring, which is not "integration not configured".
  const statusFailed = isError || !status
  const statusError = (
    <ErrorBanner
      title="Failed to load CrowdSec status from the GeoMetrikks backend."
      detail="It will retry automatically."
    />
  )

  if (statusFailed && activeTab === null) {
    return (
      <div className="p-4 space-y-4">
        {header}
        {statusError}
      </div>
    )
  }

  if (activeTab === null) {
    return (
      <div className="p-4 space-y-4">
        {header}
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-16 text-center">
            <ShieldBan className="h-10 w-10 text-muted-foreground" />
            <p className="font-medium">CrowdSec integration is not configured</p>
            <p className="max-w-md text-sm text-muted-foreground">
              Set CROWDSEC_LAPI_URL and CROWDSEC_BOUNCER_API_KEY to connect GeoMetrikks to your
              CrowdSec Local API, then run docker compose up -d.
            </p>
            <a
              href={CROWDSEC_DOCS_URL}
              target="_blank"
              rel="noreferrer"
              className="tap-area text-xs text-primary underline underline-offset-2"
            >
              CrowdSec setup, including the machine credentials for ban and unban
            </a>
          </CardContent>
        </Card>
      </div>
    )
  }

  return (
    <div className="p-4 space-y-4">
      {header}
      {statusFailed && statusError}
      {crowdsec && <CrowdsecUnreachableBanner />}
      {crowdsec && <SecuritySummary />}
      <Tabs
        value={activeTab}
        onValueChange={(value) =>
          navigate({
            search: (previous) => ({
              ...previous,
              ...NO_RECORD,
              tab: value === tabs[0] ? undefined : value,
              day: undefined,
            }),
            hash: "",
            replace: true,
            resetScroll: false,
          })
        }
      >
        {tabs.length > 1 && (
          <TabsList>
            {tabs.map((tab) => (
              <TabsTrigger key={tab} value={tab}>
                {TAB_GUIDES[tab].label}
              </TabsTrigger>
            ))}
          </TabsList>
        )}
        {tabs
          .filter((tab) => tab === activeTab || openedTabs.includes(tab))
          .map((tab) => (
            <TabsContent key={tab} value={tab} forceMount className="data-[state=inactive]:hidden">
              {tab === "decisions" && <DecisionsTable active={activeTab === "decisions"} />}
              {tab === "alerts" &&
                (status?.writeEnabled ? (
                  <AlertsTable active={activeTab === "alerts"} />
                ) : (
                  <AlertHistoryUnavailable />
                ))}
              {tab === "drop" && <DropNetworksCard />}
              {tab === "reports" && <AbuseIpdbReportsTable />}
            </TabsContent>
          ))}
      </Tabs>
    </div>
  )
}
