import type { Locator, Page } from "@playwright/test"

// Playwright compares launchOptions by reference. A copy starts a separate worker.
export const mapLaunchOptions = {
  args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
}

export async function box(locator: Locator) {
  const found = await locator.boundingBox()
  if (!found) throw new Error("Element has no box")
  return found
}

function location(id: number, longitude: number, latitude: number) {
  return {
    type: "Feature",
    geometry: { type: "Point", coordinates: [longitude, latitude] },
    properties: {
      id,
      geohash: "u0yj",
      city: "City",
      countryCode: "NO",
      countryName: "Norway",
      eventCount: 40,
      lastHit: null,
      topIps: [],
    },
  }
}

// Geo Logs mounts its WebGL preview only when the response has locations.
export async function emptyMapLocations(page: Page) {
  await page.route("**/api/v1/geo-locations/geojson?*", (route) =>
    route.fulfill({
      json: {
        type: "FeatureCollection",
        stats: { events: 0, countries: 0, cities: 0, locations: 0 },
        features: [],
      },
    }),
  )
}

export async function mockMapLocations(page: Page, live = false) {
  await page.addInitScript((liveOn) => {
    localStorage.setItem("geometrikks-map-layer", "markers")
    localStorage.setItem("geometrikks-map-live", String(liveOn))
    localStorage.setItem("geometrikks-server-markers-enabled", "false")
  }, live)
  // A missing GeoIP database adds a banner over the header, which shrinks the map.
  await page.route("**/health", async (route) => {
    const health = await (await route.fetch()).json()
    health.geoip.available = true
    return route.fulfill({ json: health })
  })
  // Two places far from the first view, so fitting to them moves the map.
  await page.route("**/api/v1/geo-locations/geojson?*", (route) =>
    route.fulfill({
      json: {
        type: "FeatureCollection",
        stats: { events: 80, countries: 1, cities: 2, locations: 2 },
        features: [location(131, 10, 50), location(132, 30, 60)],
      },
    }),
  )
}

export async function blankMapStyle(page: Page, { glyphs = false } = {}) {
  await page.route("**/static/basemaps/*.json*", (route) =>
    route.fulfill({
      json: {
        version: 8,
        glyphs: glyphs ? "https://tiles.openfreemap.org/fonts/{fontstack}/{range}.pbf" : undefined,
        sources: {},
        layers: [
          { id: "background", type: "background", paint: { "background-color": "#111827" } },
        ],
      },
    }),
  )
}
