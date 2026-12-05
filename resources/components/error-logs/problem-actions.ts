/** The docked problem's ⋮ menu, by what the problem has. Pure, so the tests read it directly. */
import type { ProblemTop } from "@/lib/api"

export type ProblemMenuItem =
  | { kind: "copySignature" | "copyLatestLine"; label: string; text: string }
  | { kind: "filterHost" | "filterUpstream"; label: string; value: string }

export function problemMenuItems(problem: {
  signature: string
  latestRawLine: string | null
  hosts: readonly ProblemTop[]
  upstreams: readonly ProblemTop[]
}): ProblemMenuItem[] {
  const items: ProblemMenuItem[] = [
    { kind: "copySignature", label: "Copy signature", text: problem.signature },
  ]
  if (problem.latestRawLine)
    items.push({ kind: "copyLatestLine", label: "Copy latest line", text: problem.latestRawLine })
  const host = problem.hosts[0]?.value
  if (host) items.push({ kind: "filterHost", label: "Filter Lines to this host", value: host })
  const upstream = problem.upstreams[0]?.value
  if (upstream)
    items.push({ kind: "filterUpstream", label: "Filter Lines to this upstream", value: upstream })
  return items
}
