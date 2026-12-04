/**
 * Column metadata and cell text for the Error Logs Problems table. Pure, so
 * the tests read it without rendering; problems-table.tsx draws the cells.
 */
import type { ViewMenuField } from "@/components/data/table-view-menu"
import type { ProblemTop } from "@/generated/api/types.gen"
import type { ProblemSort } from "@/lib/error-logs-search"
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
}

export const PROBLEM_COLUMNS: readonly ProblemColumn[] = [
  { key: "problem", label: "Problem", grow: true, defaultVisible: true },
  { key: "trend", label: "Trend", width: "9.5rem", defaultVisible: true },
  { key: "lines", label: "Lines", align: "right", sort: "lines", defaultVisible: true },
  { key: "clients", label: "Clients", align: "right", wideOnly: true, defaultVisible: true },
  { key: "hosts", label: "Hosts", width: "14rem", wideOnly: true, defaultVisible: true },
  { key: "upstream", label: "Upstream", width: "11rem", wideOnly: true, defaultVisible: true },
  { key: "firstSeen", label: "First seen", wideOnly: true, defaultVisible: true },
  { key: "lastSeen", label: "Last seen", sort: "lastSeen", defaultVisible: true },
]

/** The View menu's fields: the Problem column always shows. */
export const PROBLEM_VIEW_FIELDS: readonly ViewMenuField[] = PROBLEM_COLUMNS.filter(
  (column) => column.key !== "problem",
)

/** The columns on screen: those the user keeps, less the secondary ones beside a docked
 *  record when the table is too narrow for them. Undocked, a narrow table scrolls instead. */
export function problemColumns({
  visible,
  docked,
  cramped,
}: {
  visible: ReadonlySet<string>
  docked: boolean
  cramped: boolean
}): readonly ProblemColumn[] {
  return PROBLEM_COLUMNS.filter(
    (column) =>
      (column.key === "problem" || visible.has(column.key)) &&
      !(docked && cramped && column.wideOnly),
  )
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
