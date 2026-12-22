import { expect, test, type Page, type Route } from "@playwright/test"

// The map test needs WebGL, and a launch option can only be set for the whole file.
test.use({
  launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
  serviceWorkers: "block",
})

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
    failPageOnce: new Set(),
    holdAlert: new Map(),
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

const markedRow = (page: Page) => page.locator('tbody tr[aria-current="true"]')
const expectMark = (page: Page, id: number, ip: string) =>
  expect(markedRow(page)).toHaveAccessibleName(
    `Alert behind the ${SCENARIO(id)} decision for ${ip}`,
  )
const summaryRow = (page: Page, ip: string) =>
  page.getByRole("button", { name: `2 decisions for ${ip}` })
const pagination = (page: Page) => page.locator("[data-pagination]")
/** The decisions requests past the first page, in order. */
const laterPages = (fixture: DecisionsFixture) => fixture.pageRequests.filter((n) => n > 1)

function params(page: Page) {
  const search = new URL(page.url()).searchParams
  return {
    record: search.get("record"),
    decision: search.get("decision"),
    decisionIp: search.get("decisionIp"),
  }
}

test("Banned and Captcha labels match their icons in Standard dark mode", async ({ page }) => {
  const fixture = await routeDecisions(page, 375, 812)
  const captcha = fixture.pages[1][2]
  captcha.type = "captcha"
  captcha.decisions[0].type = "captcha"
  await page.addInitScript(() => localStorage.setItem("geometrikks-theme", "dark"))
  await page.goto("/security")
  for (const label of ["Banned", "Captcha"]) {
    const badge = page.getByText(label, { exact: true }).first()
    await expect(badge).toHaveCSS("box-shadow", /inset/)
    const iconColor = await badge.locator("svg").evaluate((icon) => getComputedStyle(icon).stroke)
    await expect(badge).toHaveCSS("color", iconColor)
  }
})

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

  test("a decision picked again after its lookup went stale shows the alert as it is now", async ({
    page,
  }) => {
    const fixture = await routeDecisions(page)
    await page.clock.install()
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")
    await expect(recordDock(page)).toContainText("Alert #101")
    const decisionLines = recordDock(page).locator("li", { hasText: "crowdsec ·" })
    await expect(decisionLines).toHaveCount(1)
    await page.goBack()
    await expect(recordDock(page)).toHaveCount(0)

    fixture.alsoLists[1] = [4]
    await page.clock.fastForward("00:31")
    await pick(page, 1, "198.51.100.1")
    await expect(recordDock(page)).toContainText("Alert #101")
    await expect(decisionLines).toHaveCount(2)
  })

  test("below 1600 px the alert opens over the page with its link", async ({ page }) => {
    await routeDecisions(page, 1440, 900)
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")
    await expect(sheet(page)).toContainText("Alert #101")
    expect(params(page)).toMatchObject({ record: "101", decision: "1" })
  })
})

test.describe("Active decisions, marked and stepped", () => {
  test("the picked decision is marked, and J and K step through every decision that opens an alert", async ({
    page,
  }) => {
    await routeDecisions(page)
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")
    await expectMark(page, 1, "198.51.100.1")

    await page.keyboard.press("j")
    await expect(summaryRow(page, "198.51.100.2")).toHaveAttribute("aria-expanded", "true")
    await expectMark(page, 2, "198.51.100.2")
    await page.keyboard.press("j")
    await expectMark(page, 4, "198.51.100.4")
    await page.keyboard.press("j")
    await expect(pagination(page)).toHaveAttribute("data-page", "2")
    await expect(recordDock(page)).toContainText("Alert #105")
    await expectMark(page, 5, "198.51.100.5")

    await page.keyboard.press("k")
    await expect(pagination(page)).toHaveAttribute("data-page", "1")
    await expectMark(page, 4, "198.51.100.4")
    await expect(summaryRow(page, "198.51.100.2")).toHaveAttribute("aria-expanded", "false")
    await page.keyboard.press("k")
    await expect(summaryRow(page, "198.51.100.2")).toHaveAttribute("aria-expanded", "true")
    await expectMark(page, 2, "198.51.100.2")

    await page.goBack()
    await expect(recordDock(page)).toHaveCount(0)
  })

  test("steps from the decision a pending step wrote", async ({ page }) => {
    const fixture = await routeDecisions(page)
    const held = gate()
    fixture.hold.set(2, held)
    fixture.hold.set(4, held)
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")
    await expectMark(page, 1, "198.51.100.1")

    // One task, so the router cannot commit the first step before the second.
    await page.evaluate(() => {
      const target = document.activeElement ?? document.body
      for (let press = 0; press < 2; press++)
        target.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }))
    })
    held.release()
    await expect(recordDock(page)).toContainText("Alert #104")
    await expectMark(page, 4, "198.51.100.4")

    await pick(page, 1, "198.51.100.1")
    await expect(recordDock(page)).toContainText("Alert #101")
    await page.keyboard.press("j")
    await expectMark(page, 2, "198.51.100.2")
  })

  test("a walk survives its own lookup answering", async ({ page }) => {
    const fixture = await routeDecisions(page)
    const lookup = gate()
    const nextPage = gate()
    fixture.hold.set(4, lookup)
    fixture.holdPage.set(2, nextPage)
    await page.goto("/security")
    await pick(page, 4, "198.51.100.4")
    await page.keyboard.press("j")
    await expect.poll(() => laterPages(fixture)).toEqual([2])

    lookup.release()
    await expect(page).toHaveURL(/record=104/)
    nextPage.release()
    await expect(recordDock(page)).toContainText("Alert #105")
    await expectMark(page, 5, "198.51.100.5")
  })

  test("a failed page ends the walk", async ({ page }) => {
    const fixture = await routeDecisions(page)
    fixture.failPageOnce.add(2)
    await page.goto("/security")
    await pick(page, 4, "198.51.100.4")
    await expect(recordDock(page)).toContainText("Alert #104")

    const failed = page.waitForResponse((response) => response.status() === 503)
    await page.keyboard.press("j")
    await failed
    // Past React Query's one-second retry delay.
    await page.waitForTimeout(1500)
    await expect(pagination(page)).toHaveAttribute("data-page", "1")
    await expectMark(page, 4, "198.51.100.4")
    expect(laterPages(fixture)).toEqual([2])

    await page.keyboard.press("j")
    await expect(recordDock(page)).toContainText("Alert #105")
    await expectMark(page, 5, "198.51.100.5")
  })

  test("a walk with nothing to open within 5 pages moves nothing", async ({ page }) => {
    const fixture = await routeDecisions(page)
    fixture.total = 70
    for (let n = 2; n <= 7; n++)
      fixture.pages[n] = [group(`203.0.113.${n}`, [{ id: 200 + n, origin: "lists" }])]
    await page.goto("/security")
    await pick(page, 4, "198.51.100.4")
    await expect(recordDock(page)).toContainText("Alert #104")
    const before = page.url()

    await page.keyboard.press("j")
    await expect.poll(() => laterPages(fixture)).toEqual([2, 3, 4, 5, 6])
    await page.waitForTimeout(500)
    expect(laterPages(fixture)).toEqual([2, 3, 4, 5, 6])
    await expect(pagination(page)).toHaveAttribute("data-page", "1")
    await expectMark(page, 4, "198.51.100.4")
    expect(page.url()).toBe(before)
  })

  test("Back from Inspect IP puts the mark back on the picked decision", async ({ page }) => {
    await routeDecisions(page)
    await page.goto("/security")
    await summaryRow(page, "198.51.100.2").click()
    await pick(page, 2, "198.51.100.2")
    await expect(recordDock(page)).toContainText("Alert #102")
    await expectMark(page, 2, "198.51.100.2")

    await recordDock(page).getByRole("button", { name: "Inspect IP" }).click()
    await expect(inspectorDock(page)).toHaveAccessibleName(/^198\.51\.100\.2/)
    await expect(markedRow(page)).toHaveCount(0)
    await inspectorDock(page).getByRole("button", { name: "Back to Alert #102" }).click()
    await expect(recordDock(page)).toContainText("Alert #102")
    await expectMark(page, 2, "198.51.100.2")
  })

  test("a failed lookup keeps the mark, and J steps on from it", async ({ page }) => {
    const fixture = await routeDecisions(page)
    fixture.fail.add(1)
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")
    await expect(recordDock(page).getByRole("alert")).toBeVisible()
    await expectMark(page, 1, "198.51.100.1")

    await page.keyboard.press("j")
    await expectMark(page, 2, "198.51.100.2")
    await expect(recordDock(page)).toContainText("Alert #102")
  })

  test("a reloaded lookup link for a decision off the page marks the alert's decision on the page", async ({
    page,
  }) => {
    const fixture = await routeDecisions(page)
    fixture.alsoLists[5] = [4]
    const held = gate()
    fixture.hold.set(5, held)
    await page.goto("/security?decision=5&decisionIp=198.51.100.5")
    await expect(decisionRow(page, 4, "198.51.100.4")).toBeVisible()
    await expect(recordDock(page)).toContainText("Alert details")
    await expect(markedRow(page)).toHaveCount(0)

    held.release()
    await expect(recordDock(page)).toContainText("Alert #105")
    await expectMark(page, 4, "198.51.100.4")
  })

  test("a refresh that turns the marked row into a group opens it", async ({ page }) => {
    const fixture = await routeDecisions(page)
    await page.clock.install()
    await page.goto("/security")
    await pick(page, 1, "198.51.100.1")
    await expect(recordDock(page)).toContainText("Alert #101")

    fixture.pages[1][0] = group("198.51.100.1", [
      { id: 1, origin: "crowdsec" },
      { id: 9, origin: "crowdsec" },
    ])
    const refreshed = page.waitForResponse(/\/crowdsec\/decisions\?/)
    await page.clock.fastForward("01:01")
    await refreshed
    await expect(summaryRow(page, "198.51.100.1")).toHaveAttribute("aria-expanded", "true")
    await expectMark(page, 1, "198.51.100.1")
  })

  test("a bare alert link marks the first decision of that alert on the page", async ({ page }) => {
    const fixture = await routeDecisions(page)
    const held = gate()
    fixture.holdAlert.set(104, held)
    await page.goto("/security?record=104")
    await expect(decisionRow(page, 4, "198.51.100.4")).toBeVisible()
    held.release()

    await expect(recordDock(page)).toContainText("Alert #104")
    await expectMark(page, 1, "198.51.100.1")
    await expect(recordDock(page).getByRole("button", { name: "Next record" })).toBeVisible()
  })

  test("J from a fallback mark walks to the next page", async ({ page }) => {
    const fixture = await routeDecisions(page)
    fixture.alsoLists[5] = [4]
    await page.goto("/security?decision=5&decisionIp=198.51.100.5")
    await expect(recordDock(page)).toContainText("Alert #105")
    await expectMark(page, 4, "198.51.100.4")

    await page.keyboard.press("j")
    await expect(pagination(page)).toHaveAttribute("data-page", "2")
    await expectMark(page, 5, "198.51.100.5")
  })

  test("two quick steps back onto a fallback-marked link's own decision mark it", async ({
    page,
  }) => {
    const fixture = await routeDecisions(page)
    fixture.alsoLists[5] = [4]
    await page.clock.install()
    await page.goto("/security?decision=5&decisionIp=198.51.100.5")
    await expect(recordDock(page)).toContainText("Alert #105")
    await expectMark(page, 4, "198.51.100.4")

    fixture.pages[1] = [
      ...fixture.pages[1],
      group("198.51.100.6", [{ id: 6, origin: "crowdsec" }]),
      group("198.51.100.5", [{ id: 5, origin: "crowdsec" }]),
    ]
    const refreshed = page.waitForResponse(/\/crowdsec\/decisions\?/)
    await page.clock.fastForward("01:01")
    await refreshed
    await expect(decisionRow(page, 5, "198.51.100.5")).toBeVisible()
    await expectMark(page, 4, "198.51.100.4")

    // One task, so the table cannot render the first step before the second.
    await page.evaluate(() => {
      const target = document.activeElement ?? document.body
      for (let press = 0; press < 2; press++)
        target.dispatchEvent(new KeyboardEvent("keydown", { key: "j", bubbles: true }))
    })
    await expect(page).toHaveURL(/decision=5(&|$)/)
    await expect(recordDock(page)).toContainText("Alert #105")
    await expectMark(page, 5, "198.51.100.5")
  })

  test("a search typed or cleared during a walk ends it", async ({ page }) => {
    const fixture = await routeDecisions(page)
    await page.goto("/security")
    const search = page.getByRole("searchbox", { name: "Search active decisions" })
    const searched = page.waitForResponse(/\/crowdsec\/decisions\?.*q=crowdsecurity/)
    await search.fill("crowdsecurity")
    await searched
    await pick(page, 4, "198.51.100.4")
    await expect(recordDock(page)).toContainText("Alert #104")
    const nextPage = gate()
    fixture.holdPage.set(2, nextPage)

    await page.keyboard.press("j")
    await expect.poll(() => laterPages(fixture)).toEqual([2])
    await page.getByRole("button", { name: "Clear search" }).click()
    nextPage.release()
    await page.waitForTimeout(1000)
    expect(params(page)).toMatchObject({ record: "104", decision: "4" })
    await expect(pagination(page)).toHaveAttribute("data-page", "1")
  })

  test("undocking during a walk ends it", async ({ page }) => {
    const fixture = await routeDecisions(page)
    await page.goto("/security")
    await pick(page, 4, "198.51.100.4")
    await expect(recordDock(page)).toContainText("Alert #104")
    const nextPage = gate()
    fixture.holdPage.set(2, nextPage)

    await page.keyboard.press("j")
    await expect.poll(() => laterPages(fixture)).toEqual([2])
    await recordDock(page).getByRole("button", { name: "Undock the record" }).click()
    await expect(sheet(page)).toContainText("Alert #104")
    nextPage.release()
    await page.waitForTimeout(1000)
    expect(params(page)).toMatchObject({ record: "104", decision: "4" })
    await expect(pagination(page)).toHaveAttribute("data-page", "1")
  })

  test("a search that still shows the docked decision keeps its mark", async ({ page }) => {
    await routeDecisions(page)
    await page.goto("/security")
    await pick(page, 4, "198.51.100.4")
    await expectMark(page, 4, "198.51.100.4")

    const searched = page.waitForResponse(/\/crowdsec\/decisions\?.*q=198/)
    await page.getByRole("searchbox", { name: "Search active decisions" }).fill("198.51.100.4")
    await searched
    await expectMark(page, 4, "198.51.100.4")
  })

  test("an origin switch with cached rows reopens the marked line's group", async ({ page }) => {
    await routeDecisions(page)
    await page.goto("/security")
    const all = page.waitForResponse(/\/crowdsec\/decisions\?.*origins=/)
    await page.getByRole("tab", { name: "All origins" }).click()
    await all
    await page.getByRole("tab", { name: "Local" }).click()
    await summaryRow(page, "198.51.100.2").click()
    await pick(page, 2, "198.51.100.2")
    await expectMark(page, 2, "198.51.100.2")

    await page.getByRole("tab", { name: "All origins" }).click()
    await expect(summaryRow(page, "198.51.100.2")).toHaveAttribute("aria-expanded", "true")
    await expectMark(page, 2, "198.51.100.2")
  })

  test("a refresh that drops the marked decision takes the mark and arrows away, and the alert stays", async ({
    page,
  }) => {
    const fixture = await routeDecisions(page)
    await page.clock.install()
    await page.goto("/security")
    await pick(page, 4, "198.51.100.4")
    await expect(recordDock(page)).toContainText("Alert #104")
    await expectMark(page, 4, "198.51.100.4")

    fixture.pages[1] = fixture.pages[1].filter((target) => target.ip !== "198.51.100.4")
    const refreshed = page.waitForResponse(/\/crowdsec\/decisions\?/)
    await page.clock.fastForward("01:01")
    await refreshed
    await expect(decisionRow(page, 4, "198.51.100.4")).toHaveCount(0)
    await expect(markedRow(page)).toHaveCount(0)
    await expect(recordDock(page).getByRole("button", { name: "Next record" })).toHaveCount(0)
    await expect(recordDock(page)).toContainText("Alert #104")
  })
})

test.describe("the map", () => {
  const IP = "198.51.100.1"

  async function routeMap(page: Page, ip = IP) {
    await page.addInitScript(() => {
      localStorage.setItem("geometrikks-map-layer", "markers")
      localStorage.setItem("geometrikks-map-live", "false")
      localStorage.setItem("geometrikks-server-markers-enabled", "false")
    })
    await page.route("**/gl/*/style.json*", (route) =>
      route.fulfill({
        json: {
          version: 8,
          sources: {},
          layers: [
            { id: "background", type: "background", paint: { "background-color": "#111827" } },
          ],
        },
      }),
    )
    await page.route("**/api/v1/geo-events/facets**", (route) =>
      route.fulfill({
        json: { servers: ["edge"], countries: [{ code: "NO", name: "Norway" }], cities: ["Oslo"] },
      }),
    )
    await page.route("**/api/v1/geo-events/logs?*", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              asOrganization: null,
              asn: null,
              city: "Oslo",
              countryCode: "NO",
              countryName: "Norway",
              eventCount: 40,
              ipAddress: ip,
              lastSeen: new Date().toISOString(),
              latitude: 59.91,
              locationId: 131,
              longitude: 10.75,
              postalCode: null,
              servers: ["edge"],
              state: null,
              stateCode: null,
            },
          ],
          total: 1,
          limit: 50,
          offset: 0,
        },
      }),
    )
    await page.route("**/api/v1/geo-locations/geojson*", (route) =>
      route.fulfill({
        json: {
          type: "FeatureCollection",
          stats: { events: 40, countries: 1, cities: 1, locations: 1 },
          features: [
            {
              type: "Feature",
              geometry: { type: "Point", coordinates: [10.75, 59.91] },
              properties: {
                id: 131,
                geohash: "u0yj",
                city: "Oslo",
                countryCode: "NO",
                countryName: "Norway",
                eventCount: 40,
                lastHit: null,
                topIps: [],
              },
            },
          ],
        },
      }),
    )
    await page.route("**/api/v1/geo-locations/*/top-ips*", (route) =>
      route.fulfill({
        json: {
          locationId: 131,
          uniqueIps: 1,
          topIps: [
            { ipAddress: ip, eventCount: 40, location: null, asn: null, asOrganization: null },
          ],
        },
      }),
    )
    await page.route("**/api/v1/crowdsec/banned-ips", (route) =>
      route.fulfill({ json: [{ ip, type: "ban" }] }),
    )
    await page.route("**/api/v1/crowdsec/decisions/lookup?*", (route) =>
      route.fulfill({
        json: [
          {
            id: 1,
            ip,
            type: "ban",
            scope: "Ip",
            origin: "crowdsec",
            scenario: SCENARIO(1),
            duration: "2h",
            countryCode: null,
            countryName: null,
            city: null,
            requestCount24h: null,
          },
        ],
      }),
    )
  }

  for (const ip of [IP, "2001:0db8:abcd:1234:5678:90ab:cdef:1234"]) {
    test(`the phone map shows the full marked address ${ip} beside Copy`, async ({ page }) => {
      await routeDecisions(page, 375, 812)
      await routeMap(page, ip)
      const copied: string[] = []
      await page.exposeFunction("recordCopy", (value: string) => copied.push(value))
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: Reflect.get(window, "recordCopy") },
        })
      })
      await page.goto(`/map?focusIp=${encodeURIComponent(ip)}`)
      const address = page.getByText(ip, { exact: true })
      const trigger = page.locator('button[aria-haspopup="dialog"]').filter({ has: address })
      const markedIp = trigger.locator('[data-decision="ban"]')
      await expect(markedIp).toHaveCSS("box-shadow", /inset/)
      const tint = await markedIp.evaluate((el) => getComputedStyle(el).backgroundColor)
      for (const container of [trigger, page.getByRole("heading")]) {
        const label = container.getByText(ip, { exact: true })
        await expect(label).toBeVisible()
        const layout = await label.evaluate((el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          return {
            lines: new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size,
            clipped: el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
          }
        })
        expect(layout.clipped).toBe(false)
        if (ip === IP) expect(layout.lines).toBe(1)
        else expect(layout.lines).toBeLessThanOrEqual(3)
        await page.getByRole("button", { name: `Copy ${ip}`, exact: true }).click()
        if (container === trigger) await trigger.click()
      }
      await expect.poll(() => copied).toEqual([ip, ip])
      const badge = page.getByRole("dialog").getByText("Banned", { exact: true })
      await expect(badge).toHaveCSS("background-color", tint)
    })
  }

  for (const outcome of [
    "an error",
    "an error with a cached list",
    "no decisions",
    "a new ban",
  ] as const) {
    test(`DROP details stay open when the decision lookup returns ${outcome}`, async ({ page }) => {
      await routeDecisions(page)
      await routeMap(page)
      const held = gate()
      await page.route("**/api/v1/system/about", async (route) => {
        const about = await (await route.fetch()).json()
        about.dropLists = {
          ...about.dropLists,
          enabled: true,
          loaded: true,
          updatedAt: "2026-11-08T06:00:00Z",
        }
        await route.fulfill({ json: about })
      })
      await page.route("**/api/v1/drop/lists", (route) =>
        route.fulfill({
          json: {
            enabled: true,
            loaded: true,
            stale: false,
            updatedAt: "2026-11-08T06:00:00Z",
            copyright: null,
            feeds: [],
            asns: [],
            networks: [{ cidr: "198.51.100.0/24", sblId: "SBL000001" }],
          },
        }),
      )
      await page.route(/\/crowdsec\/(banned-ips|decisions\/lookup\?)/, async (route) => {
        const lookup = route.request().url().includes("lookup")
        if (!lookup && (outcome === "a new ban" || outcome === "an error with a cached list")) {
          return route.fulfill({ json: [] })
        }
        await held.opened
        if (outcome === "a new ban") return route.fallback()
        await route.fulfill({
          status: outcome === "no decisions" && lookup ? 200 : 503,
          json: [],
        })
      })
      await page.goto(`/map?focusIp=${IP}`)
      const popup = page.locator(".geo-popup")
      await popup.getByRole("button", { name: /^1\.\s198\.51\.100\.1/ }).click()
      const why = page.getByRole("dialog", { name: `Why ${IP} is marked` })
      const actions = why.getByRole("button", { name: /^(Ban|Unban)$/ })
      const absent = why.getByText(/No CrowdSec decision|has not blocked/)
      await expect(why.getByText("Loading decision…")).toBeVisible()
      await expect(actions).toHaveCount(0)
      await expect(absent).toHaveCount(0)
      held.release()
      if (outcome === "a new ban") {
        await expect(why.getByRole("button", { name: /scenario-1/ })).toBeVisible()
        await expect(why.getByText(/CrowdSec results differ/)).toBeVisible()
        await expect(actions).toHaveCount(0)
        await expect(absent).toHaveCount(0)
      } else if (outcome !== "no decisions") {
        await expect(why.getByText("Decision unavailable")).toBeVisible()
        await expect(actions).toHaveCount(0)
        await expect(absent).toHaveCount(0)
      } else {
        await expect(why.getByText(/No CrowdSec decision/)).toBeVisible()
        await expect(actions).toHaveText("Ban")
      }
    })
  }

  test("on the map, a scenario in a popup's decision list docks its alert", async ({ page }) => {
    await routeDecisions(page)
    await routeMap(page)
    await page.goto(`/map?server=${encodeURIComponent('["edge"]')}&focusIp=${IP}`)
    const popup = page.locator(".geo-popup")
    await expect(popup).toBeVisible()
    await expect(page).not.toHaveURL(/focusIp=/)
    await expect(page).not.toHaveURL(/[?&]focus=/)

    await popup.getByRole("button", { name: /^1\.\s198\.51\.100\.1/ }).click()
    const why = page.getByRole("dialog", { name: `Why ${IP} is marked` })
    await expect(why).toBeVisible()
    const before = page.url()
    await why.getByRole("button", { name: /scenario-1/ }).click()

    await expect(recordDock(page)).toContainText("Alert #101")
    await expect(recordDock(page).getByRole("button", { name: "Show on map" })).toHaveCount(0)
    await expect(popup).toBeVisible()
    const server = new URL(page.url()).searchParams.get("server")
    expect(JSON.parse(server ?? "null")).toEqual(["edge"])

    await page.goBack()
    await expect(recordDock(page)).toHaveCount(0)
    expect(page.url()).toBe(before)
  })
})
