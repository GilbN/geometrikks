/**
 * Complete record for one grouped geo-events row (a location plus an IP),
 * opened by selecting the row.
 */
import { recordFields } from "./copy-fields"
import { recordCopies } from "@/components/data/record-copy-menu"
import { CountryLabel } from "@/components/country-flag"
import { DetailIpActions, DetailIpBlock } from "@/components/ip-actions/detail-ip"
import {
  DetailField,
  DetailSheet,
  RecordPending,
  type RecordStatus,
  useRecordWhileClosing,
} from "@/components/data/detail-sheet"
import type { GeoLogEntry } from "@/generated/api/types.gen"
import { formatNumber, type CustomTimeRange } from "@/lib/api"
import { canPreview } from "@/lib/ip-locations"
import type { IpRowValues } from "@/lib/ip-filter-targets"

function ipValues(entry: GeoLogEntry): IpRowValues {
  return {
    ip: entry.ipAddress,
    countryCode: entry.countryCode,
    countryName: entry.countryName,
    city: entry.city,
    asn: entry.asn,
    asOrganization: entry.asOrganization,
  }
}

export function GeoLogDetailSheet({
  open,
  entry: liveEntry,
  recordWindow: liveWindow,
  status: liveStatus,
  onOpenChange,
}: {
  open: boolean
  entry: GeoLogEntry | null
  recordWindow: CustomTimeRange | null
  status: RecordStatus
  onOpenChange: (open: boolean) => void
}) {
  const entry = useRecordWhileClosing(liveEntry, open)
  const status = useRecordWhileClosing(liveStatus, open)
  const interval = useRecordWhileClosing(liveWindow, open)
  const recordWindow = interval ? { from: interval.from, to: interval.to } : undefined
  const title = (entry && (entry.city || entry.countryName)) || "Location details"
  return (
    <DetailSheet
      open={open}
      onOpenChange={onOpenChange}
      historyEntry={false}
      dock={{ label: title }}
      title={title}
      description={
        entry ? `${formatNumber(entry.eventCount)} events · ${entry.ipAddress}` : undefined
      }
      footer={
        entry && (
          <DetailIpActions
            leading={recordCopies(recordFields, entry)}
            values={ipValues(entry)}
            muteToggle
            locationId={entry.locationId}
            recordWindow={recordWindow}
          />
        )
      }
    >
      {!entry && <RecordPending status={status} noun="location" />}
      {entry && (
        <DetailIpBlock
          values={ipValues(entry)}
          place={canPreview(entry) ? entry : undefined}
          recordWindow={recordWindow}
        />
      )}
      {entry && (
        <dl>
          <DetailField label="City" value={entry.city} />
          <DetailField label="Postal code" value={entry.postalCode} mono />
          <DetailField label="State" value={entry.state} />
          <DetailField label="State code" value={entry.stateCode} mono />
          <DetailField
            label="Country"
            value={
              <CountryLabel code={entry.countryCode} name={entry.countryName}>
                {`${entry.countryName} (${entry.countryCode})`}
              </CountryLabel>
            }
          />
          <DetailField
            label="ASN"
            value={
              entry.asn != null
                ? `AS${entry.asn}${entry.asOrganization ? ` ${entry.asOrganization}` : ""}`
                : null
            }
            mono
          />
          <DetailField label="Request count" value={formatNumber(entry.eventCount)} />
          <DetailField
            label="Last seen"
            value={entry.lastSeen ? new Date(entry.lastSeen).toLocaleString() : null}
          />
          <DetailField label="Latitude" value={entry.latitude.toFixed(4)} mono />
          <DetailField label="Longitude" value={entry.longitude.toFixed(4)} mono />
          <DetailField
            label="Servers"
            value={entry.servers.length ? entry.servers.join(", ") : null}
            mono
          />
        </dl>
      )}
    </DetailSheet>
  )
}
