import { expect, test, type Page } from "@playwright/test"
import { mapCenter, settledCenter } from "./map-center"
import { mapLaunchOptions } from "./map-fixtures"

test.use({
  launchOptions: mapLaunchOptions,
  serviceWorkers: "block",
})

const NEW_YORK = [-74, 40.7]
const TOKYO = [139.7, 35.7]

const locationAt = (coordinates: number[]) => ({
  type: "Feature",
  geometry: { type: "Point", coordinates },
  properties: {
    id: 1,
    geohash: "dr5r",
    city: null,
    countryCode: "US",
    countryName: "United States",
    eventCount: 40,
    lastHit: null,
    topIps: [],
  },
})

/** Opens Geo Logs with one mocked location. The returned function changes what the next request finds. */
async function openGeoLogs(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
  await page.addInitScript(() => {
    localStorage.setItem(
      "geometrikks-time-range",
      JSON.stringify({ range: "24h", pollInterval: 0, granularity: "auto" }),
    )
    localStorage.setItem("mutedIpsVersion", "empty")
  })
  await page.route("**/static/basemaps/*.json*", (route) =>
    route.fulfill({ json: { version: 8, sources: {}, layers: [] } }),
  )
  let coordinates: number[] | null = NEW_YORK
  await page.route("**/api/v1/geo-locations/geojson?*", (route) =>
    route.fulfill({
      json: {
        type: "FeatureCollection",
        stats: { events: 40, countries: 1, cities: 1, locations: 1 },
        features: coordinates ? [locationAt(coordinates)] : [],
      },
    }),
  )
  await page.goto("/geo-logs")
  await expect.poll(() => mapCenter(page).catch(() => null)).toEqual(NEW_YORK)
  return (next: number[] | null) => {
    coordinates = next
  }
}

async function chooseRange(page: Page, current: string, label: string) {
  const answered = page.waitForResponse("**/api/v1/geo-locations/geojson?*")
  await page
    .getByRole("button", { name: new RegExp(`^Time range: ${current},`) })
    .first()
    .click()
  await page.getByRole("menuitem", { name: label, exact: true }).click()
  await answered
}

test("the Geo Logs map keeps its view when the time range changes", async ({ page }) => {
  const nextLocation = await openGeoLogs(page)
  nextLocation(TOKYO)
  await chooseRange(page, "Last 24 hours", "7d")
  expect(await settledCenter(page)).toEqual(NEW_YORK)
})

test("the Geo Logs map comes back at the same view after an empty range", async ({ page }) => {
  const nextLocation = await openGeoLogs(page)
  nextLocation(null)
  await chooseRange(page, "Last 24 hours", "7d")
  await expect(page.locator(".maplibregl-map")).toHaveCount(0)
  nextLocation(TOKYO)
  await chooseRange(page, "Last 7 days", "24h")
  await expect(page.locator(".maplibregl-map")).toHaveCount(1)
  expect(await settledCenter(page)).toEqual(NEW_YORK)
})
