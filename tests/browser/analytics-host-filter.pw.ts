import { expect, test, type Page } from "@playwright/test"
import { login } from "./login"
import type {
  TopAsnsResponse,
  TopCountriesStatsResponse,
  TopGeoAsnsResponse,
  TopIpsResponse,
  TopUrlDto,
  TopUrlsResponse,
} from "../../resources/generated/api/types.gen"

test.use({ viewport: { width: 1360, height: 900 } })

const FILTERED_ENDPOINTS = [
  "time-series",
  "top-ips",
  "top-countries",
  "top-urls",
  "top-user-agents",
  "top-asns",
]

async function openAnalytics(page: Page, search = "") {
  await login(page)
  await page.route("**/api/v1/access-logs/facets*", (route) =>
    route.fulfill({
      json: {
        hosts: ["cloud.example.com", "git.example.com"],
        servers: ["edge-1"],
        logFormats: ["traefik-json"],
        countries: [{ code: "NO", name: "Norway" }],
        cities: ["Oslo"],
        asns: [
          { asn: 15169, organization: "Google LLC" },
          { asn: 13335, organization: "Cloudflare, Inc." },
        ],
      },
    }),
  )
  const analyticsRequests: URL[] = []
  page.on("request", (request) => {
    const url = new URL(request.url())
    if (url.pathname.startsWith("/api/v1/analytics/")) analyticsRequests.push(url)
  })
  await page.goto(`/analytics${search}`)
  return analyticsRequests
}

/** Endpoints with at least one request carrying every given parameter at once. */
function endpointsCarrying(analyticsRequests: URL[], expected: Record<string, string>) {
  return FILTERED_ENDPOINTS.filter((endpoint) =>
    analyticsRequests.some(
      (url) =>
        url.pathname === `/api/v1/analytics/${endpoint}` &&
        Object.entries(expected).every(([parameter, value]) =>
          url.searchParams.getAll(parameter).includes(value),
        ),
    ),
  )
}

function hostParam(page: Page, parameter: "host" | "hostx") {
  const raw = new URL(page.url()).searchParams.get(parameter)
  return raw === null ? null : JSON.parse(raw)
}

function analyticsQuery(params: Record<string, string[]>) {
  const query = new URLSearchParams(
    Object.entries(params).map(([key, values]) => [key, JSON.stringify(values)]),
  )
  return `?${query}`
}

function urlRow(host: string | null, url: string): TopUrlDto {
  return {
    host,
    url,
    hits: 120,
    errorHits: 3,
    totalBytes: 48_000,
    timedHits: 120,
    avgRequestTime: 0.042,
  }
}

async function mockTopUrls(page: Page, items: TopUrlDto[]) {
  const body: TopUrlsResponse = {
    startDate: "2026-11-20T00:00:00Z",
    endDate: "2026-11-21T00:00:00Z",
    items,
  }
  await page.route("**/api/v1/analytics/top-urls*", (route) => route.fulfill({ json: body }))
}

async function mockTopAsns(page: Page) {
  const analytics: TopAsnsResponse = {
    startDate: "2026-11-20T00:00:00Z",
    endDate: "2026-11-21T00:00:00Z",
    items: [
      {
        asn: 15169,
        organization: "Google LLC",
        category: "hosting",
        hits: 900,
        totalBytes: 90_000,
      },
    ],
    categories: [{ category: "hosting", hits: 900, totalBytes: 90_000 }],
    totalRequests: 900,
    totalBytes: 90_000,
    dropAsnCount: 0,
  }
  const geoLogs: TopGeoAsnsResponse = {
    items: [
      {
        asn: 15169,
        organization: "Google LLC",
        category: "hosting",
        eventCount: 900,
        uniqueIps: 12,
      },
    ],
  }
  await page.route("**/api/v1/analytics/top-asns*", (route) => route.fulfill({ json: analytics }))
  await page.route("**/api/v1/geo-events/top-asns*", (route) => route.fulfill({ json: geoLogs }))
}

async function mockTopIps(page: Page, distinctIps: number) {
  const body: TopIpsResponse = {
    startDate: "2026-11-20T00:00:00Z",
    endDate: "2026-11-21T00:00:00Z",
    items: [
      {
        ipAddress: "203.0.113.7",
        countryCode: "NO",
        city: "Oslo",
        asn: 15169,
        asOrganization: "Google LLC",
        hits: 640,
        errorHits: 12,
        totalBytes: 64_000,
      },
    ],
    distinctIps,
  }
  await page.route("**/api/v1/analytics/top-ips*", (route) => route.fulfill({ json: body }))
}

async function mockTopCountries(
  page: Page,
  items: TopCountriesStatsResponse["items"] = [
    { countryCode: "NO", countryName: "Norway", hits: 9_870, errorHits: 1204, uniqueIps: 87 },
  ],
) {
  const body: TopCountriesStatsResponse = {
    startDate: "2026-11-20T00:00:00Z",
    endDate: "2026-11-21T00:00:00Z",
    items,
  }
  await page.route("**/api/v1/analytics/top-countries*", (route) => route.fulfill({ json: body }))
}

function cardTitled(page: Page, title: string) {
  return page.locator('[data-slot="card"]').filter({
    has: page.locator('[data-slot="card-title"]', { hasText: new RegExp(`^${title}$`) }),
  })
}

function topUrlsCard(page: Page) {
  return cardTitled(page, "Top URLs")
}

const bar = (page: Page) => page.getByRole("region", { name: "Traffic filters" })

/** Opens Host from the Filter menu: an "is" chip, or "is not" beside an existing "is" chip. */
async function pickHostField(page: Page) {
  await bar(page).getByRole("button", { name: "Add a filter" }).click()
  await page.getByRole("option", { name: /^Host/ }).click()
}

test("Host and Host is not filter every Analytics request", async ({ page }) => {
  const analyticsRequests = await openAnalytics(page)

  await pickHostField(page)
  await page.getByRole("option", { name: "cloud.example.com", exact: true }).click()
  await page.keyboard.press("Escape")
  await expect.poll(() => hostParam(page, "host")).toEqual(["cloud.example.com"])
  await expect
    .poll(() => endpointsCarrying(analyticsRequests, { hostIn: "cloud.example.com" }))
    .toEqual(FILTERED_ENDPOINTS)

  await pickHostField(page)
  await page.getByRole("option", { name: "git.example.com", exact: true }).click()
  await page.keyboard.press("Escape")
  await expect(
    bar(page).getByRole("combobox", { name: "Host is not git.example.com", exact: true }),
  ).toBeVisible()
  await expect.poll(() => hostParam(page, "hostx")).toEqual(["git.example.com"])
  await expect
    .poll(() =>
      endpointsCarrying(analyticsRequests, {
        hostIn: "cloud.example.com",
        hostNotIn: "git.example.com",
      }),
    )
    .toEqual(FILTERED_ENDPOINTS)

  // Cities fetches lazily when its tab opens and carries the same host filters.
  await page.getByRole("tab", { name: "Cities", exact: true }).click()
  await expect
    .poll(() =>
      analyticsRequests.some(
        (url) =>
          url.pathname === "/api/v1/analytics/top-cities" &&
          url.searchParams.getAll("hostIn").includes("cloud.example.com") &&
          url.searchParams.getAll("hostNotIn").includes("git.example.com"),
      ),
    )
    .toBe(true)

  await expect(bar(page).getByRole("button", { name: "Clear", exact: true })).toBeVisible()
})

test("a shared link's host and excluded host survive the round trip and clear together", async ({
  page,
}) => {
  const analyticsRequests = await openAnalytics(
    page,
    analyticsQuery({ host: ["cloud.example.com"], hostx: ["git.example.com"] }),
  )

  const included = bar(page).getByRole("combobox", { name: "Host is cloud.example.com" })
  await included.click()
  await expect(
    page.getByRole("option", { name: "cloud.example.com", exact: true }),
  ).toHaveAttribute("aria-selected", "true")
  await page.keyboard.press("Escape")
  await expect(
    bar(page).getByRole("combobox", { name: "Host is not git.example.com", exact: true }),
  ).toBeVisible()
  await expect
    .poll(() =>
      endpointsCarrying(analyticsRequests, {
        hostIn: "cloud.example.com",
        hostNotIn: "git.example.com",
      }),
    )
    .toEqual(FILTERED_ENDPOINTS)

  await bar(page).getByRole("button", { name: "Clear", exact: true }).click()
  await expect
    .poll(() => {
      const params = new URL(page.url()).searchParams
      return [params.has("host"), params.has("hostx")]
    })
    .toEqual([false, false])
})

test("a linked host the facets lack is listed as selected and removable", async ({ page }) => {
  await openAnalytics(page, analyticsQuery({ host: ["gone.example", "cloud.example.com"] }))

  await bar(page)
    .getByRole("combobox", { name: /^Host is / })
    .click()
  const gone = page.getByRole("option", { name: "gone.example", exact: true })
  await expect(gone).toHaveAttribute("aria-selected", "true")
  await gone.click()
  await expect.poll(() => hostParam(page, "host")).toEqual(["cloud.example.com"])
})

test("a host param that is not a JSON list loads with no host filter", async ({ page }) => {
  const pageErrors: Error[] = []
  page.on("pageerror", (error) => pageErrors.push(error))
  const analyticsRequests = await openAnalytics(page, "?host=garbage")

  await expect(bar(page).getByRole("button", { name: "Add a filter" })).toBeVisible()
  await expect(bar(page).locator('[data-slot="filter-chip"]')).toHaveCount(0)
  await expect(bar(page).getByRole("button", { name: "Clear", exact: true })).toHaveCount(0)
  await expect
    .poll(() =>
      FILTERED_ENDPOINTS.filter((endpoint) =>
        analyticsRequests.some((url) => url.pathname === `/api/v1/analytics/${endpoint}`),
      ),
    )
    .toEqual(FILTERED_ENDPOINTS)
  expect(analyticsRequests.filter((url) => url.searchParams.has("hostIn"))).toEqual([])
  expect(pageErrors).toEqual([])
})

test("a Top URLs row's host menu filters by that host", async ({ page }) => {
  await mockTopUrls(page, [urlRow("cloud.example.com", "/login"), urlRow(null, "/healthz")])
  await openAnalytics(page)
  const card = topUrlsCard(page)
  await expect(card.getByRole("cell", { name: "/healthz", exact: true })).toBeVisible()
  await expect(card.getByRole("columnheader", { name: "Host", exact: true })).toBeVisible()

  const nullHostRow = card.getByRole("row").filter({ hasText: "/healthz" })
  await expect(nullHostRow.getByRole("button", { name: /^Actions for/ })).toHaveCount(0)

  const trigger = card.getByRole("button", { name: "Actions for cloud.example.com", exact: true })
  await trigger.click()
  const menu = page.getByRole("menu")
  await expect(menu.getByRole("menuitem", { name: "Exclude host", exact: true })).toBeVisible()
  await menu.getByRole("menuitem", { name: "Filter by host", exact: true }).click()
  await expect.poll(() => hostParam(page, "host")).toEqual(["cloud.example.com"])

  await trigger.click()
  await expect(
    page.getByRole("menu").getByRole("menuitem", { name: "Stop filtering by host", exact: true }),
  ).toBeVisible()
})

test("filtering two hosts hides the Top URLs Host column", async ({ page }) => {
  await mockTopUrls(page, [urlRow(null, "/"), urlRow(null, "/api")])
  await openAnalytics(page, analyticsQuery({ host: ["a.example", "b.example"] }))
  const card = topUrlsCard(page)
  await expect(card.getByRole("cell", { name: "/api", exact: true })).toBeVisible()
  await expect(card.getByRole("columnheader", { name: "Avg time", exact: true })).toBeVisible()
  await expect(card.getByRole("columnheader", { name: "Host", exact: true })).toHaveCount(0)
})

test("a Top IPs row can exclude its city across Analytics", async ({ page }) => {
  await mockTopIps(page, 1)
  const requests = await openAnalytics(page)
  await page.getByRole("button", { name: "Actions for 203.0.113.7" }).click()
  await expect(page.getByRole("menuitem", { name: "Filter by IP", exact: true })).toBeVisible()
  await page.getByRole("menuitem", { name: "More filters" }).hover()
  await page.getByRole("menuitemcheckbox", { name: "City is not Oslo" }).click()
  await expect
    .poll(() => endpointsCarrying(requests, { cityNotIn: "Oslo" }))
    .toEqual(FILTERED_ENDPOINTS)
  await page.getByRole("menuitemcheckbox", { name: "ASN is AS15169" }).click()
  await expect
    .poll(() => endpointsCarrying(requests, { cityNotIn: "Oslo", asnIn: "15169" }))
    .toEqual(FILTERED_ENDPOINTS)
})

test("the Top ASNs row menu names the ASN and its organization", async ({ page }) => {
  await mockTopAsns(page)
  await openAnalytics(page)
  await page.getByRole("button", { name: "Actions for AS15169", exact: true }).click()
  const menu = page.getByRole("menu")
  await expect(menu.getByText("AS15169", { exact: true })).toBeVisible()
  await expect(menu.getByText("Google LLC", { exact: true })).toBeVisible()
  await expect(menu.getByRole("menuitem", { name: "Filter by ASN", exact: true })).toBeVisible()
})

test("the Geo Logs ASN row menu filters by ASN", async ({ page }) => {
  await login(page)
  await mockTopAsns(page)
  await page.addInitScript(() => {
    localStorage.mutedIpsVersion = "empty"
  })
  await page.goto("/geo-logs")
  await page.getByRole("tab", { name: "ASNs", exact: true }).click()
  await page.getByRole("button", { name: "Actions for AS15169", exact: true }).click()
  await expect(
    page.getByRole("menu").getByRole("menuitem", { name: "Filter by ASN", exact: true }),
  ).toBeVisible()
})

test("the Countries table shows errors after hits", async ({ page }) => {
  await mockTopCountries(page)
  await openAnalytics(page)
  const card = cardTitled(page, "Top Countries / Cities")
  await expect(card.getByRole("cell", { name: "1,204", exact: true })).toBeVisible()
  await expect(card.getByRole("columnheader")).toHaveText([
    "Country",
    "Hits",
    "Errors",
    "Unique IPs",
  ])
  await expect(card.getByRole("row").filter({ hasText: "Norway" }).getByRole("cell")).toHaveText([
    /Norway/,
    "9,870",
    "1,204",
    "87",
  ])
})

for (const [distinctIps, label] of [
  [1284, "1,284 unique IPs"],
  [1, "1 unique IP"],
] as const) {
  test(`the Top IPs header counts ${label}`, async ({ page }) => {
    await mockTopIps(page, distinctIps)
    await openAnalytics(page)
    const card = cardTitled(page, "Top IPs")
    await expect(card.getByText(label, { exact: true })).toBeVisible()
  })
}

test("the Top IPs header shows no count at zero", async ({ page }) => {
  await mockTopIps(page, 0)
  await openAnalytics(page)
  const card = cardTitled(page, "Top IPs")
  await expect(card.getByText("203.0.113.7", { exact: true })).toBeVisible()
  await expect(card.getByText(/unique IPs?$/)).toHaveCount(0)
})

test.describe("phone", () => {
  test.use({ viewport: { width: 393, height: 852 } })

  for (const exclude of [false, true]) {
    test(`the drawer's ${exclude ? "Exclude" : "Show only"} section has a Host row`, async ({
      page,
    }) => {
      await openAnalytics(page)
      await page.getByRole("button", { name: /^Filters/ }).click()
      const drawer = page.locator('[data-slot="drawer-content"]')
      await expect(drawer.getByRole("heading", { name: "Filters" })).toBeVisible()

      const section = drawer.getByRole("group", {
        name: exclude ? "Exclude" : "Show only",
        exact: true,
      })
      const name = exclude ? "Exclude Host" : "Host"
      const parameter = exclude ? "hostx" : "host"
      await section
        .getByRole("button", { name: `${name}: ${exclude ? "None" : "Any"}`, exact: true })
        .click()
      await expect(drawer.getByRole("heading", { name, exact: true })).toBeVisible()
      await drawer.getByRole("textbox", { name: "Search host", exact: true }).fill("git")
      const host = drawer.getByRole("button", { name: "git.example.com", exact: true })
      await host.click()
      await expect(host).toHaveAttribute("aria-pressed", "true")
      await expect.poll(() => hostParam(page, parameter)).toEqual(["git.example.com"])
    })
  }
})

test.describe("Traffic flow on a phone", () => {
  test.use({ hasTouch: true, viewport: { width: 375, height: 812 } })

  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.mutedIpsVersion = "empty"
      localStorage.setItem(
        "geometrikks-time-range",
        JSON.stringify({ range: "7d", pollInterval: 0 }),
      )
    })
    const base = {
      country: "NO",
      host: "cloud.example.com",
      asn: 64496,
      organization: "Example",
      server: "edge-1",
    }
    await page.route("**/api/v1/analytics/traffic-flow*", (route) =>
      route.fulfill({
        json: {
          startDate: "2026-12-12T13:34:00Z",
          endDate: "2026-12-19T13:34:00Z",
          cells: [
            { ...base, status: "2xx", hits: 17 },
            { ...base, status: "5xx", hits: 3 },
          ],
        },
      }),
    )
  })

  test("the layout drawer shows the edited column and Back keeps the flow", async ({ page }) => {
    await openAnalytics(page)
    await page.getByRole("tab", { name: "Traffic flow" }).tap()
    const drawer = page.getByRole("dialog")
    await page.getByRole("button", { name: "Countries", exact: true }).tap()
    await expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "bottom")
    const third = drawer.getByRole("button", { name: "Column 3 Status" })
    await third.tap()
    await drawer.getByRole("button", { name: "Layouts" }).tap()
    await expect(third).toBeFocused()
    await third.tap()
    await drawer.getByRole("button", { name: /^Server The machine/ }).tap()
    await expect(drawer).toHaveCount(0)
    const pair = page.getByRole("tab", { name: "Host → Server" })
    await expect(pair).toHaveAttribute("aria-selected", "true")

    const custom = page.getByRole("button", { name: "Custom", exact: true })
    await custom.tap()
    await expect(drawer).toHaveAttribute("data-state", "open")
    await page.setViewportSize({ width: 844, height: 390 })
    await expect(drawer).toHaveCount(0)
    await expect(pair).toHaveCount(0)
    const diagram = page.getByRole("group", { name: "Request flow" })
    await expect(diagram.getByRole("button", { name: /^Country Norway/ })).toBeVisible()
    await expect(diagram.getByRole("button", { name: /^Server edge-1/ })).toBeVisible()
    await custom.tap()
    await expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "right")
    await drawer.getByRole("button", { name: "Column 2 Host" }).tap()
    await page.goBack()
    await expect(drawer).toHaveCount(0)
    await expect(custom).toBeVisible()
  })

  test("Show Other restores a flow with no complete top-five paths", async ({ page }) => {
    await page.route("**/api/v1/analytics/traffic-flow*", (route) =>
      route.fulfill({
        json: {
          startDate: "2026-12-12T13:34:00Z",
          endDate: "2026-12-19T13:34:00Z",
          cells: [
            {
              country: "NO",
              host: null,
              asn: null,
              organization: null,
              server: "edge",
              status: "2xx",
              hits: 17,
            },
          ],
        },
      }),
    )
    await openAnalytics(page)
    await page.getByRole("tab", { name: "Traffic flow" }).tap()
    const other = page.getByRole("switch", { name: "Show Other" })
    const band = page.getByRole("button", { name: "Norway to Other, 17 requests" })
    await band.tap()
    await other.tap()
    await expect(page.getByText(/No requests match with Other hidden/)).toBeVisible()
    await expect(page.getByText("0 requests shown", { exact: true })).toBeVisible()
    await expect(page.getByRole("button", { name: "Access Logs", exact: true })).toBeDisabled()
    await page.reload()
    await expect(other).not.toBeChecked()
    await other.tap()
    await expect(band).toBeVisible()
    await expect(page.getByRole("button", { name: /Country Norway Remove/ })).toBeVisible()
    await expect(page.getByRole("button", { name: /Host Other Remove/ })).toHaveCount(0)
  })

  test("waves remember the switch and respect changes to reduced motion", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" })
    await openAnalytics(page)
    await page.getByRole("tab", { name: "Traffic flow" }).tap()
    const waves = page.getByRole("switch", { name: "Waves" })
    const diagram = page.getByRole("group", { name: "Request flow" })
    const layer = diagram.locator("canvas")
    const expectWave = async () => {
      const pixels = () => layer.evaluate((canvas: HTMLCanvasElement) => canvas.toDataURL())
      const first = await pixels()
      await expect.poll(pixels, { timeout: 6500 }).not.toBe(first)
    }
    await expectWave()
    await waves.tap()
    await expect(layer).toHaveCount(0)
    await page.reload()
    await expect(waves).not.toBeChecked()
    await waves.tap()
    await expectWave()
    await page.emulateMedia({ reducedMotion: "reduce" })
    await expect(waves).toBeDisabled()
    await expect(layer).toHaveCount(0)
    await page.emulateMedia({ reducedMotion: "no-preference" })
    await expect(waves).toBeChecked()
    await expectWave()
  })

  test("keyboard focus marks both labels and leaves the ribbon clear", async ({ page }) => {
    await openAnalytics(page)
    await page.getByRole("tab", { name: "Traffic flow" }).tap()
    const diagram = page.getByRole("group", { name: "Request flow" })
    const band = diagram.getByRole("button", { name: /Norway to cloud\.example\.com/ })
    const host = diagram.getByRole("button", { name: /^Host cloud\.example\.com/ })
    const country = diagram.getByRole("button", { name: /^Country Norway/ })
    await band.tap()
    await expect(band).toHaveCSS("outline-style", "none")
    await expect(host).toHaveCSS("outline-style", "none")
    await country.press("Tab")
    await expect(band).toBeFocused()
    await expect(band).toHaveCSS("outline-style", "none")
    await expect(band).toHaveCSS("stroke", "none")
    await expect(country).toHaveCSS("outline-style", "solid")
    await expect(host).toHaveCSS("outline-style", "solid")
    await page.keyboard.press("Tab")
    await expect(country).toHaveCSS("outline-style", "none")
  })

  test("a band keeps the host, hidden status and exact interval in Access Logs", async ({
    page,
  }) => {
    const requests = await openAnalytics(page, analyticsQuery({ hostx: ["git.example.com"] }))
    await page.getByRole("tab", { name: "Traffic flow" }).tap()
    await page.getByRole("button", { name: "Trace 5xx" }).tap()
    await page.getByRole("button", { name: "Countries", exact: true }).tap()
    await page.getByRole("button", { name: /^Servers Country/ }).tap()
    await page.getByRole("button", { name: "edge-1 to cloud.example.com, 3 requests" }).tap()
    expect(
      requests.find((url) => url.pathname.endsWith("/traffic-flow"))?.searchParams.get("hostNotIn"),
    ).toBe("git.example.com")
    const logs = page.waitForRequest(
      (request) => new URL(request.url()).pathname === "/api/v1/access-logs/",
    )
    await page.getByRole("button", { name: "Access Logs", exact: true }).tap()
    const query = new URL((await logs).url()).searchParams
    expect(query.get("hostIn")).toBe("cloud.example.com")
    expect(query.get("hostNotIn")).toBe("git.example.com")
    expect(query.get("serverIn")).toBe("edge-1")
    expect(query.getAll("statusIn")).toEqual(
      Array.from({ length: 100 }, (_, index) => String(500 + index)),
    )
    expect(query.get("fromTimestamp")).toBe("2026-12-12T13:34:00.000Z")
    expect(query.get("toTimestamp")).toBe("2026-12-19T13:33:59.999999Z")
    await page.goBack()
    await expect(page.getByRole("tab", { name: "Server → Host" })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await expect(page.getByText("3 requests", { exact: true })).toBeVisible()
  })
})
