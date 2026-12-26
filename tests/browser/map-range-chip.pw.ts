import { blankMapStyle, box, mockMapLocations } from "./map-fixtures"
import { expect, test, type Page } from "@playwright/test"
import { login } from "./login"
import { emulateSafeAreas, IPHONE_LANDSCAPE_INSETS, type SafeAreaInsets } from "./safe-areas"

test.use({
  launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
})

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
    await openMap(page)
    await expect(page.locator("[data-shell-top] header")).toHaveCount(0)
    expect((await box(page.locator(".fullscreen-map"))).y).toBe(0)

    const chipBox = await box(chip(page))
    expect(chipBox.height).toBe(44)
    expect(Math.abs(chipBox.y - (IPHONE_PORTRAIT_INSETS.top! + 12))).toBeLessThanOrEqual(1)
    expect(Math.abs(393 - 20 - (chipBox.x + chipBox.width))).toBeLessThanOrEqual(1)
    const pillBox = await box(actionPill(page))
    expect(Math.abs(chipBox.x + chipBox.width - (pillBox.x + pillBox.width))).toBeLessThanOrEqual(1)

    const refresh = chip(page).getByRole("button", { name: "Refresh data", exact: true })
    const range = chip(page).getByRole("button", { name: /^Time range and refresh/ })
    expect((await box(refresh)).height).toBe(36)
    expect((await box(range)).height).toBe(36)
    await range.tap()
    const drawer = page.getByRole("dialog", { name: "Time range and refresh" })
    await expect(drawer).toBeVisible()
    await expect(drawer.getByRole("radiogroup", { name: "Auto refresh" })).toBeVisible()
  })

  test("other pages keep their header", async ({ page }) => {
    await login(page)
    await page.goto("/access-logs")
    await expect(page.locator("[data-shell-top] header")).toBeVisible()
    await expect(chip(page)).toHaveCount(0)
  })

  test("the live pill shares the chip's row", async ({ page }) => {
    await emulateSafeAreas(page, IPHONE_PORTRAIT_INSETS)
    await openMap(page, { live: true })
    const vitals = await box(page.locator("[data-live-pill] button"))
    const chipBox = await box(chip(page))
    expect(Math.abs(centreY(vitals) - centreY(chipBox))).toBeLessThanOrEqual(2)
    expect(vitals.x).toBeCloseTo(16, 0)
    await expect(
      page.locator("[data-live-pill]").getByText("/min", { exact: true }),
    ).toBeInViewport()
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
    await openMap(page)
    await expect(page.locator("[data-shell-top] header")).toHaveCount(0)
    const chipBox = await box(chip(page))
    expect(Math.abs(chipBox.y - 12)).toBeLessThanOrEqual(1)
    expect(
      Math.abs(932 - IPHONE_LANDSCAPE_INSETS.right - (chipBox.x + chipBox.width)),
    ).toBeLessThanOrEqual(1)
    const pillBox = await box(actionPill(page))
    expect(pillBox.y).toBeGreaterThan(chipBox.y + chipBox.height)

    await chip(page)
      .getByRole("button", { name: /^Time range and refresh/ })
      .tap()
    const drawer = page.getByRole("dialog", { name: "Time range and refresh" })
    await expect(drawer).toBeVisible()
    await expect(drawer.getByRole("radiogroup", { name: "Auto refresh" })).toBeVisible()
  })

  test("the live pill shares the chip's row", async ({ page }) => {
    await emulateSafeAreas(page, IPHONE_LANDSCAPE_INSETS)
    await openMap(page, { live: true })
    const vitals = await box(page.locator("[data-live-pill] button"))
    const chipBox = await box(chip(page))
    expect(Math.abs(centreY(vitals) - centreY(chipBox))).toBeLessThanOrEqual(2)
    expect(vitals.x).toBeCloseTo(IPHONE_LANDSCAPE_INSETS.left, 0)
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

test.describe("desktop", () => {
  test.use({ viewport: { width: 1360, height: 900 } })

  test("the map keeps its header and has no chip", async ({ page }) => {
    await openMap(page)
    await expect(page.locator("[data-shell-top] header")).toBeVisible()
    await expect(chip(page)).toHaveCount(0)
  })
})
