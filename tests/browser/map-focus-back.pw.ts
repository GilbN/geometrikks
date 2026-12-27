import { blankMapStyle, mapLaunchOptions, mockMapLocations } from "./map-fixtures"
import { findMap } from "./find-map"
import { expect, test, type Page, type Route } from "@playwright/test"
import { login } from "./login"
import type { GeoLogEntry, TopGeoIp } from "../../resources/generated/api/types.gen"

test.use({ launchOptions: mapLaunchOptions })

const LOGGED_IP = "198.51.100.7"
const TOP_IP = "203.0.113.9"

const entry: GeoLogEntry = {
  asOrganization: null,
  asn: null,
  city: "Oslo",
  countryCode: "NO",
  countryName: "Norway",
  eventCount: 3,
  ipAddress: LOGGED_IP,
  lastSeen: new Date().toISOString(),
  latitude: 59.9,
  locationId: 130,
  minAccuracyRadiusKm: null,
  maxAccuracyRadiusKm: null,
  longitude: 10.7,
  postalCode: null,
  servers: ["a.test"],
  state: null,
  stateCode: null,
}
const topIp: TopGeoIp = {
  asOrganization: null,
  asn: null,
  city: "Oslo",
  countryCode: "NO",
  eventCount: 5,
  ipAddress: TOP_IP,
}
const logsPage = { items: [entry], total: 1, limit: 50, offset: 0 }
const locations = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [10.7, 59.9] },
      properties: {
        id: 130,
        eventCount: 3,
        city: "Oslo",
        countryCode: "NO",
        countryName: "Norway",
      },
    },
  ],
}

function holder() {
  const held: Route[] = []
  let holding = true
  return {
    held,
    hold: (route: Route) => (holding ? void held.push(route) : route.continue()),
    release: async (settle: (route: Route) => Promise<void>) => {
      holding = false
      await Promise.all(held.splice(0).map(settle))
    },
  }
}

async function setup(page: Page) {
  await login(page)
  await page.addInitScript(() => {
    localStorage.setItem("geometrikks-map-layer", "markers")
    localStorage.setItem("geometrikks-map-live", "false")
    localStorage.setItem("geometrikks-server-markers-enabled", "false")
  })
  await blankMapStyle(page)
  const lookup = holder()
  const geojson = holder()
  await page.route("**/api/v1/geo-events/logs?*", (route) => {
    if (new URL(route.request().url()).searchParams.has("ipAddressIn")) return lookup.hold(route)
    return route.fulfill({ json: logsPage })
  })
  await page.route("**/api/v1/geo-events/top-ips?*", (route) =>
    route.fulfill({ json: { items: [topIp] } }),
  )
  await page.route("**/api/v1/geo-locations/geojson*", (route) => geojson.hold(route))
  return { lookup, geojson }
}

async function flyTo(page: Page, ip: string) {
  await page.goto("/geo-logs")
  await page
    .getByRole("button", { name: `Actions for ${ip}`, exact: true })
    .first()
    .click()
  await page.getByRole("menuitem", { name: "Fly to on the map" }).click()
  await expect(page).toHaveURL(/\/map\?/)
}

async function startAnalyticsNavigation(page: Page) {
  // Geo Logs preloads analytics-search. Hold the route chunk only once the map is open.
  const analyticsChunk = holder()
  await page.route("**/assets/analytics-*.js", (route) => analyticsChunk.hold(route))
  await page.getByRole("link", { name: "Analytics", exact: true }).click()
  await expect(page).toHaveURL(/\/analytics$/)
  await expect.poll(() => analyticsChunk.held.length).toBeGreaterThan(0)
  return analyticsChunk
}

async function leaveForAnalytics(page: Page, releaseData: () => Promise<void>) {
  const analyticsChunk = await startAnalyticsNavigation(page)
  await releaseData()
  // There is no event for a rewrite that never happens. Give the map, still
  // mounted, time to act on the data before the router swaps it out.
  await page.waitForTimeout(1000)
  await analyticsChunk.release((route) => route.continue())
  await expect(page).toHaveURL(/\/analytics$/)
  await expect(page.getByRole("heading", { name: "Analytics" })).toBeVisible()
  await expect(page.locator(".fullscreen-map")).toHaveCount(0)
}

async function clickLocation(page: Page, path: string, zoom: number) {
  await page.goto(path)
  const canvas = page.locator(".maplibregl-canvas")
  await expect(canvas).toBeVisible()
  await findMap(page)
  await page.waitForFunction(() => {
    const map = window.__shotsMap
    return map.getSource("geo-data") && map.loaded() && !map.isMoving()
  })
  await page.evaluate((level) => {
    window.__shotsMap.jumpTo({ center: [10, 50], zoom: level })
  }, zoom)
  await page.waitForFunction(() => window.__shotsMap.loaded())
  await canvas.click()
}

for (const path of ["/map", "/geo-logs"]) {
  test(`${path} keeps the selected marker separate when the radius groups nearby locations`, async ({
    page,
  }) => {
    await login(page)
    await mockMapLocations(page)
    await blankMapStyle(page)
    const features = [10, 10.04, 10.05].map((longitude, index) => ({
      type: "Feature",
      geometry: { type: "Point", coordinates: [longitude, 50] },
      properties: {
        ...locations.features[0].properties,
        id: 131 + index,
        eventCount: [40, 12, 8][index],
      },
    }))
    await page.route("**/api/v1/geo-locations/geojson?*", (route) =>
      route.fulfill({
        json: {
          type: "FeatureCollection",
          features,
          stats: { events: 60, countries: 1, cities: 1, locations: 3 },
        },
      }),
    )
    await page.route("**/api/v1/geo-locations/131/top-ips*", (route) =>
      route.fulfill({
        json: {
          locationId: 131,
          uniqueIps: 2,
          topIps: [LOGGED_IP, TOP_IP].map((ipAddress) => ({
            ipAddress,
            eventCount: 20,
            minAccuracyRadiusKm: 50,
            maxAccuracyRadiusKm: 50,
          })),
        },
      }),
    )
    await clickLocation(page, path, 12)
    await page.getByRole("button", { name: `50 km accuracy radius for ${LOGGED_IP}` }).click()
    const markers = () =>
      page.evaluate(() => {
        const map = window.__shotsMap
        const center = map.project([10, 50])
        const points = map
          .queryRenderedFeatures()
          .filter((feature) => feature.layer.type === "circle")
        const selected = points.find((feature) => feature.properties.id === 131)
        const cluster = points.find((feature) => feature.properties.cluster)
        const position =
          selected?.geometry.type === "Point"
            ? map.project(selected.geometry.coordinates as [number, number])
            : null
        return {
          centered: !!position && position.dist(center) < 1,
          events: selected?.properties.eventCount,
          grouped: cluster?.properties.sum_event_count,
        }
      })
    await expect.poll(markers).toEqual({ centered: true, events: 40, grouped: 20 })
    await page.getByRole("button", { name: /^Clear accuracy radius/ }).click()
    await expect.poll(markers).toEqual({ centered: false, events: undefined, grouped: 60 })
  })

  test(`${path} keeps the accuracy circle on the marker after a low-zoom click`, async ({
    page,
  }) => {
    await login(page)
    await mockMapLocations(page)
    await blankMapStyle(page)
    await page.route("**/api/v1/geo-locations/131/top-ips*", (route) =>
      route.fulfill({
        json: {
          locationId: 131,
          uniqueIps: 1,
          topIps: [
            {
              ipAddress: LOGGED_IP,
              eventCount: 40,
              minAccuracyRadiusKm: 20,
              maxAccuracyRadiusKm: 20,
            },
          ],
        },
      }),
    )
    await clickLocation(page, path, 2.65)
    const clear = page.getByRole("button", { name: /^Clear accuracy radius/ })
    await expect(clear).toBeVisible()
    await expect(clear).toContainText(LOGGED_IP)
    await expect(clear).toContainText("20 km")
    await expect(
      page.getByRole("button", { name: /20 km accuracy radius for/ }).locator(".."),
    ).toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
    const spoke = await page.evaluate(() => window.__shotsMap.getStyle().sources["accuracy-spoke"])
    expect(spoke).toMatchObject({
      data: { geometry: { coordinates: [[10, 50], expect.any(Array)] } },
    })
    await expect(page.getByRole("link", { name: "Open in OpenStreetMap" })).toHaveAttribute(
      "href",
      /mlat=50\.0000&mlon=10\.0000#/,
    )
  })
}

test("leaving the map before the IP lookup returns keeps the next page", async ({ page }) => {
  const { lookup } = await setup(page)
  await flyTo(page, TOP_IP)
  await expect(page).toHaveURL(/focusIp=203\.0\.113\.9/)
  await expect.poll(() => lookup.held.length).toBeGreaterThan(0)
  await leaveForAnalytics(page, () => lookup.release((route) => route.fulfill({ json: logsPage })))
})

test("leaving the map before its data returns keeps the next page", async ({ page }) => {
  const { geojson } = await setup(page)
  await flyTo(page, LOGGED_IP)
  await expect(page).toHaveURL(/focus=130/)
  await expect.poll(() => geojson.held.length).toBeGreaterThan(0)
  await expect(page.locator(".maplibregl-canvas")).toBeVisible()
  await leaveForAnalytics(page, () =>
    geojson.release((route) => route.fulfill({ json: locations })),
  )
})

test("going back before the IP lookup returns keeps the previous page", async ({ page }) => {
  const { lookup } = await setup(page)
  await flyTo(page, TOP_IP)
  await expect.poll(() => lookup.held.length).toBeGreaterThan(0)
  await page.goBack()
  await expect(page).toHaveURL(/\/geo-logs$/)
  await lookup.release((route) => route.fulfill({ json: logsPage }))
  await page.waitForTimeout(1000)
  await expect(page).toHaveURL(/\/geo-logs$/)
  await expect(page.locator(".fullscreen-map")).toHaveCount(0)
})

test("returning to the map before the next page loads still flies to the IP", async ({ page }) => {
  const { lookup, geojson } = await setup(page)
  await geojson.release((route) => route.fulfill({ json: locations }))
  await flyTo(page, TOP_IP)
  await expect.poll(() => lookup.held.length).toBeGreaterThan(0)
  await startAnalyticsNavigation(page)
  await lookup.release((route) => route.fulfill({ json: logsPage }))
  await page.waitForTimeout(1000)
  await page.goBack()
  await expect(page).toHaveURL(/\/map$/)
  await expect(page.locator(".fullscreen-map")).toBeVisible()
})
