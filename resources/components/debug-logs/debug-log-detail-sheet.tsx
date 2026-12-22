/**
 * Complete record for one debug line. The raw line is copyable and splits into
 * fields when it is JSON. The parse result follows, then the access-log
 * context when the line parsed into one.
 */
import { recordFields } from "./copy-fields"
import { recordCopies, RecordCopyMenu } from "@/components/data/record-copy-menu"
import { statusBadgeClass } from "@/lib/status-badge"
import { useEffect, useRef, useState } from "react"
import { AlertTriangle, Check, Copy } from "lucide-react"
import { CountryLabel } from "@/components/country-flag"
import {
  DetailField,
  DetailSheet,
  RecordPending,
  type RecordStatus,
  useRecordWhileClosing,
} from "@/components/data/detail-sheet"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { copyText } from "@/lib/clipboard"
import { DetailIpActions, DetailIpBlock } from "@/components/ip-actions/detail-ip"
import type { AccessLogDebugEntry } from "@/lib/api"
import type { IpRowValues } from "@/lib/ip-filter-targets"
import { RawLineFieldsView } from "./raw-line-fields"

/** The linked access log's IP, or null for a line that never parsed. */
function ipValues(entry: AccessLogDebugEntry | null): IpRowValues | null {
  if (!entry?.ipAddress) return null
  return {
    ip: entry.ipAddress,
    countryCode: entry.countryCode,
    countryName: entry.countryName,
    city: entry.city,
  }
}

/** Keyed by entry, so every entry opens on Fields with a fresh copy state. */
function RawLineBlock({
  entry,
  containerRef,
}: {
  entry: AccessLogDebugEntry
  containerRef: React.RefObject<HTMLDivElement | null>
}) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">("idle")
  const [view, setView] = useState<"fields" | "raw">("fields")
  const resetTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    return () => {
      if (resetTimerRef.current) clearTimeout(resetTimerRef.current)
    }
  }, [])

  async function copyRawLine() {
    // The fallback textarea has to live inside the sheet, or its focus trap
    // steals the selection before the copy runs.
    const copied = await copyText(entry.rawLine, { container: containerRef.current })
    setCopyState(copied ? "copied" : "failed")
    // The manual-copy hint points at the raw text, so show it.
    if (!copied) setView("raw")
    // Drop any pending reset, or an earlier click's timer clears this state early.
    if (resetTimerRef.current) clearTimeout(resetTimerRef.current)
    resetTimerRef.current = setTimeout(() => setCopyState("idle"), copied ? 1500 : 4000)
  }

  const rawText = (
    <pre className="max-h-64 overflow-y-auto whitespace-pre-wrap break-all rounded-md border bg-muted/50 p-3 font-mono text-xs">
      {entry.rawLine}
    </pre>
  )
  const header = (
    <div className="flex items-center justify-between gap-3">
      <h3 id="raw-line-heading" className="text-xs font-medium text-muted-foreground">
        Raw line
      </h3>
      <div className="flex items-center gap-1">
        {entry.rawFields && (
          <TabsList
            aria-label="Raw line view"
            className="pointer-fine:group-data-horizontal/tabs:h-7"
          >
            <TabsTrigger value="fields" className="px-2 text-xs">
              Fields
            </TabsTrigger>
            <TabsTrigger value="raw" className="px-2 text-xs">
              Raw
            </TabsTrigger>
          </TabsList>
        )}
        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 pointer-coarse:h-11"
          onClick={copyRawLine}
        >
          {copyState === "copied" ? (
            <Check className="h-3.5 w-3.5" />
          ) : copyState === "failed" ? (
            <AlertTriangle className="h-3.5 w-3.5 text-amber-600 dark:text-amber-400" />
          ) : (
            <Copy className="h-3.5 w-3.5" />
          )}
          <span className="ml-1 text-xs">
            {copyState === "copied" ? "Copied" : copyState === "failed" ? "Copy failed" : "Copy"}
          </span>
        </Button>
      </div>
    </div>
  )
  const copyFailedHint = copyState === "failed" && (
    <p role="status" className="text-xs text-amber-600 dark:text-amber-400">
      Clipboard access was blocked, usually because this page is served over plain HTTP. Select the
      line below to copy it manually.
    </p>
  )

  if (!entry.rawFields) {
    return (
      <section className="space-y-2" aria-labelledby="raw-line-heading">
        {header}
        {copyFailedHint}
        {rawText}
      </section>
    )
  }
  return (
    <section aria-labelledby="raw-line-heading">
      <Tabs value={view} onValueChange={(value) => setView(value as "fields" | "raw")}>
        {header}
        {copyFailedHint}
        <TabsContent value="fields">
          <RawLineFieldsView rawFields={entry.rawFields} />
        </TabsContent>
        <TabsContent value="raw">{rawText}</TabsContent>
      </Tabs>
    </section>
  )
}

export function DebugLogDetailSheet({
  open,
  entry: liveEntry,
  status: liveStatus,
  onOpenChange,
}: {
  open: boolean
  entry: AccessLogDebugEntry | null
  status: RecordStatus
  onOpenChange: (open: boolean) => void
}) {
  const entry = useRecordWhileClosing(liveEntry, open)
  const status = useRecordWhileClosing(liveStatus, open)
  const contentRef = useRef<HTMLDivElement>(null)
  const ip = ipValues(entry)
  const title = entry ? `Debug line #${entry.id}` : "Debug line details"
  return (
    <DetailSheet
      open={open}
      onOpenChange={onOpenChange}
      historyEntry={false}
      dock={{ label: title }}
      title={title}
      description={entry ? `Captured ${new Date(entry.createdAt).toLocaleString()}` : undefined}
      footer={
        entry &&
        (ip ? (
          <DetailIpActions
            leading={recordCopies(recordFields, entry)}
            values={ip}
            onFilter={() => onOpenChange(false)}
          />
        ) : (
          <div className="flex justify-end">
            <RecordCopyMenu actions={recordCopies(recordFields, entry)} />
          </div>
        ))
      }
    >
      {!entry && <RecordPending status={status} noun="debug line" />}
      {entry && (
        <div ref={contentRef} className="space-y-6">
          {ip && <DetailIpBlock values={ip} />}
          <RawLineBlock key={entry.id} entry={entry} containerRef={contentRef} />

          <section className="space-y-1" aria-labelledby="parse-heading">
            <h3 id="parse-heading" className="text-xs font-medium text-muted-foreground">
              Parse result
            </h3>
            <dl>
              <DetailField
                label="Outcome"
                value={
                  entry.isMalformed ? (
                    <Badge className="border-transparent bg-amber-500/15 text-amber-600 dark:text-amber-400">
                      Malformed
                    </Badge>
                  ) : (
                    <Badge className="border-transparent bg-emerald-500/15 text-emerald-600 dark:text-emerald-400">
                      Parsed
                    </Badge>
                  )
                }
              />
              <DetailField label="Parse error" value={entry.parseError} mono />
              <DetailField label="Source format" value={entry.logFormat} mono />
            </dl>
          </section>

          {entry.accessLogId !== null ? (
            <section className="space-y-1" aria-labelledby="linked-log-heading">
              <h3 id="linked-log-heading" className="text-xs font-medium text-muted-foreground">
                Linked access log #{entry.accessLogId}
              </h3>
              <dl>
                <DetailField
                  label="Time"
                  value={entry.timestamp ? new Date(entry.timestamp).toLocaleString() : null}
                />
                <DetailField label="Method" value={entry.method} mono />
                <DetailField label="URL" value={entry.url} mono />
                <DetailField label="Host" value={entry.host} mono />
                <DetailField
                  label="Status"
                  value={
                    entry.statusCode == null ? null : (
                      <span className={`rounded px-1.5 ${statusBadgeClass(entry.statusCode)}`}>
                        {entry.statusCode}
                      </span>
                    )
                  }
                  mono
                />
                <DetailField
                  label="Country"
                  value={
                    entry.countryCode && (
                      <CountryLabel code={entry.countryCode} name={entry.countryName}>
                        {`${entry.countryName ?? entry.countryCode} (${entry.countryCode})`}
                      </CountryLabel>
                    )
                  }
                />
                <DetailField label="City" value={entry.city} />
                <DetailField label="User agent" value={entry.userAgent} mono />
              </dl>
            </section>
          ) : (
            <p className="rounded-md border border-dashed p-3 text-xs text-muted-foreground">
              No linked access log: this line never parsed into an access-log row.
            </p>
          )}
        </div>
      )}
    </DetailSheet>
  )
}
