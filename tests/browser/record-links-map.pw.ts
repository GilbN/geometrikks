import { expect, test } from "@playwright/test"
import { loginWithRange } from "./login"
import { blankMapStyle, mapLaunchOptions } from "./map-fixtures"
import { openAccessLogRecord, routeAccessLogs, sheet } from "./record-links-fixtures"

test.use({ launchOptions: mapLaunchOptions })

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 393, height: 852 },
    hasTouch: true,
    isMobile: true,
  })

  test("Back from the map returns to the record", async ({ page }) => {
    await loginWithRange(page)
    await blankMapStyle(page)
    await routeAccessLogs(page)
    await openAccessLogRecord(page, 1)
    await sheet(page).getByRole("button", { name: "Show on map" }).click()
    await expect(page).toHaveURL(/\/map/)
    await expect(page).not.toHaveURL(/record=/)

    await page.goBack()
    await expect(page).toHaveURL(/\/access-logs\?.*record=2/)
    await expect(sheet(page)).toContainText("Request #2")
  })
})
