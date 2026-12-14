import { useState } from "react"
import { ArrowDown, ArrowUp, Check, ChevronRight } from "lucide-react"
import { IpLabel } from "@/components/ip-actions/ip-label"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import type { ListTraffic, MatchedClient, ThreatGroups } from "@/generated/api/types.gen"
import { formatNumber } from "@/lib/format-number"
import { compareIpAddresses } from "@/lib/ip-filter-values"
import { useIpInspectorActions } from "@/lib/ip-inspector"
import { share } from "./panels"
import "./threat-intelligence.css"

const regions = ["dropOnly", "both", "abuseipdbOnly"] as const
type Group = (typeof regions)[number]
type Filter = "all" | Group
const labels = { all: "All", dropOnly: "DROP only", both: "Both", abuseipdbOnly: "AbuseIPDB only" }

function plural(n: number, word: string) {
  return formatNumber(n) + " " + word + (n === 1 ? "" : "s")
}

function matchedShare(requests: number, total: number) {
  // At two decimal places, share() can round a partial match to 0% or 100%.
  if (requests > 0 && requests < total / 10_000) return "<" + (0.01).toLocaleString() + "%"
  if (requests < total && total - requests < total / 10_000)
    return ">" + (99.99).toLocaleString() + "%"
  return share(requests, total)
}

function RequestShare({
  groups,
  total,
  selected,
  choose,
  stale,
}: {
  groups: ThreatGroups
  total: number
  selected: Filter
  choose: (group: Group) => void
  stale: boolean
}) {
  const starts = {
    dropOnly: 0,
    both: groups.dropOnly.requests,
    abuseipdbOnly: groups.dropOnly.requests + groups.both.requests,
  }
  return (
    <div
      className="threat-shares"
      role="group"
      aria-label="Filter IPs by list membership"
      data-skewed={regions.some((key) => groups[key].requests < total / 4)}
      data-large={regions.some((key) => formatNumber(groups[key].requests).length > 9)}
    >
      {regions.map((key) => {
        const { requests, ips } = groups[key]
        const name = key === "both" ? "Both lists" : labels[key]
        const percentage = total ? matchedShare(requests, total) : null
        return (
          <button
            key={key}
            data-group={key}
            disabled={stale || !total}
            style={{ flexGrow: total ? requests : 1 }}
            aria-label={[
              name,
              percentage && percentage + " of matched requests",
              plural(requests, "request"),
              plural(ips, "IP"),
            ]
              .filter(Boolean)
              .join(", ")}
            aria-pressed={key === selected}
            onClick={() => choose(key)}
          >
            {requests > 0 && (
              <span
                aria-hidden
                className="threat-segment"
                data-start={starts[key] === 0}
                data-end={starts[key] + requests === total}
                style={{
                  left: (starts[key] / total) * 100 + "%",
                  width: (requests / total) * 100 + "%",
                }}
              />
            )}
            <span className="flex items-baseline gap-x-2 @max-[616px]:flex-col">
              <b>{name}</b>
              {percentage && <span className="text-xs font-medium">{percentage}</span>}
            </span>
            <span>
              <strong>{formatNumber(requests)}</strong> {requests === 1 ? "request" : "requests"}
              <span className="threat-ips">{plural(ips, "IP")}</span>
            </span>
          </button>
        )
      })}
    </div>
  )
}

function SourceTotal({ traffic }: { traffic: ListTraffic }) {
  const drop = traffic.networks != null
  return (
    <div className="threat-source">
      <i className={drop ? "drop-key" : "abuse-key"} />
      <span className="font-medium">{drop ? "Spamhaus DROP" : "AbuseIPDB"}</span>
      <small>
        {plural(traffic.ips, "IP")}
        {traffic.networks != null && " · " + plural(traffic.networks, "network")}
        <span className="source-separator"> · </span>
        <span className="source-requests">{plural(traffic.requests, "request")}</span>
      </small>
    </div>
  )
}

function Membership({ active, drop = false }: { active: boolean; drop?: boolean }) {
  return (
    <span aria-hidden className="threat-mark">
      {active ? <Check className={drop ? "drop-check" : "abuse-check"} /> : "·"}
    </span>
  )
}

type Row = MatchedClient & { group: Group }

function ranking(groups: ThreatGroups, filter: Filter) {
  const rows = regions.flatMap((group) =>
    groups[group].clients.map((client) => ({ ...client, group })),
  )
  // An IP outside its group's top five cannot be in the overall top five.
  const ranked = rows.sort((a, b) => b.requests - a.requests || compareIpAddresses(a.ip, b.ip))
  return {
    peak: ranked[0]?.requests ?? 0,
    rows: ranked.filter((row) => filter === "all" || row.group === filter).slice(0, 5),
  }
}

function ClientRow({
  client,
  peak,
  total,
  expanded,
  toggle,
  showShare,
}: {
  client: Row
  peak: number
  total: number
  expanded: boolean
  toggle: () => void
  showShare: boolean
}) {
  const { open } = useIpInspectorActions()
  const { ip, requests, network, group } = client
  const drop = group !== "abuseipdbOnly"
  const abuse = group !== "dropOnly"
  return (
    <Collapsible open={expanded} onOpenChange={toggle} className="border-t">
      <CollapsibleTrigger
        className="threat-row group"
        aria-label={ip + ", " + labels[group] + ", " + plural(requests, "request")}
      >
        <span className="min-w-0 wrap-anywhere">
          <IpLabel
            ip={ip}
            short
            plain
            className="group-hover:underline group-hover:underline-offset-4"
          />
          <span className="threat-mobile-tags">
            {drop && (
              <span>
                <i className="drop-key" />
                DROP
              </span>
            )}
            {abuse && (
              <span>
                <i className="abuse-key" />
                AbuseIPDB
              </span>
            )}
          </span>
        </span>
        <Membership active={drop} drop />
        <Membership active={abuse} />
        <span className="flex items-center justify-end gap-2">
          <span className="h-1.5 flex-1 rounded-full bg-foreground/5">
            <span
              className="block h-full rounded-full bg-primary"
              style={{ width: (100 * requests) / peak + "%" }}
            />
          </span>
          <strong className="min-w-5 shrink-0 text-right font-semibold">
            {formatNumber(requests)}
          </strong>
        </span>
        <ChevronRight className="size-4 text-muted-foreground group-data-[state=open]:rotate-90" />
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="mb-3 flex flex-wrap items-center gap-x-6 gap-y-2 border-l-2 border-primary pl-3 text-xs wrap-anywhere">
          <div>
            <small>DROP network</small>
            <span className="font-mono">{network ?? "No match"}</span>
          </div>
          <div>
            <small>AbuseIPDB</small>
            {abuse ? "On blacklist" : "No match"}
          </div>
          {showShare && (
            <div>
              <small>Share of matched traffic</small>
              {formatNumber(requests)} of {plural(total, "request")} (
              {matchedShare(requests, total)})
            </div>
          )}
          <button
            className="inline-flex min-h-11 max-w-full items-center gap-1 text-left font-medium text-primary hover:underline"
            onClick={() => open(ip)}
          >
            <span className="shrink-0">Inspect</span>{" "}
            <IpLabel ip={ip} plain className="min-w-0 wrap-anywhere" />
            <ChevronRight className="size-4 shrink-0" />
          </button>
        </div>
      </CollapsibleContent>
    </Collapsible>
  )
}

export function ThreatOverlap({
  drop,
  abuseipdb,
  groups,
  stale,
}: {
  drop: ListTraffic
  abuseipdb: ListTraffic
  groups: ThreatGroups
  stale: boolean
}) {
  const [expanded, setExpanded] = useState(false)
  const [filter, setFilter] = useState<Filter>("all")
  const [detail, setDetail] = useState<string>()
  const [ascending, setAscending] = useState(false)
  const ips = groups.dropOnly.ips + groups.both.ips + groups.abuseipdbOnly.ips
  const requests = groups.dropOnly.requests + groups.both.requests + groups.abuseipdbOnly.requests
  const current = filter === "all" ? { ips, requests } : groups[filter]
  const { peak, rows } = ranking(groups, filter)
  const visible = ascending ? rows.reverse() : rows
  function select(next: Filter) {
    setFilter(next)
    setExpanded(true)
    setDetail(undefined)
  }
  return (
    <div className="threat-card @container tabular-nums">
      <div className="threat-counts">
        <div>
          <b>{formatNumber(requests)}</b>
          <small>{requests === 1 ? "Matched request" : "Matched requests"}</small>
        </div>
        <div>
          <b>{formatNumber(ips)}</b>
          <small>{ips === 1 ? "Matching IP" : "Matching IPs"}</small>
        </div>
      </div>
      <RequestShare
        groups={groups}
        total={requests}
        selected={expanded && ips && !stale ? filter : "all"}
        stale={stale}
        choose={(key) => select(expanded && key === filter ? "all" : key)}
      />
      <div className="threat-sources">
        <SourceTotal traffic={drop} />
        <SourceTotal traffic={abuseipdb} />
      </div>
      {ips === 0 ? (
        <p className="border-t pt-3 text-sm text-muted-foreground">
          No requests matched either list in this range.
        </p>
      ) : (
        !stale && (
          <Collapsible
            open={expanded}
            onOpenChange={(open) => (open ? select("all") : setExpanded(false))}
            className="border-t pt-1"
          >
            <Tabs value={filter} onValueChange={(key) => select(key as Filter)}>
              <div className="flex flex-wrap items-center justify-between gap-x-2">
                <CollapsibleTrigger className="group flex min-h-11 items-center gap-2 text-[13px] font-semibold">
                  <ChevronRight className="size-4 text-muted-foreground group-data-[state=open]:rotate-90" />
                  {expanded ? "Busiest IPs" : "Show busiest IPs"}
                </CollapsibleTrigger>
                <small className="flex-1 text-right text-balance @min-[616px]:mr-2 @min-[616px]:last:mr-0">
                  Shared requests count once
                </small>
                {expanded && (
                  <TabsList aria-label="List membership" className="@max-[616px]:w-full">
                    {(["all", ...regions] as const).map((key) => (
                      <TabsTrigger
                        key={key}
                        value={key}
                        className="flex-auto px-2 text-xs @max-[616px]:px-1 @max-[616px]:text-[11px]"
                      >
                        {key === "all" ? "All" : labels[key]}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                )}
              </div>
              <CollapsibleContent>
                <TabsContent value={filter} tabIndex={-1}>
                  {rows.length > 0 && (
                    <div className="threat-row threat-columns">
                      <span>IP address</span>
                      <span>Spamhaus DROP</span>
                      <span>AbuseIPDB</span>
                      <button
                        className="flex min-h-8 items-center justify-end gap-1"
                        aria-label={
                          ascending
                            ? "Sort shown IPs by most requests"
                            : "Sort shown IPs by fewest requests"
                        }
                        onClick={() => setAscending(!ascending)}
                      >
                        Requests{ascending ? <ArrowUp size={13} /> : <ArrowDown size={13} />}
                      </button>
                    </div>
                  )}
                  {visible.map((client) => (
                    <ClientRow
                      key={client.ip}
                      client={client}
                      peak={peak}
                      total={requests}
                      expanded={detail === client.ip}
                      toggle={() => setDetail(detail === client.ip ? undefined : client.ip)}
                      showShare={filter === "all" || current.ips > 1}
                    />
                  ))}
                  {rows.length === 0 && (
                    <p className="py-3 text-sm text-muted-foreground">No IPs match this filter.</p>
                  )}
                  <div
                    className="flex flex-wrap justify-between gap-x-3 gap-y-1 border-t pt-3 text-xs text-muted-foreground"
                    aria-live="polite"
                  >
                    {current.ips > rows.length && (
                      <span>
                        Showing the {rows.length} busiest of {plural(current.ips, "IP")}
                      </span>
                    )}
                    {filter === "all" ? (
                      <span>
                        <b className="font-semibold text-foreground">
                          {formatNumber(groups.both.requests)}
                        </b>{" "}
                        of {plural(requests, "request")} matched both lists.
                      </span>
                    ) : (
                      <>
                        <span>
                          {plural(current.ips, "IP")} · {plural(current.requests, "request")}
                        </span>
                        <span>{matchedShare(current.requests, requests)} of matched requests</span>
                      </>
                    )}
                  </div>
                </TabsContent>
              </CollapsibleContent>
            </Tabs>
          </Collapsible>
        )
      )}
    </div>
  )
}
