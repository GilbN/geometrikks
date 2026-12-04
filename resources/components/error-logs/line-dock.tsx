/**
 * One error line, opened from its row: the message, its problem with the
 * problem's lines in the range, the request fields nginx wrote, the client,
 * the probable Access Logs request behind it, and the raw line as read.
 */
import { ArrowUpRight, FileText, ScanSearch } from "lucide-react"
import { CountryFlag } from "@/components/country-flag"
import {
  DetailField,
  DetailSheet,
  RecordPending,
  type RecordStatus,
  useRecordWhileClosing,
} from "@/components/data/detail-sheet"
import { LevelBadge } from "@/components/error-logs/level-badge"
import { clientPlace, rangeLinesText, requestText } from "@/components/error-logs/line-record"
import { SignatureText } from "@/components/error-logs/signature-text"
import { IpActionsMenu } from "@/components/ip-actions/ip-actions-menu"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { useRecordLink } from "@/hooks/use-record-link"
import type { AccessMatchRow, ErrorLogLine, ErrorLogLineRecord } from "@/lib/api"
import { accessRecordSearch } from "@/lib/error-log-links"
import { useIpInspectorActions } from "@/lib/ip-inspector"
import { formatRowTime } from "@/lib/row-time"
import { statusBadgeClass } from "@/lib/status-badge"
import { useTimeFormat } from "@/lib/table-view"
import { cn } from "@/lib/utils"

const SECTION_TITLE = "text-[11px] font-semibold tracking-[0.08em] text-muted-foreground uppercase"
const MATCH_TITLE = "Probable access log match"

function Note({ children }: { children: React.ReactNode }) {
  return <div className="mt-0.5 font-sans text-xs text-muted-foreground">{children}</div>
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
      <h3 className={SECTION_TITLE}>{MATCH_TITLE}</h3>
      <button
        type="button"
        onClick={onOpen}
        className="flex w-full min-w-0 items-center gap-2.5 rounded-lg border border-border/60 bg-muted/20 px-3 py-2.5 text-left transition-colors hover:bg-muted/40 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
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
    </section>
  )
}

export function LineDock({
  open,
  record: liveRecord,
  status: liveStatus,
  stale: liveStale,
  onOpenProblem,
  onOpenChange,
}: {
  open: boolean
  record: ErrorLogLineRecord | null
  status: RecordStatus
  /** The record on screen counts the previous range's lines, kept while the new count loads. */
  stale: boolean
  onOpenProblem: (key: string) => void
  onOpenChange: (open: boolean) => void
}) {
  const record = useRecordWhileClosing(liveRecord, open)
  const status = useRecordWhileClosing(liveStatus, open)
  const stale = useRecordWhileClosing(liveStale, open)
  const [timeFormat] = useTimeFormat()
  const recordLink = useRecordLink()
  const { open: inspect } = useIpInspectorActions()

  const line = record?.line ?? null
  const match = record?.accessMatch ?? null
  const title = line ? `Error line #${line.id}` : "Error line"
  const place = line ? clientPlace(line) : null
  const showInAccessLogs = match
    ? () => recordLink.openOnRoute("/access-logs", accessRecordSearch(match))
    : null

  const footer = line && (line.clientIp || showInAccessLogs) && (
    <div className="flex gap-2">
      {line.clientIp && (
        <Button
          variant="outline"
          size="lg"
          className="min-w-0 flex-1"
          onClick={() => inspect(line.clientIp!)}
        >
          <ScanSearch data-icon="inline-start" />
          <span className="truncate">Inspect IP</span>
        </Button>
      )}
      {showInAccessLogs && (
        <Button
          variant="outline"
          size="lg"
          className="min-w-0 flex-1"
          aria-label="Show in Access Logs"
          onClick={showInAccessLogs}
        >
          <FileText data-icon="inline-start" />
          <span className="truncate phone:hidden">Show in Access Logs</span>
          <span className="hidden truncate phone:inline">Request</span>
        </Button>
      )}
      {line.clientIp && (
        <IpActionsMenu
          footer
          muteToggle
          ip={line.clientIp}
          host={line.host}
          server={line.server}
          countryCode={line.countryCode}
          countryName={line.countryName}
          city={line.city}
          asn={line.autonomousSystemNumber}
          asOrganization={line.autonomousSystemOrganization}
        />
      )}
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
          <div className="-mx-4 -mt-4 border-b border-border/50 px-4 py-3">
            <p className="text-base break-words">{line.message}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <LevelBadge level={line.level} />
              <span>{line.logFormat} error log on</span>
              {line.server && <span className="font-mono">{line.server}</span>}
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
                    disabled={stale}
                    onClick={() => onOpenProblem(record.problem.key)}
                    className="text-left break-words text-primary underline-offset-4 hover:underline focus-visible:underline focus-visible:outline-none disabled:cursor-default disabled:text-muted-foreground disabled:no-underline"
                  >
                    <SignatureText signature={record.problem.signature} />
                  </button>
                  <Note>
                    {rangeLinesText(record.problem.lines, record.countedRange)} · first seen{" "}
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
                    </span>
                    {place && <Note>{place}</Note>}
                  </>
                )
              }
              mono
            />
            <DetailField label="Upstream" value={line.upstream} mono />
            <DetailField label="Referrer" value={line.referrer} mono />
            <DetailField label="Server" value={line.server} mono />
            <DetailField
              label="Connection"
              value={
                line.connection != null && (
                  <>
                    *{line.connection}
                    <Note>nginx's number for the client connection</Note>
                  </>
                )
              }
              mono
            />
            <DetailField label="Source format" value={line.logFormat} mono />
            <DetailField
              label="Time zone"
              value={
                <>
                  {line.sourceTimezone}
                  <Note>From the source's setting; nginx writes local time with no offset</Note>
                </>
              }
            />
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
