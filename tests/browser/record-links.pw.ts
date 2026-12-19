import { expect, test, type Page, type Route } from "@playwright/test"
import type { AccessLog, AccessLogDebugEntry } from "../../resources/lib/api"

test.use({
  // The phone test lands on the map, which needs WebGL.
  launchOptions: { args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"] },
  serviceWorkers: "block",
})

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
  await page.addInitScript(() => {
    localStorage.setItem(
      "geometrikks-time-range",
      JSON.stringify({ range: "7d", pollInterval: 0, granularity: "auto" }),
    )
  })
}

const path = (route: Route) => new URL(route.request().url()).pathname.replace(/\/$/, "")
const sheet = (page: Page) => page.locator('[data-slot="sheet-content"][data-state="open"]')
const dock = (page: Page) => page.locator('[data-slot="inspector-dock"]')
const recordDock = (page: Page) => page.locator('[data-slot="record-dock"]')

// Microseconds on purpose: the link carries the time exactly as the list gave it.
const accessLog = (id: number): AccessLog => ({
  id,
  timestamp: `2026-11-28T11:4${id}:11.123456Z`,
  ipAddress: `198.51.100.${id}`,
  remoteUser: null,
  method: "GET",
  url: `/request/${id}`,
  httpVersion: "HTTP/2",
  statusCode: 200,
  bytesSent: 100,
  referrer: null,
  userAgent: null,
  requestTime: 0.01,
  upstreamResponseTime: null,
  host: "example.test",
  server: "edge",
  logFormat: "nginx",
  connection: null,
  countryCode: "NO",
  countryName: "Norway",
  city: "Oslo",
  autonomousSystemNumber: null,
  autonomousSystemOrganization: null,
})
const ACCESS_LOGS = [1, 2, 3].map(accessLog)

async function routeAccessLogs(page: Page) {
  await page.route(
    (url) => url.pathname.replace(/\/$/, "").startsWith("/api/v1/access-logs"),
    async (route) => {
      const where = path(route)
      if (where === "/api/v1/access-logs") {
        return route.fulfill({ json: { items: ACCESS_LOGS, total: 3, limit: 50, offset: 0 } })
      }
      const lookup = where.match(/^\/api\/v1\/access-logs\/(\d+)$/)
      if (!lookup) return route.fallback()
      const at = new URL(route.request().url()).searchParams.get("at")
      const line = ACCESS_LOGS.find((log) => log.id === Number(lookup[1]) && log.timestamp === at)
      return line
        ? route.fulfill({ json: line })
        : route.fulfill({ status: 404, json: { detail: "No access log line" } })
    },
  )
}

async function openAccessLogRecord(page: Page, index: number) {
  await page.goto("/access-logs")
  await page
    .locator(`table tr[data-index='${index}']`)
    .getByText(`/request/${index + 1}`)
    .click()
  await expect(sheet(page)).toContainText(`Request #${index + 1}`)
}

test.describe("Access Logs", () => {
  test.use({ viewport: { width: 1280, height: 900 } })

  test("a record keeps its link through a reload, and Back closes it", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await openAccessLogRecord(page, 1)
    const url = new URL(page.url())
    expect(url.searchParams.get("record")).toBe("2")
    expect(url.searchParams.get("at")).toBe(ACCESS_LOGS[1].timestamp)

    await page.reload()
    await expect(sheet(page)).toContainText("Request #2")
    await expect(sheet(page)).toContainText("/request/2")

    await page.goBack()
    await expect(sheet(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/access-logs$/)
  })

  test("a link to a record that is gone says so", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/access-logs?record=9&at=2026-11-28T11:00:00Z")
    await expect(sheet(page)).toContainText(
      "This request is no longer stored, or the link is wrong.",
    )
  })

  test("a filter from the record closes it", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await openAccessLogRecord(page, 0)
    await sheet(page).getByRole("button", { name: "Actions for 198.51.100.1" }).click()
    await page.getByRole("menuitem", { name: /^Filter by IP/ }).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(page).not.toHaveURL(/record=/)
    await expect(page).toHaveURL(/ip=%5B%22198\.51\.100\.1%22%5D/)
  })
})

test.describe("Access Logs, docked", () => {
  test.use({ viewport: { width: 1920, height: 1080 } })

  async function openDocked(page: Page, index: number) {
    await page
      .locator(`table tr[data-index='${index}']`)
      .getByText(`/request/${index + 1}`)
      .click()
    await expect(recordDock(page)).toHaveAccessibleName(`Request #${index + 1}`)
  }

  test("a record docks beside the page, another row replaces it, and one Back closes the dock", async ({
    page,
  }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/access-logs")
    await openDocked(page, 0)
    await expect(sheet(page)).toHaveCount(0)
    await openDocked(page, 1)
    await expect(recordDock(page)).toContainText("/request/2")
    await expect(page).toHaveURL(/record=2/)

    await page.goBack()
    await expect(recordDock(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/access-logs$/)
  })

  test("Inspect IP swaps the dock to the inspector, and its link back and Back return to the record", async ({
    page,
  }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/access-logs")
    await openDocked(page, 2)
    await recordDock(page).getByRole("button", { name: "Inspect IP" }).click()
    await expect(dock(page)).toHaveAccessibleName(/^198\.51\.100\.3/)
    await expect(recordDock(page)).toHaveCount(0)
    await expect(page).not.toHaveURL(/record=/)

    await dock(page).getByRole("button", { name: "Back to Request #3" }).click()
    await expect(recordDock(page)).toHaveAccessibleName("Request #3")
    await expect(dock(page)).toHaveCount(0)
    await expect(page).toHaveURL(/record=3/)

    // The link back comes with the inspector's entry.
    await page.goForward()
    await expect(dock(page).getByRole("button", { name: "Back to Request #3" })).toBeVisible()
    await dock(page).getByRole("button", { name: "Back to Request #3" }).click()
    await expect(recordDock(page)).toHaveAccessibleName("Request #3")

    // Focus that the link back left on the page returns to the row when the record closes.
    await recordDock(page).getByRole("button", { name: "Undock the record" }).focus()
    await page.keyboard.press("Escape")
    await expect(recordDock(page)).toHaveCount(0)
    await expect(page.locator("table tr[data-index='2']")).toBeFocused()
  })

  test("the link back stays through a sort, and goes once another row takes the record's entry", async ({
    page,
  }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/access-logs")
    await openDocked(page, 2)
    await recordDock(page).getByRole("button", { name: "Inspect IP" }).click()
    const backLink = dock(page).getByRole("button", { name: "Back to Request #3" })
    await expect(backLink).toBeVisible()
    const before = page.url()
    await page.locator("table th button").first().click()
    await expect(page).not.toHaveURL(before)
    await expect(backLink).toBeVisible()

    await page.goBack()
    await expect(recordDock(page)).toHaveAccessibleName("Request #3")
    await openDocked(page, 0)
    // A reload before Forward still knows the record entry changed.
    await page.reload()
    await expect(recordDock(page)).toHaveAccessibleName("Request #1")
    await page.goForward()
    await expect(dock(page)).toHaveAccessibleName(/^198\.51\.100\.3/)
    await expect(dock(page).getByRole("button", { name: /^Back to / })).toHaveCount(0)
    await page.goBack()
    await expect(recordDock(page)).toHaveAccessibleName("Request #1")
  })

  test("a link opens the record in the dock, and Live tail closes it", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto(`/access-logs?record=2&at=${encodeURIComponent(ACCESS_LOGS[1].timestamp)}`)
    await expect(recordDock(page)).toHaveAccessibleName("Request #2")
    await expect(sheet(page)).toHaveCount(0)
    await page.getByRole("tab", { name: "Live tail" }).click()
    await expect(recordDock(page)).toHaveCount(0)
    await expect(page).not.toHaveURL(/record=/)
  })

  test("the link back from Live tail returns to History and the record", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/access-logs")
    await openDocked(page, 1)
    await recordDock(page).getByRole("button", { name: "Inspect IP" }).click()
    await page.getByRole("tab", { name: "Live tail" }).click()
    await dock(page).getByRole("button", { name: "Back to Request #2" }).click()
    await expect(recordDock(page)).toHaveAccessibleName("Request #2")
    await expect(page.getByRole("tab", { name: "History" })).toHaveAttribute("data-state", "active")
    // Closing the record leaves the page on History.
    await recordDock(page).getByRole("button", { name: "Close" }).click()
    await expect(recordDock(page)).toHaveCount(0)
    await expect(page.getByRole("tab", { name: "History" })).toHaveAttribute("data-state", "active")
  })

  test("a link with an IP and a record keeps the inspector docked and the record over it", async ({
    page,
  }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto(
      `/access-logs?inspect=198.51.100.1&record=3&at=${encodeURIComponent(ACCESS_LOGS[2].timestamp)}`,
    )
    await expect(sheet(page)).toContainText("Request #3")
    await expect(recordDock(page)).toHaveCount(0)
    await expect(sheet(page).getByRole("button", { name: /^Dock the record/ })).toHaveCount(0)
    // The modal record hides the dock from the accessibility tree, so count it.
    await expect(dock(page)).toHaveCount(1)
  })

  test("a record takes the dock from the inspector, and Back returns to the inspector", async ({
    page,
  }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/access-logs?inspect=198.51.100.1")
    await expect(dock(page)).toHaveAccessibleName(/^198\.51\.100\.1/)
    // An IP opened without a record has no link back.
    await expect(dock(page).getByRole("button", { name: /^Back to / })).toHaveCount(0)
    await openDocked(page, 2)
    await expect(dock(page)).toHaveCount(0)
    await expect(page).not.toHaveURL(/inspect=/)

    await page.goBack()
    await expect(dock(page)).toHaveAccessibleName(/^198\.51\.100\.1/)
    await expect(recordDock(page)).toHaveCount(0)
  })

  test("Undock moves the record over the page, and Dock brings it back", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/access-logs")
    await openDocked(page, 0)
    await recordDock(page).getByRole("button", { name: "Undock the record" }).click()
    await expect(sheet(page)).toContainText("Request #1")
    await expect(recordDock(page)).toHaveCount(0)
    // One choice for the dock, so the inspector opens over the page too.
    await sheet(page).getByRole("button", { name: "Inspect IP" }).click()
    await expect(sheet(page)).toContainText("198.51.100.1")
    await expect(sheet(page).getByRole("button", { name: "Back to Request #1" })).toBeVisible()
    await expect(dock(page)).toHaveCount(0)

    await page.goBack()
    await sheet(page).getByRole("button", { name: "Dock the record beside the page" }).click()
    await expect(recordDock(page)).toHaveAccessibleName("Request #1")
    await expect(recordDock(page).getByRole("button", { name: "Undock the record" })).toBeFocused()
    // Focus goes back to the row the record came from.
    await page.keyboard.press("Escape")
    await expect(recordDock(page)).toHaveCount(0)
    await expect(page.locator("table tr[data-index='0']")).toBeFocused()
  })
})

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 393, height: 852 },
    hasTouch: true,
    isMobile: true,
  })

  test("the inspector opened from a record links back to it", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await openAccessLogRecord(page, 1)
    await sheet(page).getByRole("button", { name: "Inspect IP" }).click()
    await expect(sheet(page)).toContainText("198.51.100.2")
    await page.getByRole("button", { name: "Back to Request #2" }).click()
    await expect(sheet(page)).toContainText("Request #2")
    await expect(page).toHaveURL(/record=2/)
    await expect(page).not.toHaveURL(/inspect=/)
  })

  test("Back from the map returns to the record", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await openAccessLogRecord(page, 1)
    await sheet(page).getByRole("button", { name: "Show on map" }).click()
    await expect(page).toHaveURL(/\/map/)
    await expect(page).not.toHaveURL(/record=/)

    await page.goBack()
    await expect(page).toHaveURL(/\/access-logs\?.*record=2/)
    await expect(sheet(page)).toContainText("Request #2")
  })

  test("a filter from the record's actions drawer closes the record, and Back leaves the page", async ({
    page,
  }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/settings")
    await openAccessLogRecord(page, 0)
    await sheet(page).getByRole("button", { name: "Actions for 198.51.100.1" }).click()
    await page.getByRole("radio", { name: "Filter by IP" }).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(page).toHaveURL(/ip=%5B%22198\.51\.100\.1%22%5D/)
    await expect(page).not.toHaveURL(/record=/)

    // The record's entry goes with it, so Back leaves Access Logs.
    await page.goBack()
    await expect(page).toHaveURL(/\/settings/)
  })

  test("a Debug Logs filter from the record's actions drawer closes the record, and Back leaves the page", async ({
    page,
  }) => {
    await login(page)
    await routeDebugLine(page)
    await page.goto("/settings")
    await page.goto("/debug-logs")
    await page.locator("table tr[data-index='0']").click()
    await expect(sheet(page)).toContainText("Debug line #4000")
    await sheet(page).getByRole("button", { name: "Actions for 198.51.100.40" }).click()
    await page.getByRole("radio", { name: "Filter by IP" }).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(page).not.toHaveURL(/record=/)

    await page.goBack()
    await expect(page).toHaveURL(/\/settings/)
  })
})

test("a Geo Logs record keeps its location, IP and range in the link", async ({ page }) => {
  await login(page)
  const row = {
    locationId: 41,
    ipAddress: "2001:db8::9f",
    eventCount: 528,
    lastSeen: "2026-11-27T19:00:00Z",
    city: "Moscow",
    postalCode: null,
    state: null,
    stateCode: null,
    countryCode: "RU",
    countryName: "Russia",
    latitude: 55.7386,
    longitude: 37.6068,
    asn: 64496,
    asOrganization: "Example Hosting",
    servers: ["edge"],
  }
  const tableWindows: string[] = []
  const lookups: string[] = []
  await page.route("**/api/v1/geo-events/logs?*", (route) => {
    const query = new URL(route.request().url()).searchParams
    const window = `${query.get("fromTimestamp")}/${query.get("toTimestamp")}`
    if (query.getAll("ipAddressIn").includes(row.ipAddress))
      lookups.push(
        [
          window,
          query.getAll("ipAddressIn").join(","),
          query.getAll("ipAddressNotIn").join(","),
          query.getAll("serverIn").join(","),
          query.getAll("asnIn").join(","),
          query.get("excludeMutedIps") ?? "",
        ].join(" "),
      )
    else tableWindows.push(window)
    return route.fulfill({ json: { items: [row], total: 1, limit: 50, offset: 0 } })
  })
  // Server and ASN filters change the row's count, so the lookup sends them
  // too, with the record's IP in place of the page's IP filters.
  const filters = {
    server: '["edge"]',
    asn: "[64496]",
    ip: '["2001:db8::/32"]',
    ipx: '["2001:db8::1"]',
  }
  await page.goto(`/geo-logs?${new URLSearchParams(filters)}`)
  await page.locator("table[data-density] tr[data-index='0']").click()
  await expect(sheet(page)).toContainText("528 events")
  const url = new URL(page.url())
  expect(url.searchParams.get("record")).toBe(`41@${row.ipAddress}`)
  // The link keeps a window the table fetched, not one resolved again on click.
  const range = url.searchParams.get("at")
  expect(tableWindows).toContain(range)
  const preview = sheet(page).getByRole("link", {
    name: /Show approximate location on map, Moscow/,
  })
  const destination = new URL((await preview.getAttribute("href"))!, page.url())
  expect(destination.searchParams.get("focus")).toBe("41")
  const [from, to] = range!.split("/")
  expect(JSON.parse(destination.searchParams.get("logWindow")!)).toEqual({ from, to })

  await page.reload()
  await expect(sheet(page)).toContainText("528 events")
  expect(lookups).toEqual([`${range} ${row.ipAddress}  edge 64496 `])
})

const DEBUG_LINE: AccessLogDebugEntry = {
  id: 4000,
  createdAt: "2026-11-28T11:17:23.654321Z",
  rawLine: "GET /broken",
  isMalformed: true,
  accessLogId: null,
  parseError: "bad line",
  logFormat: "nginx",
  timestamp: null,
  ipAddress: "198.51.100.40",
  method: null,
  url: null,
  host: null,
  statusCode: null,
  countryCode: null,
  countryName: null,
  city: null,
  userAgent: null,
  rawFields: null,
}

async function routeDebugLine(page: Page) {
  await page.route(
    (url) => url.pathname.replace(/\/$/, "").startsWith("/api/v1/access-log-debug"),
    (route) => {
      const where = path(route)
      if (where === "/api/v1/access-log-debug")
        return route.fulfill({ json: { items: [DEBUG_LINE], total: 1, limit: 50, offset: 0 } })
      const at = new URL(route.request().url()).searchParams.get("at")
      if (where === "/api/v1/access-log-debug/4000" && at === DEBUG_LINE.createdAt)
        return route.fulfill({ json: DEBUG_LINE })
      return route.fallback()
    },
  )
}

test("a Debug Logs record opens from its link", async ({ page }) => {
  await login(page)
  await routeDebugLine(page)
  await page.goto("/debug-logs")
  await page.locator("table[data-density] tr[data-index='0']").click()
  await expect(sheet(page)).toContainText("Debug line #4000")
  await expect(page).toHaveURL(/record=4000&at=/)

  await page.reload()
  await expect(sheet(page)).toContainText("Debug line #4000")
  await expect(sheet(page)).toContainText("bad line")
  const link = page.url()

  await sheet(page).getByRole("button", { name: "Actions for 198.51.100.40" }).click()
  await page.getByRole("menuitem", { name: /^Filter by IP/ }).click()
  await expect(sheet(page)).toHaveCount(0)
  await expect(page).not.toHaveURL(/record=/)

  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto(link)
  await expect(recordDock(page)).toHaveAccessibleName("Debug line #4000")
  await expect(recordDock(page)).toContainText("bad line")
})

test("AbuseIPDB reports from a Debug Logs record opens the Reports tab, and Back returns to the record", async ({
  page,
}) => {
  await login(page)
  await routeDebugLine(page)
  await page.route("**/api/v1/abuseipdb/status", (route) =>
    route.fulfill({
      json: {
        enabled: true,
        reportingEnabled: true,
        blacklistEnabled: false,
        reports: null,
        checks: null,
      },
    }),
  )
  await page.route("**/api/v1/abuseipdb/reports/history**", (route) =>
    route.fulfill({ json: { items: [], total: 0, limit: 10, offset: 0 } }),
  )
  await page.goto("/debug-logs")
  await page.locator("table[data-density] tr[data-index='0']").click()
  await expect(sheet(page)).toContainText("Debug line #4000")
  await sheet(page).getByRole("button", { name: "Actions for 198.51.100.40" }).click()
  await page.getByRole("menuitem", { name: "AbuseIPDB reports" }).click()
  await expect(page).toHaveURL(/\/security\?tab=reports/)
  await expect(page.getByRole("searchbox", { name: "Search AbuseIPDB reports" })).toHaveValue(
    "198.51.100.40",
  )
  await page.goBack()
  await expect(sheet(page)).toContainText("Debug line #4000")
})

test("an alert opens from its link, with or without its row", async ({ page }) => {
  await login(page)
  const summary = {
    id: 14,
    activeDecisionCount: 0,
    asName: "Example Hosting",
    countryCode: "DE",
    countryName: "Germany",
    createdAt: "2026-11-27T21:12:00Z",
    decisionCount: 0,
    decisionTypes: [],
    eventsCount: 6,
    kind: "detection",
    machineId: "geometrikks-shots",
    message: "",
    scenario: "crowdsecurity/http-sensitive-files",
    scope: "Ip",
    value: "198.51.100.77",
  }
  await page.route("**/api/v1/crowdsec/status", (route) =>
    route.fulfill({
      json: { enabled: true, writeEnabled: true, lapiReachable: true, liveUpdates: false },
    }),
  )
  let rows: (typeof summary)[] = []
  await page.route("**/api/v1/crowdsec/alerts?*", (route) =>
    route.fulfill({ json: { alerts: rows, nextCursor: null } }),
  )
  await page.route("**/api/v1/crowdsec/alerts/99", (route) =>
    route.fulfill({ status: 404, json: { detail: "No CrowdSec alert with id 99" } }),
  )
  await page.route("**/api/v1/crowdsec/alerts/14", (route) =>
    route.fulfill({
      json: {
        ...summary,
        asNumber: "64496",
        context: [],
        decisions: [],
        events: [],
        range: null,
        simulated: false,
        startAt: "2026-11-27T21:11:00Z",
        stopAt: "2026-11-27T21:12:00Z",
      },
    }),
  )
  // No rows, so the sheet has only the link to go on.
  await page.goto("/security?tab=alerts&record=14")
  await expect(sheet(page)).toContainText("http-sensitive-files")
  await expect(sheet(page)).toContainText("Alert #14")
  await expect(sheet(page)).toContainText("6 events")

  // From its row, the link names the Alerts tab.
  rows = [summary]
  await page.goto("/security")
  await page.getByRole("tab", { name: "Alerts" }).click()
  await page
    .getByRole("button", { name: /^Alert 14,/ })
    // The time cell: the row's middle can land on its IP buttons.
    .getByRole("cell")
    .first()
    .click()
  await expect(sheet(page)).toContainText("Alert #14")
  const url = new URL(page.url())
  expect(url.searchParams.get("tab")).toBe("alerts")
  expect(url.searchParams.get("record")).toBe("14")

  // A link to an alert the LAPI no longer holds says so.
  await page.goto("/security?tab=alerts&record=99")
  await expect(sheet(page)).toContainText("No CrowdSec alert with id 99")

  // From 1600 px the alert docks, and the inspector links back to it.
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.goto("/security?tab=alerts&record=14")
  await expect(recordDock(page)).toContainText("Alert #14")
  await recordDock(page).getByRole("button", { name: "Inspect IP" }).click()
  await expect(dock(page)).toHaveAccessibleName(/^198\.51\.100\.77/)
  await dock(page).getByRole("button", { name: "Back to Alert #14" }).click()
  await expect(recordDock(page)).toContainText("Alert #14")
  await expect(dock(page)).toHaveCount(0)
  await expect(page).toHaveURL(/record=14/)
  await expect(page).not.toHaveURL(/inspect=/)
})

test("a Geo Logs link opens its own location and IP, or says it is gone", async ({ page }) => {
  await login(page)
  const at = "2026-11-21T00:00:00.000Z/2026-11-28T00:00:00.000Z"
  const geoRow = (locationId: number, ipAddress: string, eventCount: number) => ({
    locationId,
    ipAddress,
    eventCount,
    lastSeen: "2026-11-27T19:00:00Z",
    city: `City ${locationId}`,
    postalCode: null,
    state: null,
    stateCode: null,
    countryCode: "NO",
    countryName: "Norway",
    latitude: 59.9,
    longitude: 10.7,
    asn: null,
    asOrganization: null,
    servers: ["edge"],
  })
  // The IPv4 filter also matches the ::ffff: twin, and the IP has a second location.
  const items = [
    geoRow(41, "::ffff:198.51.100.9", 1),
    geoRow(42, "198.51.100.9", 2),
    geoRow(41, "198.51.100.9", 3),
  ]
  await page.route("**/api/v1/geo-events/logs?*", (route) =>
    route.fulfill({ json: { items, total: items.length, limit: 50, offset: 0 } }),
  )
  await page.goto(`/geo-logs?record=41@198.51.100.9&at=${encodeURIComponent(at)}`)
  await expect(sheet(page)).toContainText("3 events")

  await page.goto(`/geo-logs?record=43@198.51.100.9&at=${encodeURIComponent(at)}`)
  await expect(sheet(page)).toContainText(
    "This location is no longer stored, or the link is wrong.",
  )
})

/** Alert history at dock width: 21, a run of 22 and 23, 24, and 25 behind
 *  the first page. `olderDelayMs` holds back the older page. */
async function routeAlerts(page: Page, olderDelayMs = 0) {
  await login(page)
  await page.setViewportSize({ width: 1920, height: 1080 })
  const alert = (id: number, value: string) => ({
    id,
    activeDecisionCount: 0,
    asName: "Example Hosting",
    countryCode: "DE",
    countryName: "Germany",
    createdAt: `2026-11-27T21:${String(60 - id).padStart(2, "0")}:00Z`,
    decisionCount: 0,
    decisionTypes: [],
    eventsCount: 1,
    kind: "detection",
    machineId: "geometrikks-shots",
    message: "",
    scenario: "crowdsecurity/http-probing",
    scope: "Ip",
    value,
  })
  // 22 and 23 come from one IP back to back, so they share a closed run.
  const rows = [
    alert(21, "198.51.100.21"),
    alert(22, "198.51.100.22"),
    alert(23, "198.51.100.22"),
    alert(24, "198.51.100.24"),
  ]
  await page.route("**/api/v1/crowdsec/status", (route) =>
    route.fulfill({
      json: { enabled: true, writeEnabled: true, lapiReachable: true, liveUpdates: false },
    }),
  )
  // One older alert waits behind the first page.
  const older = [alert(25, "198.51.100.25")]
  await page.route("**/api/v1/crowdsec/alerts?*", async (route) => {
    if (!new URL(route.request().url()).searchParams.get("before"))
      return route.fulfill({ json: { alerts: rows, nextCursor: "older" } })
    await new Promise((resolve) => setTimeout(resolve, olderDelayMs))
    return route.fulfill({ json: { alerts: older, nextCursor: null } }).catch(() => {})
  })
  await page.route(/\/api\/v1\/crowdsec\/alerts\/\d+$/, (route) => {
    const id = Number(new URL(route.request().url()).pathname.split("/").pop())
    const found = [...rows, ...older].find((row) => row.id === id)
    return found
      ? route.fulfill({
          json: {
            ...found,
            asNumber: "64496",
            context: [],
            decisions: [],
            events: [],
            range: null,
            simulated: false,
            startAt: found.createdAt,
            stopAt: found.createdAt,
          },
        })
      : route.fulfill({ status: 404, json: { detail: "No CrowdSec alert" } })
  })
}

test("a docked alert steps through every alert, opening a run it lands in", async ({ page }) => {
  await routeAlerts(page)
  const markedAlert = page.locator('table tbody tr[aria-current="true"]')
  const nextAlert = recordDock(page).getByRole("button", { name: "Next record" })

  await page.goto("/security?tab=alerts")
  await page
    .getByRole("button", { name: /^Alert 21,/ })
    .getByRole("cell")
    .first()
    .click()
  await expect(recordDock(page)).toContainText("Alert #21")
  await expect(markedAlert).toHaveAccessibleName(/^Alert 21,/)

  // Focus on the row follows the step.
  await page.getByRole("button", { name: /^Alert 21,/ }).focus()
  await page.keyboard.press("j")
  await expect(recordDock(page)).toContainText("Alert #22")
  await expect(markedAlert).toBeFocused()
  await expect(page.getByRole("button", { name: "2 alerts from 198.51.100.22" })).toHaveAttribute(
    "aria-expanded",
    "true",
  )
  await expect(markedAlert).toHaveAccessibleName(/^Alert 22,/)

  await nextAlert.click()
  await expect(recordDock(page)).toContainText("Alert #23")
  await expect(markedAlert).toHaveAccessibleName(/^Alert 23,/)
  await nextAlert.click()
  await expect(recordDock(page)).toContainText("Alert #24")

  // Past the last loaded alert, the step loads older ones and opens the next.
  await nextAlert.click()
  await expect(recordDock(page)).toContainText("Alert #25")
  await expect(markedAlert).toHaveAccessibleName(/^Alert 25,/)
  await expect(nextAlert).toHaveAttribute("aria-disabled", "true")

  await page.keyboard.press("k")
  await expect(recordDock(page)).toContainText("Alert #24")
  await expect(page).toHaveURL(/record=24/)

  // Going up into a closed run opens it on its oldest alert, so none is skipped.
  const run = page.getByRole("button", { name: "2 alerts from 198.51.100.22" })
  await run.getByRole("cell").first().click()
  await expect(run).toHaveAttribute("aria-expanded", "false")
  await page.keyboard.press("k")
  await expect(recordDock(page)).toContainText("Alert #23")
  await expect(run).toHaveAttribute("aria-expanded", "true")
  await expect(markedAlert).toHaveAccessibleName(/^Alert 23,/)

  // Every step replaced the alert's entry, so one Back closes the dock.
  await page.goBack()
  await expect(recordDock(page)).toHaveCount(0)
  await expect(page).not.toHaveURL(/record=/)

  // Closing a docked alert after a step puts focus on the row it reached.
  await page
    .getByRole("button", { name: /^Alert 21,/ })
    .getByRole("cell")
    .first()
    .click()
  await nextAlert.click()
  await expect(recordDock(page)).toContainText("Alert #22")
  await expect(nextAlert).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(recordDock(page)).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^Alert 22,/ })).toBeFocused()
})

test("older alerts that arrive after the dock closed or the page changed open nothing", async ({
  page,
}) => {
  await routeAlerts(page, 1500)
  const alert24 = page.getByRole("button", { name: /^Alert 24,/ })
  await page.goto("/security?tab=alerts")
  await alert24.getByRole("cell").first().click()
  await expect(recordDock(page)).toContainText("Alert #24")
  const olderLoaded = () => page.waitForResponse((response) => response.url().includes("before="))
  let loaded = olderLoaded()
  await page.keyboard.press("j")
  await recordDock(page).getByRole("button", { name: "Close" }).click()
  await expect(recordDock(page)).toHaveCount(0)
  await loaded
  await page.waitForTimeout(300)
  await expect(recordDock(page)).toHaveCount(0)
  await expect(page).not.toHaveURL(/record=/)

  await page.reload()
  await alert24.getByRole("cell").first().click()
  await expect(recordDock(page)).toContainText("Alert #24")
  loaded = olderLoaded()
  await page.keyboard.press("j")
  await page.getByRole("link", { name: "Access Logs" }).first().click()
  await expect(page).toHaveURL(/\/access-logs/)
  await loaded
  await page.waitForTimeout(300)
  await expect(page).not.toHaveURL(/record=|tab=alerts/)
})

test("a docked Geo Logs record keeps its mark and steps through a refresh", async ({ page }) => {
  await login(page)
  await page.setViewportSize({ width: 1920, height: 1080 })
  const geoRow = (locationId: number, ip: string, city: string) => ({
    locationId,
    ipAddress: ip,
    eventCount: 10,
    lastSeen: "2026-11-27T19:00:00Z",
    city,
    postalCode: null,
    state: null,
    stateCode: null,
    countryCode: "NO",
    countryName: "Norway",
    latitude: 59.9,
    longitude: 10.7,
    asn: 64496,
    asOrganization: "Example Hosting",
    servers: ["edge"],
  })
  const rows = [geoRow(41, "198.51.100.41", "Oslo"), geoRow(42, "198.51.100.42", "Bergen")]
  let fetches = 0
  await page.route("**/api/v1/geo-events/logs?*", (route) => {
    fetches++
    return route.fulfill({ json: { items: rows, total: 2, limit: 50, offset: 0 } })
  })
  const marked = page.locator('table[data-density] tr[aria-current="true"]')
  await page.goto("/geo-logs")
  await page.locator("table[data-density] tr[data-index='0'] td").first().click()
  await expect(recordDock(page)).toHaveAccessibleName("Oslo")
  await expect(marked).toHaveAttribute("data-index", "0")

  // A refresh counts the rolling range up to a later now.
  const before = fetches
  await page.getByRole("button", { name: "Refresh data" }).filter({ visible: true }).click()
  await expect.poll(() => fetches).toBeGreaterThan(before)
  // The old rows stand in until the refreshed ones load, and a step waits for those.
  await expect(page.locator("[data-pagination]")).not.toHaveAttribute("data-pending")
  await expect(marked).toHaveAttribute("data-index", "0")
  await page.keyboard.press("j")
  await expect(recordDock(page)).toHaveAccessibleName("Bergen")
  await expect(marked).toHaveAttribute("data-index", "1")

  // After a reload the record comes from its link, and the rolling range still matches.
  await page.reload()
  await expect(recordDock(page)).toHaveAccessibleName("Bergen")
  await expect(marked).toHaveAttribute("data-index", "1")
  await page.keyboard.press("k")
  await expect(recordDock(page)).toHaveAccessibleName("Oslo")
})
