/**
 * Builds an abuse report for one IP or the busiest IPs of an ASN, shows it
 * as plain text or CSV, and copies or downloads it. The abuse contact comes
 * from an RDAP lookup that runs only when asked for.
 */
import { useMemo, useRef, useState, type RefObject } from "react"
import {
  Check,
  Copy,
  Download,
  Loader2,
  MailWarning,
  Maximize2,
  Minimize2,
  OctagonX,
  RotateCw,
  Search,
  ShieldAlert,
} from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { AbuseIpdbBlacklistBadge } from "@/components/abuseipdb/abuseipdb-blacklist-badge"
import { ExternalLink } from "@/components/crowdsec/external-link"
import { DropBadge } from "@/components/drop/drop-badge"
import { BanIpDialog } from "@/components/security/ban-ip-dialog"
import type { AbuseContactResponse, AbuseReportResponse } from "@/generated/api/types.gen"
import {
  blacklistedAddressCount,
  blacklistNoticeHeadline,
  dropNoticeHeadline,
  errorDetail,
  formatAbuseReportCsv,
  formatAbuseReportText,
  reportDropListings,
  reportFileName,
  reportIsFor,
  titleDropBadgeKind,
  type ReportDropListings,
} from "@/lib/abuse-report"
import type { AbuseReportTarget } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { dropBanReason, dropNetworkBanOffered, sblRecordUrl } from "@/lib/drop-lists"
import { focusTarget } from "@/lib/drop-networks"
import {
  useAbuseContact,
  useAbuseIpdbBlacklistSet,
  useAbuseReport,
  useBannedRanges,
  useCrowdsecStatus,
} from "@/lib/queries"
import { useTimeRange } from "@/lib/time-range-context"
import { rangeSubtitle } from "@/lib/time-range-labels"
import { formatTs } from "@/lib/datetime"
import { cn } from "@/lib/utils"

export type AbuseReportSubject =
  | { kind: "ip"; ip: string; asn?: number | null; organization?: string | null }
  | { kind: "asn"; asn: number; organization?: string | null }

type Format = "text" | "csv"

const LINES_PER_IP = [10, 20, 50, 100, 200] as const
const MAX_IPS = [10, 25, 50, 100] as const
const DEFAULT_LINES = { ip: 50, asn: 20 } as const
const DEFAULT_MAX_IPS = 25

const asLabel = (asn: number, organization?: string | null) =>
  `AS${asn}${organization ? ` ${organization}` : ""}`

export function AbuseReportDialog({
  subject,
  open,
  onOpenChange,
  returnFocusTo,
  onClosed,
}: {
  subject: AbuseReportSubject | null
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Gets focus back on close, for a dialog opened from a menu that has closed. */
  returnFocusTo?: RefObject<HTMLElement | null>
  onClosed?: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const openChange = (next: boolean) => {
    if (!next) setExpanded(false)
    onOpenChange(next)
  }
  return (
    <Dialog open={open} onOpenChange={openChange}>
      <DialogContent
        className={cn(
          "flex flex-col gap-0 p-0",
          expanded
            ? "h-(--app-height) max-h-none w-screen max-w-none rounded-none pt-[env(safe-area-inset-top,0px)] sm:max-w-none [&>button]:top-[calc(1rem+env(safe-area-inset-top,0px))]"
            : "max-h-[90vh] sm:max-w-3xl",
        )}
        onCloseAutoFocus={(event) => {
          onClosed?.()
          if (!returnFocusTo?.current?.isConnected) return
          event.preventDefault()
          returnFocusTo.current.focus({ preventScroll: true })
        }}
        onEscapeKeyDown={(event) => {
          // The first Escape leaves full screen, the next closes the dialog.
          if (expanded) {
            event.preventDefault()
            setExpanded(false)
          }
        }}
      >
        {subject && (
          <AbuseReportBody
            key={subjectKey(subject)}
            subject={subject}
            expanded={expanded}
            onExpandedChange={setExpanded}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function subjectKey(subject: AbuseReportSubject): string {
  return subject.kind === "ip" ? `ip:${subject.ip}` : `asn:${subject.asn}`
}

function AbuseReportBody({
  subject,
  expanded,
  onExpandedChange,
}: {
  subject: AbuseReportSubject
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
}) {
  const container = useRef<HTMLDivElement>(null)
  const [scope, setScope] = useState<"ip" | "asn">(subject.kind)
  const [format, setFormat] = useState<Format>("text")
  const [linesPerIp, setLinesPerIp] = useState<number>(DEFAULT_LINES[subject.kind])
  const [maxIps, setMaxIps] = useState<number>(DEFAULT_MAX_IPS)
  const [lookups, setLookups] = useState<ReadonlySet<string>>(new Set())
  const [copied, setCopied] = useState(false)
  const { range, customRange } = useTimeRange()

  const asn = subject.asn ?? null
  const target: AbuseReportTarget =
    scope === "asn" && asn != null
      ? { kind: "asn", asn }
      : { kind: "ip", ip: subject.kind === "ip" ? subject.ip : "" }
  const targetKey = target.kind === "ip" ? `ip:${target.ip}` : `asn:${target.asn}`

  const report = useAbuseReport(target, { maxIps, linesPerIp, enabled: true })
  const blacklist = useAbuseIpdbBlacklistSet()
  const contact = useAbuseContact(target, lookups.has(targetKey))

  const data = report.data
  const text = useMemo(() => {
    if (!data) return ""
    return format === "text"
      ? formatAbuseReportText(data, contact.data)
      : formatAbuseReportCsv(data)
  }, [data, contact.data, format])

  const period =
    range === "custom" && customRange
      ? `${formatTs(customRange.from, "hourly")} to ${formatTs(customRange.to, "hourly")}`
      : rangeSubtitle(range)

  const switchScope = (next: "ip" | "asn") => {
    setScope(next)
    setLinesPerIp(DEFAULT_LINES[next])
  }

  async function copy() {
    // Inside the dialog, or its focus trap steals the fallback's selection.
    const ok = await copyText(text, { container: container.current })
    if (!ok) {
      toast.error("The browser blocked the copy. Download the report instead.")
      return
    }
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  function download() {
    if (!data) return
    const blob = new Blob([text], {
      type: format === "text" ? "text/plain;charset=utf-8" : "text/csv;charset=utf-8",
    })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement("a")
    anchor.href = url
    anchor.download = reportFileName(data, format === "text" ? "txt" : "csv")
    anchor.click()
    URL.revokeObjectURL(url)
  }

  const title = target.kind === "asn" ? asLabel(target.asn, subject.organization) : target.ip
  const loading = report.isLoading || (report.isPlaceholderData && report.isFetching)
  const targetReport =
    data && (!report.isPlaceholderData || reportIsFor(data, target)) ? data : null
  const dropListings = targetReport ? reportDropListings(targetReport) : null
  const titleDropBadge = dropListings ? titleDropBadgeKind(dropListings) : null
  const blacklistedCount =
    targetReport && blacklist ? blacklistedAddressCount(targetReport.ips, blacklist) : 0
  const blacklistHeadline = targetReport
    ? blacklistNoticeHeadline(target.kind, blacklistedCount, targetReport.ips.length)
    : null

  return (
    <div ref={container} className="flex min-h-0 min-w-0 flex-1 flex-col">
      <DialogHeader className="shrink-0 gap-1 border-b px-4 pt-4 pb-3 text-left sm:gap-2 sm:px-6 sm:pt-6 sm:pb-4">
        <DialogTitle className="pr-6 text-base leading-snug sm:text-lg">
          <MailWarning className="mr-2 inline size-4 align-[-2px] text-muted-foreground" />
          Abuse report: <span className="font-mono tracking-normal wrap-anywhere">{title}</span>
          {titleDropBadge && (
            <DropBadge
              variant="short"
              list={titleDropBadge === "asn" ? "asn-drop" : "drop"}
              showListName
              sblId={titleDropBadge === "network" ? dropListings?.dropNetwork?.sblId : undefined}
              className="ml-2 align-[2px]"
            />
          )}
          {target.kind === "ip" && blacklistedCount > 0 && (
            <AbuseIpdbBlacklistBadge variant="short" className="ml-2 align-[2px]" />
          )}
        </DialogTitle>
        <DialogDescription className="text-xs sm:text-sm">
          {period}, times in UTC.
        </DialogDescription>
      </DialogHeader>

      <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-6">
        <div className={cn("flex flex-wrap items-end gap-x-4 gap-y-3", expanded && "hidden")}>
          {subject.kind === "ip" && asn != null && (
            <div className="space-y-1.5">
              <Label>Report on</Label>
              <ToggleGroup
                type="single"
                variant="outline"
                size="sm"
                value={scope}
                onValueChange={(value) => value && switchScope(value as "ip" | "asn")}
              >
                <ToggleGroupItem value="ip">This IP</ToggleGroupItem>
                <ToggleGroupItem value="asn">All of AS{asn}</ToggleGroupItem>
              </ToggleGroup>
            </div>
          )}
          {target.kind === "asn" && (
            <div className="space-y-1.5">
              <Label htmlFor="abuse-max-ips">Addresses</Label>
              <Select value={String(maxIps)} onValueChange={(value) => setMaxIps(Number(value))}>
                <SelectTrigger id="abuse-max-ips" size="sm" className="w-32">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {MAX_IPS.map((n) => (
                    <SelectItem key={n} value={String(n)}>
                      Busiest {n}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="abuse-lines">Log lines per IP</Label>
            <Select
              value={String(linesPerIp)}
              onValueChange={(value) => setLinesPerIp(Number(value))}
            >
              <SelectTrigger id="abuse-lines" size="sm" className="w-28">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {LINES_PER_IP.map((n) => (
                  <SelectItem key={n} value={String(n)}>
                    {n}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label>Format</Label>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={format}
              onValueChange={(value) => value && setFormat(value as Format)}
            >
              <ToggleGroupItem value="text">Text</ToggleGroupItem>
              <ToggleGroupItem value="csv">CSV</ToggleGroupItem>
            </ToggleGroup>
          </div>
        </div>

        {!expanded && dropListings && <DropNotice listings={dropListings} />}

        {!expanded && blacklistHeadline && <BlacklistNotice headline={blacklistHeadline} />}

        {!expanded && (
          <ContactPanel
            target={target}
            contact={contact.data}
            requested={lookups.has(targetKey)}
            loading={contact.isFetching}
            error={contact.isError ? errorDetail(contact.error, "The RDAP lookup failed.") : null}
            onLookup={() =>
              lookups.has(targetKey)
                ? void contact.refetch()
                : setLookups(new Set(lookups).add(targetKey))
            }
          />
        )}

        {!expanded && data && !report.isPlaceholderData && <ReportNotes report={data} />}

        <p className="flex gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-xs text-muted-foreground">
          <ShieldAlert className="mt-px size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span>
            The report leaves out your server names, Host headers, referrers and manual ban reasons.
            In paths and user agents it tries to strip the hostnames you serve, your public address
            and any server name with a dot. It also tries to strip credentials such as API keys from
            paths. It can miss some, so read it before you send it.
          </span>
        </p>

        <div className={cn("flex flex-col gap-1.5", expanded && "min-h-0 flex-1")}>
          {data && (
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-medium text-muted-foreground">Preview</span>
              <span className="flex items-center gap-1">
                {loading && (
                  <Loader2
                    className="size-3.5 animate-spin text-muted-foreground"
                    aria-label="Updating"
                  />
                )}
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 gap-1.5 px-2 text-xs"
                  onClick={() => onExpandedChange(!expanded)}
                >
                  {expanded ? (
                    <Minimize2 className="size-3.5" />
                  ) : (
                    <Maximize2 className="size-3.5" />
                  )}
                  {expanded ? "Exit full screen" : "Full screen"}
                </Button>
              </span>
            </div>
          )}
          {report.isError && !data ? (
            <div className="flex items-center gap-3 text-sm text-destructive">
              {errorDetail(report.error, "Could not build the report.")}
              <Button
                size="sm"
                variant="outline"
                className="h-7 gap-1.5 px-2 text-xs"
                onClick={() => void report.refetch()}
              >
                <RotateCw className="size-3" />
                Retry
              </Button>
            </div>
          ) : !data ? (
            <div className="relative">
              <Skeleton className="h-72 w-full" />
              <div
                role="status"
                className="absolute inset-0 flex items-center justify-center gap-2 text-sm text-muted-foreground"
              >
                <Loader2 className="size-4 animate-spin" />
                Building the report…
              </div>
            </div>
          ) : (
            <pre
              aria-label="Report preview"
              className={cn(
                "overflow-auto rounded-md border bg-muted/40 p-3 font-mono text-[11px] leading-relaxed whitespace-pre",
                expanded ? "min-h-0 flex-1 text-xs" : "h-[min(18rem,45vh)]",
                loading && "opacity-50",
              )}
            >
              {text}
            </pre>
          )}
        </div>
      </div>

      <DialogFooter className="shrink-0 flex-row justify-end border-t px-4 py-3 *:flex-1 sm:px-6 sm:py-4 sm:*:flex-none">
        <Button variant="outline" onClick={download} disabled={!data || loading}>
          <Download data-icon="inline-start" />
          Download .{format === "text" ? "txt" : "csv"}
        </Button>
        <Button onClick={() => void copy()} disabled={!data || loading}>
          {copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
          {copied ? "Copied" : "Copy"}
        </Button>
      </DialogFooter>
    </div>
  )
}

/** Networks an ASN report's DROP notice links; the report text names the rest. */
const NOTICE_NETWORKS = 4

/** Says the target is on a DROP list, links its SBL records, and offers the network ban. */
function DropNotice({ listings }: { listings: ReportDropListings }) {
  const { dropNetwork, asnDropAsn, addressNetworks } = listings
  const { data: status } = useCrowdsecStatus()
  const banAvailable = status?.writeEnabled === true && dropNetwork !== null
  const bannedRanges = useBannedRanges(banAvailable)
  const [banDialogOpen, setBanDialogOpen] = useState(false)
  const banButtonRef = useRef<HTMLButtonElement>(null)
  const noticeRef = useRef<HTMLDivElement>(null)
  // A successful ban refetches the banned ranges and unmounts the ban link
  // before the dialog closes, so focus falls back to the notice.
  const returnFocusTo = useMemo<RefObject<HTMLElement | null>>(
    () => ({
      get current() {
        return focusTarget([banButtonRef.current, noticeRef.current])
      },
    }),
    [],
  )
  const headline = dropNoticeHeadline(listings)
  if (headline === null) return null
  const banShown = banAvailable && dropNetworkBanOffered(dropNetwork.cidr, bannedRanges)
  const onDrop = dropNetwork !== null || addressNetworks.length > 0
  const lists = onDrop && asnDropAsn !== null ? "These lists hold" : "The list holds"
  const moreNetworks = addressNetworks.length - NOTICE_NETWORKS
  return (
    <div
      ref={noticeRef}
      tabIndex={-1}
      className="flex gap-2 rounded-md border border-destructive/45 bg-destructive/10 px-3 py-2 text-xs outline-none focus-visible:ring-[3px] focus-visible:ring-ring/50"
    >
      <OctagonX aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
      <div className="@container/drop-notice min-w-0 flex-1 space-y-1">
        <p className="font-semibold text-destructive">{headline}</p>
        <p>
          {lists} networks that are hijacked or run by spam and cybercrime operations. The abuse
          contact below may belong to the same people, so a report there may go nowhere. If the
          address block is leased, the contact may be the leasing company, which can act on it.
        </p>
        {addressNetworks.length > 0 && (
          <p className="flex flex-wrap items-center gap-x-3">
            {addressNetworks.slice(0, NOTICE_NETWORKS).map((network) => (
              <span key={network.cidr} className="inline-flex items-center gap-1.5">
                <ExternalLink href={sblRecordUrl(network.sblId)} className="pointer-coarse:min-h-8">
                  View {network.sblId}
                </ExternalLink>
                <span className="font-mono text-muted-foreground">{network.cidr}</span>
              </span>
            ))}
            {moreNetworks > 0 && (
              <span className="text-muted-foreground">and {moreNetworks} more in the report</span>
            )}
          </p>
        )}
        {dropNetwork && (
          <p className="flex flex-wrap items-center gap-x-2">
            <ExternalLink href={sblRecordUrl(dropNetwork.sblId)} className="pointer-coarse:min-h-8">
              View {dropNetwork.sblId}
            </ExternalLink>
            {banShown && (
              <>
                <span aria-hidden className="text-muted-foreground @max-[16rem]/drop-notice:hidden">
                  ·
                </span>
                <button
                  ref={banButtonRef}
                  type="button"
                  className="underline-offset-2 hover:underline pointer-coarse:min-h-8"
                  onClick={() => setBanDialogOpen(true)}
                >
                  Ban DROP network…
                </button>
              </>
            )}
          </p>
        )}
      </div>
      {dropNetwork && (
        <BanIpDialog
          open={banDialogOpen}
          onOpenChange={setBanDialogOpen}
          initialIp={dropNetwork.cidr}
          initialReason={dropBanReason(dropNetwork.sblId)}
          returnFocusTo={returnFocusTo}
        />
      )}
    </div>
  )
}

/** Says the report's addresses are on AbuseIPDB's blacklist, which the report text must not repeat. */
function BlacklistNotice({ headline }: { headline: string }) {
  return (
    <div className="flex gap-2 rounded-md border border-destructive/45 bg-destructive/10 px-3 py-2 text-xs">
      <ShieldAlert aria-hidden className="mt-px size-3.5 shrink-0 text-destructive" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="font-semibold text-destructive">{headline}</p>
        <p>AbuseIPDB forbids republishing its blacklist, so the report text leaves this out.</p>
      </div>
    </div>
  )
}

function ContactPanel({
  target,
  contact,
  requested,
  loading,
  error,
  onLookup,
}: {
  target: AbuseReportTarget
  contact: AbuseContactResponse | undefined
  requested: boolean
  loading: boolean
  error: string | null
  onLookup: () => void
}) {
  const what = target.kind === "ip" ? "address" : "AS number"
  if (!contact) {
    return (
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border border-dashed px-3 py-2 text-xs text-muted-foreground">
        <Button
          size="sm"
          variant="outline"
          className="h-7 gap-1.5 px-2 text-xs"
          disabled={loading}
          onClick={onLookup}
        >
          {loading ? <Loader2 className="size-3 animate-spin" /> : <Search className="size-3" />}
          {requested && error ? "Try again" : "Find abuse contact"}
        </Button>
        {error ? (
          <span className="text-destructive">{error}</span>
        ) : (
          <span>Asks the regional registry over RDAP. Only the {what} leaves this server.</span>
        )}
      </div>
    )
  }
  const holder = [contact.name, contact.cidrs.join(", ")].filter(Boolean).join(" · ")
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-md border px-3 py-2 text-xs">
      <span className="text-muted-foreground">Abuse contact</span>
      {contact.abuseEmails.length ? (
        contact.abuseEmails.map((email) => <EmailChip key={email} email={email} />)
      ) : (
        <span className="text-amber-600 dark:text-amber-400">
          The registry record lists no abuse email.
        </span>
      )}
      {holder && <span className="text-muted-foreground">{holder}</span>}
      <ExternalLink href={contact.rdapUrl}>RDAP record ({contact.registry})</ExternalLink>
    </div>
  )
}

function EmailChip({ email }: { email: string }) {
  const anchor = useRef<HTMLSpanElement>(null)
  const [copied, setCopied] = useState(false)
  async function copy() {
    const ok = await copyText(email, { container: anchor.current })
    setCopied(ok)
    if (ok) setTimeout(() => setCopied(false), 1500)
  }
  return (
    <span ref={anchor} className="inline-flex items-center gap-1 font-mono">
      {email}
      <Button
        variant="ghost"
        size="icon"
        className="size-6"
        onClick={() => void copy()}
        aria-label={`Copy ${email}`}
      >
        {copied ? <Check className="size-3" /> : <Copy className="size-3" />}
      </Button>
    </span>
  )
}

function ReportNotes({ report }: { report: AbuseReportResponse }) {
  const notes: string[] = []
  if (report.target.kind === "asn") {
    notes.push(
      report.ipCount > report.ips.length
        ? `The ${report.ips.length} busiest of ${report.ipCount.toLocaleString()} addresses, ${report.totalRequests.toLocaleString()} requests in all.`
        : `${report.ipCount.toLocaleString()} addresses, ${report.totalRequests.toLocaleString()} requests.`,
    )
  }
  if (report.totalRequests === 0) notes.push("The access logs hold no requests for this range.")
  if (report.redactions > 0) {
    notes.push(
      `The report redacts hostnames, addresses or credentials in ${report.redactions.toLocaleString()} ${report.redactions === 1 ? "place" : "places"}.`,
    )
  }
  const warning =
    report.crowdsec.status !== "ok" && report.crowdsec.status !== "disabled"
      ? report.crowdsec.message
      : null
  if (!notes.length && !warning) return null
  return (
    <div className="space-y-0.5 text-xs text-muted-foreground">
      {notes.length > 0 && <p>{notes.join(" ")}</p>}
      {warning && <p className="text-amber-600 dark:text-amber-400">{warning}</p>}
    </div>
  )
}

/** Opens the dialog for one IP from the inspector footer. */
export function AbuseReportButton({ subject }: { subject: AbuseReportSubject }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button
        size="icon-lg"
        variant="outline"
        onClick={() => setOpen(true)}
        aria-label="Abuse report"
        title="Abuse report"
      >
        <MailWarning />
      </Button>
      <AbuseReportDialog subject={subject} open={open} onOpenChange={setOpen} />
    </>
  )
}

/** One dialog shared by a table's rows: `openFor` picks the subject. */
export function useAbuseReportDialog() {
  const [open, setOpen] = useState(false)
  const [subject, setSubject] = useState<AbuseReportSubject | null>(null)
  const openFor = (next: AbuseReportSubject) => {
    setSubject(next)
    setOpen(true)
  }
  // The subject outlives the close so the body stays put while the dialog animates out.
  const dialog = <AbuseReportDialog subject={subject} open={open} onOpenChange={setOpen} />
  return { openFor, dialog }
}

/** The row button that opens a shared dialog for an ASN. */
export function AsnReportButton({
  asn,
  organization,
  onOpen,
}: {
  asn: number
  organization?: string | null
  onOpen: (subject: AbuseReportSubject) => void
}) {
  const label = `Abuse report for AS${asn}`
  return (
    <Button
      variant="ghost"
      size="icon"
      className="size-7 text-muted-foreground hover:text-foreground"
      onClick={() => onOpen({ kind: "asn", asn, organization })}
      aria-label={label}
      title={label}
    >
      <MailWarning className="size-3.5" />
    </Button>
  )
}
