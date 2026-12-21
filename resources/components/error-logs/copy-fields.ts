import type {
  ErrorLogLine,
  ProblemDetail,
  ProblemSummary,
  ProblemTop,
} from "@/generated/api/types.gen"
import { scalar, type CopyField, country, codeCell } from "@/lib/copy-rows"
import { LINE_COLUMNS, firstWithMore, type LineColumn, type ProblemColumn } from "./columns"

const fields: Record<LineColumn["key"], (label: string) => CopyField<ErrorLogLine>> = {
  time: (label) => scalar("timestamp", label, true),
  level: (label) => scalar("level", label, true),
  message: (label) => scalar("message", label),
  method: (label) => scalar("method", label),
  host: (label) => scalar("host", label),
  url: (label) => scalar("url", label),
  clientIp: (label) => scalar("clientIp", label),
  upstream: (label) => scalar("upstream", label),
  server: (label) => scalar("server", label),
  logFormat: (label) => scalar("logFormat", label),
  context: (label) => scalar("context", label),
  httpVersion: (label) => scalar("httpVersion", label),
  referrer: (label) => scalar("referrer", label),
  serverName: (label) => scalar("serverName", label),
  connection: (label) => scalar("connection", label),
  pid: (label) => scalar("pid", label),
  tid: (label) => scalar("tid", label),
  sourceTimezone: (label) => scalar("sourceTimezone", label),
  country,
  city: (label) => scalar("city", label, true),
  asn: (label) => scalar("autonomousSystemNumber", label),
  asnOrganization: (label) => scalar("autonomousSystemOrganization", label),
}

export function tableFields(columns: readonly LineColumn[]) {
  return columns.map((column) => fields[column.key](column.label))
}

export const recordFields = [
  ...tableFields(LINE_COLUMNS),
  scalar<ErrorLogLine>("id", "ID"),
  scalar<ErrorLogLine>("rawLine", "Raw line"),
]

function more(count: number) {
  return count > 0 ? " +" + count : ""
}

const problemFields: Record<ProblemColumn["key"], (label: string) => CopyField<ProblemSummary>[]> =
  {
    problem: (label) => [
      scalar("level", "Level", true),
      scalar("signature", label),
      {
        label: "State",
        json: (row) => ({ state: problemState(row) }),
        cell: (row) => problemState(row) ?? "",
      },
      scalar("logFormat", "Source format"),
    ],
    trend: () => [],
    lines: (label) => [scalar("lines", label)],
    clients: (label) => [scalar("clients", label)],
    hosts: (label) => [
      {
        label,
        json: (row) => ({
          hosts: row.topHosts.map((host) => host.value),
          hostCount: row.hostCount,
        }),
        cell: (row, text) =>
          row.topHosts.map((host) => text(host.value)).join(", ") +
          more(row.hostCount - row.topHosts.length),
      },
    ],
    upstream: (label) => [
      {
        label,
        json: (row) => ({
          upstream: row.topUpstreams[0]?.value ?? null,
          upstreamCount: row.upstreamCount,
        }),
        cell: (row, text) => {
          const top = firstWithMore(row.topUpstreams, row.upstreamCount)
          return text(top.first) + more(top.more)
        },
      },
    ],
    firstSeen: (label) => [scalar("firstSeen", label, true)],
    lastSeen: (label) => [scalar("lastSeen", label, true)],
  }

function problemState(row: ProblemSummary) {
  return row.acknowledgedAt ? "acknowledged" : row.isNew ? "new" : null
}

export function problemTableFields(columns: readonly ProblemColumn[]) {
  return columns.flatMap((column) => problemFields[column.key](column.label))
}

function counts(values: ProblemTop[]) {
  return values.map((entry) => codeCell(entry.value) + " (" + entry.lines + ")").join(", ")
}

function list<K extends keyof ProblemDetail>(
  key: K,
  label: string,
  format: (values: ProblemDetail[K]) => string,
): CopyField<ProblemDetail> {
  return {
    label,
    json: (row) => ({ [key]: row[key] ?? null }),
    cell: (row) => (row[key] == null ? "" : format(row[key])),
  }
}

export const problemRecordFields: CopyField<ProblemDetail>[] = [
  scalar("signature", "Problem"),
  scalar("level", "Level", true),
  scalar("logFormat", "Source format"),
  scalar("isNew", "New"),
  scalar("acknowledgedAt", "Acknowledged", true),
  scalar("returnedAt", "Returned", true),
  scalar("firstSeen", "First seen", true),
  scalar("lastSeenInScope", "Last seen", true),
  scalar("lines", "Lines"),
  scalar("clients", "Clients"),
  list("hosts", "Hosts", counts),
  list("upstreams", "Upstreams", counts),
  list("servers", "Servers", counts),
  list("accessMatches", "Clients got", (matches) =>
    matches.map((match) => match.status + " (" + match.count + ")").join(", "),
  ),
  list("topPaths", "Top paths", counts),
  list("topClients", "Top clients", (clients) =>
    clients.map((client) => codeCell(client.ip) + " (" + client.lines + ")").join(", "),
  ),
  scalar("latestRawLine", "Latest line"),
]
