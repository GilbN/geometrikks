/** The "Clients got" line of a docked problem, from the probable access log
 *  matches of its latest lines. Pure module, like the search codecs. */
import type { AccessStatusMatch } from "@/lib/api"

const NOTE = "(from up to 50 recent lines)"

function byCount(matches: readonly AccessStatusMatch[]): AccessStatusMatch[] {
  return [...matches].sort((a, b) => b.count - a.count)
}

/** Each status with the text that follows it, most requests first. */
export function statusSegments(
  matches: readonly AccessStatusMatch[],
): Array<{ status: number; after: string }> {
  if (matches.length === 1)
    return [{ status: matches[0].status, after: " on every matching request" }]
  return byCount(matches).map((match) => ({ status: match.status, after: ` × ${match.count}` }))
}

/** Null without matches: the dock then leaves its "Clients got" row out. */
export function statusLine(matches: AccessStatusMatch[]): string | null {
  if (matches.length === 0) return null
  const segments = statusSegments(matches).map((segment) => `${segment.status}${segment.after}`)
  return `${segments.join(", ")} ${NOTE}`
}

export const STATUS_LINE_NOTE = NOTE

/** The status most matched requests got: the one "<status>s in Access Logs" opens. */
export function topStatus(matches: AccessStatusMatch[]): AccessStatusMatch | null {
  let top: AccessStatusMatch | null = null
  for (const match of matches) if (top === null || match.count > top.count) top = match
  return top
}
