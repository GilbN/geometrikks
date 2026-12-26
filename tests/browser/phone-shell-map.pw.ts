import { expect, test } from "@playwright/test"
import { moreCell, moreMenu } from "./drawers"
import { login } from "./login"
import { blankMapStyle, mapLaunchOptions } from "./map-fixtures"
import { emulateSafeAreas, IPHONE_LANDSCAPE_INSETS } from "./safe-areas"

test.use({ launchOptions: mapLaunchOptions })

test.describe("More on a phone held sideways", () => {
  const insets = { ...IPHONE_LANDSCAPE_INSETS, top: 24 }
  test.use({
    viewport: { width: 932, height: 430 },
    hasTouch: true,
    isMobile: true,
  })

  test("closes on a scrim tap that never reaches the map", async ({ page }) => {
    await emulateSafeAreas(page, insets)
    await login(page)
    await blankMapStyle(page)
    await page.goto("/map")
    const canvas = page.locator(".maplibregl-canvas")
    await expect(canvas).toBeVisible()
    await canvas.evaluate((el) => {
      const counts = { pointerdown: 0, click: 0 }
      Object.assign(window, { mapHits: counts })
      el.addEventListener("pointerdown", () => counts.pointerdown++)
      el.addEventListener("click", () => counts.click++)
    })

    await moreCell(page).tap()
    const menu = moreMenu(page)
    await expect(menu).toBeVisible()
    const box = (await menu.boundingBox())!
    const x = box.x > insets.left + 40 ? box.x - 20 : box.x + box.width + 20
    await page.touchscreen.tap(x, box.y + box.height / 2)

    await expect(menu).toBeHidden()
    await expect(moreCell(page)).toBeFocused()
    await expect(page).toHaveURL(/\/map$/)
    expect(await page.evaluate(() => (window as unknown as { mapHits: unknown }).mapHits)).toEqual({
      pointerdown: 0,
      click: 0,
    })
    expect(
      await page
        .locator('[data-slot="sidebar-inset"] main')
        .evaluate((el) => el.closest("[inert]") === null),
    ).toBe(true)
  })
})
