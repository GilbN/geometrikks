import type { GeoLogEntry } from "@/generated/api/types.gen"
import { scalar, type CopyField } from "@/lib/copy-rows"
import { GEO_LOG_COLUMNS, type GeoLogColumn, type GeoLogCombinedColumn } from "./columns"

const fields: Record<GeoLogColumn["key"], (label: string) => CopyField<GeoLogEntry>> = {
  city: (label) => scalar("city", label, true),
  postalCode: (label) => scalar("postalCode", label, true),
  state: (label) => scalar("state", label, true),
  countryCode: (label) => scalar("countryCode", label, true),
  countryName: (label) => scalar("countryName", label, true),
  ipAddress: (label) => scalar("ipAddress", label),
  latitude: (label) => scalar("latitude", label),
  longitude: (label) => scalar("longitude", label),
  eventCount: (label) => scalar("eventCount", label),
  lastSeen: (label) => scalar("lastSeen", label, true),
  servers: (label) => ({
    label,
    json: (row) => ({ servers: row.servers ?? null }),
    cell: (row, text) => row.servers?.map((server) => text(server)).join(", ") ?? "",
  }),
  asn: (label) => scalar("asn", label),
  asOrganization: (label) => scalar("asOrganization", label),
}

export function tableFields(columns: readonly GeoLogColumn[]) {
  return columns.map((column) => fields[column.key](column.label))
}

export function combinedTableFields(columns: readonly GeoLogCombinedColumn[]) {
  return tableFields(
    columns.flatMap((column) => {
      if (column.key !== "location") return column.fields
      // The sort menu lists Postal Code before Country, but Location shows it last.
      const postal = column.fields.find((field) => field.key === "postalCode")
      return postal ? [...column.fields.filter((field) => field !== postal), postal] : column.fields
    }),
  )
}

export const recordFields = [
  ...tableFields(GEO_LOG_COLUMNS),
  scalar<GeoLogEntry>("stateCode", "State code", true),
]
