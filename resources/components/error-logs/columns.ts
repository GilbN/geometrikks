/**
 * Column metadata and cell text for the Error Logs tables. Pure, so the tests
 * read it without rendering; problems-table.tsx and lines-table.tsx draw the cells.
 */
import { sortOptions, type SortKind } from "@/components/data/sort-options"
import type { ViewMenuField } from "@/components/data/table-view-menu"
import type { ProblemTop } from "@/generated/api/types.gen"
import type { RenamedColumnKeys, VisibilityColumn } from "@/lib/column-visibility"
import type { LineSort, ProblemSort } from "@/lib/error-logs-search"
import { formatRowTime } from "@/lib/row-time"
import type { ColumnLayout, TimeFormat } from "@/lib/table-view"

export type ProblemColumnKey =
  | "problem"
  | "trend"
  | "lines"
  | "clients"
  | "hosts"
  | "upstream"
  | "firstSeen"
  | "lastSeen"

export interface ProblemColumn {
  key: ProblemColumnKey
  /** The trend column takes the range's name, such as "Last 7 days". */
  label: string
  grow?: boolean
  width?: string
  align?: "right"
  sort?: ProblemSort
  defaultVisible: boolean
  /** Left out beside a docked record when the table lacks the room, as the mockup does. */
  wideOnly?: boolean
  /** The room the column needs, padding included. Content-sized columns give their widest text. */
  minRem: number
}

export const PROBLEM_COLUMNS: readonly ProblemColumn[] = [
  { key: "problem", label: "Problem", grow: true, defaultVisible: true, minRem: 32 },
  { key: "trend", label: "Trend", width: "9.5rem", defaultVisible: true, minRem: 9.5 },
  {
    key: "lines",
    label: "Lines",
    align: "right",
    sort: "lines",
    defaultVisible: true,
    minRem: 5,
  },
  {
    key: "clients",
    label: "Clients",
    align: "right",
    wideOnly: true,
    defaultVisible: true,
    minRem: 5,
  },
  {
    key: "hosts",
    label: "Hosts",
    width: "12rem",
    wideOnly: true,
    defaultVisible: true,
    minRem: 12,
  },
  {
    key: "upstream",
    label: "Upstream",
    width: "10rem",
    wideOnly: true,
    defaultVisible: true,
    minRem: 10,
  },
  { key: "firstSeen", label: "First seen", wideOnly: true, defaultVisible: true, minRem: 8 },
  { key: "lastSeen", label: "Last seen", sort: "lastSeen", defaultVisible: true, minRem: 7 },
]

/** The View menu's fields: the Problem column always shows. */
export const PROBLEM_VIEW_FIELDS: readonly ViewMenuField[] = PROBLEM_COLUMNS.filter(
  (column) => column.key !== "problem",
)

interface LayoutColumn {
  key: string
  wideOnly?: boolean
  minRem: number
}

export interface DockedColumnInput {
  visible: ReadonlySet<string>
  docked: boolean
  cramped: boolean
}

/** The columns on screen: the one that always shows, those the user keeps, less the
 *  secondary ones beside a docked record when the table is too narrow for them. Undocked, a
 *  narrow table scrolls instead. */
function shownColumns<C extends LayoutColumn>(
  columns: readonly C[],
  always: C["key"],
  { visible, docked, cramped }: DockedColumnInput,
): readonly C[] {
  return columns.filter(
    (column) =>
      (column.key === always || visible.has(column.key)) && !(docked && cramped && column.wideOnly),
  )
}

export function problemColumns(layout: DockedColumnInput): readonly ProblemColumn[] {
  return shownColumns(PROBLEM_COLUMNS, "problem", layout)
}

/** The width a table needs for these columns before it scrolls sideways: the main text
 *  column's minimum plus every other column on screen. */
export function tableMinRem(columns: readonly { minRem: number }[]): number {
  return columns.reduce((total, column) => total + column.minRem, 0)
}

export type LineColumnKey =
  | "time"
  | "level"
  | "message"
  | "method"
  | "host"
  | "url"
  | "clientIp"
  | "upstream"
  | "server"
  | "logFormat"
  | "context"
  | "httpVersion"
  | "referrer"
  | "serverName"
  | "connection"
  | "pid"
  | "tid"
  | "sourceTimezone"
  | "country"
  | "city"
  | "asn"
  | "asnOrganization"

export interface LineColumn extends VisibilityColumn {
  key: LineColumnKey
  label: string
  grow?: boolean
  /** A fixed width, so a long value truncates instead of widening the table. */
  width?: string
  align?: "right"
  sortField?: LineSort
  sortKind?: SortKind
  wideOnly?: boolean
  /** The room the column needs, padding included. */
  minRem: number
}

export const LINE_COLUMNS: readonly LineColumn[] = [
  {
    key: "time",
    label: "Time",
    sortField: "timestamp",
    sortKind: "time",
    defaultVisible: true,
    minRem: 9,
  },
  { key: "level", label: "Level", sortField: "level", defaultVisible: true, minRem: 4.5 },
  { key: "message", label: "Message", grow: true, defaultVisible: true, minRem: 17 },
  { key: "method", label: "Method", sortField: "method", defaultVisible: true, minRem: 5.5 },
  { key: "host", label: "Host", grow: true, sortField: "host", defaultVisible: true, minRem: 11 },
  { key: "url", label: "URL", grow: true, sortField: "url", defaultVisible: true, minRem: 12 },
  { key: "clientIp", label: "IP", sortField: "clientIp", defaultVisible: true, minRem: 11 },
  {
    key: "upstream",
    label: "Upstream",
    width: "9rem",
    sortField: "upstream",
    defaultVisible: true,
    minRem: 9,
  },
  {
    key: "server",
    label: "Server",
    width: "6rem",
    sortField: "server",
    wideOnly: true,
    defaultVisible: true,
    minRem: 6,
  },
  {
    key: "logFormat",
    label: "Source format",
    width: "8rem",
    defaultVisible: false,
    minRem: 8,
  },
  {
    key: "context",
    label: "Context",
    width: "10rem",
    defaultVisible: false,
    minRem: 10,
  },
  { key: "httpVersion", label: "HTTP ver", defaultVisible: false, minRem: 5.5 },
  { key: "referrer", label: "Referrer", grow: true, defaultVisible: false, minRem: 9 },
  {
    key: "serverName",
    label: "Server block",
    width: "10rem",
    defaultVisible: false,
    minRem: 10,
  },
  {
    key: "connection",
    label: "Connection",
    align: "right",
    defaultVisible: false,
    minRem: 7,
  },
  { key: "pid", label: "PID", align: "right", defaultVisible: false, minRem: 4.5 },
  { key: "tid", label: "TID", align: "right", defaultVisible: false, minRem: 4.5 },
  {
    key: "sourceTimezone",
    label: "Time zone",
    width: "9rem",
    defaultVisible: false,
    minRem: 9,
  },
  { key: "country", label: "Country", defaultVisible: false, minRem: 5.5 },
  { key: "city", label: "City", width: "8rem", defaultVisible: false, minRem: 8 },
  { key: "asn", label: "ASN", defaultVisible: false, minRem: 6 },
  {
    key: "asnOrganization",
    label: "AS organization",
    width: "11rem",
    defaultVisible: false,
    minRem: 11,
  },
]

/** Saved layouts from before Lines split Request and Client into individual fields. */
export const LINE_RENAMED_COLUMN_KEYS: RenamedColumnKeys = {
  client: "clientIp",
  request: ["method", "host", "url"],
}

/** The View menu's fields: the Message column always shows. */
export const LINE_VIEW_FIELDS: readonly ViewMenuField[] = LINE_COLUMNS.filter(
  (column) => column.key !== "message",
)

export const LINE_SORT_OPTIONS = sortOptions(LINE_COLUMNS)

/** A rendered column in either Combined or Separate layout. */
export interface LineDisplayColumn {
  key: LineColumnKey | "request" | "client" | "location"
  label: string
  /** The visible fields this column draws, in render order. */
  fields: readonly LineColumn[]
  grow?: boolean
  width?: string
  align?: "right"
  wideOnly?: boolean
  minRem: number
}

const COMBINED_GROUPS: readonly {
  key: "request" | "client" | "location"
  label: string
  fields: readonly LineColumnKey[]
  grow?: boolean
  width?: string
  minRem: number
}[] = [
  {
    key: "request",
    label: "Request",
    fields: ["method", "host", "url"],
    grow: true,
    minRem: 14,
  },
  { key: "client", label: "Client", fields: ["clientIp"], minRem: 11 },
  { key: "location", label: "Location", fields: ["city", "country"], width: "9rem", minRem: 9 },
]

const COMBINED_ORDER: readonly (LineColumnKey | "request" | "client" | "location")[] = [
  "time",
  "level",
  "message",
  "request",
  "client",
  "location",
  "upstream",
  "server",
]

const COMBINED_WIDTHS: Partial<Record<LineColumnKey, string>> = { referrer: "9rem" }

export function combinedLineColumns(shown: readonly LineColumn[]): readonly LineDisplayColumn[] {
  const byField = new Map(shown.map((column) => [column.key, column]))
  const grouped = new Set<LineColumnKey>(COMBINED_GROUPS.flatMap((group) => group.fields))
  const byKey = new Map<string, LineDisplayColumn>()
  for (const group of COMBINED_GROUPS) {
    const fields = group.fields.flatMap((key) => byField.get(key) ?? [])
    if (fields.length) byKey.set(group.key, { ...group, fields })
  }
  for (const column of shown) {
    if (grouped.has(column.key)) continue
    const width = COMBINED_WIDTHS[column.key] ?? column.width
    byKey.set(column.key, {
      key: column.key,
      label: column.label,
      fields: [column],
      grow: COMBINED_WIDTHS[column.key] ? false : column.grow,
      width,
      align: column.align,
      wideOnly: column.wideOnly,
      minRem: column.minRem,
    })
  }
  const first = COMBINED_ORDER.flatMap((key) => byKey.get(key) ?? [])
  const rest = [...byKey.values()].filter((column) => !COMBINED_ORDER.includes(column.key))
  return [...first, ...rest]
}

export function lineDisplayColumns(
  input: DockedColumnInput,
  layout: ColumnLayout = "combined",
): readonly LineDisplayColumn[] {
  const shown = shownColumns(LINE_COLUMNS, "message", input)
  if (layout === "combined") return combinedLineColumns(shown)
  return shown.map((column) => ({
    key: column.key,
    label: column.label,
    fields: [column],
    grow: column.grow,
    width: column.width,
    align: column.align,
    wideOnly: column.wideOnly,
    minRem: column.minRem,
  }))
}

export const BEFORE_RANGE = "before this range"

export function firstSeenText(
  firstSeen: string,
  rangeStartMs: number,
  format: TimeFormat,
  now: Date = new Date(),
): string {
  if (Date.parse(firstSeen) < rangeStartMs) return BEFORE_RANGE
  return formatRowTime(firstSeen, { now, seconds: false, format })
}

const MINUTE_MS = 60_000
const HOUR_MS = 3_600_000
const DAY_MS = 86_400_000

/** "just now", "12 min ago", "33 h ago", then days from two days on. */
export function lastSeenText(lastSeen: string, now: number = Date.now()): string {
  const elapsed = Math.max(0, now - Date.parse(lastSeen))
  if (elapsed < MINUTE_MS) return "just now"
  if (elapsed < HOUR_MS) return `${Math.floor(elapsed / MINUTE_MS)} min ago`
  if (elapsed < 2 * DAY_MS) return `${Math.floor(elapsed / HOUR_MS)} h ago`
  return `${Math.floor(elapsed / DAY_MS)} days ago`
}

/** The top value of a list, and how many other values there are in all. */
export function firstWithMore(
  top: readonly ProblemTop[],
  total: number,
): { first: string | null; more: number } {
  const first = top[0]?.value ?? null
  return { first, more: first === null ? 0 : Math.max(0, total - 1) }
}

/** An upstream origin as the tables show it, without its scheme. */
export function upstreamLabel(origin: string): string {
  return origin.replace(/^[a-z][a-z0-9+.-]*:\/\//i, "")
}
