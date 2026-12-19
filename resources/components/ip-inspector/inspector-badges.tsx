import { useId, useLayoutEffect, useRef, useState, type ReactNode } from "react"
import { ChevronDown } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { BadgeHint } from "@/components/badge-hint"
import { AbuseIpdbBadge } from "@/components/abuseipdb/abuseipdb-badge"
import { AbuseIpdbBlacklistBadge } from "@/components/abuseipdb/abuseipdb-blacklist-badge"
import { DecisionBadge } from "@/components/crowdsec/decision-badge"
import { DropBadge } from "@/components/drop/drop-badge"
import { useMediaQuery } from "@/hooks/use-media-query"
import type { DecisionView } from "@/lib/api"
import { isPublicIp } from "@/lib/abuseipdb"
import { decisionLabel } from "@/lib/crowdsec"
import { timeLeftText } from "@/lib/crowdsec-alerts"
import { scenarioText } from "@/lib/scenario-name"
import {
  useAbuseIpdbBlacklisted,
  useAbuseIpdbCheck,
  useAbuseIpdbStatus,
  useDropNetwork,
} from "@/lib/queries"
import { severityChips } from "@/lib/status-badge"
import { cn } from "@/lib/utils"
import { badgeLayout } from "./badge-layout"
import { SIGNAL_DESCRIPTIONS, type Signal, type SignalTone } from "./signals"

const TONE: Record<SignalTone, string> = {
  red: cn("border-transparent inset-badge", severityChips.error),
  amber: cn("border-transparent inset-badge", severityChips.warning),
  gray: "border-border bg-muted text-muted-foreground",
}

const priority = [
  "decision",
  "after-ban",
  "drop",
  "blacklist",
  "score",
  "drop-asn",
  "errors",
  "burst",
  "paths",
  "malformed",
  "hosting",
] as const
type RankedBadge = { key: (typeof priority)[number]; full: ReactNode; short?: ReactNode }

function signalBadge(signal: Signal, narrow: boolean): RankedBadge {
  const full =
    (signal.tone === "red" ? "High · " : signal.tone === "amber" ? "Warning · " : "") + signal.label
  const short =
    signal.afterCount != null
      ? `${signal.afterCount} ${signal.afterCount === 1 ? "hit" : "hits"} after ${narrow ? "alert" : "ban alert"}`
      : signal.key === "after-ban"
        ? "Seen after ban alert"
        : signal.label
  const render = (label: string) => (
    <BadgeHint
      hint={(label === full ? "" : full + " · ") + SIGNAL_DESCRIPTIONS[signal.key]}
      hover="tooltip"
    >
      <Badge
        variant="outline"
        className={cn(
          "h-auto max-w-full cursor-help text-left font-medium whitespace-normal wrap-anywhere",
          TONE[signal.tone],
        )}
      >
        {label}
      </Badge>
    </BadgeHint>
  )
  return { key: signal.key, full: render(full), short: full !== short && render(short) }
}

export function InspectorBadges({
  ip,
  decision,
  signals,
}: {
  ip: string
  decision: DecisionView | null
  signals: Signal[]
}) {
  const drop = useDropNetwork(ip)
  const blacklisted = useAbuseIpdbBlacklisted(ip)
  const enabled = useAbuseIpdbStatus().data?.enabled === true && isPublicIp(ip)
  const check = useAbuseIpdbCheck(ip, false)
  const narrow = useMediaQuery("(width < 355px)")
  const badges = signals.map((signal) => signalBadge(signal, narrow))
  if (decision) {
    const action = decisionLabel(decision.type)
    const expiry = timeLeftText(decision.duration)
    const full = `${action} · ${scenarioText(decision.scenario)} · ${expiry}`
    const render = (compact: boolean) => (
      <DecisionBadge
        type={decision.type}
        hover="tooltip"
        title={`${compact ? full + " · " : ""}Origin: ${decision.origin}`}
        className="h-auto max-w-full cursor-help whitespace-normal wrap-anywhere text-left [&>svg]:shrink-0"
      >
        {compact ? `${action} · ${expiry}` : full}
      </DecisionBadge>
    )
    badges.push({ key: "decision", full: render(false), short: render(true) })
  }
  if (drop)
    badges.push({
      key: "drop",
      full: (
        <DropBadge
          variant="long"
          sblId={drop.sblId}
          linked
          hover="tooltip"
          className="cursor-help"
        />
      ),
      short: (
        <DropBadge variant="short" sblId={drop.sblId} hover="tooltip" className="cursor-help" />
      ),
    })
  if (blacklisted)
    badges.push({
      key: "blacklist",
      full: <AbuseIpdbBlacklistBadge hover="tooltip" className="cursor-help" />,
    })
  if (enabled && !check.isError)
    badges.push({
      key: "score",
      full: <AbuseIpdbBadge check={check} />,
      short: check.data && <AbuseIpdbBadge check={check} compact />,
    })
  badges.sort((a, b) => priority.indexOf(a.key) - priority.indexOf(b.key))
  const content = JSON.stringify([
    narrow,
    signals,
    decision?.type,
    decision?.scenario,
    decision?.duration,
    drop?.sblId,
    blacklisted,
    enabled,
    check.isError,
    check.data,
  ])
  return (
    <>
      {badges.length > 0 && <BadgeRows badges={badges} content={content} />}
      {enabled && check.isError && (
        <div className="flex flex-wrap items-center gap-2">
          <AbuseIpdbBadge check={check} />
        </div>
      )}
    </>
  )
}

const toggleStyle =
  "inline-flex h-6 min-w-11 shrink-0 items-center justify-center gap-0.5 rounded-lg border border-primary/30 bg-primary/10 px-2 text-xs font-medium whitespace-nowrap text-primary tabular-nums"

function BadgeRows({ badges, content }: { badges: RankedBadge[]; content: string }) {
  const id = useId()
  const box = useRef<HTMLDivElement>(null)
  const [layout, setLayout] = useState<ReturnType<typeof badgeLayout>>(null)
  const [expanded, setExpanded] = useState(false)
  const [measuring, setMeasuring] = useState(true)
  useLayoutEffect(() => {
    const root = box.current!
    let width = root.clientWidth
    const measure = () => setMeasuring(true)
    const observer = new ResizeObserver(() => {
      if (width === root.clientWidth) return
      width = root.clientWidth
      measure()
    })
    observer.observe(root)
    document.fonts.addEventListener("loadingdone", measure)
    return () => {
      observer.disconnect()
      document.fonts.removeEventListener("loadingdone", measure)
    }
  }, [])
  useLayoutEffect(() => setMeasuring(true), [content])
  useLayoutEffect(() => {
    if (!measuring) return
    const root = box.current!
    const sizes = Array.from(root.querySelectorAll("[data-variants]"), (group) => {
      const full = group.children[0].getBoundingClientRect().width
      return { full, short: group.children[1]?.getBoundingClientRect().width ?? full }
    })
    const [more, plus] = Array.from(
      root.querySelectorAll("[data-count]"),
      (el) => el.getBoundingClientRect().width,
    )
    const next = badgeLayout(
      sizes,
      root.getBoundingClientRect().width,
      parseFloat(getComputedStyle(root).columnGap),
      more,
      plus,
    )
    setLayout(next)
    if (!next) setExpanded(false)
    setMeasuring(false)
  }, [measuring])
  const folded = layout && !expanded
  const hidden = layout ? badges.length - layout.count : 0
  return (
    <div ref={box} className="relative flex flex-wrap items-center gap-1.5">
      <div id={id} className="contents" role="group" aria-label="IP badges">
        {badges
          .slice(0, folded ? layout.count : badges.length)
          .map(({ key, full, short }, index) => (
            <span
              key={key}
              className={cn("flex max-w-full", expanded && index === 0 && "w-full pr-16")}
            >
              {folded && layout.short.includes(index) && short ? short : full}
            </span>
          ))}
      </div>
      {/* Intrinsic widths include the actual icons, typefaces and record link.
        Remove the probes before paint so hidden hints never become interactive. */}
      {measuring && (
        <div inert className="invisible absolute size-0 overflow-hidden">
          {badges.map(({ key, full, short }) => (
            <div key={key} data-variants="" className="flex w-max">
              {full}
              {short}
            </div>
          ))}
          {["9 more", "+9"].map((text) => (
            <span key={text} data-count="" className={toggleStyle}>
              {text}
              <ChevronDown className="size-3.5" />
            </span>
          ))}
        </div>
      )}
      {layout && (
        <button
          type="button"
          aria-controls={id}
          aria-expanded={expanded}
          aria-label={
            expanded
              ? "Collapse badges"
              : `Show ${hidden} more ${hidden === 1 ? "badge" : "badges"} and full details`
          }
          className={cn(
            toggleStyle,
            "relative ml-auto cursor-pointer hover:bg-primary/20 focus-visible:outline-2 focus-visible:outline-ring after:absolute after:inset-x-0 after:-inset-y-2",
            expanded && "absolute top-0 right-0",
          )}
          onClick={() => setExpanded(!expanded)}
        >
          {expanded ? "Less" : layout.compact ? `+${hidden}` : `${hidden} more`}
          <ChevronDown aria-hidden className={cn("size-3.5", expanded && "rotate-180")} />
        </button>
      )}
    </div>
  )
}
