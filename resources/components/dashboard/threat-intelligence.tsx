import { Collapsible, CollapsibleTrigger, CollapsibleContent } from "@/components/ui/collapsible"
import { ChevronDown, ChevronRight, Radar } from "lucide-react"
import { IpLabel, IpMarksProvider } from "@/components/ip-actions/ip-label"
import { Skeleton } from "@/components/ui/skeleton"
import type { ListTraffic } from "@/generated/api/types.gen"
import { formatNumber } from "@/lib/api"
import { useIpInspectorActions } from "@/lib/ip-inspector"
import { useThreatIntelligence } from "@/lib/queries"
import { ThreatOverlap } from "./threat-overlap"
import { ReadError, SnapshotTime, usePanelReadings, useSavedReading } from "./availability"
import { Panel } from "./panels"

function count(value: number, noun: string) {
  return formatNumber(value) + " " + noun + (value === 1 ? "" : "s")
}

function Source({
  name,
  traffic,
  stale,
}: {
  name: string
  traffic: ListTraffic | null
  stale: boolean
}) {
  const { open } = useIpInspectorActions()
  const total = traffic?.networks ?? traffic?.ips
  const unit = traffic?.networks != null ? "network" : "IP"
  const header = (
    <>
      <span className="min-w-0 flex-1 wrap-anywhere">
        <span className="block text-sm font-medium">{name}</span>
        <span className="block text-xs text-muted-foreground">
          {traffic
            ? [
                traffic.networks !== null && count(traffic.ips, "IP"),
                count(traffic.requests, "request"),
              ]
                .filter(Boolean)
                .join(" · ")
            : "List unavailable"}
        </span>
      </span>
      {total != null && (
        <strong className="shrink-0 text-right text-lg font-semibold tracking-tight tabular-nums">
          {formatNumber(total)}{" "}
          <span className="text-xs font-normal text-muted-foreground">
            {unit}
            {total === 1 ? "" : "s"}
          </span>
        </strong>
      )}
    </>
  )
  if (!traffic?.clients.length || stale)
    return <div className="flex min-h-12 items-center gap-2">{header}</div>
  return (
    <Collapsible className="min-w-0">
      <CollapsibleTrigger className="group/list flex min-h-12 w-full items-center gap-3 text-left hover:[&_svg]:text-foreground">
        {header}
        <ChevronDown
          aria-hidden
          className="size-4 shrink-0 text-muted-foreground group-data-[state=open]/list:rotate-180"
        />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <IpMarksProvider>
          <p className="pt-3 pb-1 text-xs text-muted-foreground">
            {traffic.ips > traffic.clients.length
              ? traffic.clients.length + " busiest IPs"
              : "Matching IPs"}
          </p>
          <ul className="divide-y">
            {traffic.clients.map((client) => (
              <li key={client.ip}>
                <button
                  className="flex min-h-11 w-full items-center gap-3 py-2.5 text-left text-sm hover:[&_svg]:translate-x-0.5"
                  onClick={() => open(client.ip)}
                >
                  <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-2 gap-y-1">
                    <span className="min-w-0 wrap-anywhere">
                      <span className="sr-only">Inspect </span>
                      <IpLabel ip={client.ip} short />
                      {client.network && (
                        <span className="mt-1 block text-xs text-muted-foreground">
                          {client.network}
                        </span>
                      )}
                    </span>
                    <span className="text-xs whitespace-nowrap tabular-nums">
                      {count(client.requests, "request")}
                    </span>
                  </span>
                  <ChevronRight aria-hidden className="size-4 shrink-0" />
                </button>
              </li>
            ))}
          </ul>
        </IpMarksProvider>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function ThreatIntelligence() {
  const { query, scope, drop, blacklist, aboutError, blacklistError } = useThreatIntelligence()
  const { data: saved, stale, at } = useSavedReading(scope, query, usePanelReadings().threats)
  const data = stale ? saved : query.data
  if (!drop && !blacklist && !aboutError && !blacklistError) return null
  return (
    <Panel
      className="col-span-full gap-3"
      title={
        <span className="flex items-center gap-2">
          <Radar aria-hidden className="size-5 text-primary" />
          Threat intelligence
        </span>
      }
      action={
        data &&
        (stale ? (
          <SnapshotTime label="Last available data at" at={at} />
        ) : (
          <span className="text-xs text-muted-foreground">
            <span className="max-[360px]:sr-only">Updated at</span>{" "}
            {new Date(at).toLocaleTimeString()}
          </span>
        ))
      }
    >
      {aboutError && <ReadError source="about" retry={aboutError.refetch} />}
      {blacklistError && <ReadError source="blacklist" retry={blacklistError.refetch} />}
      {stale && <ReadError source="threats" saved={!!data} quiet={!!data} retry={query.refetch} />}
      {drop && blacklist && data?.groups && data.drop && data.abuseipdb ? (
        <ThreatOverlap
          drop={data.drop}
          abuseipdb={data.abuseipdb}
          groups={data.groups}
          stale={stale}
        />
      ) : data ? (
        <div className="grid divide-y border-t *:py-2 last:*:pb-0 @min-[740px]:grid-flow-col @min-[740px]:auto-cols-fr @min-[740px]:divide-x @min-[740px]:divide-y-0 @min-[740px]:*:px-5 @min-[740px]:*:pb-0 @min-[740px]:*:first:pl-0 @min-[740px]:*:last:pr-0">
          {drop && <Source name="Spamhaus DROP" traffic={data.drop} stale={stale} />}
          {blacklist && (
            <Source name="AbuseIPDB blacklist" traffic={data.abuseipdb} stale={stale} />
          )}
        </div>
      ) : (
        !stale && (drop || blacklist) && <Skeleton className="h-12" />
      )}
    </Panel>
  )
}
