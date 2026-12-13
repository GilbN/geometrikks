/**
 * Dashboard "Traffic origin" KPIs, fed by the analytics /top-asns endpoint.
 *
 * Owns its own query instead of extending /summary: the summary CAGGs carry
 * no ASN dimension, and adding one means drop and recreate, which discards
 * history older than raw retention. The query key matches the analytics
 * page's (same default limit, same range, no filters), so TanStack serves
 * one cached response to both pages.
 *
 * The hook depends on AnalyticsFiltersContext, whose default is EMPTY_FILTERS
 * precisely so dashboard-shared hooks work outside the analytics provider.
 */
import { Network } from "lucide-react"
import { Link } from "@tanstack/react-router"
import { ReadError, SnapshotTime, usePanelReadings, useSavedReading } from "./availability"
import { Panel, MetricRow } from "./panels"
import { Skeleton } from "@/components/ui/skeleton"
import { StatInfo } from "@/components/dashboard/stat-info"
import { formatNumber } from "@/lib/api"
import { asnCoverage } from "@/lib/asn-coverage"
import { dropTrafficSubtitle } from "@/lib/drop-lists"
import { useCrowdsecStatus, useTopAsns } from "@/lib/queries"

const HELP_LINK_CLASS =
  "tap-area underline decoration-muted-foreground/50 underline-offset-2 hover:decoration-foreground"

function DropTrafficHelp({ securityLink }: { securityLink: boolean }) {
  return (
    <>
      <p>
        Requests from networks on Spamhaus's ASN-DROP list. DROP stands for Don't Route Or Peer. It
        names networks run by spam and cybercrime operations, so traffic from them is almost never
        legitimate.
      </p>
      <p>
        The name is the list's. GeoMetrikks has not dropped or blocked these requests.
        {securityLink && (
          <>
            {" "}
            You can ban the networks under{" "}
            <Link to="/security" hash="drop-networks" className={HELP_LINK_CLASS}>
              Security &gt; DROP networks
            </Link>
            .
          </>
        )}
      </p>
    </>
  )
}

function HostingTrafficHelp({ dropShown }: { dropShown: boolean }) {
  return (
    <>
      <p>
        Requests from networks on a bundled community list of hosting, VPN and datacenter operators.
        Traffic from these is mostly bots, scanners and VPN users rather than people browsing from
        home. Browse the list under Settings &gt; About.
      </p>
      {dropShown && <p>Networks on Spamhaus DROP count on the Spamhaus DROP row instead.</p>}
    </>
  )
}

export function TrafficOriginStats({
  scope,
  compact = false,
}: {
  scope: string
  compact?: boolean
}) {
  // Default limit on purpose: a different limit would be a different query
  // key and the analytics page's cached response could not be reused. Only
  // items[0] is shown; category totals are exact regardless of limit.
  const networks = useTopAsns()
  const { isLoading, refetch } = networks
  const { data, stale, at } = useSavedReading(scope, networks, usePanelReadings().networks)
  const { data: crowdsecStatus } = useCrowdsecStatus()

  const { classified, hostingShare, dropShare, dropHits, coverage, hasData } = asnCoverage(
    data?.categories,
    data?.totalRequests ?? 0,
  )

  const top = data?.items[0]
  return (
    <Panel
      title={compact ? "Network traffic" : "Traffic origin"}
      icon={compact ? Network : undefined}
      className="@container gap-0"
    >
      {stale && (
        <div className="mt-3 space-y-1">
          <ReadError source="networks" quiet={!!data} saved={!!data} retry={refetch} />
          {data && <SnapshotTime at={at} />}
        </div>
      )}
      {isLoading && !data && !stale ? (
        <Skeleton className="mt-4 h-40" />
      ) : !data || !hasData ? (
        (data || !stale) && (
          <p className="mt-4 text-sm text-muted-foreground">No ASN data for this range.</p>
        )
      ) : (
        <>
          <MetricRow
            name="Spamhaus DROP"
            color={!compact && dropHits > 0 ? "text-(color:--status-5xx-text)" : undefined}
            info={
              <StatInfo label="What Spamhaus DROP traffic is">
                <DropTrafficHelp securityLink={crowdsecStatus?.enabled === true} />
              </StatInfo>
            }
            value={dropShare === null ? "n/a" : dropShare.toFixed(1) + "%"}
            detail={
              dropShare === null
                ? "ASN-DROP list unavailable"
                : dropTrafficSubtitle(dropHits, data.dropAsnCount, classified, coverage)
            }
          />
          <MetricRow
            name="Hosting traffic"
            info={
              <StatInfo label="What hosting traffic is">
                <HostingTrafficHelp dropShown={dropShare !== null} />
              </StatInfo>
            }
            value={hostingShare.toFixed(1) + "%"}
            detail={
              formatNumber(classified) +
              " classified requests (" +
              coverage.toFixed(1) +
              "% of all requests)"
            }
          />
          {!compact && (
            <MetricRow
              name="Top network"
              value={top?.organization ?? (top ? "AS" + top.asn : "n/a")}
              detail={
                top ? "AS" + top.asn + " · " + formatNumber(top.hits) + " requests" : "No ASN data"
              }
            />
          )}
        </>
      )}
    </Panel>
  )
}
