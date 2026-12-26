import { describe, expect, it } from "vite-plus/test"
import type { DecisionGroupView } from "@/generated/api/types.gen"
import type { CrowdSecDecisionsPage } from "@/lib/api"
import {
  openableDecisions,
  resolveMark,
  stepFrom,
  WALK_MAX_PAGES,
  walkPages,
  type OpenableDecision,
} from "@/lib/decision-steps"

function group(
  ip: string,
  decisions: { id: number | null; origin: string }[],
  scope = "Ip",
): DecisionGroupView {
  return {
    city: null,
    countryCode: null,
    countryName: null,
    decisionCount: decisions.length,
    decisions: decisions.map((decision) => ({
      ...decision,
      duration: "3h",
      scenario: `crowdsecurity/scenario-${decision.id}`,
      type: "ban",
    })),
    duration: "3h",
    ip,
    origins: [...new Set(decisions.map((decision) => decision.origin))],
    requestCount24h: null,
    scope,
    type: "ban",
  }
}

const GROUPS = [
  group("198.51.100.1", [{ id: 1, origin: "crowdsec" }]),
  group("198.51.100.2", [
    { id: 2, origin: "lists" },
    { id: 3, origin: "crowdsec" },
  ]),
  group("198.51.100.4", [{ id: 4, origin: "lists" }]),
  group("198.51.100.0/24", [{ id: 5, origin: "crowdsec" }], "Range"),
  group("198.51.100.6", [
    { id: 6, origin: "crowdsec" },
    { id: 7, origin: "crowdsec" },
  ]),
]

const ids = (list: readonly OpenableDecision[]) => list.map((entry) => entry.decisionId)

describe("openableDecisions", () => {
  it("lists the decisions that open an alert in table order, lines of a group included", () => {
    const list = openableDecisions(GROUPS)
    expect(ids(list)).toEqual([1, 3, 6, 7])
    expect(list.map((entry) => entry.inGroup)).toEqual([false, true, true, true])
    expect(list[1]).toMatchObject({ ip: "198.51.100.2", groupKey: "Ip:198.51.100.2" })
  })

  it("skips a single decision without an id", () => {
    expect(openableDecisions([group("198.51.100.9", [{ id: null, origin: "crowdsec" }])])).toEqual(
      [],
    )
  })
})

describe("stepFrom", () => {
  const list = openableDecisions(GROUPS)

  it("steps to the neighbour, or past the page at either end", () => {
    expect(stepFrom(list, 3, 1)).toMatchObject({ decisionId: 6 })
    expect(stepFrom(list, 7, 1)).toBe("past-page")
    expect(stepFrom(list, 1, -1)).toBe("past-page")
  })

  it("has nothing to step from when the decision is not on the page", () => {
    expect(stepFrom(list, 99, 1)).toBeNull()
  })
})

describe("resolveMark", () => {
  const list = openableDecisions(GROUPS)

  it("marks the hint when it is on the page", () => {
    expect(resolveMark(list, 6, null)).toMatchObject({ decisionId: 6 })
  })

  it("falls back to the first of the alert's decisions in table order", () => {
    expect(resolveMark(list, 42, [7, 3])).toMatchObject({ decisionId: 3 })
  })

  it("marks nothing without a match", () => {
    expect(resolveMark(list, 42, null)).toBeNull()
    expect(resolveMark(list, null, [])).toBeNull()
  })
})

describe("walkPages", () => {
  const blocklist = (page: number) => [
    group(`203.0.113.${page}`, [{ id: 100 + page, origin: "lists" }]),
  ]
  const open = (page: number) => [
    group(`192.0.2.${page}`, [{ id: 200 + page, origin: "crowdsec" }]),
    group(`192.0.2.${page + 50}`, [{ id: 300 + page, origin: "crowdsec" }]),
  ]

  function pages(byPage: Record<number, DecisionGroupView[]>, pageCount: number) {
    const fetched: number[] = []
    const fetchPage = async (page: number): Promise<CrowdSecDecisionsPage> => {
      fetched.push(page)
      return { items: byPage[page] ?? [], total: pageCount * 10, limit: 10, offset: 0 }
    }
    return { fetched, fetchPage }
  }

  const walk = (
    fetchPage: (page: number) => Promise<CrowdSecDecisionsPage>,
    fromPage: number,
    step: 1 | -1,
    pageCount: number,
    stillOwned = () => true,
    fromDecisionId: number | null = null,
  ) =>
    walkPages({
      fromPage,
      fromDecisionId,
      step,
      pageSize: 10,
      total: pageCount * 10,
      maxPages: WALK_MAX_PAGES,
      fetchPage,
      stillOwned,
    })

  it("lands on the first openable decision of a later page", async () => {
    const { fetched, fetchPage } = pages({ 2: blocklist(2), 3: open(3) }, 4)
    expect(await walk(fetchPage, 1, 1, 4)).toMatchObject({ page: 3, target: { decisionId: 203 } })
    expect(fetched).toEqual([2, 3])
  })

  it("lands on the last openable decision going back", async () => {
    const { fetchPage } = pages({ 2: open(2) }, 4)
    expect(await walk(fetchPage, 3, -1, 4)).toMatchObject({ page: 2, target: { decisionId: 302 } })
  })

  it("gives up after five pages with nothing to open", async () => {
    const byPage = Object.fromEntries([2, 3, 4, 5, 6, 7].map((page) => [page, blocklist(page)]))
    const { fetched, fetchPage } = pages(byPage, 8)
    expect(await walk(fetchPage, 1, 1, 8)).toBeNull()
    expect(fetched).toEqual([2, 3, 4, 5, 6])
  })

  it("stops at the last page", async () => {
    const { fetched, fetchPage } = pages({ 2: blocklist(2) }, 2)
    expect(await walk(fetchPage, 1, 1, 2)).toBeNull()
    expect(fetched).toEqual([2])
    expect(await walk(fetchPage, 1, -1, 2)).toBeNull()
    expect(fetched).toEqual([2])
  })

  it("stops when a page fails", async () => {
    const fetchPage = async (): Promise<CrowdSecDecisionsPage> => {
      throw new Error("503")
    }
    expect(await walk(fetchPage, 1, 1, 4)).toBeNull()
  })

  it("steps past the decision it started from when that decision moved onto the next page", async () => {
    const moved = [
      group("192.0.2.9", [{ id: 9, origin: "crowdsec" }]),
      group("192.0.2.10", [{ id: 10, origin: "crowdsec" }]),
    ]
    const { fetchPage } = pages({ 2: moved }, 3)
    expect(await walk(fetchPage, 1, 1, 3, undefined, 9)).toMatchObject({
      page: 2,
      target: { decisionId: 10 },
    })
    const alone = pages({ 2: [moved[0]], 3: open(3) }, 3)
    expect(await walk(alone.fetchPage, 1, 1, 3, undefined, 9)).toMatchObject({
      page: 3,
      target: { decisionId: 203 },
    })
  })

  it("stops once the selection it started from is gone", async () => {
    const { fetched, fetchPage } = pages({ 2: blocklist(2), 3: open(3) }, 4)
    let owned = true
    const result = walk(fetchPage, 1, 1, 4, () => owned)
    owned = false
    expect(await result).toBeNull()
    expect(fetched).toEqual([2])
  })
})
