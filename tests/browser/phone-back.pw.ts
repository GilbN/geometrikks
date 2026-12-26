import { accessLog, apiKey, crowdsecStatus } from "./api-stubs"
import { blankMapStyle } from "./map-fixtures"
import { expect, test, type Page } from "@playwright/test"
import { login } from "./login"

test.use({
  launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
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

const tabBar = (page: Page) => page.locator("[data-tab-bar]")
// CSS, not a role: the open drawer hides the page, the bar included, from the accessibility tree.
const moreCell = (page: Page) => tabBar(page).locator("button")
const moreMenu = (page: Page) => page.getByRole("dialog", { name: "More" })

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

test("Back closes a log row's detail sheet and stays on Access Logs", async ({ page }) => {
  await login(page)
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
    (route) =>
      route.fulfill({
        json: {
          items: [accessLog({ id: 1, ipAddress: IP, url: "/request/detail" })],
          total: 1,
          limit: 20,
          offset: 0,
        },
      }),
  )
  await page.goto("/access-logs")
  await page.locator("table tr[data-index='0']").getByText("/request/detail").click()
  const sheet = page.locator('[data-slot="sheet-content"][data-state="open"]')
  await expect(sheet).toBeVisible()

  await page.goBack()
  await expect(sheet).toHaveCount(0)
  await expect(page).toHaveURL(/\/access-logs$/)
  await expect(page.locator("table tr[data-index='0']")).toBeVisible()
})

test("Back on the new API key drawer is blocked while creating and asks first on the reveal", async ({
  page,
}) => {
  await login(page)
  let release = () => {}
  const created = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/v1/auth/api-keys", async (route) => {
    if (route.request().method() !== "POST")
      return route.fulfill({ json: { available: true, keys: [] } })
    await created
    return route.fulfill({
      status: 201,
      json: {
        key: "gmk_test_only_not_a_real_key",
        apiKey: apiKey("Phone test"),
      },
    })
  })
  await page.goto("/settings/api-keys")
  await page.getByRole("button", { name: "Create key" }).click()
  const drawer = page.getByRole("dialog", { name: "Create API key" })
  await expect(drawer).toBeVisible()
  await drawer.getByLabel("Name").fill("Phone test")
  await drawer.getByRole("button", { name: "Create", exact: true }).click()
  await expect(drawer.getByRole("button", { name: "Creating" })).toBeVisible()

  await page.goBack()
  await expect(drawer).toBeVisible()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)
  release()

  const reveal = page.getByRole("dialog", { name: "Key created" })
  await expect(reveal).toBeVisible()
  await page.goBack()
  const leave = reveal.getByRole("alertdialog")
  await expect(leave).toBeVisible()
  await leave.getByRole("button", { name: "Stay" }).click()
  await expect(leave).toBeHidden()
  await expect(reveal).toBeVisible()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)

  await page.goBack()
  await leave.getByRole("button", { name: "Leave" }).click()
  await expect(reveal).toBeHidden()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)
  await expect(page.getByRole("button", { name: "Create key" })).toBeVisible()
})

test("Back on an API key drawer is blocked while revoking, however often it is pressed", async ({
  page,
}) => {
  await login(page)
  let release = () => {}
  const revoked = new Promise<void>((resolve) => {
    release = resolve
  })
  let keys = [apiKey("Phone test")]
  await page.route("**/api/v1/auth/api-keys", (route) =>
    route.fulfill({ json: { available: true, keys } }),
  )
  await page.route("**/api/v1/auth/api-keys/k1", async (route) => {
    await revoked
    keys = []
    return route.fulfill({ status: 204 })
  })
  await page.goto("/")
  await page.goto("/settings/api-keys")
  await page.locator("[data-api-key-row='k1']").click()
  const drawer = page.getByRole("dialog", { name: "Phone test" })
  await expect(drawer).toBeVisible()
  await drawer.getByRole("button", { name: "Revoke", exact: true }).click()
  await drawer.getByRole("button", { name: "Revoke", exact: true }).click()
  await expect(drawer.getByRole("button", { name: "Revoking" })).toBeVisible()

  await page.goBack()
  await expect(drawer).toBeVisible()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)
  await page.goBack()
  await expect(drawer).toBeVisible()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)
  release()

  await expect(drawer).toBeHidden()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/$/)
})

test("Back closes More and stays on the page", async ({ page }) => {
  await login(page)
  await page.goto("/access-logs")
  await moreCell(page).click()
  await expect(moreMenu(page)).toBeVisible()

  await page.goBack()
  await expect(moreMenu(page)).toBeHidden()
  await expect(page).toHaveURL(/\/access-logs$/)
  await expect(moreCell(page)).toHaveAttribute("aria-expanded", "false")
})

test("Back from a page opened in More returns to the page before it", async ({ page }) => {
  await login(page)
  await page.goto("/access-logs")
  await moreCell(page).click()
  await moreMenu(page).getByRole("link", { name: "Geo Logs" }).click()
  await expect(page).toHaveURL(/\/geo-logs$/)

  await page.goBack()
  await expect(page).toHaveURL(/\/access-logs$/)
  await expect(moreMenu(page)).toBeHidden()
  await expect(moreCell(page)).toHaveAttribute("aria-expanded", "false")
})

test.describe("phone held sideways", () => {
  test.use({ viewport: { width: 932, height: 430 } })

  test("a bar tab tapped while More is open takes More's place in history", async ({ page }) => {
    await login(page)
    await page.goto("/")
    await page.goto("/geo-logs")
    const entries = () => page.evaluate(() => history.length)
    const before = await entries()
    await moreCell(page).tap()
    await expect(moreMenu(page)).toBeVisible()

    await tabBar(page).getByRole("link", { name: "Logs", exact: true }).tap()
    await expect(page).toHaveURL(/\/access-logs$/)
    await expect(moreMenu(page)).toBeHidden()
    await expect(tabBar(page).getByRole("link", { name: "Logs", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    )
    await expect(moreCell(page)).not.toBeFocused()
    // A stale More entry under the new page would be one more; Back skips it unseen.
    expect(await entries()).toBe(before + 1)

    await page.goBack()
    await expect(page).toHaveURL(/\/geo-logs$/)
    await expect(moreMenu(page)).toBeHidden()

    await page.goBack()
    await expect(page).toHaveURL(/\/$/)
  })

  test("the current page's tab tapped while More is open closes More", async ({ page }) => {
    await login(page)
    await page.goto("/")
    await page.goto("/access-logs")
    await moreCell(page).tap()
    await expect(moreMenu(page)).toBeVisible()

    await tabBar(page).getByRole("link", { name: "Logs", exact: true }).tap()
    await expect(moreMenu(page)).toBeHidden()
    await expect(page).toHaveURL(/\/access-logs$/)
    await expect(moreCell(page)).toHaveAttribute("aria-expanded", "false")

    // Closing More popped its entry, so one Back reaches the previous page.
    await page.goBack()
    await expect(page).toHaveURL(/\/$/)
  })
})
