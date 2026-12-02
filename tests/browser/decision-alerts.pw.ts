import { expect, test, type Page, type Route } from "@playwright/test"

test.use({ serviceWorkers: "block" })

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
}

const sheet = (page: Page) => page.locator('[data-slot="sheet-content"][data-state="open"]')
const inspectorDock = (page: Page) => page.locator('[data-slot="inspector-dock"]')
const recordDock = (page: Page) => page.locator('[data-slot="record-dock"]')

const SCENARIO = (id: number) => `crowdsecurity/scenario-${id}`
const ALERT_OF = (decisionId: number) => 100 + decisionId
const decisionRow = (page: Page, id: number, ip: string) =>
  page.getByRole("button", { name: `Alert behind the ${SCENARIO(id)} decision for ${ip}` })
/** A cell away from the IP's own buttons. */
const pick = (page: Page, id: number, ip: string) =>
  decisionRow(page, id, ip).getByRole("cell").nth(1).click()

interface Line {
  id: number
  origin: string
}

function group(ip: string, lines: Line[]) {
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

/** A response the test lets through when it chooses. */
function gate() {
  let release = () => {}
  const opened = new Promise<void>((resolve) => (release = resolve))
  return { opened, release }
}

interface DecisionsFixture {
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

async function routeDecisions(page: Page, width = 1920, height = 1080) {
  await login(page)
  await page.setViewportSize({ width, height })
  const fixture: DecisionsFixture = {
    pages: firstPages(),
    total: 11,
    alsoLists: { 4: [1] },
    fail: new Set(),
    hold: new Map(),
    holdPage: new Map(),
    pageRequests: [],
  }
  await page.route("**/api/v1/crowdsec/status", (route) =>
    route.fulfill({
      json: { enabled: true, writeEnabled: true, lapiReachable: true, liveUpdates: false },
    }),
  )
  await page.route(/\/api\/v1\/crowdsec\/decisions\?/, async (route: Route) => {
    const currentPage = Number(new URL(route.request().url()).searchParams.get("currentPage") ?? 1)
    fixture.pageRequests.push(currentPage)
    await fixture.holdPage.get(currentPage)?.opened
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
    return quietly(route.fulfill({ json: alertDetail(fixture, alertId - 100) }))
  })
  return fixture
}

function params(page: Page) {
  const search = new URL(page.url()).searchParams
  return {
    record: search.get("record"),
    decision: search.get("decision"),
    decisionIp: search.get("decisionIp"),
  }
}

test.describe("Active decisions, docked", () => {
  test("a decision's alert docks, keeps its link through a reload, and Back closes it", async ({
    page,
  }) => {
    const fixture = await routeDecisions(page)
    const held = gate()
    fixture.hold.set(1, held)
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")

    await expect(page).toHaveURL(/decisionIp=/)
    expect(params(page)).toMatchObject({ record: null, decision: "1" })
    await expect(recordDock(page)).toContainText(SCENARIO(1))
    await expect(recordDock(page).locator('[data-slot="skeleton"]').first()).toBeVisible()
    held.release()

    await expect(recordDock(page)).toContainText("Alert #101")
    expect(params(page)).toEqual({ record: "101", decision: "1", decisionIp: null })

    // Another pick takes the docked alert's entry.
    await pick(page, 4, "198.51.100.4")
    await expect(recordDock(page)).toContainText("Alert #104")
    await page.reload()
    await expect(recordDock(page)).toContainText("Alert #104")

    await page.goBack()
    await expect(recordDock(page)).toHaveCount(0)
    await expect(page).not.toHaveURL(/record=|decision=/)
  })

  test("a reload during a lookup looks the decision up again", async ({ page }) => {
    const fixture = await routeDecisions(page)
    const held = gate()
    fixture.hold.set(1, held)
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")
    await expect(page).toHaveURL(/decisionIp=/)

    await page.reload()
    await expect(recordDock(page)).toContainText("Alert details")
    held.release()
    await expect(recordDock(page)).toContainText("Alert #101")
  })

  test("a failed lookup shows its error, and Close and Back both close it", async ({ page }) => {
    const fixture = await routeDecisions(page)
    fixture.fail.add(1)
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")
    await expect(recordDock(page).getByRole("alert")).toContainText("No alert behind decision 1")
    await expect(recordDock(page).getByRole("button", { name: "Inspect IP" })).toHaveCount(0)

    await recordDock(page).getByRole("button", { name: "Close" }).click()
    await expect(recordDock(page)).toHaveCount(0)
    await expect(page).not.toHaveURL(/decision=/)

    await pick(page, 1, "198.51.100.1")
    await expect(recordDock(page).getByRole("alert")).toBeVisible()
    await page.goBack()
    await expect(recordDock(page)).toHaveCount(0)
    await expect(page).not.toHaveURL(/decision=/)
  })

  test("a tab switch during a lookup opens nothing on either tab", async ({ page }) => {
    const fixture = await routeDecisions(page)
    await page.route("**/api/v1/crowdsec/alerts?*", (route) =>
      route.fulfill({ json: { alerts: [], nextCursor: null } }),
    )
    const held = gate()
    fixture.hold.set(1, held)
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")
    await expect(page).toHaveURL(/decisionIp=/)

    await page.getByRole("tab", { name: "Alerts" }).click()
    const answered = page.waitForResponse(/\/decisions\/1\/alert/)
    held.release()
    await answered
    await page.waitForTimeout(300)
    await expect(recordDock(page)).toHaveCount(0)
    await expect(sheet(page)).toHaveCount(0)
    await expect(page).not.toHaveURL(/record=|decision=/)
  })

  test("Inspect IP from a found alert links back to it", async ({ page }) => {
    await routeDecisions(page)
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")
    await expect(recordDock(page)).toContainText("Alert #101")

    await recordDock(page).getByRole("button", { name: "Inspect IP" }).click()
    await expect(inspectorDock(page)).toHaveAccessibleName(/^198\.51\.100\.1/)
    await inspectorDock(page).getByRole("button", { name: "Back to Alert #101" }).click()
    await expect(recordDock(page)).toContainText("Alert #101")
    expect(params(page)).toMatchObject({ record: "101", decision: "1" })
  })

  test("below 1600 px the alert opens over the page with its link", async ({ page }) => {
    await routeDecisions(page, 1440, 900)
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")
    await expect(sheet(page)).toContainText("Alert #101")
    expect(params(page)).toMatchObject({ record: "101", decision: "1" })
  })
})
