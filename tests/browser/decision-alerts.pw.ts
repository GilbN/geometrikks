import { expect, test, type Page } from "@playwright/test"
import {
  type DecisionsFixture,
  group,
  recordDock,
  routeDecisions,
  SCENARIO,
} from "./decision-alerts-fixtures"
import { gate } from "./gate"

const sheet = (page: Page) => page.locator('[data-slot="sheet-content"][data-state="open"]')
const inspectorDock = (page: Page) => page.locator('[data-slot="inspector-dock"]')

const decisionRow = (page: Page, id: number, ip: string) =>
  page.getByRole("button", { name: `Alert behind the ${SCENARIO(id)} decision for ${ip}` })
/** A cell away from the IP's own buttons. */
const pick = (page: Page, id: number, ip: string) =>
  decisionRow(page, id, ip).getByRole("cell").nth(1).click()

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
