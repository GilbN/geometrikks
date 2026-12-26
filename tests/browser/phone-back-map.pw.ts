import { crowdsecStatus } from "./api-stubs"
import { blankMapStyle, mapLaunchOptions } from "./map-fixtures"
import { expect, test, type Page } from "@playwright/test"
import { login } from "./login"

test.use({
  launchOptions: mapLaunchOptions,
  viewport: { width: 393, height: 852 },
  hasTouch: true,
  isMobile: true,
})

const IP = "203.0.113.7"

async function routeMap(page: Page, layer = "markers") {
  await page.addInitScript((savedLayer) => {
    localStorage.setItem("geometrikks-map-layer", savedLayer)
    localStorage.setItem("geometrikks-map-live", "false")
    localStorage.setItem("geometrikks-server-markers-enabled", "false")
  }, layer)
  await page.route("**/api/v1/geo-locations/geojson?*", (route) =>
    route.fulfill({
      json: {
        type: "FeatureCollection",
        stats: { events: 40, countries: 1, cities: 1, locations: 1 },
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: [10.75, 59.91] },
            properties: {
              id: 131,
              geohash: "u0yj",
              city: "Oslo",
              countryCode: "NO",
              countryName: "Norway",
              eventCount: 40,
              lastHit: null,
              topIps: [],
            },
          },
        ],
      },
    }),
  )
  await page.route("**/api/v1/geo-locations/131/top-ips*", (route) =>
    route.fulfill({
      json: {
        locationId: 131,
        uniqueIps: 1,
        topIps: [
          { ipAddress: IP, eventCount: 40, location: null, asn: null, asOrganization: null },
        ],
      },
    }),
  )
  await blankMapStyle(page)
}

async function routeInspectorLocation(page: Page) {
  await page.route("**/api/v1/geo-events/logs?*", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            locationId: 131,
            city: "Oslo",
            countryCode: "NO",
            countryName: "Norway",
            latitude: 59.91,
            longitude: 10.75,
            ipAddress: IP,
            eventCount: 40,
          },
        ],
        total: 1,
      },
    }),
  )
}

test("one Back from a location preview restores the inspector and its log window", async ({
  page,
}) => {
  await login(page)
  await routeMap(page, "heatmap")
  const logWindow = { from: "2026-08-16T12:00:00Z", to: "2026-08-16T12:59:59.999999Z" }
  await routeInspectorLocation(page)
  await page.goto(
    "/access-logs?" + new URLSearchParams({ inspect: IP, logWindow: JSON.stringify(logWindow) }),
  )
  const preview = page.getByRole("link", { name: /Show approximate location on map, Oslo/ })
  const request = page.waitForRequest("**/api/v1/geo-locations/geojson?*")
  await preview.tap()
  expect(new URL((await request).url()).searchParams.get("fromTimestamp")).toBe(logWindow.from)
  await expect(page.getByRole("dialog", { name: "Oslo" })).toBeVisible()
  await expect(page).not.toHaveURL(/focus=|inspect=/)
  expect(await page.evaluate(() => localStorage.getItem("geometrikks-map-layer"))).toBe("heatmap")
  await page.goBack()
  await expect(preview).toBeVisible()
  expect(JSON.parse(new URL(page.url()).searchParams.get("logWindow")!)).toEqual(logWindow)
})

test("Back from the preview restores the inspector, then the original map panel", async ({
  page,
}) => {
  await routeInspectorLocation(page)
  await login(page)
  await routeMap(page)
  await page.goto("/map?focus=131")

  const panel = page.getByRole("dialog", { name: "Oslo" })
  await expect(panel).toBeVisible()
  await expect(page).toHaveURL(/\/map$/)
  await panel.getByRole("button", { name: `Inspect ${IP}` }).click()
  const inspector = page.getByRole("dialog", { name: new RegExp(IP.replaceAll(".", "\\.")) })
  await expect(inspector).toBeVisible()
  await inspector.getByRole("link", { name: /Show approximate location/ }).tap()
  await expect(panel).toBeVisible()
  await expect(page).toHaveURL(/\/map$/)
  await panel.getByRole("button", { name: `Inspect ${IP}` }).tap()
  await expect(inspector).toBeVisible()
  await page.goBack()
  await expect(panel).toBeVisible()
  await page.goBack()
  await expect(inspector).toBeVisible()

  await page.goBack()
  await expect(inspector).toBeHidden()
  await expect(page).toHaveURL(/\/map$/)
  await expect(panel).toBeVisible()

  await page.goBack()
  await expect(panel).toBeHidden()
  await expect(page).toHaveURL(/\/map$/)
  await expect(page.locator(".maplibregl-canvas")).toBeVisible()
})

test("Back closes a ban drawer over the map panel and leaves the panel open", async ({ page }) => {
  await login(page)
  await routeMap(page)
  // Only opens the drawer: no ban is sent.
  await crowdsecStatus(page, { writeEnabled: true, liveUpdates: true })
  await page.route("**/api/v1/crowdsec/banned-ips", (route) => route.fulfill({ json: [] }))
  await page.goto("/map?focus=131")

  const panel = page.getByRole("dialog", { name: "Oslo" })
  await expect(panel).toBeVisible()
  await panel.getByRole("button", { name: `Ban ${IP}` }).click()
  const drawer = page.getByRole("dialog", { name: IP, exact: true })
  await expect(drawer).toBeVisible()

  await page.goBack()
  await expect(drawer).toBeHidden()
  await expect(page).toHaveURL(/\/map$/)
  await expect(panel).toBeVisible()
})
