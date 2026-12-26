import { expect, test, type Page } from "@playwright/test"
import { blankMapStyle, emptyMapLocations, mapLaunchOptions } from "./map-fixtures"
import {
  DESKTOP,
  accessRows,
  firstRow,
  inViewActionsButton,
  mainScrollTop,
  openAccessLogs,
  scrollMain,
  setupPage,
} from "./page-scroll-fixtures"

test.use({ launchOptions: mapLaunchOptions })

async function routeMap(page: Page) {
  await page.addInitScript(() => {
    localStorage.setItem("geometrikks-map-layer", "markers")
    localStorage.setItem("geometrikks-map-live", "false")
    localStorage.setItem("geometrikks-server-markers-enabled", "false")
  })
  await emptyMapLocations(page)
  await page.route("**/api/v1/geo-locations/top-ips?*", (route) =>
    route.fulfill({ json: { topIps: [] } }),
  )
  await page.route("**/api/v1/geo-locations/server-locations*", (route) =>
    route.fulfill({ json: { locations: [] } }),
  )
  await page.route("**/api/v1/geo-events/facets**", (route) =>
    route.fulfill({
      json: {
        servers: ["example.test"],
        countries: [{ code: "NO", name: "Norway" }],
        cities: ["Oslo"],
      },
    }),
  )
  await blankMapStyle(page)
}

test.describe("desktop", () => {
  test.use({ viewport: DESKTOP })

  test("Back restores the scroll after the next page replaces its URL on mount", async ({
    page,
  }) => {
    test.slow()
    await routeMap(page)
    await openAccessLogs(page)
    const scrolled = await scrollMain(page, 400)
    const actions = await inViewActionsButton(page)
    const flyToMap = async () => {
      await actions.click()
      await page.getByText("Fly to on the map", { exact: true }).filter({ visible: true }).click()
      // The IP has no locations, so the map replaces ?focusIp with no focus.
      // A Back before that replace lands would have it replace the Access
      // Logs entry instead. Starting WebGL in swiftshader can hold the page's
      // main thread for seconds on a busy machine.
      await expect(page).toHaveURL(/\/map$/, { timeout: 30_000 })
    }
    const backToAccessLogs = async () => {
      await page.goBack()
      await expect(page).toHaveURL(/\/access-logs$/)
      await expect(firstRow(page)).toBeVisible()
      await expect
        .poll(async () => Math.abs((await mainScrollTop(page)) - scrolled))
        .toBeLessThanOrEqual(10)
    }

    // The map waits for the IP's locations before it replaces ?focusIp. On
    // the second visit they are cached, so it replaces the URL as it mounts.
    await flyToMap()
    await backToAccessLogs()
    await flyToMap()
    await backToAccessLogs()
  })
})

test.describe("portrait phone", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true })

  test("Back from Show on map reopens the record and restores the scroll once the rows load", async ({
    page,
  }) => {
    test.slow()
    await routeMap(page)
    await setupPage(page)
    let rowsGate: Promise<void> | undefined
    let releaseRows = () => {}
    await page.route(
      (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
      async (route) => {
        await rowsGate
        return route.fulfill({
          json: { items: accessRows, total: accessRows.length, limit: 20, offset: 0 },
        })
      },
    )
    await page.goto("/access-logs")
    await expect(firstRow(page)).toBeVisible()
    await scrollMain(page, 400)

    const height = page.viewportSize()!.height
    let opened = false
    for (const url of await page
      .locator("table tr[data-index]")
      .getByText(/^\/request\//)
      .all()) {
      const box = await url.boundingBox()
      if (!box || box.y < 200 || box.y + box.height > height - 160) continue
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2)
      opened = true
      break
    }
    expect(opened).toBe(true)
    const sheet = page.locator('[data-slot="sheet-content"][data-state="open"]')
    await expect(sheet).toBeVisible()
    const scrolled = await mainScrollTop(page)
    expect(scrolled).toBeGreaterThan(50)

    await sheet.getByRole("button", { name: "Show on map" }).click()
    await expect(page).toHaveURL(/\/map$/, { timeout: 30_000 })
    // A new refresh time misses the cached rows, so Access Logs loads them again.
    rowsGate = new Promise<void>((resolve) => {
      releaseRows = resolve
    })
    await page.getByRole("button", { name: "Refresh data" }).filter({ visible: true }).click()

    await page.goBack()
    // The record lives in the URL, so Back returns to it.
    await expect(page).toHaveURL(/\/access-logs\?.*record=/)
    await expect(sheet).toBeVisible()
    releaseRows()
    await expect(firstRow(page)).toBeVisible()
    await expect
      .poll(async () => Math.abs((await mainScrollTop(page)) - scrolled))
      .toBeLessThanOrEqual(10)
  })
})
