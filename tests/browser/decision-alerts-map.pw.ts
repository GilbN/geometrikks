import { expect, test, type Page } from "@playwright/test"
import { dropListing } from "./api-stubs"
import { recordDock, routeDecisions, SCENARIO } from "./decision-alerts-fixtures"
import { gate } from "./gate"
import { blankMapStyle, mapLaunchOptions } from "./map-fixtures"

test.use({ launchOptions: mapLaunchOptions })

test.describe("the map", () => {
  const IP = "198.51.100.1"

  async function routeMap(page: Page, ip = IP) {
    await page.addInitScript(() => {
      localStorage.setItem("geometrikks-map-layer", "markers")
      localStorage.setItem("geometrikks-map-live", "false")
      localStorage.setItem("geometrikks-server-markers-enabled", "false")
    })
    await blankMapStyle(page)
    await page.route("**/api/v1/geo-events/facets**", (route) =>
      route.fulfill({
        json: { servers: ["edge"], countries: [{ code: "NO", name: "Norway" }], cities: ["Oslo"] },
      }),
    )
    await page.route("**/api/v1/geo-events/logs?*", (route) =>
      route.fulfill({
        json: {
          items: [
            {
              asOrganization: null,
              asn: null,
              city: "Oslo",
              countryCode: "NO",
              countryName: "Norway",
              eventCount: 40,
              ipAddress: ip,
              lastSeen: new Date().toISOString(),
              latitude: 59.91,
              locationId: 131,
              longitude: 10.75,
              postalCode: null,
              servers: ["edge"],
              state: null,
              stateCode: null,
            },
          ],
          total: 1,
          limit: 50,
          offset: 0,
        },
      }),
    )
    await page.route("**/api/v1/geo-locations/geojson*", (route) =>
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
    await page.route("**/api/v1/geo-locations/*/top-ips*", (route) =>
      route.fulfill({
        json: {
          locationId: 131,
          uniqueIps: 1,
          topIps: [
            { ipAddress: ip, eventCount: 40, location: null, asn: null, asOrganization: null },
          ],
        },
      }),
    )
    await page.route("**/api/v1/crowdsec/banned-ips", (route) =>
      route.fulfill({ json: [{ ip, type: "ban" }] }),
    )
    await page.route("**/api/v1/crowdsec/decisions/lookup?*", (route) =>
      route.fulfill({
        json: [
          {
            id: 1,
            ip,
            type: "ban",
            scope: "Ip",
            origin: "crowdsec",
            scenario: SCENARIO(1),
            duration: "2h",
            countryCode: null,
            countryName: null,
            city: null,
            requestCount24h: null,
          },
        ],
      }),
    )
  }

  for (const ip of [IP, "2001:0db8:abcd:1234:5678:90ab:cdef:1234"]) {
    test(`the phone map shows the full marked address ${ip} beside Copy`, async ({ page }) => {
      await routeDecisions(page, 375, 812)
      await routeMap(page, ip)
      const copied: string[] = []
      await page.exposeFunction("recordCopy", (value: string) => copied.push(value))
      await page.addInitScript(() => {
        Object.defineProperty(navigator, "clipboard", {
          value: { writeText: Reflect.get(window, "recordCopy") },
        })
      })
      await page.goto(`/map?focusIp=${encodeURIComponent(ip)}`)
      const address = page.getByText(ip, { exact: true })
      const trigger = page.locator('button[aria-haspopup="dialog"]').filter({ has: address })
      const markedIp = trigger.locator('[data-decision="ban"]')
      await expect(markedIp).toHaveCSS("box-shadow", /inset/)
      const tint = await markedIp.evaluate((el) => getComputedStyle(el).backgroundColor)
      for (const container of [trigger, page.getByRole("heading")]) {
        const label = container.getByText(ip, { exact: true })
        await expect(label).toBeVisible()
        const layout = await label.evaluate((el) => {
          const range = document.createRange()
          range.selectNodeContents(el)
          return {
            lines: new Set(Array.from(range.getClientRects(), (rect) => rect.top)).size,
            clipped: el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight,
          }
        })
        expect(layout.clipped).toBe(false)
        if (ip === IP) expect(layout.lines).toBe(1)
        else expect(layout.lines).toBeLessThanOrEqual(3)
        await page.getByRole("button", { name: `Copy ${ip}`, exact: true }).click()
        if (container === trigger) await trigger.click()
      }
      await expect.poll(() => copied).toEqual([ip, ip])
      const badge = page.getByRole("dialog").getByText("Banned", { exact: true })
      await expect(badge).toHaveCSS("background-color", tint)
    })
  }

  for (const outcome of [
    "an error",
    "an error with a cached list",
    "no decisions",
    "a new ban",
  ] as const) {
    test(`DROP details stay open when the decision lookup returns ${outcome}`, async ({ page }) => {
      await routeDecisions(page)
      await routeMap(page)
      const held = gate()
      await dropListing(page, "198.51.100.0/24", "SBL000001")
      await page.route(/\/crowdsec\/(banned-ips|decisions\/lookup\?)/, async (route) => {
        const lookup = route.request().url().includes("lookup")
        if (!lookup && (outcome === "a new ban" || outcome === "an error with a cached list")) {
          return route.fulfill({ json: [] })
        }
        await held.opened
        if (outcome === "a new ban") return route.fallback()
        await route.fulfill({
          status: outcome === "no decisions" && lookup ? 200 : 503,
          json: [],
        })
      })
      await page.goto(`/map?focusIp=${IP}`)
      const popup = page.locator(".geo-popup")
      await popup.getByRole("button", { name: /^1\.\s198\.51\.100\.1/ }).click()
      const why = page.getByRole("dialog", { name: `Why ${IP} is marked` })
      const actions = why.getByRole("button", { name: /^(Ban|Unban)$/ })
      const absent = why.getByText(/No CrowdSec decision|has not blocked/)
      await expect(why.getByText("Loading decision…")).toBeVisible()
      await expect(actions).toHaveCount(0)
      await expect(absent).toHaveCount(0)
      held.release()
      if (outcome === "a new ban") {
        await expect(why.getByRole("button", { name: /scenario-1/ })).toBeVisible()
        await expect(why.getByText(/CrowdSec results differ/)).toBeVisible()
        await expect(actions).toHaveCount(0)
        await expect(absent).toHaveCount(0)
      } else if (outcome !== "no decisions") {
        await expect(why.getByText("Decision unavailable")).toBeVisible()
        await expect(actions).toHaveCount(0)
        await expect(absent).toHaveCount(0)
      } else {
        await expect(why.getByText(/No CrowdSec decision/)).toBeVisible()
        await expect(actions).toHaveText("Ban")
      }
    })
  }

  test("on the map, a scenario in a popup's decision list docks its alert", async ({ page }) => {
    await routeDecisions(page)
    await routeMap(page)
    await page.goto(`/map?server=${encodeURIComponent('["edge"]')}&focusIp=${IP}`)
    const popup = page.locator(".geo-popup")
    await expect(popup).toBeVisible()
    await expect(page).not.toHaveURL(/focusIp=/)
    await expect(page).not.toHaveURL(/[?&]focus=/)

    await popup.getByRole("button", { name: /^1\.\s198\.51\.100\.1/ }).click()
    const why = page.getByRole("dialog", { name: `Why ${IP} is marked` })
    await expect(why).toBeVisible()
    const before = page.url()
    await why.getByRole("button", { name: /scenario-1/ }).click()

    await expect(recordDock(page)).toContainText("Alert #101")
    await expect(recordDock(page).getByRole("button", { name: "Show on map" })).toHaveCount(0)
    await expect(popup).toBeVisible()
    const server = new URL(page.url()).searchParams.get("server")
    expect(JSON.parse(server ?? "null")).toEqual(["edge"])

    await page.goBack()
    await expect(recordDock(page)).toHaveCount(0)
    expect(page.url()).toBe(before)
  })
})
