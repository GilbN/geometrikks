import type { AccessLogDebugEntry } from "@/lib/api"
import { scalar, type CopyField, country } from "@/lib/copy-rows"
import { DEBUG_LOG_COLUMNS, type DebugLogColumn } from "./columns"

const fields: Record<DebugLogColumn["key"], (label: string) => CopyField<AccessLogDebugEntry>> = {
  createdAt: (label) => scalar("createdAt", label, true),
  isMalformed: (label) => scalar("isMalformed", label),
  parseError: (label) => scalar("parseError", label),
  logFormat: (label) => scalar("logFormat", label),
  rawLine: (label) => scalar("rawLine", label),
  statusCode: (label) => scalar("statusCode", label),
  method: (label) => scalar("method", label),
  ipAddress: (label) => scalar("ipAddress", label),
  url: (label) => scalar("url", label),
  host: (label) => scalar("host", label),
  timestamp: (label) => scalar("timestamp", label, true),
  country,
  city: (label) => scalar("city", label, true),
  userAgent: (label) => scalar("userAgent", label),
}

export function tableFields(columns: readonly DebugLogColumn[]) {
  return columns.map((column) => fields[column.key](column.label))
}

export const recordFields = [
  ...tableFields(DEBUG_LOG_COLUMNS),
  scalar<AccessLogDebugEntry>("id", "ID"),
  scalar<AccessLogDebugEntry>("accessLogId", "Access log ID"),
]
