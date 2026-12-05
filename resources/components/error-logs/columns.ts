/**
 * Column metadata and cell text for the Error Logs tables. Pure, so the tests
 * read it without rendering; problems-table.tsx and lines-table.tsx draw the cells.
 */
import { sortOptions, type SortKind } from "@/components/data/sort-options"
import type { ViewMenuField } from "@/components/data/table-view-menu"
import type { ProblemTop } from "@/generated/api/types.gen"
import type { LineSort, ProblemSort } from "@/lib/error-logs-search"
import { formatRowTime } from "@/lib/row-time"
import type { TimeFormat } from "@/lib/table-view"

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

export interface ColumnLayout {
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
  { visible, docked, cramped }: ColumnLayout,
): readonly C[] {
  return columns.filter(
    (column) =>
      (column.key === always || visible.has(column.key)) && !(docked && cramped && column.wideOnly),
  )
}

export function problemColumns(layout: ColumnLayout): readonly ProblemColumn[] {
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
  | "request"
  | "client"
  | "upstream"
  | "server"

export interface LineColumn {
  key: LineColumnKey
  label: string
  grow?: boolean
  /** A fixed width, so a long value truncates instead of widening the table. */
  width?: string
  sortField?: LineSort
  sortKind?: SortKind
  defaultVisible: boolean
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
  {
    key: "request",
    label: "Request",
    grow: true,
    sortField: "host",
    defaultVisible: true,
    minRem: 14,
  },
  { key: "client", label: "Client", sortField: "clientIp", defaultVisible: true, minRem: 11 },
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
]

/** The View menu's fields: the Message column always shows. */
export const LINE_VIEW_FIELDS: readonly ViewMenuField[] = LINE_COLUMNS.filter(
  (column) => column.key !== "message",
)

export const LINE_SORT_OPTIONS = sortOptions(LINE_COLUMNS)

export function lineColumns(layout: ColumnLayout): readonly LineColumn[] {
  return shownColumns(LINE_COLUMNS, "message", layout)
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
