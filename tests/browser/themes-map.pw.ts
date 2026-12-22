import { expect, test } from "@playwright/test"
import { THEME_STORAGE_KEYS, VISION_OPTIONS } from "../../resources/lib/theme"
import { mapCenter, settledCenter } from "./map-center"
import { visionPalette } from "../../resources/lib/color-vision"
import { imageId } from "../../resources/components/map/bannedRingImage"
test.use({
  launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
  serviceWorkers: "block",
})

for (const vision of VISION_OPTIONS) {
  test(`Color vision keeps the live map selection on a System switch with ${vision}`, async ({
    page,
  }) => {
    const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
    if (!password) throw new Error("Administrator credentials are required")
    expect(
      (
        await page.request.post("/api/v1/auth/login", { data: { username: "admin", password } })
      ).ok(),
    ).toBe(true)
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
    await page.route("**/gl/*/style.json*", (route) =>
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
