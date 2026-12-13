/** Field text for a docked error line. Pure, so the tests read it without rendering. */
import { formatNumber, type TimeRangeValue } from "@/lib/api"
import { timeRangeName } from "@/lib/time-range-label"

/** "line" for one line, else "lines". */
export function lineWord(lines: number): string {
  return lines === 1 ? "line" : "lines"
}

/** "1 line", "1,234 lines". */
export function linesText(lines: number): string {
  return `${formatNumber(lines)} ${lineWord(lines)}`
}

/** A Problems row's accessible name: "error problem, <signature>, 12 lines". */
export function problemRowLabel(problem: {
  acknowledgedAt?: string | null
  level: string
  signature: string
  lines: number
}): string {
  return `${problem.level} problem, ${problem.signature}, ${linesText(problem.lines)}${problem.acknowledgedAt ? ", acknowledged" : ""}`
}

/** "214 lines in 7 days", "1 line in the last hour", "3 lines today", "5 lines in range". */
export function rangeLinesText(lines: number, range: TimeRangeValue): string {
  const count = linesText(lines)
  if (range === "custom") return `${count} in range`
  const name = timeRangeName(range)
  if (!/^\d+[mhd]$/.test(range)) return `${count} ${name.toLowerCase()}`
  const rolling = name.replace(/^Last /, "")
  return /^\d/.test(rolling) ? `${count} in ${rolling}` : `${count} in the last ${rolling}`
}

/** The problem link waits while its count is on the way or from the previous range. */
export function problemLinkStale(query: {
  data: unknown
  isFetching: boolean
  isPlaceholderData: boolean
}): boolean {
  return query.isPlaceholderData || (query.data === undefined && query.isFetching)
}

/** The docked line's problem: the record's once it answers, else the table row's, so both load at once. */
export function dockedProblemKey(
  record: { problem: { key: string } } | undefined,
  rows: readonly { id: number; problemKey: string }[],
  lineId: number | null,
): string | null {
  if (record) return record.problem.key
  if (lineId === null) return null
  return rows.find((row) => row.id === lineId)?.problemKey ?? null
}

/** The method and path from the proxy's logged request, whichever parts it wrote. */
export function requestText(line: { method: string | null; url: string | null }): string | null {
  return [line.method, line.url].filter(Boolean).join(" ") || null
}

/** Where GeoIP puts the client: "City, Country · AS64500 Network". */
export function clientPlace(line: {
  city: string | null
  countryName: string | null
  autonomousSystemNumber: number | null
  autonomousSystemOrganization: string | null
}): string | null {
  const place = [line.city, line.countryName].filter(Boolean).join(", ")
  const network =
    line.autonomousSystemNumber == null
      ? ""
      : [`AS${line.autonomousSystemNumber}`, line.autonomousSystemOrganization]
          .filter(Boolean)
          .join(" ")
  return [place, network].filter(Boolean).join(" · ") || null
}
