import { winningDecision, type DecisionLookup, type MapDecision } from "@/lib/crowdsec"

export function ipLookup(result: {
  isLoading: boolean
  data?: readonly { scope: string; type: string }[]
}): DecisionLookup {
  if (!result.data) return result.isLoading ? "pending" : "unavailable"
  return { type: winningDecision(result.data.filter((row) => row.scope === "Ip"))?.type ?? null }
}

export function decisionNotice(state: MapDecision) {
  if (state.kind === "conflict") return "CrowdSec results differ. Reload to check again."
  if (state.kind === "pending") return "Loading decision…"
  if (state.kind === "unavailable") return "Decision unavailable"
  return null
}
