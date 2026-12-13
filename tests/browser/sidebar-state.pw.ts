import { expect, test, type Page } from "@playwright/test"
import { refetchShell, stageLiveTraffic } from "./live-traffic"

test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } })

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
}

test("the desktop sidebar keeps its state across a reload", async ({ page }) => {
  await login(page)
  await page.goto("/")
  const sidebar = page.locator('[data-slot="sidebar"]').first()
  const trigger = page.locator('[data-slot="sidebar-trigger"]')
  await expect(sidebar).toHaveAttribute("data-state", "expanded")

  await trigger.click()
  await expect(sidebar).toHaveAttribute("data-state", "collapsed")
  await page.reload()
  await expect(sidebar).toHaveAttribute("data-state", "collapsed")

  await trigger.click()
  await expect(sidebar).toHaveAttribute("data-state", "expanded")
  await page.reload()
  await expect(sidebar).toHaveAttribute("data-state", "expanded")
})

const desktopSidebar = (page: Page) => page.locator('[data-slot="sidebar"]')
const statusLink = (page: Page) =>
  desktopSidebar(page).getByRole("link", { name: "Service status" })

test.describe("live traffic", () => {
  test.afterEach(async ({ page }) => {
    await page.unrouteAll({ behavior: "ignoreErrors" })
  })

  test("the sidebar shows live traffic from an agent on a head that does not tail", async ({
    page,
  }) => {
    await stageLiveTraffic(page, { rate: true, series: true, logparserDisabled: true })
    await login(page)
    await page.goto("/")

    const card = statusLink(page)
    await expect(card).toContainText("Live traffic")
    await expect(card.getByText("64", { exact: true })).toBeVisible()
    await expect(card.locator("svg")).toBeVisible()
    await expect(card.getByText("30 min ago")).toBeVisible()
    await expect(card.getByText("now", { exact: true })).toBeVisible()
    await expect(card).toHaveAccessibleDescription(
      /^Live traffic: 64 requests a minute over the last 5 minutes, from every server that reports in\. Over the last 30 minutes it ranged from 52 to 71 a minute\.$/,
    )
    await expect(desktopSidebar(page).getByText("Ingestion off")).toHaveCount(0)
  })

  test("the card has one row without a chart", async ({ page }) => {
    await stageLiveTraffic(page, { rate: true, series: false })
    await login(page)
    await page.goto("/")

    await expect(statusLink(page)).toContainText("Live traffic")
    await expect(statusLink(page).locator("svg")).toHaveCount(0)
  })

  test("the footer has no status without a rate", async ({ page }) => {
    await stageLiveTraffic(page, { rate: true, series: true })
    await login(page)
    await page.goto("/")
    await expect(statusLink(page)).toContainText("Live traffic")

    await stageLiveTraffic(page, { rate: false, series: false })
    await refetchShell(page)
    await expect(statusLink(page)).toHaveCount(0)
  })

  test("the collapsed sidebar shows a live dot", async ({ page }) => {
    await stageLiveTraffic(page, { rate: true, series: true })
    await login(page)
    await page.goto("/")
    await expect(statusLink(page)).toContainText("Live traffic")

    await page.locator('[data-slot="sidebar-trigger"]').click()
    await expect(page.locator('[data-slot="sidebar"]').first()).toHaveAttribute(
      "data-state",
      "collapsed",
    )
    await statusLink(page).hover()
    await expect(page.getByRole("tooltip")).toHaveText("Live traffic: 64 req/min")
  })

  test("Settings is the last item of the page list", async ({ page }) => {
    await login(page)
    await page.goto("/")

    const items = page.locator('[data-sidebar="group-content"] [data-sidebar="menu-button"]')
    await expect(items.last()).toHaveText("Settings")
    const settingsMenu = page.locator('[data-sidebar="menu"]').filter({ hasText: "Settings" })
    expect(
      await settingsMenu.evaluate(
        (menu) => menu.previousElementSibling?.getAttribute("data-sidebar") ?? null,
      ),
    ).toBe("separator")
  })
})
