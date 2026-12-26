import { expect, test, type Page, type Route } from "@playwright/test"
import type {
  AccessLog,
  ErrorLogLine,
  ErrorLogRecord,
  ErrorLogStatus,
  ErrorMatchResponse,
} from "../../resources/lib/api"

test.use({ serviceWorkers: "block" })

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
const params = (route: Route) => new URL(route.request().url()).searchParams
const sheet = (page: Page) => page.locator('[data-slot="sheet-content"][data-state="open"]')
const recordDock = (page: Page) => page.locator('[data-slot="record-dock"]')
const inspectorDock = (page: Page) => page.locator('[data-slot="inspector-dock"]')
const sidebar = (page: Page) => page.locator('[data-slot="sidebar"]').first()
const tab = (page: Page, name: "Problems" | "Lines") => page.getByRole("tab", { name })

const iso = (date: Date) => date.toISOString().replace(/\.\d{3}Z$/, "Z")
const NOW = Math.floor(Date.now() / 1000) * 1000
const LINE_TIME = iso(new Date(NOW - 2 * 3600_000))
const FIRST_SEEN = iso(new Date(NOW - 26 * 3600_000))
const ACCESS_TIME = new Date(NOW - 2 * 3600_000 + 500).toISOString()

const PROBLEM_KEY = "5f0c1a2b3c4d5e6f708192a3b4c5d6e7"
const SIGNATURE =
  "connect() to <ip>:<n> failed (111: Connection refused) while connecting to upstream"
const QUIET_PROBLEM_KEY = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
const QUIET_SIGNATURE = "upstream timed out while reading response header from upstream"
const CLIENT = "198.51.100.23"
const ERROR_ONLY_CLIENT = "203.0.113.45"

const LINE: ErrorLogLine = {
  id: 41,
  timestamp: LINE_TIME,
  level: "error",
  message:
    "connect() to 192.0.2.10:3000 failed (111: Connection refused) while connecting to upstream",
  problemKey: PROBLEM_KEY,
  clientIp: CLIENT,
  countryCode: null,
  countryName: null,
  city: null,
  autonomousSystemNumber: null,
  autonomousSystemOrganization: null,
  method: "POST",
  url: "/api/upload",
  httpVersion: "HTTP/1.1",
  host: "app.example.com",
  serverName: "app.example.com",
  upstream: "http://192.0.2.10:3000",
  referrer: null,
  context: "while connecting to upstream",
  connection: 89001,
  pid: 31,
  tid: 31,
  server: "edge",
  logFormat: "nginx",
  sourceTimezone: "Europe/Oslo",
  rawLine: `2026/12/04 10:00:00 [error] 31#31: *89001 connect() to 192.0.2.10:3000 failed (111: Connection refused) while connecting to upstream, client: ${CLIENT}, server: app.example.com, request: "POST /api/upload HTTP/1.1", upstream: "http://192.0.2.10:3000/api/upload", host: "app.example.com"`,
}

const ACCESS_ROW: AccessLog = {
  id: 7,
  timestamp: ACCESS_TIME,
  ipAddress: CLIENT,
  remoteUser: null,
  method: "POST",
  url: "/api/upload",
  httpVersion: "HTTP/1.1",
  statusCode: 502,
  bytesSent: 0,
  referrer: null,
  userAgent: null,
  requestTime: 2,
  upstreamResponseTime: null,
  host: "app.example.com",
  server: "edge",
  logFormat: "geometrikks-json",
  connection: null,
  countryCode: null,
  countryName: null,
  city: null,
  autonomousSystemNumber: null,
  autonomousSystemOrganization: null,
}

const RECORD: ErrorLogRecord = {
  line: LINE,
  problem: { key: PROBLEM_KEY, level: "error", signature: SIGNATURE, firstSeen: FIRST_SEEN },
  accessMatch: {
    id: ACCESS_ROW.id,
    timestamp: ACCESS_ROW.timestamp,
    statusCode: 502,
    server: "edge",
    host: "app.example.com",
    matchKind: "probable",
  },
}

const BUCKETS = [2, 1, 0].map((hoursAgo) => iso(new Date(NOW - hoursAgo * 3600_000)))

const PROBLEM = {
  key: PROBLEM_KEY,
  level: "error",
  logFormat: "nginx",
  signature: SIGNATURE,
  lines: 12,
  clients: 2,
  topHosts: [{ value: "app.example.com", lines: 12 }],
  hostCount: 1,
  topUpstreams: [{ value: "http://192.0.2.10:3000", lines: 12 }],
  upstreamCount: 1,
  firstSeen: FIRST_SEEN,
  lastSeen: LINE_TIME,
  isNew: true,
  acknowledgedAt: null,
  returnedAt: null,
  ackRevision: 0,
  counts: [4, 8, 0],
}

const PROBLEM_DETAIL = {
  alertInScope: true,
  key: PROBLEM_KEY,
  level: "error",
  logFormat: "nginx",
  signature: SIGNATURE,
  isNew: true,
  acknowledgedAt: null,
  returnedAt: null,
  ackRevision: 0,
  firstSeen: FIRST_SEEN,
  firstSeenInScope: FIRST_SEEN,
  lastSeenInScope: LINE_TIME,
  lines: 12,
  clients: 2,
  granularity: "hourly",
  buckets: BUCKETS,
  counts: [4, 8, 0],
  topPaths: [{ value: "/api/upload", lines: 12 }],
  topClients: [
    { ip: CLIENT, lines: 11, countryCode: null, countryName: null, city: null },
    { ip: ERROR_ONLY_CLIENT, lines: 1, countryCode: null, countryName: null, city: null },
  ],
  hosts: [{ value: "app.example.com", lines: 12 }],
  upstreams: [{ value: "http://192.0.2.10:3000", lines: 12 }],
  servers: [{ value: "edge", lines: 12 }],
  latestRawLine: LINE.rawLine,
  accessMatches: [{ status: 502, count: 11, servers: ["edge"], hosts: ["app.example.com"] }],
}

const EMPTY_PROFILE = {
  ipAddress: ERROR_ONLY_CLIENT,
  startDate: iso(new Date(NOW - 7 * 86_400_000)),
  endDate: iso(new Date(NOW)),
  totalRequests: 0,
  status2xx: 0,
  status3xx: 0,
  status4xx: 0,
  status5xx: 0,
  errorRate: 0,
  totalBytes: 0,
  timedRequests: 0,
  avgRequestTime: null,
  p95RequestTime: null,
  firstSeen: null,
  lastSeen: null,
  distinctPaths: 0,
  malformedRequests: 0,
  asn: null,
  asnOrganization: null,
  asnCategory: null,
  granularity: "hourly",
  series: [],
  peak: null,
  hosts: [],
  paths: [],
  userAgents: [],
  proxyErrors: [
    {
      key: PROBLEM_KEY,
      level: "error",
      signature: SIGNATURE,
      lines: 1,
      hosts: ["app.example.com"],
    },
  ],
  totalErrorLines: 1,
}

/** Answers every Error Logs endpoint from the fixtures above. */
async function routeErrorLogs(page: Page, status: ErrorLogStatus, record: ErrorLogRecord = RECORD) {
  await page.route(
    (url) => url.pathname.replace(/\/$/, "").startsWith("/api/v1/error-logs"),
    (route) => {
      const where = path(route)
      if (where === "/api/v1/error-logs/status") return route.fulfill({ json: status })
      if (where === "/api/v1/error-logs/facets") {
        return route.fulfill({
          json: {
            hosts: ["app.example.com"],
            serverNames: ["app.example.com"],
            levels: ["error"],
            servers: ["edge"],
            upstreams: ["http://192.0.2.10:3000"],
            logFormats: ["nginx", "caddy-json"],
            contexts: ["while connecting to upstream"],
            countries: [{ code: "NO", name: "Norway" }],
            cities: ["Oslo"],
            asns: [{ asn: 64496, organization: "Example Net" }],
          },
        })
      }
      if (where === "/api/v1/error-logs/timeline") {
        return route.fulfill({
          json: {
            granularity: "hourly",
            startDate: iso(new Date(NOW - 7 * 86_400_000)),
            endDate: iso(new Date(NOW)),
            buckets: [],
            markers: [],
          },
        })
      }
      if (where === "/api/v1/error-logs/problems/options") {
        const q = (params(route).get("q") ?? "").trim().toLowerCase()
        const all = [{ key: PROBLEM_KEY, signature: SIGNATURE, lines: 12 }]
        const items = q ? all.filter((item) => item.signature.toLowerCase().includes(q)) : all
        return route.fulfill({ json: { items, total: items.length } })
      }
      if (where === "/api/v1/error-logs/problems/labels") {
        const keys = new Set(params(route).getAll("key"))
        const catalog = [
          { key: PROBLEM_KEY, signature: SIGNATURE },
          { key: QUIET_PROBLEM_KEY, signature: QUIET_SIGNATURE },
        ]
        return route.fulfill({ json: { items: catalog.filter((item) => keys.has(item.key)) } })
      }
      if (where === "/api/v1/error-logs/problems") {
        return route.fulfill({
          json: {
            granularity: "hourly",
            buckets: BUCKETS,
            items: [PROBLEM],
            totalProblems: 1,
            totalLines: 12,
            limit: 50,
            offset: 0,
          },
        })
      }
      if (where === `/api/v1/error-logs/problems/${PROBLEM_KEY}`) {
        return route.fulfill({ json: PROBLEM_DETAIL })
      }
      if (where === "/api/v1/error-logs") {
        return route.fulfill({ json: { items: [LINE], total: 1, limit: 50, offset: 0 } })
      }
      if (where === `/api/v1/error-logs/${LINE.id}` && params(route).get("at") === LINE.timestamp) {
        return route.fulfill({ json: record })
      }
      return route.fulfill({ status: 404, json: { detail: "Not mocked" } })
    },
  )
}

async function routeAccessLogs(
  page: Page,
  {
    accessRow = ACCESS_ROW,
    matchKind = "probable",
  }: { accessRow?: AccessLog; matchKind?: "exact" | "probable" } = {},
) {
  const errorMatch: ErrorMatchResponse = {
    match: {
      line: LINE,
      problemKey: PROBLEM_KEY,
      level: "error",
      signature: SIGNATURE,
      problemLines: 12,
      matchKind,
    },
  }
  await page.route(
    (url) => url.pathname.replace(/\/$/, "").startsWith("/api/v1/access-logs"),
    (route) => {
      const where = path(route)
      if (where === "/api/v1/access-logs") {
        return route.fulfill({ json: { items: [accessRow], total: 1, limit: 50, offset: 0 } })
      }
      if (where === `/api/v1/access-logs/${accessRow.id}`) {
        return route.fulfill({ json: accessRow })
      }
      if (where === `/api/v1/access-logs/${accessRow.id}/error-match`) {
        return route.fulfill({ json: errorMatch })
      }
      return route.fallback()
    },
  )
}

const VISIBLE: ErrorLogStatus = { enabled: true, hasLines: true, newCount: 1, attentionCount: 1 }
const IP_HINT =
  "This IP comes from the error line. Check it against the matched access request before you ban or report it."
const SCREENSHOT_DIR = process.env.LINE_DOCK_SCREENSHOT_DIR

/** Serves the line's record without a client, over routeErrorLogs. */
async function routeLineWithoutClient(page: Page) {
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === `/api/v1/error-logs/${LINE.id}`,
    (route) => route.fulfill({ json: { ...RECORD, line: { ...LINE, clientIp: null } } }),
  )
}

/** Counts the facets and Problem option requests, by the endpoint each hits. */
function countOptionRequests(page: Page) {
  const optionRequests: string[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname === "/api/v1/error-logs/facets") optionRequests.push("facets")
    if (url.pathname === "/api/v1/error-logs/problems/options") optionRequests.push("problems")
  })
  return optionRequests
}

/** Serves a truncated top list (total > items) plus a quiet problem found only by remote search. */
async function routeTruncatedProblemOptions(page: Page) {
  const queries: string[] = []
  const all = [
    { key: PROBLEM_KEY, signature: SIGNATURE, lines: 120 },
    { key: QUIET_PROBLEM_KEY, signature: QUIET_SIGNATURE, lines: 2 },
  ]
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/error-logs/problems/options",
    (route) => {
      const q = (params(route).get("q") ?? "").trim()
      queries.push(q)
      if (!q) {
        return route.fulfill({
          json: { items: [all[0]], total: 150 },
        })
      }
      const lower = q.toLowerCase()
      const matched = all.filter((item) => item.signature.toLowerCase().includes(lower))
      return route.fulfill({ json: { items: matched, total: matched.length } })
    },
  )
  return queries
}

async function routeTimelineWithMarker(page: Page) {
  const levels = { emerg: 0, alert: 0, crit: 0, warn: 0, notice: 0, info: 0, debug: 0 }
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/error-logs/timeline",
    (route) =>
      route.fulfill({
        json: {
          granularity: "hourly",
          startDate: iso(new Date(NOW - 3 * 3600_000)),
          endDate: iso(new Date(NOW)),
          buckets: BUCKETS.map((timestamp) => ({ timestamp, total: 4, error: 4, ...levels })),
          markers: [
            {
              problemKey: PROBLEM_KEY,
              signature: SIGNATURE,
              timestamp: iso(new Date(NOW - 90 * 60_000)),
              lines: 12,
            },
          ],
        },
      }),
  )
}

test.afterEach(async ({ page }) => {
  // A health or stats poll still in route.fetch() when a test ends fails the run.
  await page.unrouteAll({ behavior: "ignoreErrors" })
})

test.describe("on a desktop", () => {
  test.use({ viewport: { width: 1920, height: 1080 } })

  test("the sidebar lists Error Logs only once error logs are set up or have lines", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, { enabled: false, hasLines: false, newCount: 0, attentionCount: 0 })
    await page.goto("/access-logs")
    await expect(sidebar(page).getByRole("link", { name: "Access Logs" })).toBeVisible()
    await expect(sidebar(page).getByRole("link", { name: /^Error Logs/ })).toHaveCount(0)

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await routeErrorLogs(page, { enabled: false, hasLines: true, newCount: 1, attentionCount: 1 })
    await page.reload()
    await expect(sidebar(page).getByRole("link", { name: /^Error Logs/ })).toBeVisible()
  })

  test("a problem docks from its row, and Show N lines opens Lines filtered to it", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await page.goto("/error-logs")
    const row = page.getByRole("row", { name: /^error problem, connect\(\)/ })
    await expect(row).toBeVisible()
    // The masking placeholders render dimmed, apart from the text around them.
    const placeholders = row.locator("span.text-muted-foreground", { hasText: /^<(ip|n)>$/ })
    await expect(placeholders).toHaveText(["<ip>", "<n>"])

    await row.click()
    await expect(recordDock(page)).toHaveAccessibleName("Problem")
    await expect(recordDock(page)).toContainText("Clients got")
    expect(new URL(page.url()).searchParams.get("record")).toBe(PROBLEM_KEY)

    await recordDock(page).getByRole("button", { name: "Show 12 lines" }).click()
    await expect(tab(page, "Lines")).toHaveAttribute("aria-selected", "true")
    const url = new URL(page.url())
    expect(url.searchParams.get("tab")).toBe("lines")
    expect(url.searchParams.get("problem")).toBe(JSON.stringify([PROBLEM_KEY]))
    expect(url.searchParams.get("record")).toBeNull()
    await expect(page.getByRole("row", { name: /^Error line 41, error/ })).toBeVisible()
    await expect(tab(page, "Lines")).toBeFocused()

    // Back returns to the docked problem, and the focus follows the tab Back selected.
    await page.goBack()
    await expect(tab(page, "Problems")).toHaveAttribute("aria-selected", "true")
    await expect(recordDock(page)).toHaveAccessibleName("Problem")
    expect(new URL(page.url()).searchParams.get("record")).toBe(PROBLEM_KEY)
    await expect(tab(page, "Problems")).toBeFocused()

    await recordDock(page).getByRole("button", { name: "More actions" }).click()
    await page.getByRole("menuitem", { name: "Filter Lines to this host" }).click()
    await expect(tab(page, "Lines")).toHaveAttribute("aria-selected", "true")
    expect(new URL(page.url()).searchParams.get("host")).toBe(JSON.stringify(["app.example.com"]))

    await page.goBack()
    await expect(recordDock(page)).toHaveAccessibleName("Problem")
    expect(new URL(page.url()).searchParams.get("record")).toBe(PROBLEM_KEY)
    expect(new URL(page.url()).searchParams.get("host")).toBeNull()
  })

  test("a line shows its access log match, and its problem link keeps the Lines filters", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeAccessLogs(page)
    const host = encodeURIComponent(JSON.stringify(["app.example.com"]))
    await page.goto(`/error-logs?tab=lines&host=${host}`)
    await page.getByRole("row", { name: /^Error line 41, error/ }).click()
    await expect(recordDock(page)).toHaveAccessibleName("Error line #41")
    await expect(recordDock(page)).toContainText("Probable access log match")
    await expect(recordDock(page)).toContainText("12 lines in 7 days")

    await recordDock(page)
      .getByRole("button", { name: /^connect\(\) to/ })
      .click()
    await expect(tab(page, "Problems")).toHaveAttribute("aria-selected", "true")
    await expect(recordDock(page)).toHaveAccessibleName("Problem")
    const url = new URL(page.url())
    expect(url.searchParams.get("record")).toBe(PROBLEM_KEY)
    expect(url.searchParams.get("host")).toBe(JSON.stringify(["app.example.com"]))

    await page.goBack()
    await expect(recordDock(page)).toHaveAccessibleName("Error line #41")
    await expect(tab(page, "Lines")).toHaveAttribute("aria-selected", "true")

    // The match opens the request in Access Logs, and Back returns to the line.
    await recordDock(page)
      .getByRole("button", { name: /open in Access Logs/ })
      .click()
    await expect(page).toHaveURL(/\/access-logs\?/)
    await expect(recordDock(page)).toHaveAccessibleName("Request #7")
    await page.goBack()
    await expect(page).toHaveURL(/\/error-logs\?/)
    await expect(recordDock(page)).toHaveAccessibleName("Error line #41")
  })

  test("an error line maps its client city even when another city has more hits", async ({
    page,
  }) => {
    await login(page)
    const line = { ...LINE, city: "Oslo", countryName: "Norway", countryCode: "NO" }
    await routeErrorLogs(page, VISIBLE, { ...RECORD, line })
    const oslo = {
      ipAddress: CLIENT,
      city: line.city,
      countryCode: line.countryCode,
      countryName: line.countryName,
      locationId: 41,
      latitude: 59.9,
      longitude: 10.7,
      eventCount: 1,
    }
    const items = [{ ...oslo, city: "Bergen", locationId: 42, eventCount: 20 }, oslo]
    await page.route("**/api/v1/geo-events/logs?*", (route) =>
      route.fulfill({ json: { items, total: items.length, offset: 0 } }),
    )
    await page.goto(`/error-logs?tab=lines&record=${line.id}&at=${line.timestamp}`)
    const preview = recordDock(page).getByRole("link", {
      name: /Show approximate location on map, Oslo/,
    })
    await expect(preview).toHaveAttribute("href", /[?&]focus=41(?:&|$)/)
  })

  test("a docked line with a client says its IP comes from the error line", async ({ page }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeAccessLogs(page)
    await page.goto("/error-logs?tab=lines")
    await page.getByRole("row", { name: /^Error line 41, error/ }).click()
    await expect(recordDock(page)).toHaveAccessibleName("Error line #41")
    await expect(recordDock(page).getByText(IP_HINT)).toBeVisible()
    if (SCREENSHOT_DIR)
      await recordDock(page).screenshot({ path: `${SCREENSHOT_DIR}/line-dock-hint-desktop.png` })
  })

  test("a docked line without a client shows no IP hint", async ({ page }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeLineWithoutClient(page)
    await page.goto("/error-logs?tab=lines")
    await page.getByRole("row", { name: /^Error line 41, error/ }).click()
    await expect(recordDock(page)).toContainText("Raw line")
    await expect(recordDock(page).getByText(IP_HINT)).toHaveCount(0)
  })

  test("JSON error lines show Context and hide Time zone in the line dock", async ({ page }) => {
    const caddyRecord: ErrorLogRecord = {
      ...RECORD,
      line: {
        ...LINE,
        logFormat: "caddy-json",
        pid: null,
        tid: null,
        connection: null,
        sourceTimezone: null,
        context: "http.log.error",
        upstream: "192.0.2.50:8080",
      },
    }
    const traefikRecord: ErrorLogRecord = {
      ...RECORD,
      accessMatch: null,
      line: {
        ...LINE,
        logFormat: "traefik-json",
        pid: null,
        tid: null,
        connection: null,
        sourceTimezone: null,
        clientIp: null,
        method: null,
        url: null,
        httpVersion: null,
        host: null,
        referrer: null,
        context: "api-router@docker",
        upstream: "api-svc@docker",
      },
    }

    await login(page)
    await routeErrorLogs(page, VISIBLE, caddyRecord)
    await routeAccessLogs(page)
    await page.goto("/error-logs?tab=lines")
    await page.getByRole("row", { name: /^Error line 41, error/ }).click()
    const dock = recordDock(page)
    await expect(dock).toHaveAccessibleName("Error line #41")
    await expect(dock.getByText("http.log.error")).toBeVisible()
    await expect(dock.getByText("192.0.2.50:8080")).toBeVisible()
    await expect(dock.getByText("Time zone", { exact: true })).toHaveCount(0)
    await expect(dock).toContainText("Probable access log match")
    await expect(dock.getByText(IP_HINT)).toBeVisible()

    await page.unrouteAll({ behavior: "ignoreErrors" })
    await routeErrorLogs(page, VISIBLE, traefikRecord)
    await page.goto("/error-logs?tab=lines")
    await page.getByRole("row", { name: /^Error line 41, error/ }).click()
    await expect(dock).toHaveAccessibleName("Error line #41")
    await expect(dock.getByText("api-router@docker")).toBeVisible()
    await expect(dock.getByText("api-svc@docker")).toBeVisible()
    await expect(dock.getByText("Time zone", { exact: true })).toHaveCount(0)
    await expect(dock.locator("dt", { hasText: /^Request$/ }).locator("+ dd")).toHaveText(
      "Not recorded",
    )
    await expect(dock.locator("dt", { hasText: /^Client$/ }).locator("+ dd")).toHaveText(
      "Not recorded",
    )
    await expect(dock.getByText(IP_HINT)).toHaveCount(0)
  })

  test("new-problem markers show on the Problems timeline and not on Lines", async ({ page }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeTimelineWithMarker(page)
    const markerLabel = page.locator('[data-slot="timeline-marker-label"]')

    await page.goto("/error-logs")
    await expect(tab(page, "Problems")).toHaveAttribute("aria-selected", "true")
    await expect(markerLabel).toHaveText(`New: ${SIGNATURE}`)
    const timeline = page.locator('[data-slot="log-timeline"]')
    await timeline.getByRole("button", { name: /^Chart options/ }).click()
    await page.getByRole("menuitemradio", { name: "Stacked area" }).click()
    await expect(timeline.locator(".recharts-area-area").first()).toBeVisible()
    await expect(markerLabel).toBeVisible()

    await tab(page, "Lines").click()
    await expect(timeline.locator(".recharts-area-area").first()).toBeVisible()
    await expect(markerLabel).toHaveCount(0)
  })

  test("each desktop picker loads only its own options", async ({ page }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    const optionRequests = countOptionRequests(page)
    await page.goto("/error-logs")
    const bar = page.getByRole("region", { name: "Error log filters" })
    const addFilter = bar.getByRole("button", { name: "Add a filter" })

    await addFilter.click()
    await page.getByRole("option", { name: /Level/ }).click()
    await expect(page.getByRole("option", { name: "error" })).toBeVisible()
    // Nothing to wait for when nothing is sent: give a stray fetch time to show up.
    await page.waitForTimeout(500)
    expect(optionRequests).toEqual(["facets"])
    await page.keyboard.press("Escape")

    await addFilter.click()
    await page.getByRole("option", { name: /Problem/ }).click()
    await expect.poll(() => optionRequests).toEqual(["facets", "problems"])
    await page.waitForTimeout(500)
    expect(optionRequests).toEqual(["facets", "problems"])
  })

  test("the desktop Problem picker searches remotely, keeps the picked label, and resets draft search on Escape", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    const queries = await routeTruncatedProblemOptions(page)
    await page.goto("/error-logs")

    const bar = page.getByRole("region", { name: "Error log filters" })
    const addFilter = bar.getByRole("button", { name: "Add a filter" })

    // Open unpinned draft picker, type a query, dismiss with Escape, reopen -> search resets.
    await addFilter.click()
    await page.getByRole("option", { name: /Problem/ }).click()
    const popup = page
      .getByRole("dialog", { name: "Problem is" })
      .or(page.locator('[data-slot="combobox-content"]'))
    await expect(popup.getByText("Showing 1 of 150. Type to search.")).toBeVisible()
    const input = popup.locator("input")
    await input.fill("timed out")
    await expect(popup.getByRole("option", { name: QUIET_SIGNATURE })).toBeVisible()
    await page.keyboard.press("Escape")

    await addFilter.click()
    await page.getByRole("option", { name: /Problem/ }).click()
    await expect(popup.getByRole("option", { name: SIGNATURE })).toBeVisible()
    await expect(popup.getByText("Showing 1 of 150. Type to search.")).toBeVisible()

    // Search for the quiet problem and pick it; Base UI clears the input and the chip keeps its signature.
    await input.fill("timed out")
    const quietOption = popup.getByRole("option", { name: QUIET_SIGNATURE })
    await expect(quietOption).toBeVisible()
    await quietOption.click()

    await expect(input).toHaveValue("")
    await expect(bar.getByRole("combobox", { name: `Problem is ${QUIET_SIGNATURE}` })).toBeVisible()
    await expect(popup.getByRole("option", { name: QUIET_SIGNATURE })).toBeVisible()
    expect(queries).toContain("timed out")
  })

  test("a deep link with a quiet problem labels the chip through /problems/labels without loading options", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    const optionRequests = countOptionRequests(page)
    const labelRequests: string[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (url.pathname === "/api/v1/error-logs/problems/labels") {
        labelRequests.push(...url.searchParams.getAll("key"))
      }
    })
    const problem = encodeURIComponent(JSON.stringify([QUIET_PROBLEM_KEY]))
    await page.goto(`/error-logs?tab=lines&problem=${problem}`)

    const bar = page.getByRole("region", { name: "Error log filters" })
    await expect(bar.getByRole("combobox", { name: `Problem is ${QUIET_SIGNATURE}` })).toBeVisible()
    await page.waitForTimeout(300)
    expect(labelRequests).toContain(QUIET_PROBLEM_KEY)
    expect(optionRequests).toEqual([])
  })

  test("a long pasted query clamps to 512 characters and a failed remote search shows the error", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    const longSignature = `${"x".repeat(500)} tail-marker`
    const longKey = "c".repeat(32)
    const seenQueries: string[] = []
    await page.route(
      (url) => url.pathname.replace(/\/$/, "") === "/api/v1/error-logs/problems/options",
      (route) => {
        const q = params(route).get("q") ?? ""
        seenQueries.push(q)
        if (q === "explode") {
          return route.fulfill({ status: 500, json: { detail: "Down" } })
        }
        if (q === longSignature) {
          return route.fulfill({
            json: { items: [{ key: longKey, signature: longSignature, lines: 3 }], total: 1 },
          })
        }
        return route.fulfill({
          json: { items: [{ key: PROBLEM_KEY, signature: SIGNATURE, lines: 12 }], total: 1 },
        })
      },
    )

    await page.goto("/error-logs")
    const bar = page.getByRole("region", { name: "Error log filters" })
    await bar.getByRole("button", { name: "Add a filter" }).click()
    await page.getByRole("option", { name: /Problem/ }).click()
    const popup = page
      .getByRole("dialog", { name: "Problem is" })
      .or(page.locator('[data-slot="combobox-content"]'))
    const input = popup.locator("input")

    // Pasting >512 chars clamps both the outgoing query and local filter to 512 code points.
    await input.fill(`${longSignature} extra text beyond the 512 character cap`)
    await expect(popup.getByRole("option", { name: longSignature })).toBeVisible()
    expect(seenQueries).toContain(longSignature)

    // A failed search reports the error rather than "No matches" or stale options.
    await input.fill("explode")
    await expect(popup.getByText("Could not load the options.")).toBeVisible()
  })

  test("an Access Logs 502 links to its error line and its problem, and Back returns", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeAccessLogs(page)
    await page.goto("/access-logs")
    await page.locator("table tr[data-index='0']").getByText("/api/upload").click()
    const card = recordDock(page).getByRole("article", { name: "Probable proxy error" })
    await expect(card).toBeVisible()

    await card.getByRole("button", { name: "Open error line" }).click()
    await expect(page).toHaveURL(/\/error-logs\?/)
    await expect(recordDock(page)).toHaveAccessibleName("Error line #41")
    await expect(tab(page, "Lines")).toHaveAttribute("aria-selected", "true")
    await page.goBack()
    await expect(page).toHaveURL(/\/access-logs\?/)
    await expect(recordDock(page)).toHaveAccessibleName("Request #7")

    await card.getByRole("button", { name: "Problem · 12 lines in range" }).click()
    await expect(page).toHaveURL(/\/error-logs\?/)
    await expect(recordDock(page)).toHaveAccessibleName("Problem")
    await expect(tab(page, "Problems")).toHaveAttribute("aria-selected", "true")
    await page.goBack()
    await expect(recordDock(page)).toHaveAccessibleName("Request #7")
  })

  test("an exact connection match drops the probable wording and shows the connection number", async ({
    page,
  }) => {
    await login(page)
    const exactRecord: ErrorLogRecord = {
      ...RECORD,
      accessMatch: RECORD.accessMatch ? { ...RECORD.accessMatch, matchKind: "exact" } : null,
    }
    await routeErrorLogs(page, VISIBLE, exactRecord)
    await routeAccessLogs(page, {
      accessRow: { ...ACCESS_ROW, connection: 89001 },
      matchKind: "exact",
    })

    await page.goto("/access-logs")
    await page.locator("table tr[data-index='0']").getByText("/api/upload").click()
    const card = recordDock(page).getByRole("article", { name: "Proxy error" })
    await expect(card).toBeVisible()
    await expect(recordDock(page)).not.toContainText("Probable proxy error")
    await expect(recordDock(page)).toContainText("*89001")

    await card.getByRole("button", { name: "Open error line" }).click()
    await expect(recordDock(page)).toHaveAccessibleName("Error line #41")
    await expect(recordDock(page)).toContainText("Matched by nginx connection")
    await expect(recordDock(page)).not.toContainText("Probable access log match")
  })

  test("the IP inspector lists proxy errors for an address with no requests", async ({ page }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await page.route("**/api/v1/analytics/ip-profile?*", (route) =>
      route.fulfill({ json: EMPTY_PROFILE }),
    )
    await page.goto(`/error-logs?inspect=${ERROR_ONLY_CLIENT}`)
    const section = inspectorDock(page)
    await expect(section).toContainText("Proxy errors")
    await section.getByRole("button", { name: "Show 1 line in Error Logs" }).click()
    await expect(tab(page, "Lines")).toHaveAttribute("aria-selected", "true")
    expect(new URL(page.url()).searchParams.get("ip")).toBe(JSON.stringify([ERROR_ONLY_CLIENT]))
    await page.goBack()
    await expect(inspectorDock(page)).toContainText("Proxy errors")
  })

  test("Lines switches between Combined and Separate layouts, toggles extra fields, and filters by Source format", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeAccessLogs(page)
    const sentParams: URLSearchParams[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (url.pathname.replace(/\/$/, "") === "/api/v1/error-logs") {
        sentParams.push(url.searchParams)
      }
    })

    await page.goto("/error-logs?tab=lines")
    await expect(page.getByRole("columnheader", { name: /^Request/ })).toBeVisible()
    await expect(page.getByRole("columnheader", { name: /^Client/ })).toBeVisible()

    // Switch to Separate view and enable Source format and Context.
    await page.getByRole("button", { name: "View" }).click()
    await page.getByRole("menuitemradio", { name: /Separate/ }).click()
    const fieldsTrigger = page.getByRole("menuitem", { name: "Visible fields" })
    await fieldsTrigger.click()
    const firstField = page.getByRole("menuitemcheckbox").first()
    await expect(firstField).toBeVisible()
    // Move sideways into the tall submenu before jumping vertically so Radix keeps it open.
    const from = (await fieldsTrigger.boundingBox())!
    const to = (await firstField.boundingBox())!
    await page.mouse.move(to.x + to.width / 2, from.y + from.height / 2, { steps: 5 })
    await page.getByRole("menuitemcheckbox", { name: "Source format" }).click()
    await page.getByRole("menuitemcheckbox", { name: "Context" }).click()
    await page.keyboard.press("Escape")

    await expect(page.getByRole("columnheader", { name: /^Method/ })).toBeVisible()
    await expect(page.getByRole("columnheader", { name: /^Host/ })).toBeVisible()
    await expect(page.getByRole("columnheader", { name: /^URL/ })).toBeVisible()
    await expect(page.getByRole("columnheader", { name: /^IP/ })).toBeVisible()
    await expect(page.getByRole("columnheader", { name: "Source format" })).toBeVisible()
    await expect(page.getByRole("columnheader", { name: "Context" })).toBeVisible()
    await expect(page.getByRole("cell", { name: "nginx" })).toBeVisible()

    // Filter by Source format from the desktop filter bar.
    const bar = page.getByRole("region", { name: "Error log filters" })
    await bar.getByRole("button", { name: "Add a filter" }).click()
    await page.getByRole("option", { name: /Source format/ }).click()
    await page.getByRole("option", { name: "nginx" }).click()
    await expect
      .poll(() => sentParams.some((p) => p.getAll("logFormatIn").includes("nginx")))
      .toBe(true)
    await page.keyboard.press("Escape")

    // Pressing I on a hovered row does not open the IP inspector past LineDock's hint.
    await page.getByRole("row", { name: /^Error line 41, error/ }).hover()
    await page.keyboard.press("i")
    await expect(inspectorDock(page)).toHaveCount(0)

    // Opening LineDock exposes page filter targets inside its More actions menu.
    await page.getByRole("row", { name: /^Error line 41, error/ }).click()
    await expect(recordDock(page)).toBeVisible()
    await recordDock(page).getByRole("button", { name: "More actions" }).click()
    await expect(page.getByRole("menuitem", { name: /Filter by IP/ })).toBeVisible()
  })
})

test.describe("Settings > Status", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test("lists error log sources while access ingestion is off", async ({ page }) => {
    await login(page)
    await page.route("**/health", async (route) => {
      const health = await (await route.fetch()).json()
      health.ingestion = { ...health.ingestion, status: "disabled", running: false }
      return route.fulfill({ json: health })
    })
    await page.route("**/api/v1/stats", async (route) => {
      const stats = await (await route.fetch()).json()
      stats.isRunning = false
      stats.errorSources = [
        {
          name: "/var/log/nginx/error.log",
          available: true,
          reason: null,
          linesRead: 1234,
          skippedLines: 7,
          sizeBytes: 2048,
        },
        {
          name: "/var/log/nginx/gone.log",
          available: false,
          reason: "missing",
          linesRead: 0,
          skippedLines: 0,
          sizeBytes: null,
        },
      ]
      stats.errorIgnoredLines = 3
      stats.errorDroppedLines = 1
      return route.fulfill({ json: stats })
    })
    // A real recent error would close the Ingestion row that holds the sources.
    await page.route("**/api/v1/logs/tail**", (route) => route.fulfill({ json: { records: [] } }))
    await page.goto("/settings/status")
    const board = page.getByTestId("status-board")
    await expect(board.getByText("Error log sources")).toBeVisible()
    await expect(board.getByText("/var/log/nginx/error.log")).toBeVisible()
    await expect(board.getByText("/var/log/nginx/gone.log")).toBeVisible()
    await expect(board.getByText("Missing")).toBeVisible()
    await expect(board.getByRole("columnheader", { name: "Size" })).toBeVisible()
    await expect(board.getByRole("columnheader", { name: "Skipped" })).toBeVisible()
    const errorRow = board.getByRole("row").filter({ hasText: "/var/log/nginx/error.log" })
    const goneRow = board.getByRole("row").filter({ hasText: "/var/log/nginx/gone.log" })
    await expect(errorRow.getByRole("cell").nth(2)).toHaveText("2.0 KB")
    await expect(errorRow.getByRole("cell").nth(4)).toHaveText("7")
    await expect(goneRow.getByRole("cell").nth(2)).toHaveText("-")
    await expect(goneRow.getByRole("cell").nth(4)).toHaveText("0")
    await expect(board.getByText("3 entries ignored by LOGPARSER_IGNORE_IPS")).toBeVisible()
    await expect(board.getByText("1 entry lost to failed database writes")).toBeVisible()
  })

  test("lists Loki error log sources in their own table with Loki states", async ({ page }) => {
    await login(page)
    await page.route("**/health", async (route) => {
      const health = await (await route.fetch()).json()
      health.ingestion = { ...health.ingestion, status: "disabled", running: false }
      return route.fulfill({ json: health })
    })
    await page.route("**/api/v1/stats", async (route) => {
      const stats = await (await route.fetch()).json()
      stats.isRunning = false
      stats.errorSources = [
        {
          name: "/var/log/nginx/error.log",
          kind: "file",
          available: true,
          reason: null,
          linesRead: 42,
          skippedLines: 0,
          sizeBytes: 2048,
        },
        {
          name: '{job="caddy", container="caddy"} != "http.log.access"',
          kind: "loki",
          available: true,
          reason: null,
          linesRead: 19,
          skippedLines: 3,
          sizeBytes: null,
        },
        {
          name: '{job="traefik", env="prod"} != "RequestMethod"',
          kind: "loki",
          available: false,
          reason: "rejected",
          linesRead: 0,
          skippedLines: 0,
          sizeBytes: null,
        },
      ]
      return route.fulfill({ json: stats })
    })
    await page.route("**/api/v1/logs/tail**", (route) => route.fulfill({ json: { records: [] } }))
    await page.goto("/settings/status")
    const board = page.getByTestId("status-board")
    await expect(board.getByText("Error log sources")).toBeVisible()
    await expect(board.getByRole("columnheader", { name: "Loki query" })).toBeVisible()
    const caddyRow = board
      .getByRole("row")
      .filter({ hasText: '{job="caddy", container="caddy"} != "http.log.access"' })
    const traefikRow = board
      .getByRole("row")
      .filter({ hasText: '{job="traefik", env="prod"} != "RequestMethod"' })
    await expect(caddyRow.getByRole("cell")).toHaveCount(4)
    await expect(caddyRow.getByRole("cell").nth(1)).toHaveText("Available")
    await expect(caddyRow.getByRole("cell").nth(2)).toHaveText("19")
    await expect(caddyRow.getByRole("cell").nth(3)).toHaveText("3")
    await expect(traefikRow.getByRole("cell").nth(1)).toHaveText("Rejected by Loki")
  })
})

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 393, height: 852 },
    hasTouch: true,
    isMobile: true,
  })
  const tabBar = (page: Page) => page.locator("[data-tab-bar]")
  const moreCell = (page: Page) => tabBar(page).locator("button")

  test("Error Logs sits under More, and More stays marked on the page", async ({ page }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await page.goto("/access-logs")
    await moreCell(page).click()
    const menu = page.getByRole("dialog", { name: "More" })
    await menu.getByRole("link", { name: /^Error Logs/ }).click()
    await expect(page).toHaveURL(/\/error-logs$/)
    await expect(moreCell(page)).toHaveClass(/text-primary/)
    await expect(tabBar(page).locator("[aria-current]")).toHaveCount(0)
  })

  test("the Problems timeline draws new-problem lines without their label", async ({ page }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeTimelineWithMarker(page)
    await page.goto("/error-logs")
    await expect(page.locator('[data-slot="log-timeline"]')).toBeVisible()
    await expect(page.locator('[data-slot="timeline-marker-label"]')).toHaveCount(0)
  })

  test("a problem opens full screen, and its close button returns to the list", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await page.goto("/error-logs")
    await page.getByRole("row", { name: /^error problem, connect\(\)/ }).click()
    await expect(sheet(page)).toContainText("Clients got")
    await sheet(page).getByRole("button", { name: "Close" }).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/error-logs$/)
  })

  test("a problem's Lines button pushes, so Back reopens the problem and × closes it", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await page.goto("/error-logs")
    await page.getByRole("row", { name: /^error problem, connect\(\)/ }).click()
    await expect(sheet(page)).toContainText("Clients got")
    await sheet(page).getByRole("button", { name: "Show 12 lines" }).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(tab(page, "Lines")).toHaveAttribute("aria-selected", "true")

    await page.goBack()
    await expect(sheet(page)).toContainText("Clients got")
    expect(new URL(page.url()).searchParams.get("record")).toBe(PROBLEM_KEY)

    await sheet(page).getByRole("button", { name: "Close" }).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/error-logs$/)
    await expect(tab(page, "Problems")).toHaveAttribute("aria-selected", "true")
  })

  test("a phone tap opens the same filtered hour in both logs and Back restores the preview", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeAccessLogs(page)
    const hour = Math.floor(Date.parse(ACCESS_TIME) / 3600000) * 3600000
    const from = new Date(hour).toISOString()
    const to = new Date(hour + 3600000).toISOString()
    await page.route("**/analytics/time-series?*", (route) =>
      route.fulfill({
        json: {
          startDate: from,
          endDate: to,
          granularity: "hourly",
          data: [
            {
              timestamp: from,
              totalRequests: 1,
              status2xx: 0,
              status3xx: 0,
              status4xx: 0,
              status5xx: 1,
              totalBytesSent: 15,
              timedRequests: 0,
              avgRequestTime: null,
              p50RequestTime: null,
              p95RequestTime: null,
              p99RequestTime: null,
            },
          ],
        },
      }),
    )
    await page.goto(
      "/analytics?" +
        new URLSearchParams({
          host: JSON.stringify([ACCESS_ROW.host]),
          countryx: JSON.stringify(["SE"]),
        }),
    )
    const chart = page.getByRole("application", { name: /^Requests/ })
    const grid = chart.locator(".recharts-cartesian-grid")
    await expect(grid).toBeVisible()
    await grid.tap({ force: true })
    const show = page.getByRole("button", { name: "Show requests" })
    const modes = page.getByRole("tablist", { name: "Request order and status" })
    const errors = modes.getByRole("tab", { name: "5xx" })
    await errors.tap()
    await show.tap()
    const all = sheet(page).getByRole("button", { name: /View all 1 in Access Logs/ })
    await all.tap()
    const search = () => new URL(page.url()).searchParams
    await page.getByText("/api/upload").first().tap()
    const bounds = search().get("logWindow")
    expect(JSON.parse(bounds!)).toEqual({
      from,
      to: new Date(hour + 3599999).toISOString().replace("Z", "999Z"),
    })
    expect(search().get("host")).toBe(JSON.stringify([ACCESS_ROW.host]))
    expect(search().get("countryx")).toBe('["SE"]')
    expect(search().get("statusClass")).toBe("5")
    await sheet(page).getByRole("button", { name: "Open error line" }).tap()
    await expect(sheet(page)).toContainText("Probable access log match")
    expect(search().get("logWindow")).toBe(bounds)
    expect(search().has("statusClass")).toBe(false)
    await page.goBack()
    await expect(sheet(page)).toContainText("Request #7")
    await page.goBack()
    await expect(sheet(page)).toHaveCount(0)
    await page.goBack()
    await expect(all).toBeFocused()
    await page.goBack()
    await expect(show).toBeFocused()
    await expect(errors).toHaveAttribute("aria-selected", "true")
  })

  test("an error line opened from Access Logs closes to Lines, and Back returns to the request", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeAccessLogs(page)
    await page.goto("/access-logs")
    await page.getByText("/api/upload").first().click()
    await sheet(page).getByRole("button", { name: "Open error line" }).click()
    await expect(page).toHaveURL(/\/error-logs\?/)
    await expect(sheet(page)).toContainText("Probable access log match")

    await page.goBack()
    await expect(page).toHaveURL(/\/access-logs\?/)
    await expect(sheet(page).getByRole("button", { name: "Open error line" })).toBeVisible()

    await sheet(page).getByRole("button", { name: "Open error line" }).click()
    await expect(sheet(page)).toContainText("Probable access log match")
    await sheet(page).getByRole("button", { name: "Close" }).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/error-logs\?tab=lines$/)
    await expect(tab(page, "Lines")).toHaveAttribute("aria-selected", "true")
  })

  test("a problem opened from Access Logs closes to Problems, and Back returns to the request", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeAccessLogs(page)
    await page.goto("/access-logs")
    await page.getByText("/api/upload").first().click()
    const problemLink = sheet(page).getByRole("button", { name: "Problem · 12 lines in range" })
    await problemLink.click()
    await expect(page).toHaveURL(/\/error-logs\?/)
    await expect(sheet(page)).toContainText("Clients got")

    await page.goBack()
    await expect(page).toHaveURL(/\/access-logs\?/)
    await expect(problemLink).toBeVisible()

    await problemLink.click()
    await expect(sheet(page)).toContainText("Clients got")
    await sheet(page).getByRole("button", { name: "Close" }).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(page).toHaveURL(/\/error-logs$/)
    await expect(tab(page, "Problems")).toHaveAttribute("aria-selected", "true")
  })

  test("taps inside the open Filters drawer leave its stale options alone", async ({ page }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    const optionRequests = countOptionRequests(page)
    await page.clock.install()
    await page.goto("/error-logs")
    await page.getByRole("button", { name: /^Filters/ }).click()
    const drawer = page.getByRole("dialog", { name: "Filters" })
    await expect.poll(() => [...optionRequests].sort()).toEqual(["facets", "problems"])

    await page.clock.fastForward(61_000)
    const search = drawer.getByRole("textbox", { name: "Search" })
    await search.click()
    await drawer.getByText("Show only").click()
    await search.click()
    // Nothing to wait for when nothing is sent: give a refetch time to show up.
    await page.waitForTimeout(500)
    expect(optionRequests).toHaveLength(2)
  })

  test("the phone Problem picker searches remotely and resets search when leaving the page", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeTruncatedProblemOptions(page)
    await page.goto("/error-logs")

    await page.getByRole("button", { name: /^Filters/ }).click()
    const drawer = page.getByRole("dialog", { name: "Filters" })
    await drawer.getByRole("button", { name: /^Problem:/ }).click()

    const problemPage = page.getByRole("dialog", { name: "Problem" })
    await expect(problemPage.getByText("Showing 1 of 150. Type to search.")).toBeVisible()
    const search = problemPage.getByRole("textbox", { name: "Search problem" })
    await search.fill("timed out")
    const quietButton = problemPage.getByRole("button", { name: QUIET_SIGNATURE })
    await expect(quietButton).toBeVisible()
    await quietButton.click()

    await problemPage.getByRole("button", { name: "Filters" }).click()
    await expect(drawer.getByRole("button", { name: `Problem: ${QUIET_SIGNATURE}` })).toBeVisible()

    // Reopening the Problem page shows the unfiltered list again.
    await drawer.getByRole("button", { name: `Problem: ${QUIET_SIGNATURE}` }).click()
    await expect(problemPage.getByRole("button", { name: SIGNATURE })).toBeVisible()
    await expect(problemPage.getByText("Showing 1 of 150. Type to search.")).toBeVisible()
  })

  test("the phone Exclude Problem row searches remotely and excludes the picked problem", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeTruncatedProblemOptions(page)
    await page.goto("/error-logs")

    await page.getByRole("button", { name: /^Filters/ }).click()
    const drawer = page.getByRole("dialog", { name: "Filters" })
    await drawer.getByRole("button", { name: /^Exclude Problem:/ }).click()

    const problemPage = page.getByRole("dialog", { name: "Exclude Problem" })
    await problemPage.getByRole("textbox", { name: "Search problem" }).fill("timed out")
    const quietButton = problemPage.getByRole("button", { name: QUIET_SIGNATURE })
    await expect(quietButton).toBeVisible()
    await quietButton.click()

    await expect
      .poll(() => new URL(page.url()).searchParams.get("problemx"))
      .toContain(QUIET_PROBLEM_KEY)
    await problemPage.getByRole("button", { name: "Filters" }).click()
    await expect(
      drawer.getByRole("button", { name: `Exclude Problem: ${QUIET_SIGNATURE}` }),
    ).toBeVisible()
  })

  test.describe("with a phone browser's one-line system lists", () => {
    test.beforeEach(async ({ page }) => {
      await page.addInitScript(() =>
        Object.defineProperty(HTMLSelectElement.prototype, "offsetHeight", { get: () => 44 }),
      )
    })

    /** Fails the facets request while `failing.on` is set, over routeErrorLogs. */
    async function routeFailingFacets(page: Page) {
      const failing = { on: false }
      await page.route(
        (url) => url.pathname.replace(/\/$/, "") === "/api/v1/error-logs/facets",
        (route) =>
          failing.on ? route.fulfill({ status: 500, json: { detail: "Down" } }) : route.fallback(),
      )
      return failing
    }

    test("focusing a system list retries options that failed", async ({ page }) => {
      await login(page)
      await routeErrorLogs(page, VISIBLE)
      const failing = await routeFailingFacets(page)
      failing.on = true
      const optionRequests = countOptionRequests(page)
      await page.goto("/error-logs")
      await page.getByRole("button", { name: /^Filters/ }).click()
      const drawer = page.getByRole("dialog", { name: "Filters" })
      const level = drawer.getByRole("listbox", { name: "Level", exact: true })
      await expect(level.getByRole("option", { name: "Could not load the options." })).toHaveCount(
        1,
      )
      const failedRequests = optionRequests.filter((request) => request === "facets").length

      failing.on = false
      await level.focus()

      await expect
        .poll(() => optionRequests.filter((request) => request === "facets").length)
        .toBe(failedRequests + 1)
      await expect(level.getByRole("option", { name: "error" })).toHaveCount(1)
    })

    test("a failed refresh retries from a system list and keeps its options listed", async ({
      page,
    }) => {
      await login(page)
      await routeErrorLogs(page, VISIBLE)
      const failing = await routeFailingFacets(page)
      const optionRequests = countOptionRequests(page)
      const facetsRequests = () => optionRequests.filter((request) => request === "facets").length
      await page.clock.install()
      await page.goto("/error-logs")
      const filters = page.getByRole("button", { name: /^Filters/ })
      await filters.click()
      const drawer = page.getByRole("dialog", { name: "Filters" })
      const level = drawer.getByRole("listbox", { name: "Level", exact: true })
      await expect(level.getByRole("option", { name: "error" })).toHaveCount(1)
      await page.keyboard.press("Escape")
      await expect(drawer).toBeHidden()

      failing.on = true
      await page.clock.fastForward(61_000)
      await filters.click()
      await expect.poll(facetsRequests).toBe(2)
      await page.clock.fastForward(2_000)
      await expect.poll(facetsRequests).toBe(3)
      // Nothing to wait for once the retry failed: give a further request time to show up.
      await page.waitForTimeout(300)
      expect(facetsRequests()).toBe(3)
      await expect(level.getByRole("option", { name: "error" })).toHaveCount(1)

      failing.on = false
      await expect(level).not.toBeFocused()
      // A tap fires pointerdown and then focus, and both ask for a retry. Paused
      // timers hold back React Query's batched update, as a busy phone does, so the
      // focus still sees no fetch running.
      await page.clock.pauseAt(await page.evaluate(() => Date.now() + 100))
      await level.tap()
      await page.clock.resume()

      await expect.poll(facetsRequests).toBe(4)
      await page.waitForTimeout(300)
      expect(facetsRequests()).toBe(4)
      await expect(level.getByRole("option", { name: "error" })).toHaveCount(1)
    })
  })

  test("a docked line's IP hint fits under its actions at 390px", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    await routeAccessLogs(page)
    await page.goto("/error-logs?tab=lines")
    await page.getByRole("row", { name: /^Error line 41, error/ }).click()
    const hint = sheet(page).getByText(IP_HINT)
    await expect(hint).toBeVisible()
    const menu = sheet(page).getByRole("button", { name: "More actions" })
    const [hintBox, menuBox, sheetBox] = await Promise.all([
      hint.boundingBox(),
      menu.boundingBox(),
      sheet(page).boundingBox(),
    ])
    expect(hintBox!.y).toBeGreaterThanOrEqual(menuBox!.y + menuBox!.height)
    expect(hintBox!.x + hintBox!.width).toBeLessThanOrEqual(sheetBox!.x + sheetBox!.width)
    if (SCREENSHOT_DIR) await page.screenshot({ path: `${SCREENSHOT_DIR}/line-dock-hint-390.png` })
  })

  test("Loki error sources wrap cleanly inside the phone Status drawer at 320px", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 })
    await login(page)
    await page.route("**/health", async (route) => {
      const health = await (await route.fetch()).json()
      health.ingestion = { ...health.ingestion, status: "disabled", running: false }
      return route.fulfill({ json: health })
    })
    const longSelector =
      '{job="reverse-proxy", container="caddy-edge-eu-west-01", filename="/var/log/caddy/error.log"} != "http.log.access"'
    await page.route("**/api/v1/stats", async (route) => {
      const stats = await (await route.fetch()).json()
      stats.isRunning = false
      stats.errorSources = [
        {
          name: longSelector,
          kind: "loki",
          available: false,
          reason: "rejected",
          linesRead: 0,
          skippedLines: 0,
          sizeBytes: null,
        },
      ]
      return route.fulfill({ json: stats })
    })
    await page.route("**/api/v1/logs/tail**", (route) => route.fulfill({ json: { records: [] } }))
    await page.goto("/settings/status")
    await page.getByRole("button", { name: /^Ingestion/ }).click()
    const drawer = page.getByRole("dialog")
    await expect(drawer.getByText("Error log sources")).toBeVisible()
    await expect(drawer.getByText("Loki", { exact: true })).toBeVisible()
    await expect(drawer.getByText("rejected by Loki")).toBeVisible()
    const overflow = await drawer.evaluate((el) => el.scrollWidth > el.clientWidth)
    expect(overflow).toBe(false)
  })

  test("the phone Filters drawer includes Source format and Context without overflow at 375px and 320px", async ({
    page,
  }) => {
    await login(page)
    await routeErrorLogs(page, VISIBLE)
    for (const width of [375, 320]) {
      await page.setViewportSize({ width, height: 812 })
      await page.goto("/error-logs?tab=lines")
      await page.getByRole("button", { name: /^Filters/ }).click()
      const drawer = page.getByRole("dialog", { name: "Filters" })
      await expect(drawer).toBeVisible()
      await expect(drawer.getByText("Source format").first()).toBeVisible()
      await expect(drawer.getByText("Context").first()).toBeVisible()
      await expect(drawer.getByText("Method").first()).toBeVisible()
      const overflow = await drawer.evaluate((el) => el.scrollWidth > el.clientWidth)
      expect(overflow).toBe(false)
      await page.keyboard.press("Escape")
    }
  })
})

test("acknowledging an Overview problem hides the alert and Undo restores it", async ({ page }) => {
  await login(page)
  await routeErrorLogs(page, VISIBLE)
  let revision = 0
  let acknowledgedAt: string | null = null
  await page.route("**/error-logs/problems/**/acknowledgement", (route) => {
    const body = route.request().postDataJSON()
    expect(body).toEqual({ acknowledged: !acknowledgedAt, ackRevision: revision })
    acknowledgedAt = body.acknowledged ? LINE_TIME : null
    return route.fulfill({ json: { acknowledgedAt, returnedAt: null, ackRevision: ++revision } })
  })
  await page.route(
    (url) => url.pathname === "/api/v1/error-logs/problems",
    (route) => {
      const hide = params(route).get("attentionOnly") === "true" && acknowledgedAt
      const items = hide ? [] : [{ ...PROBLEM, ackRevision: revision, acknowledgedAt }]
      return route.fulfill({
        json: {
          items,
          totalProblems: items.length,
          totalLines: hide ? 0 : 12,
          granularity: "hourly",
          buckets: BUCKETS,
          limit: 1,
          offset: 0,
        },
      })
    },
  )
  await page.goto("/")
  const acknowledge = page.getByRole("button", { name: "Acknowledge", exact: true })
  await acknowledge.press("Enter")
  await expect(acknowledge).toHaveCount(0)
  await expect(page.getByText("Inspect problem")).toHaveCount(0)
  await page.getByRole("button", { name: "Undo", exact: true }).click()
  await expect(acknowledge).toBeVisible()
  expect(revision).toBe(2)
})
