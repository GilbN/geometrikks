/**
 * One error line, opened from its row: the message, its problem with the
 * problem's lines in the range, the request and context fields the proxy wrote,
 * the client, the matched Access Logs request behind it, and the raw line as read.
 */
import { ArrowUpRight, Copy, EllipsisVertical, FileText, ScanSearch } from "lucide-react"
import { toast } from "sonner"
import { CountryFlag } from "@/components/country-flag"
import {
  DetailField,
  DetailSheet,
  RecordPending,
  type RecordStatus,
  useRecordWhileClosing,
} from "@/components/data/detail-sheet"
import { LevelBadge } from "@/components/error-logs/level-badge"
import { lineMenuItems, type LineMenuItem } from "@/components/error-logs/line-actions"
import { clientPlace, rangeLinesText, requestText } from "@/components/error-logs/line-record"
import { FOCUS_RING, MATCH_CARD, SECTION_TITLE } from "@/components/error-logs/record-styles"
import { SignatureText } from "@/components/error-logs/signature-text"
import { CopyIpButton, IpActionsMenu, type IpAction } from "@/components/ip-actions/ip-actions-menu"
import { LocationPlaceholder, LocationPreview } from "@/components/ip-actions/location-preview"
import { useRecordLocation } from "@/components/ip-actions/use-record-location"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { useRecordLink } from "@/hooks/use-record-link"
import type { AccessMatchRow, ErrorLogLine, ErrorLogRecord, TimeRangeValue } from "@/lib/api"
import { copyText } from "@/lib/clipboard"
import { accessRecordSearch } from "@/lib/error-log-links"
import { useIpInspectorActions } from "@/lib/ip-inspector"
import { formatRowTime } from "@/lib/row-time"
import { statusBadgeClass } from "@/lib/status-badge"
import { useTimeFormat } from "@/lib/table-view"
import { cn } from "@/lib/utils"

const MENU_LABEL = "More actions"

type CopyItem = Extract<LineMenuItem, { text: string }>

async function copyLineText(item: CopyItem, source: HTMLElement) {
  // The fallback textarea has to live inside the menu or sheet, or its
  // focus trap steals the selection before the copy runs.
  const container = source.closest<HTMLElement>("[role=menu], [role=dialog]")
  if (await copyText(item.text, { container }))
    toast.success(item.kind === "copyRawLine" ? "Copied the raw line" : "Copied the message")
  else toast.error("The browser blocked the copy.")
}

/** The footer's ⋮: the copies, then, with a client, Show on map and the IP's own actions. */
function LineMenu({ line, locationId }: { line: ErrorLogLine; locationId?: number }) {
  const items = lineMenuItems(line)
  const copies = items.filter((item): item is CopyItem => "text" in item)
  if (line.clientIp && items.some((item) => item.kind === "ipActions")) {
    const leading: IpAction[] = copies.map((item) => ({
      key: item.kind,
      icon: <Copy />,
      label: item.label,
      run: (source) => void copyLineText(item, source),
    }))
    return (
      <IpActionsMenu
        footer
        muteToggle
        showOnMap={items.some((item) => item.kind === "showOnMap")}
        leading={leading}
        label={MENU_LABEL}
        ip={line.clientIp}
        locationId={locationId}
        host={line.host}
        server={line.server}
        countryCode={line.countryCode}
        countryName={line.countryName}
        city={line.city}
        asn={line.autonomousSystemNumber}
        asOrganization={line.autonomousSystemOrganization}
      />
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon-lg" title={MENU_LABEL} aria-label={MENU_LABEL}>
          <EllipsisVertical />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" collisionPadding={8} className="w-auto">
        {copies.map((item) => (
          <DropdownMenuItem
            key={item.kind}
            onSelect={(event) => void copyLineText(item, event.currentTarget as HTMLElement)}
          >
            <Copy />
            {item.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function Note({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <div className={cn("mt-0.5 font-sans text-xs text-muted-foreground", className)}>
      {children}
    </div>
  )
}

/** Under the footer's actions: a crafted URL or Referer can make nginx name another client, and the
 *  ⋮ menu's Ban and Report act on the IP the line names. */
export function ClientIpHint({ clientIp }: { clientIp: string | null }) {
  if (!clientIp) return null
  return (
    <Note className="mt-2 text-pretty">
      This IP comes from the error line. Check it against the matched access request before you ban
      or report it.
    </Note>
  )
}

function AccessMatch({
  match,
  line,
  onOpen,
}: {
  match: AccessMatchRow
  line: ErrorLogLine
  onOpen: () => void
}) {
  const [timeFormat] = useTimeFormat()
  const target = `${line.method ?? ""} ${line.host ?? match.host ?? ""}${line.url ?? ""}`.trim()
  return (
    <section className="space-y-1.5">
      <h3 className={SECTION_TITLE}>Request in Access Logs</h3>
      <button
        type="button"
        onClick={onOpen}
        className={cn(
          MATCH_CARD,
          "flex w-full min-w-0 items-center gap-2.5 text-left transition-colors hover:bg-muted/40",
          FOCUS_RING,
        )}
      >
        <Badge
          className={cn(
            "shrink-0 tabular-nums border-transparent",
            statusBadgeClass(match.statusCode),
          )}
        >
          {match.statusCode}
        </Badge>
        <span className="min-w-0 flex-1 truncate font-mono text-xs">{target}</span>
        <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
          {formatRowTime(match.timestamp, { format: timeFormat })}
        </span>
        <ArrowUpRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground" />
        <span className="sr-only">, open in Access Logs</span>
      </button>
      <Note>
        {match.matchKind === "exact" ? "Matched by nginx connection" : "Probable access log match"}
      </Note>
    </section>
  )
}

export function LineDock({
  open,
  record: liveRecord,
  status: liveStatus,
  problemCount: liveProblemCount,
  stale: liveStale,
  onOpenProblem,
  onOpenChange,
}: {
  open: boolean
  record: ErrorLogRecord | null
  status: RecordStatus
  /** The problem's lines under the page's range and filters, as the Problems dock counts them. */
  problemCount: { lines: number; countedRange: TimeRangeValue } | null
  /** The count on screen is the previous scope's, kept while the new count loads. */
  stale: boolean
  onOpenProblem: (key: string) => void
  onOpenChange: (open: boolean) => void
}) {
  const record = useRecordWhileClosing(liveRecord, open)
  const status = useRecordWhileClosing(liveStatus, open)
  const problemCount = useRecordWhileClosing(liveProblemCount, open)
  const stale = useRecordWhileClosing(liveStale, open)
  const [timeFormat] = useTimeFormat()
  const recordLink = useRecordLink()
  const { open: inspect } = useIpInspectorActions()

  const line = record?.line ?? null
  const match = record?.accessMatch ?? null
  const title = line ? `Error line #${line.id}` : "Error line"
  const { place, locating } = useRecordLocation(open, line)
  const client = line ? clientPlace(line) : null
  const showInAccessLogs = match
    ? () => recordLink.openOnRoute("/access-logs", accessRecordSearch(match))
    : null

  const footer = line && (
    <div>
      <div className="flex justify-end gap-2">
        {line.clientIp && (
          <Button
            variant="outline"
            size="lg"
            className="min-w-0 flex-1"
            onClick={() => inspect(line.clientIp!, place?.locationId)}
          >
            <ScanSearch data-icon="inline-start" />
            <span className="truncate">Inspect IP</span>
          </Button>
        )}
        {showInAccessLogs && (
          <Button variant="outline" size="lg" className="min-w-0 flex-1" onClick={showInAccessLogs}>
            <FileText data-icon="inline-start" />
            <span className="truncate phone:hidden">Show in Access Logs</span>
            <span className="hidden truncate phone:inline">
              Request<span className="sr-only"> in Access Logs</span>
            </span>
          </Button>
        )}
        <LineMenu line={line} locationId={place?.locationId} />
      </div>
      <ClientIpHint clientIp={line.clientIp} />
    </div>
  )

  return (
    <DetailSheet
      open={open}
      onOpenChange={onOpenChange}
      historyEntry={false}
      dock={{ label: title }}
      title={title}
      description={
        line ? `${new Date(line.timestamp).toLocaleString()} · ${line.level}` : undefined
      }
      footer={footer || undefined}
    >
      {!record && <RecordPending status={status} noun="error line" />}
      {record && line && (
        <div className="space-y-5">
          <div className="-mx-4 -mt-4 flex flex-col gap-2.5 border-b border-border/50 px-4 py-3 phone-side:flex-row phone-side:items-center">
            {locating ? (
              <LocationPlaceholder />
            ) : (
              place && <LocationPreview place={place} fullCountry />
            )}
            <div className="min-w-0 flex-1">
              <p className="text-base break-words">{line.message}</p>
              <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
                <LevelBadge level={line.level} />
                <span className="min-w-0 break-words">
                  {line.logFormat} error log
                  {line.server && (
                    <>
                      {" on "}
                      <span className="font-mono">{line.server}</span>
                    </>
                  )}
                </span>
              </div>
            </div>
          </div>

          <dl>
            <DetailField label="Time" value={new Date(line.timestamp).toLocaleString()} />
            <DetailField
              label="Problem"
              value={
                <>
                  <button
                    type="button"
                    aria-disabled={stale || undefined}
                    onClick={() => !stale && onOpenProblem(record.problem.key)}
                    className={cn(
                      "rounded-sm text-left break-words text-primary underline-offset-4 hover:not-aria-disabled:underline aria-disabled:cursor-default aria-disabled:text-muted-foreground",
                      FOCUS_RING,
                    )}
                  >
                    <SignatureText signature={record.problem.signature} />
                  </button>
                  <Note>
                    {problemCount
                      ? `${rangeLinesText(problemCount.lines, problemCount.countedRange)} · first seen `
                      : "First seen "}
                    {formatRowTime(record.problem.firstSeen, {
                      seconds: false,
                      format: timeFormat,
                    })}
                  </Note>
                </>
              }
            />
            <DetailField label="Request" value={requestText(line)} mono />
            <DetailField label="Host" value={line.host} mono />
            <DetailField
              label="Client"
              value={
                line.clientIp && (
                  <>
                    <span className="flex min-w-0 items-center gap-1.5">
                      <CountryFlag code={line.countryCode} name={line.countryName} standalone />
                      <span className="min-w-0 break-words">{line.clientIp}</span>
                      <CopyIpButton ip={line.clientIp} className="ml-0 shrink-0" />
                    </span>
                    {client && <Note>{client}</Note>}
                  </>
                )
              }
              mono
            />
            <DetailField label="Upstream" value={line.upstream} mono />
            <DetailField label="Referrer" value={line.referrer} mono />
            <DetailField label="Server" value={line.server} mono />
            {line.context != null && <DetailField label="Context" value={line.context} mono />}
            <DetailField
              label="Connection"
              value={
                line.connection == null ? null : (
                  <>
                    *{line.connection}
                    <Note>nginx's number for the client connection</Note>
                  </>
                )
              }
              mono
            />
            <DetailField label="Source format" value={line.logFormat} mono />
            {line.sourceTimezone != null && (
              <DetailField
                label="Time zone"
                value={
                  <>
                    {line.sourceTimezone}
                    <Note>From the source's setting; nginx writes local time with no offset</Note>
                  </>
                }
              />
            )}
          </dl>

          {match && showInAccessLogs && (
            <AccessMatch match={match} line={line} onOpen={showInAccessLogs} />
          )}

          <section className="space-y-1.5">
            <h3 className={SECTION_TITLE}>Raw line</h3>
            <pre className="rounded-md border border-border/60 bg-muted/30 p-3 font-mono text-xs break-words whitespace-pre-wrap">
              {line.rawLine}
            </pre>
          </section>
        </div>
      )}
    </DetailSheet>
  )
}
