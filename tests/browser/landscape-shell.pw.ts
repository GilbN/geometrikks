import { expect, test, type Page } from "@playwright/test"
import { refetchShell, stageLiveTraffic } from "./live-traffic"
import { emulateSafeAreas, IPHONE_LANDSCAPE_INSETS } from "./safe-areas"

test.use({ serviceWorkers: "block" })

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
}

test.describe("phone held sideways", () => {
  test.use({ viewport: { width: 932, height: 430 }, hasTouch: true, isMobile: true })

  test("shows the compact tab bar and no sidebar", async ({ page }) => {
    await login(page)
    await page.goto("/")
    await expect(page.locator("[data-tab-bar]")).toHaveAttribute("data-compact")
    await expect(page.locator('[data-slot="sidebar"]')).toHaveCount(0)
  })

  test("More drops its card column when there are no cards", async ({ page }) => {
    await stageLiveTraffic(page, { rate: true, series: true })
    await login(page)
    await page.goto("/")

    await page.locator("[data-tab-bar]").getByRole("button").click()
    const more = page.getByRole("dialog", { name: "More" })
    const cardColumn = more.locator(String.raw`div.w-\[290px\]`)
    await expect(cardColumn).toBeVisible()
    await expect(more.getByRole("link", { name: /^Live traffic/ })).toBeVisible()

    await stageLiveTraffic(page, { rate: false, series: false })
    await refetchShell(page)
    await expect(cardColumn).toBeHidden()
    const firstDestination = (await more.getByRole("link").first().boundingBox())!
    const sheet = (await more.boundingBox())!
    expect(firstDestination.x).toBeLessThanOrEqual(sheet.x + 1)
    await page.unrouteAll({ behavior: "ignoreErrors" })
  })

  test("keeps page content clear of the notches and the map full-bleed", async ({ page }) => {
    const { left, right } = IPHONE_LANDSCAPE_INSETS
    await emulateSafeAreas(page, IPHONE_LANDSCAPE_INSETS)
    await login(page)
    await page.goto("/")

    const card = page.locator('main [data-slot="card"]').first()
    // Loading cards are swapped for loaded ones, so both edges come from one box.
    await expect
      .poll(async () => {
        const box = await card.boundingBox()
        return (
          box && {
            left: box.x >= left && box.x <= left + 2,
            clearsRight: box.x + box.width <= 932 - right,
          }
        )
      })
      .toEqual({ left: true, clearsRight: true })

    await page.goto("/map")
    const map = page.locator(".fullscreen-map")
    await expect(map).toBeVisible()
    const mapBox = (await map.boundingBox())!
    expect(mapBox.x).toBe(0)
    expect(mapBox.width).toBe(932)
  })

  test("shell clears the landscape safe areas", async ({ page }) => {
    const { left, right } = IPHONE_LANDSCAPE_INSETS
    await emulateSafeAreas(page, IPHONE_LANDSCAPE_INSETS)
    await login(page)
    await page.goto("/map")

    const bar = page.locator("[data-tab-bar]")
    await expect(bar).toBeVisible()
    const barBox = (await bar.boundingBox())!
    expect(barBox.x).toBeGreaterThanOrEqual(left)
    expect(barBox.x + barBox.width).toBeLessThanOrEqual(932 - right)

    // The phone map has no header.
    await page.goto("/")
    const headerContent = (await page
      .locator("header")
      .first()
      .locator(":scope > *")
      .first()
      .boundingBox())!
    expect(headerContent.x).toBeGreaterThanOrEqual(left)

    const headerButtons = page.locator("header").first().getByRole("button")
    const lastHeaderButton = (await headerButtons.last().boundingBox())!
    expect(lastHeaderButton.x + lastHeaderButton.width).toBeLessThanOrEqual(932 - right)

    // The inspector is modal, so the header above is measured before it opens.
    await page.goto("/?inspect=192.0.2.1")
    const sheet = page.getByRole("dialog").filter({ hasText: "192.0.2.1" })
    await expect(sheet).toBeVisible()
    // The sheet slides in from the right, so measure it once that ends.
    await sheet.evaluate((element) =>
      Promise.all(
        element.getAnimations().map((animation) => animation.finished.catch(() => undefined)),
      ),
    )
    const close = (await sheet.getByRole("button", { name: "Close" }).first().boundingBox())!
    expect(close.x + close.width).toBeLessThanOrEqual(932 - right)
  })
})
