/**
 * The order the docked decision alert steps in: every decision in Active
 * decisions that opens an alert, in table order. A one-decision target is its
 * own row; a target with several decisions steps through its lines. Pure, so
 * Vitest can run it without a DOM.
 */
import type { DecisionGroupView } from "@/generated/api/types.gen"
import type { CrowdSecDecisionsPage } from "@/lib/api"
import { decisionHasAlert } from "@/lib/crowdsec-alerts"

export interface OpenableDecision {
  decisionId: number
  ip: string
  scenario: string
  /** The key the table gives the target's rows. */
  groupKey: string
  /** A line inside a target with several decisions, shown only while it is open. */
  inGroup: boolean
}

// A step past the page fetches at most this many pages, so a run of
// blocklist pages does not turn every page.
export const WALK_MAX_PAGES = 5

export function openableDecisions(groups: readonly DecisionGroupView[]): OpenableDecision[] {
  return groups.flatMap((group) => {
    // The same test DecisionGroupRows uses, so the step order matches the rows.
    const inGroup = group.decisionCount > 1
    const decisions = inGroup ? group.decisions : group.decisions.slice(0, 1)
    return decisions.flatMap((decision) =>
      decisionHasAlert(group.scope, decision)
        ? [
            {
              decisionId: decision.id!,
              ip: group.ip,
              scenario: decision.scenario,
              groupKey: `${group.scope}:${group.ip}`,
              inGroup,
            },
          ]
        : [],
    )
  })
}

export function stepFrom(
  list: readonly OpenableDecision[],
  fromDecisionId: number,
  step: 1 | -1,
): OpenableDecision | "past-page" | null {
  const at = list.findIndex((entry) => entry.decisionId === fromDecisionId)
  if (at === -1) return null
  return list[at + step] ?? "past-page"
}

/** The row to mark: the hinted decision, or else the first row in table
 *  order whose decision is one of the alert's own. */
export function resolveMark(
  list: readonly OpenableDecision[],
  hint: number | null,
  alertDecisionIds: readonly number[] | null,
): OpenableDecision | null {
  const hinted = hint === null ? undefined : list.find((entry) => entry.decisionId === hint)
  if (hinted) return hinted
  if (!alertDecisionIds) return null
  return list.find((entry) => alertDecisionIds.includes(entry.decisionId)) ?? null
}

/** Fetches the pages past `fromPage`, one at a time, for the next decision
 *  that opens an alert. A refresh can move the decision stepped from onto the
 *  next page, so the walk steps past it there. Null when none turns up within
 *  `maxPages`, the list ends, a fetch fails, or `stillOwned` says the
 *  selection moved on. */
export async function walkPages(options: {
  fromPage: number
  fromDecisionId: number | null
  step: 1 | -1
  pageSize: number
  total: number
  maxPages: number
  fetchPage: (page: number) => Promise<CrowdSecDecisionsPage>
  stillOwned: () => boolean
}): Promise<{ page: number; target: OpenableDecision } | null> {
  const { fromDecisionId, step, pageSize, maxPages, fetchPage, stillOwned } = options
  let pageCount = Math.max(1, Math.ceil(options.total / pageSize))
  let page = options.fromPage
  for (let fetched = 0; fetched < maxPages; fetched++) {
    page += step
    if (page < 1 || page > pageCount) return null
    let answer: CrowdSecDecisionsPage
    try {
      answer = await fetchPage(page)
    } catch {
      return null
    }
    if (!stillOwned()) return null
    pageCount = Math.max(1, Math.ceil(answer.total / pageSize))
    const list = openableDecisions(answer.items)
    const at = list.findIndex((entry) => entry.decisionId === fromDecisionId)
    const target = at !== -1 ? list[at + step] : step === 1 ? list[0] : list[list.length - 1]
    if (target) return { page, target }
  }
  return null
}
