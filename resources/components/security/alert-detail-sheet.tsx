/**
 * Everything the LAPI holds for one alert: the source, the alert context
 * such as targeted paths and user agents, the decisions it produced and the
 * events the LAPI kept. The header renders from the table row while the
 * detail loads.
 */
import { useEffect, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Link, useRouter } from "@tanstack/react-router"
import { Check, ChevronRight, Copy, Filter } from "lucide-react"
import { CountryLabel } from "@/components/country-flag"
import { DetailField, DetailSheet } from "@/components/data/detail-sheet"
import type { RecordStepper } from "@/components/ip-inspector/inspected-row"
import { DecisionBadge } from "@/components/crowdsec/decision-badge"
import { AlertKindBadge } from "@/components/security/alert-kind-badge"
import { ExternalLink, ExternalLinkButton } from "@/components/crowdsec/external-link"
import { DetailIpActions, DetailIpBlock } from "@/components/ip-actions/detail-ip"
import type { IpRowValues } from "@/lib/ip-filter-targets"
import { BadgeHint } from "@/components/badge-hint"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Skeleton } from "@/components/ui/skeleton"
import type { AlertDetailView, AlertEventView, AlertView } from "@/generated/api/types.gen"
import { copyText } from "@/lib/clipboard"
import { bgpAsUrl, crowdsecCtiUrl, crowdsecHubUrl } from "@/lib/crowdsec"
import { crowdsecErrorMessage } from "@/lib/crowdsec-errors"
import {
  CHALLENGE_EVENT_KEYS,
  HTTP_EVENT_KEYS,
  alertDescription,
  alertSummary,
  asLabel,
  challengeContext,
  contextLabel,
  eventExtras,
  hasHttpEvents,
  isChallengeEvent,
  shortFingerprint,
  signalNote,
  type ChallengeContext,
  timeLeftText,
} from "@/lib/crowdsec-alerts"
import type { UseQueryResult } from "@tanstack/react-query"
import { useRecordLink } from "@/hooks/use-record-link"
import { queryKeys, useCrowdsecAlert, useCrowdsecDecisionAlert } from "@/lib/queries"
import { foundSearch, type DecisionAlertState, type RecordSearch } from "@/lib/record-search"
import { statusBadgeClass } from "@/lib/status-badge"
import { cn } from "@/lib/utils"

function SectionTitle({ children }: { children: React.ReactNode }) {
  return (
    <h3 className="mt-5 mb-1 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
      {children}
    </h3>
  )
}

// The challenge's own outcome words, colored like the decision badges:
// rejected is the verdict, failed is a broken submission.
function challengeEventClass(event: string | undefined): string {
  if (event === "rejected") return "bg-destructive/10 text-destructive"
  if (event === "failed") return "bg-amber-500/10 text-amber-500 dark:bg-amber-500/20"
  return ""
}

function EventRow({ event, http }: { event: AlertEventView; http: boolean }) {
  const { meta } = event
  const status = Number(meta.http_status)
  const challenge = isChallengeEvent(meta)
  const extras = eventExtras(meta, challenge ? CHALLENGE_EVENT_KEYS : http ? HTTP_EVENT_KEYS : [])
  const showHttp = http && !challenge
  return (
    <li className="border-b border-border/40 py-2 last:border-0">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
        <time className="whitespace-nowrap tabular-nums text-muted-foreground">
          {new Date(event.timestamp).toLocaleTimeString()}
        </time>
        {showHttp && Number.isFinite(status) && (
          <Badge className={cn("tabular-nums border-transparent", statusBadgeClass(status))}>
            {status}
          </Badge>
        )}
        {challenge && meta.challenge_event && (
          <Badge
            variant="secondary"
            className={cn("border-transparent", challengeEventClass(meta.challenge_event))}
          >
            Challenge {meta.challenge_event}
          </Badge>
        )}
        {(showHttp || challenge) && (
          <span className="font-mono font-medium">{challenge ? meta.method : meta.http_verb}</span>
        )}
        {(showHttp || challenge) && (
          <span className="min-w-0 break-all font-mono">
            {challenge ? meta.target_uri : meta.http_path}
          </span>
        )}
      </div>
      {showHttp && (meta.target_fqdn || meta.http_user_agent) && (
        <p className="mt-0.5 break-words text-[11px] text-muted-foreground">
          {[meta.target_fqdn, meta.http_user_agent].filter(Boolean).join(" · ")}
        </p>
      )}
      {challenge && (meta.target_host || meta.challenge_fail_reason || meta.http_user_agent) && (
        <p className="mt-0.5 break-words text-[11px] text-muted-foreground">
          {[meta.target_host, meta.challenge_fail_reason, meta.http_user_agent]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {extras.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className="group mt-1 inline-flex items-center gap-0.5 text-[11px] text-muted-foreground hover:text-foreground">
            <ChevronRight className="size-3 transition-transform group-data-[state=open]:rotate-90" />
            {extras.length} more fields
          </CollapsibleTrigger>
          <CollapsibleContent>
            <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 font-mono text-[11px]">
              {extras.map(([key, value]) => (
                <div key={key} className="contents">
                  <dt className="text-muted-foreground">{key}</dt>
                  <dd className="break-all">{value}</dd>
                </div>
              ))}
            </dl>
          </CollapsibleContent>
        </Collapsible>
      )}
    </li>
  )
}

function CopyFingerprint({ id }: { id: string }) {
  const [copied, setCopied] = useState(false)
  const anchor = useRef<HTMLSpanElement>(null)
  async function copy() {
    // The fallback textarea has to live inside the sheet, or its focus trap
    // steals the selection before the copy runs.
    const ok = await copyText(id, { container: anchor.current })
    setCopied(ok)
    if (ok) setTimeout(() => setCopied(false), 1500)
  }
  return (
    <span ref={anchor} className="inline-flex items-center gap-1 font-mono text-xs">
      <span title={id}>{shortFingerprint(id)}</span>
      <Button
        variant="ghost"
        size="icon"
        className="size-6"
        onClick={copy}
        aria-label="Copy the full fingerprint id"
      >
        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      </Button>
    </span>
  )
}

/** What the browser challenge saw. Every field is optional: the hub's
 *  context file decides which keys the LAPI stores. */
function ChallengeSection({ challenge }: { challenge: ChallengeContext }) {
  const outcome = challenge.event
    ? challenge.event[0].toUpperCase() + challenge.event.slice(1)
    : null
  const scoreShown = challenge.score !== null
  return (
    <>
      <SectionTitle>Challenge</SectionTitle>
      <dl>
        <DetailField
          label="Outcome"
          value={
            outcome && (
              <Badge
                variant="secondary"
                className={cn(
                  "border-transparent",
                  challengeEventClass(challenge.event ?? undefined),
                )}
              >
                {outcome}
              </Badge>
            )
          }
        />
        {scoreShown ? (
          <DetailField
            label="Score"
            value={
              <div className="space-y-1">
                <span className="tabular-nums">{challenge.score}</span>
                <p className="text-xs text-muted-foreground">
                  The signals the fingerprint scanner saw, added up.
                </p>
                {challenge.reasons.length > 0 && (
                  <ul className="space-y-1">
                    {challenge.reasons.map((reason) => (
                      <li key={reason.signal} className="text-xs">
                        <span className="font-mono">{reason.signal}</span>
                        {reason.points !== null && (
                          <span className="tabular-nums text-muted-foreground">
                            {" "}
                            · {reason.points} points
                          </span>
                        )}
                        {signalNote(reason.signal) && (
                          <p className="text-muted-foreground">{signalNote(reason.signal)}</p>
                        )}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            }
          />
        ) : (
          <DetailField label="Reason" value={challenge.failReason} />
        )}
        <DetailField
          label="Fingerprint"
          value={challenge.fingerprintId && <CopyFingerprint id={challenge.fingerprintId} />}
        />
        <DetailField label="Operating system" value={challenge.operatingSystem} />
        <DetailField label="User agent" value={challenge.userAgent} mono />
        <DetailField label="Target path" value={challenge.targetUri} mono />
      </dl>
    </>
  )
}

function AsValue({ name, number }: { name: string | null; number: string | null }) {
  const label = asLabel(name, number)
  const href = bgpAsUrl(number)
  if (!label || !href) return label
  return <ExternalLink href={href}>{label}</ExternalLink>
}

function ScenarioTitle({ scenario }: { scenario: string }) {
  const hubUrl = crowdsecHubUrl(scenario)
  return (
    <span className="break-all font-mono text-sm">
      {scenario}
      {hubUrl && (
        <ExternalLinkButton href={hubUrl} label="Open in the CrowdSec Hub" className="ml-1" />
      )}
    </span>
  )
}

/** The alert's source as IP actions values, or null when it isn't one IP. */
function alertIpValues(alert: AlertDetailView | undefined): IpRowValues | null {
  if (!alert || alert.scope !== "Ip") return null
  const asn =
    alert.asNumber !== null && /^\d+$/.test(alert.asNumber) ? Number(alert.asNumber) : null
  return {
    ip: alert.value,
    countryCode: alert.countryCode,
    countryName: alert.countryName,
    asn,
    asOrganization: alert.asName,
  }
}

function AlertBody({ alert, onNavigate }: { alert: AlertDetailView; onNavigate?: () => void }) {
  const isIp = alert.scope === "Ip"
  const http = hasHttpEvents(alert.events)
  const { challenge, rest: context } = challengeContext(alert.context)
  return (
    <>
      <div className="mb-2 flex flex-wrap items-center gap-1.5">
        <AlertKindBadge kind={alert.kind} scenario={alert.scenario} />
        {alert.simulated && (
          <BadgeHint
            hint="CrowdSec ran this scenario in simulation mode and enforced nothing"
            hover="tooltip"
          >
            <Badge variant="outline" className="cursor-help">
              Simulated
            </Badge>
          </BadgeHint>
        )}
      </div>
      <p className="text-sm text-muted-foreground">{alertSummary(alert.message)}</p>

      <SectionTitle>Source</SectionTitle>
      <dl>
        {!isIp && <DetailField label={alert.scope} value={alert.value} mono />}
        <DetailField
          label="Country"
          value={
            (alert.countryCode || alert.countryName) && (
              <CountryLabel code={alert.countryCode} name={alert.countryName} />
            )
          }
        />
        <DetailField label="AS" value={<AsValue name={alert.asName} number={alert.asNumber} />} />
        <DetailField label="Range" value={alert.range} mono />
        <DetailField
          label="First event"
          value={alert.startAt && new Date(alert.startAt).toLocaleString()}
        />
        <DetailField
          label="Last event"
          value={alert.stopAt && new Date(alert.stopAt).toLocaleString()}
        />
        <DetailField label="Reported by" value={alert.machineId} mono />
      </dl>
      {isIp && (
        <Button asChild variant="link" size="sm" className="h-auto px-0">
          <Link to="/access-logs" search={{ ip: [alert.value] }} onClick={onNavigate}>
            This IP in Access logs →
          </Link>
        </Button>
      )}

      {challenge && <ChallengeSection challenge={challenge} />}

      {context.length > 0 && (
        <>
          <SectionTitle>Context</SectionTitle>
          <dl>
            {context.map((entry) => (
              <DetailField
                key={entry.key}
                label={contextLabel(entry.key)}
                value={
                  entry.values.length === 0 ? null : (
                    <ul className="flex flex-col gap-1">
                      {entry.values.map((value) => (
                        <li key={value} className="break-all font-mono text-xs">
                          {value}
                        </li>
                      ))}
                    </ul>
                  )
                }
              />
            ))}
          </dl>
        </>
      )}

      <SectionTitle>Decisions</SectionTitle>
      {alert.decisions.length === 0 ? (
        <p className="text-sm text-muted-foreground">This alert produced no decision.</p>
      ) : (
        <ul>
          {alert.decisions.map((decision) => (
            <li
              key={decision.id ?? `${decision.origin}:${decision.scenario}:${decision.duration}`}
              className={cn(
                "flex flex-wrap items-center gap-2 border-b border-border/40 py-2 text-xs last:border-0",
                decision.expired && "opacity-60",
              )}
            >
              <DecisionBadge
                type={decision.type}
                hover="tooltip"
                className="cursor-help"
                title={decision.expired ? `Expired CrowdSec ${decision.type} decision` : undefined}
              />
              <span className="font-mono">{decision.value}</span>
              <span className="text-muted-foreground">
                {decision.origin} · {decision.expired ? "expired" : timeLeftText(decision.duration)}
                {decision.simulated && " · simulated"}
              </span>
            </li>
          ))}
        </ul>
      )}

      <SectionTitle>Events</SectionTitle>
      {alert.events.length === 0 ? (
        <p className="text-sm text-muted-foreground">The LAPI stored no events for this alert.</p>
      ) : (
        <>
          {alert.events.length < alert.eventsCount && (
            <p className="text-xs text-muted-foreground">
              Showing {alert.events.length} of {alert.eventsCount}. CrowdSec stores a sample per
              alert.
            </p>
          )}
          <ul>
            {alert.events.map((event, index) => (
              <EventRow key={`${event.timestamp}-${index}`} event={event} http={http} />
            ))}
          </ul>
        </>
      )}
    </>
  )
}

function AlertSheet({
  open,
  onOpenChange,
  scenario,
  description,
  detail,
  errorFallback,
  showFlyTo = true,
  onFilterScenario,
  recordInUrl,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  scenario: string | undefined
  description: string | undefined
  detail: UseQueryResult<AlertDetailView>
  errorFallback: string
  showFlyTo?: boolean
  onFilterScenario?: (scenario: string) => void
  /** The alert lives in the URL, so a link out of the sheet leaves it in
   *  history rather than closing it, Back returns to it, and it can dock.
   *  `label` names it in the inspector's link back. */
  recordInUrl?: { label: string; stepper?: RecordStepper }
}) {
  const ip = alertIpValues(detail.data)
  const onNavigate = recordInUrl ? undefined : () => onOpenChange(false)
  return (
    <DetailSheet
      open={open}
      onOpenChange={onOpenChange}
      historyEntry={!recordInUrl}
      dock={recordInUrl}
      title={
        scenario ? (
          <ScenarioTitle scenario={scenario} />
        ) : (
          <span className="font-mono text-sm">Alert details</span>
        )
      }
      description={description}
      footer={
        ip && (
          <DetailIpActions
            values={ip}
            showOnMap={showFlyTo}
            onNavigate={onNavigate}
            onFilter={() => onOpenChange(false)}
          />
        )
      }
    >
      {ip && (
        <DetailIpBlock values={ip}>
          <ExternalLinkButton href={crowdsecCtiUrl(ip.ip)} label="Look up in CrowdSec CTI" />
        </DetailIpBlock>
      )}
      {onFilterScenario && scenario && (
        <Button
          variant="outline"
          size="sm"
          className="mb-3"
          onClick={() => {
            onFilterScenario(scenario)
            onOpenChange(false)
          }}
        >
          <Filter data-icon="inline-start" />
          Show only this scenario
        </Button>
      )}
      {open && detail.isPending && (
        <div className="flex flex-col gap-3">
          {Array.from({ length: 8 }).map((_, i) => (
            <Skeleton key={i} className="h-5 w-full" />
          ))}
        </div>
      )}
      {detail.isError && (
        <p role="alert" className="text-sm text-destructive">
          {crowdsecErrorMessage(detail.error, errorFallback)}
        </p>
      )}
      {detail.data && <AlertBody alert={detail.data} onNavigate={onNavigate} />}
    </DetailSheet>
  )
}

/** Opened from an Alert history row. */
export function AlertDetailSheet({
  alertId,
  alert,
  onOpenChange,
  onFilterScenario,
  stepper,
}: {
  alertId: number | null
  /** Steps the docked alert through Alert history. */
  stepper?: RecordStepper
  /** The row it opened from. A link has none, so the sheet reads the alert itself. */
  alert: AlertView | null
  onOpenChange: (open: boolean) => void
  onFilterScenario?: (scenario: string) => void
}) {
  const detail = useCrowdsecAlert(alertId)
  const summary = alert ?? detail.data
  return (
    <AlertSheet
      open={alertId !== null}
      onOpenChange={onOpenChange}
      scenario={summary?.scenario}
      description={summary ? alertDescription(summary) : undefined}
      detail={detail}
      errorFallback="Could not load this alert."
      onFilterScenario={onFilterScenario}
      recordInUrl={{ label: alertId === null ? "Alert" : `Alert #${alertId}`, stepper }}
    />
  )
}

export type DecisionRef = { id: number; ip: string; scenario: string }

/** The alert behind an Active decisions row or a decision on the map. The
 *  URL holds the decision while it is looked up, then the alert by id. */
export function DecisionAlertSheet({
  state,
  scenarioHint,
  stepper,
  showFlyTo,
  onClose,
}: {
  state: DecisionAlertState
  /** The scenario of the row just picked, shown while the lookup runs. */
  scenarioHint?: string
  stepper?: RecordStepper
  showFlyTo?: boolean
  onClose: () => void
}) {
  const router = useRouter()
  const queryClient = useQueryClient()
  const recordLink = useRecordLink()
  const lookupId = state?.kind === "lookup" ? state.decisionId : null
  const lookupIp = state?.kind === "lookup" ? state.ip : null
  // Off outside a lookup, so picking a decision whose answer is still cached
  // brings the answer in fresh and the effect below runs again.
  const looked = useCrowdsecDecisionAlert(
    lookupId !== null && lookupIp !== null ? { id: lookupId, ip: lookupIp } : null,
  )
  const byId = useCrowdsecAlert(state?.kind === "alert" ? state.alertId : null)
  const detail = state?.kind === "alert" ? byId : looked
  const answer = looked.data
  const answeredAt = looked.dataUpdatedAt
  // Close on a phone goes Back, and an answer can arrive before Back lands,
  // while the URL still holds the lookup.
  const lookupKey = lookupId === null ? null : `${lookupId}@${lookupIp}`
  const dismissed = useRef<string | null>(null)
  useEffect(() => {
    if (lookupKey === null) dismissed.current = null
  }, [lookupKey])
  useEffect(() => {
    if (lookupId === null || lookupIp === null || !answer || answer.id === null) return
    if (dismissed.current === `${lookupId}@${lookupIp}`) return
    // Cached first, so the alert read by id doesn't flash. It keeps the
    // answer's age, so an answer cached from an earlier pick is fetched again.
    queryClient.setQueryData(queryKeys.crowdsec.alert(answer.id), answer, {
      updatedAt: answeredAt,
    })
    const latest = router.latestLocation.search as RecordSearch
    const next = foundSearch(latest, { decisionId: lookupId, ip: lookupIp }, answer.id)
    if (next) recordLink.replace(next)
  }, [answer, answeredAt, lookupId, lookupIp, queryClient, recordLink, router])
  return (
    <AlertSheet
      open={state !== null}
      onOpenChange={(open) => {
        if (open) return
        dismissed.current = lookupKey
        onClose()
      }}
      scenario={detail.data?.scenario ?? scenarioHint}
      description={detail.data ? alertDescription(detail.data) : undefined}
      detail={detail}
      errorFallback={
        state?.kind === "alert"
          ? "Could not load this alert."
          : "Could not load the alert behind this decision."
      }
      showFlyTo={showFlyTo}
      recordInUrl={{
        label: state?.kind === "alert" ? `Alert #${state.alertId}` : "Alert",
        stepper,
      }}
    />
  )
}
