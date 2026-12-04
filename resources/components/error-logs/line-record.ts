/** Field text for a docked error line. Pure, so the tests read it without rendering. */
import { formatNumber, type TimeRangeValue } from "@/lib/api"
import { timeRangeName } from "@/lib/time-range-label"

/** "1 line", "1,234 lines". */
export function linesText(lines: number): string {
  return `${formatNumber(lines)} ${lines === 1 ? "line" : "lines"}`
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

/** The problem's line count for the dock, or null before an answer and while its request fails. */
export function visibleProblemCount(query: {
  data: { lines: number; countedRange: TimeRangeValue } | undefined
  isError: boolean
}): { lines: number; countedRange: TimeRangeValue } | null {
  if (query.isError || !query.data) return null
  return { lines: query.data.lines, countedRange: query.data.countedRange }
}

/** The method and path from nginx's `request:`, whichever it wrote. */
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
