import { mapColors } from "../../resources/themes/basemap"
import { findMap } from "./find-map"
import { expect, test } from "@playwright/test"
import { login } from "./login"
import { THEME_STORAGE_KEYS, VISION_OPTIONS } from "../../resources/lib/theme"
import { mapCenter, settledCenter } from "./map-center"
import { visionPalette } from "../../resources/lib/color-vision"
import { imageId } from "../../resources/components/map/bannedRingImage"
test.use({
  launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
})

for (const vision of VISION_OPTIONS) {
  test(`Color vision keeps the live map selection on a System switch with ${vision}`, async ({
    page,
  }) => {
    await login(page)
    await page.setViewportSize({ width: 1440, height: 960 })
    await page.emulateMedia({ colorScheme: "light" })
    await page.addInitScript(
      ({ keys, vision }) => {
        localStorage.setItem(keys.mode, "system")
        localStorage.setItem(keys.colorVision, vision)
        localStorage.setItem("geometrikks-map-live", "true")
      },
      { keys: THEME_STORAGE_KEYS, vision },
    )
    await page.route("**/api/v1/settings", async (route) => {
      const settings = await (await route.fetch()).json()
      settings.map.serverLatitude = 59.91
      settings.map.serverLongitude = 10.75
      await route.fulfill({ json: settings })
    })
    await page.route("**/static/basemaps/*.json*", (route) =>
      route.fulfill({
        json: {
          version: 8,
          sources: {},
          layers: [
            {
              id: "base",
              type: "background",
              paint: {
                "background-color": route.request().url().includes("dark") ? "#182030" : "#f8f8ff",
              },
            },
          ],
        },
      }),
    )
    await page.goto("/map?demoTraffic=burst")
    const feed = page.getByRole("complementary", { name: "Live traffic" })
    const row = feed
      .getByRole("button")
      .filter({ hasText: /· demo/ })
      .first()
    await expect(row).toBeVisible()
    await expect(async () => {
      await mapCenter(page, imageId("ban", visionPalette(vision, "aurora", "light")))
    }).toPass({ timeout: 10000 })
    await row.click()
    const selected = page
      .locator(".geo-popup")
      .getByText(/203\.0\.113\.\d+/)
      .first()
    await expect(selected).toBeVisible()
    const ip = await selected.innerText()
    const center = await settledCenter(page)
    await page.emulateMedia({ colorScheme: "dark" })
    await expect(page.locator("html")).toHaveClass("dark")
    await expect(async () =>
      expect(
        await mapCenter(page, imageId("ban", visionPalette(vision, "aurora", "dark"))),
      ).toEqual(center),
    ).toPass({ timeout: 10000 })
    await expect(selected).toHaveText(ip)
    const latest = await row.innerText()
    await expect.poll(() => row.innerText()).not.toBe(latest)
  })
}

test("The map tint follows the saved themes independently of traffic colors", async ({ page }) => {
  await login(page)
  await page.emulateMedia({ colorScheme: "dark" })
  await page.goto("/settings/appearance")
  await page.getByRole("radio", { name: "System", exact: true }).click()
  await page.getByRole("button", { name: "Moss", exact: true }).click()
  await page.getByRole("button", { name: "Forge light theme", exact: true }).click()
  const tint = page.getByRole("switch", { name: "Tint maps" })
  await expect(tint).not.toBeChecked()
  await tint.click()
  await page.reload()
  await expect(tint).toBeChecked()
  await expect(page.getByRole("switch", { name: "Use theme colors" })).not.toBeChecked()
  await page.route("**/static/basemaps/*.json*", (route) =>
    route.fulfill({
      json: {
        version: 8,
        sources: {},
        layers: [{ id: "background", type: "background", paint: { "background-color": "#000" } }],
      },
    }),
  )
  await page.goto("/map")
  await expect(page.locator(".maplibregl-canvas")).toBeVisible()
  await findMap(page)
  const land = () =>
    page.evaluate(() => window.__shotsMap.getPaintProperty("background", "background-color"))
  await expect.poll(land).toBe(mapColors.moss.dark.land)
  await page.emulateMedia({ colorScheme: "light" })
  await expect.poll(land).toBe(mapColors.forge.light.land)
})
