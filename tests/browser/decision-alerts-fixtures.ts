import type { Page, Route } from "@playwright/test"
import { crowdsecStatus } from "./api-stubs"
import type { gate } from "./gate"
import { login } from "./login"

export const recordDock = (page: Page) => page.locator('[data-slot="record-dock"]')

export const SCENARIO = (id: number) => `crowdsecurity/scenario-${id}`
const ALERT_OF = (decisionId: number) => 100 + decisionId

interface Line {
  id: number
  origin: string
}

export function group(ip: string, lines: Line[]) {
  return {
    city: null,
    countryCode: null,
    countryName: null,
    decisionCount: lines.length,
    decisions: lines.map((line) => ({
      id: line.id,
      origin: line.origin,
      duration: "3h59m",
      scenario: SCENARIO(line.id),
      type: "ban",
    })),
    duration: "3h59m",
    ip,
    origins: [...new Set(lines.map((line) => line.origin))],
    requestCount24h: null,
    scope: "Ip",
    type: "ban",
  }
}

type Group = ReturnType<typeof group>

export interface DecisionsFixture {
  pages: Record<number, Group[]>
  total: number
  /** Decision ids each alert lists, beyond its own. */
  alsoLists: Record<number, number[]>
  /** Decision ids whose lookup answers 404. */
  fail: Set<number>
  /** Held lookups, by decision id. */
  hold: Map<number, ReturnType<typeof gate>>
  /** Held decisions pages, by page number. */
  holdPage: Map<number, ReturnType<typeof gate>>
  /** Decisions pages that answer 503 once. */
  failPageOnce: Set<number>
  /** Held alerts read by id, by alert id. */
  holdAlert: Map<number, ReturnType<typeof gate>>
  pageRequests: number[]
}

function firstPages(): Record<number, Group[]> {
  return {
    1: [
      group("198.51.100.1", [{ id: 1, origin: "crowdsec" }]),
      group("198.51.100.2", [
        { id: 2, origin: "crowdsec" },
        { id: 3, origin: "lists" },
      ]),
      group("198.51.100.4", [{ id: 4, origin: "crowdsec" }]),
    ],
    2: [group("198.51.100.5", [{ id: 5, origin: "crowdsec" }])],
  }
}

function ipOf(fixture: DecisionsFixture, decisionId: number): string {
  for (const groups of Object.values(fixture.pages))
    for (const target of groups)
      if (target.decisions.some((decision) => decision.id === decisionId)) return target.ip
  return "198.51.100.250"
}

function alertDetail(fixture: DecisionsFixture, decisionId: number) {
  const ip = ipOf(fixture, decisionId)
  const listed = [decisionId, ...(fixture.alsoLists[decisionId] ?? [])]
  return {
    id: ALERT_OF(decisionId),
    activeDecisionCount: listed.length,
    asName: "Example Hosting",
    asNumber: "64496",
    context: [],
    countryCode: "DE",
    countryName: "Germany",
    createdAt: "2026-12-01T21:12:00Z",
    decisionCount: listed.length,
    decisionTypes: ["ban"],
    decisions: listed.map((id) => ({
      id,
      duration: "3h59m",
      expired: false,
      origin: "crowdsec",
      scenario: SCENARIO(id),
      scope: "Ip",
      simulated: false,
      type: "ban",
      value: ip,
    })),
    events: [],
    eventsCount: 3,
    kind: "detection",
    machineId: "geometrikks-shots",
    message: "",
    range: null,
    scenario: SCENARIO(decisionId),
    scope: "Ip",
    simulated: false,
    startAt: "2026-12-01T21:11:00Z",
    stopAt: "2026-12-01T21:12:00Z",
    value: ip,
  }
}

const quietly = (fulfil: Promise<void>) => fulfil.catch(() => {})

export async function routeDecisions(page: Page, width = 1920, height = 1080) {
  await login(page)
  await page.setViewportSize({ width, height })
  const fixture: DecisionsFixture = {
    pages: firstPages(),
    total: 11,
    alsoLists: { 4: [1] },
    fail: new Set(),
    hold: new Map(),
    holdPage: new Map(),
    failPageOnce: new Set(),
    holdAlert: new Map(),
    pageRequests: [],
  }
  await crowdsecStatus(page, { writeEnabled: true })
  await page.route(/\/api\/v1\/crowdsec\/decisions\?/, async (route: Route) => {
    const currentPage = Number(new URL(route.request().url()).searchParams.get("currentPage") ?? 1)
    fixture.pageRequests.push(currentPage)
    await fixture.holdPage.get(currentPage)?.opened
    if (fixture.failPageOnce.delete(currentPage))
      return quietly(route.fulfill({ status: 503, json: { detail: "LAPI unreachable" } }))
    const items = fixture.pages[currentPage] ?? []
    return quietly(
      route.fulfill({
        json: { items, total: fixture.total, limit: 10, offset: (currentPage - 1) * 10 },
      }),
    )
  })
  await page.route(/\/api\/v1\/crowdsec\/decisions\/(\d+)\/alert/, async (route: Route) => {
    const id = Number(new URL(route.request().url()).pathname.split("/").at(-2))
    await fixture.hold.get(id)?.opened
    if (fixture.fail.has(id))
      return quietly(
        route.fulfill({ status: 404, json: { detail: `No alert behind decision ${id}` } }),
      )
    return quietly(route.fulfill({ json: alertDetail(fixture, id) }))
  })
  await page.route(/\/api\/v1\/crowdsec\/alerts\/(\d+)$/, async (route: Route) => {
    const alertId = Number(new URL(route.request().url()).pathname.split("/").pop())
    await fixture.holdAlert.get(alertId)?.opened
    return quietly(route.fulfill({ json: alertDetail(fixture, alertId - 100) }))
  })
  return fixture
}
