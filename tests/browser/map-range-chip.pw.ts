import { blankMapStyle, box, mockMapLocations, mapLaunchOptions } from "./map-fixtures"
import { expect, test, type Page } from "@playwright/test"
import { login } from "./login"
import { emulateSafeAreas, IPHONE_LANDSCAPE_INSETS, type SafeAreaInsets } from "./safe-areas"

test.use({ launchOptions: mapLaunchOptions })

const IPHONE_PORTRAIT_INSETS: SafeAreaInsets = { top: 59, left: 0, right: 0, bottom: 34 }

async function openMap(page: Page, { live = false, path = "/map" } = {}) {
  await login(page)
  await mockMapLocations(page, live)
  await blankMapStyle(page, { glyphs: true })
  await page.goto(path)
  await expect(page.locator(".maplibregl-canvas")).toBeVisible()
}

const chip = (page: Page) => page.getByRole("group", { name: "Time range", exact: true })
const actionPill = (page: Page) =>
  page.getByRole("navigation", { name: "Map actions", exact: true })

const centreY = (found: { y: number; height: number }) => found.y + found.height / 2

test.describe("portrait phone", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true })

  test("the map has no header, and the range chip floats top right", async ({ page }) => {
    await emulateSafeAreas(page, IPHONE_PORTRAIT_INSETS)
    await openMap(page, { live: true })
    await expect(page.locator("[data-shell-top] header")).toHaveCount(0)
    expect((await box(page.locator(".fullscreen-map"))).y).toBe(0)

    const chipBox = await box(chip(page))
    expect(chipBox.height).toBe(44)
    expect(Math.abs(chipBox.y - (IPHONE_PORTRAIT_INSETS.top! + 12))).toBeLessThanOrEqual(1)
    expect(Math.abs(393 - 20 - (chipBox.x + chipBox.width))).toBeLessThanOrEqual(1)
    const pillBox = await box(actionPill(page))
    expect(Math.abs(chipBox.x + chipBox.width - (pillBox.x + pillBox.width))).toBeLessThanOrEqual(1)

    const vitals = await box(page.locator("[data-live-pill] button"))
    expect(Math.abs(centreY(vitals) - centreY(chipBox))).toBeLessThanOrEqual(2)
    expect(vitals.x).toBeCloseTo(16, 0)
    await expect(
      page.locator("[data-live-pill]").getByText("/min", { exact: true }),
    ).toBeInViewport()

    const refresh = chip(page).getByRole("button", { name: "Refresh data", exact: true })
    const range = chip(page).getByRole("button", { name: /^Time range and refresh/ })
    expect((await box(refresh)).height).toBe(36)
    expect((await box(range)).height).toBe(36)
    await range.tap()
    const drawer = page.getByRole("dialog", { name: "Time range and refresh" })
    await expect(drawer).toBeVisible()
    await expect(drawer.getByRole("radiogroup", { name: "Auto refresh" })).toBeVisible()
  })

  test("a shared marker lets you switch and clear an IP radius with Live on", async ({ page }) => {
    const ipv6 = "2001:db8:abcd:1234:5678:9abc:def0:1234"
    await page.setViewportSize({ width: 320, height: 812 })
    await emulateSafeAreas(page, IPHONE_PORTRAIT_INSETS)
    await page.route("**/api/v1/geo-locations/131/top-ips*", (route) =>
      route.fulfill({
        json: {
          locationId: 131,
          uniqueIps: 3,
          topIps: [5, 50, null].map((km, index) => ({
            ipAddress: index === 1 ? ipv6 : "192.0.2." + (index + 1),
            eventCount: [20, 15, 5][index],
            location: null,
            minAccuracyRadiusKm: km,
            maxAccuracyRadiusKm: km,
          })),
        },
      }),
    )
    await openMap(page, { live: true, path: "/map?focus=131" })
    const clear = page.getByRole("button", { name: /^Clear accuracy radius/ })
    const distances = page.getByRole("button", { name: /km accuracy radius for/ })
    await expect(distances).toHaveCount(2)
    await expect(clear).toHaveCount(0)
    await distances.first().tap()
    await expect(clear).toHaveAccessibleName("Clear accuracy radius for 192.0.2.1, 5 km")
    await expect(clear).toContainText("192.0.2.1", { useInnerText: true })
    await expect(clear).toContainText("5 km", { useInnerText: true })
    await expect(distances.first()).toHaveAttribute("aria-pressed", "true")
    await expect(
      page.getByRole("listitem").filter({
        has: page.getByRole("button", { pressed: true, name: /km accuracy radius for/ }),
      }),
    ).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
    await distances.last().tap()
    await expect(clear).toHaveAccessibleName(`Clear accuracy radius for ${ipv6}, 50 km`)
    await expect(clear).toHaveText("50 km", { useInnerText: true })
    await expect(distances.first()).toHaveAttribute("aria-pressed", "false")
    await clear.tap()
    await expect(clear).toHaveCount(0)
  })

  test("the chip stays while a location panel is open", async ({ page }) => {
    await openMap(page, { path: "/map?focus=131" })
    await expect(page.getByRole("dialog")).toBeVisible()
    await expect(chip(page)).toBeVisible()
  })
})

test.describe("phone held sideways", () => {
  test.use({ viewport: { width: 932, height: 430 }, hasTouch: true, isMobile: true })

  test("the map has no header, and the chip sits above the action pill", async ({ page }) => {
    await emulateSafeAreas(page, IPHONE_LANDSCAPE_INSETS)
    await openMap(page, { live: true })
    await expect(page.locator("[data-shell-top] header")).toHaveCount(0)
    const chipBox = await box(chip(page))
    expect(Math.abs(chipBox.y - 12)).toBeLessThanOrEqual(1)
    expect(
      Math.abs(932 - IPHONE_LANDSCAPE_INSETS.right - (chipBox.x + chipBox.width)),
    ).toBeLessThanOrEqual(1)
    const pillBox = await box(actionPill(page))
    expect(pillBox.y).toBeGreaterThan(chipBox.y + chipBox.height)

    const vitals = await box(page.locator("[data-live-pill] button"))
    expect(Math.abs(centreY(vitals) - centreY(chipBox))).toBeLessThanOrEqual(2)
    expect(vitals.x).toBeCloseTo(IPHONE_LANDSCAPE_INSETS.left, 0)

    await chip(page)
      .getByRole("button", { name: /^Time range and refresh/ })
      .tap()
    const drawer = page.getByRole("dialog", { name: "Time range and refresh" })
    await expect(drawer).toBeVisible()
    await expect(drawer.getByRole("radiogroup", { name: "Auto refresh" })).toBeVisible()
  })

  test("a location panel hides the chip until it closes", async ({ page }) => {
    await openMap(page, { path: "/map?focus=131" })
    const panel = page.getByRole("dialog")
    await expect(panel).toBeVisible()
    await expect(chip(page)).toBeHidden()
    await page.keyboard.press("Escape")
    await expect(panel).toBeHidden()
    await expect(chip(page)).toBeVisible()
  })
})
