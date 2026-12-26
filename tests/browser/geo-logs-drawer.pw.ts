import { expect, test, type Page } from "@playwright/test"
import { crowdsecStatus } from "./api-stubs"
import { expectBackCloses, expectRightFullHeight, openDrawer, tabBar } from "./drawers"
import { findMap } from "./find-map"
import { login } from "./login"
import { blankMapStyle, mapLaunchOptions } from "./map-fixtures"

// The Geo Logs map needs WebGL to draw a point to tap.
test.use({ launchOptions: mapLaunchOptions })

const IP = "203.0.113.7"
const OSLO: [number, number] = [10.75, 59.91]

/** One Geo Logs point whose top IP CrowdSec has banned. */
async function routeGeoLogsPoint(page: Page) {
  await page.addInitScript(() => localStorage.setItem("geometrikks-map-live", "false"))
  await crowdsecStatus(page, { writeEnabled: true, liveUpdates: true })
  await page.route("**/api/v1/geo-locations/geojson?*", (route) =>
    route.fulfill({
      json: {
        type: "FeatureCollection",
        stats: { events: 40, countries: 1, cities: 1, locations: 1 },
        features: [
          {
            type: "Feature",
            geometry: { type: "Point", coordinates: OSLO },
            properties: {
              id: 131,
              geohash: "u4xs",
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
  await page.route("**/api/v1/crowdsec/banned-ips", (route) =>
    route.fulfill({ json: [{ ip: IP, type: "ban" }] }),
  )
  await page.route("**/api/v1/crowdsec/decisions/lookup?*", (route) =>
    route.fulfill({
      json: [
        {
          id: 1,
          ip: IP,
          type: "ban",
          scope: "Ip",
          origin: "crowdsec",
          scenario: "http-probing",
          duration: "2h",
          countryCode: null,
          countryName: null,
          city: null,
          requestCount24h: null,
        },
      ],
    }),
  )
  await blankMapStyle(page)
}

/** Where the map draws `lngLat` on its canvas, or null while the camera moves. Read from the
 *  MapLibre instance through React's fiber tree. */
async function pointOnCanvas(page: Page, lngLat: [number, number]) {
  await findMap(page)
  return page.evaluate((target) => {
    const map = window.__shotsMap
    if (map.isMoving() || !map.loaded()) return null
    const { x, y } = map.project(target)
    return { x, y }
  }, lngLat)
}

/** Taps the Oslo point where the map draws it, once the camera is still. The phone fit pads for
 *  the tab bar and range chip where they stand when it runs, so the point can settle well away
 *  from the canvas centre (76px above it in a failed CI run). */
async function openGeoLogsCard(page: Page) {
  const card = page.getByRole("dialog", { name: "Oslo" })
  const canvas = page.locator(".maplibregl-canvas")
  await expect(canvas).toBeVisible()
  await expect(async () => {
    if (!(await card.isVisible())) {
      const point = await pointOnCanvas(page, OSLO)
      if (!point) throw new Error("The map is still moving")
      const box = await canvas.boundingBox()
      if (!box) throw new Error("Map has no bounds")
      if (point.x < 0 || point.y < 0 || point.x > box.width || point.y > box.height) {
        throw new Error("Oslo is off the map")
      }
      await canvas.click({ position: point })
    }
    await expect(card).toBeVisible({ timeout: 500 })
  }).toPass({ timeout: 15_000 })
  return card
}

test.describe("phone held sideways at 844x390", () => {
  test.use({ viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true })

  test("the Geo Logs card opens a marked IP's status and its ban sheet from the right", async ({
    page,
  }) => {
    await login(page)
    await routeGeoLogsPoint(page)
    // If the drawer skips its history entry, Back will leave Geo Logs for /health.
    await page.goto("/health")
    await page.goto("/geo-logs")
    const card = await openGeoLogsCard(page)
    // The card stays in the page under the map.
    await expect(card).not.toHaveCSS("position", "absolute")

    await card.getByRole("button", { name: new RegExp(`^${IP.replaceAll(".", "\\.")}`) }).click()
    const drawer = openDrawer(page)
    await expect(drawer.getByText("http-probing")).toBeVisible()
    await expectRightFullHeight(page, drawer)
    await expect(tabBar(page)).toBeHidden()
    await expectBackCloses(page, drawer, /\/geo-logs$/)
    await expect(tabBar(page)).toBeVisible()

    await card.getByRole("button", { name: `Unban ${IP}` }).click()
    await expect(drawer.getByRole("heading", { name: IP })).toBeVisible()
    await expectRightFullHeight(page, drawer)
    await expect(tabBar(page)).toBeHidden()
    await expectBackCloses(page, drawer, /\/geo-logs$/)
    await expect(card).toBeVisible()
  })
})
