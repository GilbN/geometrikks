import { createContext, memo, useContext, useMemo, type ReactNode } from "react"
import { DROP_OUTLINE_CLASS, DropMarkSrText } from "@/components/drop/drop-mark"
import { SrOnlySuffix } from "@/components/sr-only-suffix"
import { BLACKLIST_MARK_SR_TEXT, blacklistMarkTitle, canonicalIp } from "@/lib/abuseipdb"
import {
  useAbuseIpdbBlacklisted,
  useAbuseIpdbBlacklistSet,
  useBannedIps,
  useDropLists,
  useDropNetwork,
} from "@/lib/queries"
import { decisionLabel } from "@/lib/crowdsec"
import {
  dropMarkTitle,
  matchDropNetwork,
  type DropIndex,
  type DropNetworkMatch,
} from "@/lib/drop-lists"
import { cn } from "@/lib/utils"

interface IpMarksData {
  bannedIps: Map<string, string> | undefined
  dropIndex: DropIndex | undefined
  blacklist: ReadonlySet<string> | null
}

const IpMarksContext = createContext<IpMarksData | null>(null)

/**
 * Shares the banned-IP, DROP and AbuseIPDB-blacklist lookups across every
 * IpLabel inside a table so rows do not each mount their own query observers.
 */
export function IpMarksProvider({ children }: { children: ReactNode }) {
  const inherited = useContext(IpMarksContext)
  if (inherited !== null) return children
  return <IpMarksRoot>{children}</IpMarksRoot>
}

function IpMarksRoot({ children }: { children: ReactNode }) {
  const { data: bannedIps } = useBannedIps()
  const { data: dropIndex } = useDropLists()
  const blacklist = useAbuseIpdbBlacklistSet()
  const value = useMemo(
    () => ({ bannedIps, dropIndex, blacklist }),
    [bannedIps, dropIndex, blacklist],
  )
  return <IpMarksContext.Provider value={value}>{children}</IpMarksContext.Provider>
}

/** The box a decision fill or the dashed outline draws around the IP; the negative margin keeps the text in line with unmarked IPs. */
const IP_PILL_CLASS = "relative -ml-1.5 rounded-md px-1.5 py-0.5"

/** Keeps the head and tail of a long IPv6 address, about the width of an IPv4 one. */
export function shortIp(ip: string): string {
  // A mapped IPv4 address such as ::ffff:203.0.113.9 reads wrong when cut.
  return ip.length > 21 && !ip.includes(".") ? `${ip.slice(0, 12)}…${ip.slice(-7)}` : ip
}

/** The address as shown, with the whole one for screen readers when it is shortened. */
function IpText({ ip, short }: { ip: string; short: boolean }) {
  const text = short ? shortIp(ip) : ip
  if (text === ip) return ip
  return (
    <>
      <span aria-hidden="true">{text}</span>
      <span className="sr-only">{ip}</span>
    </>
  )
}

/** The same tones as the table DecisionBadge. */
function decisionTone(type: string): string {
  if (type === "ban") return "bg-destructive/10 text-destructive dark:bg-destructive/20"
  if (type === "captcha") return "bg-amber-500/10 text-amber-500 dark:bg-amber-500/20"
  return "bg-secondary text-secondary-foreground"
}

interface IpLabelProps {
  ip: string
  /** Shortens a long IPv6 address in the middle; the tooltip has all of it. */
  short?: boolean
  /** Replaces the default tooltip for the decision type. */
  title?: (decisionType: string) => string
  /** Inside the marking, before the IP, as a map popup's rank. */
  prefix?: ReactNode
  className?: string
}

function IpLabelView({
  ip,
  title,
  prefix,
  short = false,
  className,
  decision,
  dropNetwork,
  blacklisted,
}: IpLabelProps & {
  decision: string | null
  dropNetwork: DropNetworkMatch | null
  blacklisted: boolean
}) {
  const outlined = dropNetwork !== null || blacklisted
  const decisionTitle =
    decision === null ? undefined : (title?.(decision) ?? `Active CrowdSec ${decision} decision`)
  const dropTitle = dropNetwork ? dropMarkTitle(dropNetwork.sblId, decisionTitle) : decisionTitle
  const marks = blacklisted ? blacklistMarkTitle(dropTitle) : dropTitle
  const markTitle = short && shortIp(ip) !== ip ? [ip, marks].filter(Boolean).join("\n") : marks
  const listSuffixes = (
    <>
      {dropNetwork && <DropMarkSrText sblId={dropNetwork.sblId} />}
      {blacklisted && <SrOnlySuffix text={BLACKLIST_MARK_SR_TEXT} />}
    </>
  )
  if (decision === null) {
    return (
      <span
        className={cn("font-mono", outlined && [IP_PILL_CLASS, DROP_OUTLINE_CLASS], className)}
        title={markTitle}
      >
        {prefix}
        <IpText ip={ip} short={short} />
        {listSuffixes}
      </span>
    )
  }
  return (
    <span
      className={cn(
        IP_PILL_CLASS,
        "font-mono",
        decisionTone(decision),
        outlined && DROP_OUTLINE_CLASS,
        className,
      )}
      title={markTitle}
    >
      {prefix}
      <IpText ip={ip} short={short} />
      <SrOnlySuffix text={` (${decisionLabel(decision)})`} />
      {listSuffixes}
    </span>
  )
}

function IpLabelStandalone(props: IpLabelProps) {
  const { data: bannedIps } = useBannedIps()
  const dropNetwork = useDropNetwork(props.ip)
  const blacklisted = useAbuseIpdbBlacklisted(props.ip)
  return (
    <IpLabelView
      {...props}
      decision={bannedIps?.get(props.ip) ?? null}
      dropNetwork={dropNetwork}
      blacklisted={blacklisted}
    />
  )
}

/**
 * An IP in a table cell. An IP with an active CrowdSec decision takes the
 * decision badge's colours instead of carrying a separate badge, and an IP
 * in a DROP network or on AbuseIPDB's blacklist gets the dashed DROP outline
 * around it. The tooltip and screen-reader text name every mark.
 */
export const IpLabel = memo(function IpLabel(props: IpLabelProps) {
  const marks = useContext(IpMarksContext)
  if (marks === null) return <IpLabelStandalone {...props} />
  const dropNetwork = marks.dropIndex ? matchDropNetwork(marks.dropIndex, props.ip) : null
  const blacklisted = marks.blacklist?.has(canonicalIp(props.ip) ?? props.ip) ?? false
  return (
    <IpLabelView
      {...props}
      decision={marks.bannedIps?.get(props.ip) ?? null}
      dropNetwork={dropNetwork}
      blacklisted={blacklisted}
    />
  )
})
