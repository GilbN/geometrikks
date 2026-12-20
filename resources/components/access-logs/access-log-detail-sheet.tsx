/**
 * Complete record for one access-log row, opened by selecting the row.
 * Every field on the DTO is listed; missing values read "Not recorded" so
 * the list is the same shape for every request.
 */
import { recordFields } from "./copy-fields"
import { recordCopies } from "@/components/data/record-copy-menu"
import { useEffect } from "react"
import { ProxyErrorCard } from "@/components/access-logs/proxy-error-card"
import { HostIcon } from "@/components/host-icon"
import { useRecordLocation } from "@/components/ip-actions/use-record-location"
import { CountryLabel } from "@/components/country-flag"
import { DetailIpActions, DetailIpBlock } from "@/components/ip-actions/detail-ip"
import {
  DetailField,
  DetailSheet,
  RecordPending,
  type RecordStatus,
  useRecordWhileClosing,
} from "@/components/data/detail-sheet"
import { Badge } from "@/components/ui/badge"
import { formatBytes, formatDuration, type AccessLog } from "@/lib/api"
import type { IpRowValues } from "@/lib/ip-filter-targets"
import { statusBadgeClass } from "@/lib/status-badge"
import { formatDurationOrNa } from "@/lib/timing"
import { cn } from "@/lib/utils"

function ipValues(entry: AccessLog): IpRowValues {
  return {
    ip: entry.ipAddress,
    host: entry.host,
    server: entry.server,
    countryCode: entry.countryCode,
    countryName: entry.countryName,
    city: entry.city,
    asn: entry.autonomousSystemNumber,
    asOrganization: entry.autonomousSystemOrganization,
  }
}

export function AccessLogDetailSheet({
  open,
  entry: liveEntry,
  status: liveStatus,
  onOpenChange,
}: {
  open: boolean
  entry: AccessLog | null
  status: RecordStatus
  onOpenChange: (open: boolean) => void
}) {
  const entry = useRecordWhileClosing(liveEntry, open)
  const status = useRecordWhileClosing(liveStatus, open)
  const { place, locating } = useRecordLocation(open, entry)
  const id = entry?.id
  const row = () =>
    id == null ? null : document.querySelector<HTMLElement>(`[data-access-record="${id}"]`)
  // A dock restored by Back has no opener and may never have received focus.
  useEffect(() => {
    if (!open && document.activeElement === document.body) row()?.focus({ preventScroll: true })
  }, [open, id])
  const title = entry ? `Request #${entry.id}` : "Request details"
  return (
    <DetailSheet
      open={open}
      onOpenChange={onOpenChange}
      historyEntry={false}
      returnFocus={row}
      dock={{ label: title }}
      title={title}
      description={
        entry
          ? `${new Date(entry.timestamp).toLocaleString()} · ${entry.method ?? "Unknown method"}`
          : undefined
      }
      footer={
        entry && (
          <DetailIpActions
            leading={recordCopies(recordFields, entry)}
            values={ipValues(entry)}
            locationId={place?.locationId}
            muteToggle
          />
        )
      }
    >
      {!entry && <RecordPending status={status} noun="request" />}
      {entry && <DetailIpBlock locating={locating} place={place} values={ipValues(entry)} />}
      {entry && <ProxyErrorCard entry={entry} />}
      {entry && (
        <dl>
          <DetailField
            label="Status"
            value={
              <Badge
                className={cn(
                  "tabular-nums border-transparent",
                  statusBadgeClass(entry.statusCode),
                )}
              >
                HTTP {entry.statusCode}
              </Badge>
            }
          />
          <DetailField label="Time" value={new Date(entry.timestamp).toLocaleString()} />
          <DetailField label="Method" value={entry.method} mono />
          <DetailField label="URL" value={entry.url} mono />
          <DetailField
            label="Host"
            value={
              entry.host?.trim() ? (
                <span className="flex items-start gap-1.5">
                  <HostIcon host={entry.host} size={16} className="mt-0.5" />
                  <span className="min-w-0 wrap-anywhere">{entry.host}</span>
                </span>
              ) : null
            }
            mono
          />
          <DetailField label="Remote user" value={entry.remoteUser} mono />
          <DetailField label="HTTP version" value={entry.httpVersion} mono />
          <DetailField label="Bytes sent" value={formatBytes(entry.bytesSent)} />
          <DetailField label="Request time" value={formatDurationOrNa(entry.requestTime)} />
          <DetailField
            label="Upstream response"
            value={
              entry.upstreamResponseTime != null
                ? formatDuration(entry.upstreamResponseTime * 1000)
                : null
            }
          />
          <DetailField label="Referrer" value={entry.referrer} mono />
          <DetailField label="User agent" value={entry.userAgent} mono />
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
          <DetailField
            label="ASN"
            value={
              entry.autonomousSystemNumber != null ? `AS${entry.autonomousSystemNumber}` : null
            }
            mono
          />
          <DetailField label="AS organization" value={entry.autonomousSystemOrganization} />
          <DetailField label="Server" value={entry.server} mono />
          <DetailField
            label="Connection"
            value={entry.connection != null ? `*${entry.connection}` : null}
            mono
          />
          <DetailField label="Source format" value={entry.logFormat} mono />
        </dl>
      )}
    </DetailSheet>
  )
}
