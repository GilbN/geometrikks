import type { AccessLog } from "@/lib/api"
import { scalar, type CopyField, country } from "@/lib/copy-rows"
import { ACCESS_LOG_COLUMNS, type AccessLogColumn } from "./columns"

const fields: Record<AccessLogColumn["key"], (label: string) => CopyField<AccessLog>> = {
  timestamp: (label) => scalar("timestamp", label, true),
  statusCode: (label) => scalar("statusCode", label),
  method: (label) => scalar("method", label),
  url: (label) => scalar("url", label),
  host: (label) => scalar("host", label),
  ipAddress: (label) => scalar("ipAddress", label),
  bytesSent: (label) => scalar("bytesSent", label),
  requestTime: (label) => scalar("requestTime", label + " (s)"),
  remoteUser: (label) => scalar("remoteUser", label),
  httpVersion: (label) => scalar("httpVersion", label),
  referrer: (label) => scalar("referrer", label),
  server: (label) => scalar("server", label),
  logFormat: (label) => scalar("logFormat", label),
  userAgent: (label) => scalar("userAgent", label),
  upstreamResponseTime: (label) => scalar("upstreamResponseTime", label + " (s)"),
  country,
  city: (label) => scalar("city", label, true),
  asn: (label) => scalar("autonomousSystemNumber", label),
  asnOrganization: (label) => scalar("autonomousSystemOrganization", label),
}

export function tableFields(columns: readonly AccessLogColumn[]) {
  return columns.map((column) => fields[column.key](column.label))
}

export const recordFields = [
  ...tableFields(ACCESS_LOG_COLUMNS),
  scalar<AccessLog>("id", "ID"),
  scalar<AccessLog>("connection", "Connection"),
]
