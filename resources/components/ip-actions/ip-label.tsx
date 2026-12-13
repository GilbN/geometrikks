import { createContext, Fragment, memo, useContext, useMemo, type ReactNode } from "react"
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
import { DecisionIcon } from "@/components/status-marks"
import { decisionLabel } from "@/lib/crowdsec"
import { decisionMark } from "@/lib/color-vision"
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
function IpText({ ip, short, wrap }: Pick<IpLabelProps, "ip" | "short" | "wrap">) {
  if (wrap && !short && ip.includes(":")) {
    return ip.split(/(?<=:)(?!:)/).map((group, index) => (
      <Fragment key={index}>
        {index > 0 && <wbr />}
        {group}
      </Fragment>
    ))
  }
  const text = short ? shortIp(ip) : ip
  if (text === ip) return ip
  return (
    <>
      <span aria-hidden="true">{text}</span>
      <span className="sr-only">{ip}</span>
    </>
  )
}

interface IpLabelProps {
  /** When adjacent columns show membership from a snapshot, live marks can disagree. */
  plain?: boolean
  ip: string
  /** Shortens a long IPv6 address in the middle; the tooltip has all of it. */
  short?: boolean
  /** Prefer breaks between IPv6 groups when space is tight. */
  wrap?: boolean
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
  wrap,
  className,
  decision,
  dropNetwork,
  blacklisted,
}: IpLabelProps & {
  decision: string | null
  dropNetwork: DropNetworkMatch | null
  blacklisted: boolean
}) {
  const address = <IpText ip={ip} short={short} wrap={wrap} />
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
        className={cn(
          "font-mono",
          wrap && "[overflow-wrap:anywhere]",
          outlined && [IP_PILL_CLASS, DROP_OUTLINE_CLASS],
          className,
        )}
        title={markTitle}
      >
        {prefix}
        {address}
        {listSuffixes}
      </span>
    )
  }
  const custom = decisionMark(decision) === "other"
  return (
    <span
      data-decision={custom ? undefined : decision}
      className={cn(
        IP_PILL_CLASS,
        // A 100% cap loses the negative margin in a shrink-to-fit button and wraps the last digit.
        "inline-flex min-w-0 items-center align-middle font-mono",
        wrap && "[overflow-wrap:anywhere]",
        custom && "bg-secondary text-secondary-foreground",
        outlined && DROP_OUTLINE_CLASS,
        outlined && !custom && "outline-offset-1",
        className,
      )}
      title={markTitle}
    >
      {prefix}
      <DecisionIcon type={decision} className="mr-1 size-3 shrink-0" />
      <span className={short ? "truncate" : "min-w-0 overflow-hidden text-ellipsis"}>
        {address}
      </span>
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
  if (props.plain)
    return <IpLabelView {...props} decision={null} dropNetwork={null} blacklisted={false} />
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
