import { expect, test, type Page } from "@playwright/test"

test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } })

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
}

const palette = (page: Page) => page.getByRole("dialog", { name: "Search and commands" })

test.beforeEach(async ({ page }) => {
  await login(page)
  await page.addInitScript(() => {
    localStorage.setItem(
      "geometrikks-time-range",
      JSON.stringify({ range: "7d", pollInterval: 0, granularity: "auto" }),
    )
  })
})

test("Ctrl+K opens the palette, finds a page and goes there", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview")
  await page.keyboard.press("Control+k")
  await expect(palette(page)).toBeVisible()
  await expect(palette(page).getByRole("option", { name: /Start the live tail/ })).toBeVisible()

  await page.keyboard.type("debug")
  await expect(palette(page).getByRole("option")).toHaveCount(1)
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/debug-logs/)
  await expect(palette(page)).toBeHidden()
})

test("Ctrl+K opens the active tab's guide ahead of a matching host", async ({ page }) => {
  await mockNameSearch(page)
  await page
    .context()
    .route("https://geometrikks.dev/**", (route) =>
      route.fulfill({ contentType: "text/html", body: "<title>Documentation</title>" }),
    )
  await page.goto("/access-logs")
  await page.getByRole("tab", { name: "Live tail" }).click()
  await page.keyboard.press("Control+k")
  await palette(page).getByRole("combobox").fill("docs")
  await expect(palette(page).getByRole("option", { name: /^docs\.example\.com/ })).toBeVisible()
  const first = palette(page).getByRole("option").first()
  await expect(first).toHaveAccessibleName(/Open documentation.*Live tail/)
  await expect(first).toHaveAttribute("aria-selected", "true")
  const opened = page.context().waitForEvent("page")
  await page.keyboard.press("Enter")
  const guide = await opened
  await expect(guide).toHaveURL("https://geometrikks.dev/docs/features/app-tour/#live-tail")
  await guide.close()
  await expect(palette(page)).toBeHidden()
  await expect(page.getByRole("tab", { name: "Live tail", selected: true })).toBeVisible()
})

test("Ctrl+K closes it again, and works while a field has focus", async ({ page }) => {
  await page.goto("/access-logs")
  await page.getByPlaceholder("URL, referrer or user agent").click()
  await page.keyboard.press("Control+k")
  await expect(palette(page)).toBeVisible()
  await page.keyboard.press("Control+k")
  await expect(palette(page)).toBeHidden()
})

test("the search field opens it, and an action runs after it closes", async ({ page }) => {
  await page.goto("/access-logs")
  await page
    .locator("header")
    .first()
    .getByRole("button", { name: /^Search IPs, hosts, pages/ })
    .click()
  await expect(palette(page)).toBeVisible()
  await palette(page)
    .getByRole("option", { name: /Change the time range/ })
    .click()
  await expect(palette(page)).toBeHidden()
  await expect(page.getByRole("menu")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toBeHidden()

  await page.keyboard.press("Control+k")
  await palette(page)
    .getByRole("option", { name: /Start the live tail/ })
    .click()
  await expect(page.getByRole("tab", { name: /Live tail/, selected: true })).toBeVisible()
})

test("the cheat sheet lists Ctrl+K", async ({ page }) => {
  await page.goto("/")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview")
  await page.keyboard.press("?")
  await expect(
    page.getByRole("dialog", { name: "Keyboard shortcuts" }).getByText("Search and commands"),
  ).toBeVisible()
})

test("Escape puts focus back where it was", async ({ page }) => {
  await page.goto("/access-logs")
  const search = page.getByPlaceholder("URL, referrer or user agent")
  await search.click()
  await page.keyboard.press("Control+k")
  await expect(palette(page)).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(palette(page)).toBeHidden()
  await expect(search).toBeFocused()
})

test("Enter on All shortcuts opens the cheat sheet, not the highlighted row", async ({ page }) => {
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await palette(page).getByRole("button", { name: "All shortcuts" }).focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible()
  await expect(page).toHaveURL(/\/access-logs/)
})

/** CrowdSec and AbuseIPDB as on, with empty Security tables, so palette rows that need them show. */
async function mockSecurity(page: Page, { writeEnabled = true, reporting = true } = {}) {
  await page.route("**/api/v1/crowdsec/status", (route) =>
    route.fulfill({
      json: { enabled: true, writeEnabled, lapiReachable: true, liveUpdates: false },
    }),
  )
  await page.route("**/api/v1/abuseipdb/status", (route) =>
    route.fulfill({
      json: {
        enabled: reporting,
        reportingEnabled: reporting,
        blacklistEnabled: false,
        reports: null,
        checks: null,
      },
    }),
  )
  await page.route("**/api/v1/crowdsec/stats**", (route) =>
    route.fulfill({
      json: {
        total: 0,
        byOrigin: [],
        topScenarios: [],
        split: { bans: 0, ranges: 0, captchas: 0, other: 0 },
        expiringSoon: 0,
        expiringSoonHours: 4,
      },
    }),
  )
  await page.route("**/api/v1/crowdsec/banned-ips", (route) => route.fulfill({ json: [] }))
  await page.route("**/api/v1/crowdsec/decisions**", (route) =>
    route.fulfill({ json: { items: [], total: 0, limit: 10, offset: 0 } }),
  )
  await page.route("**/api/v1/crowdsec/alerts?*", (route) =>
    route.fulfill({ json: { alerts: [], nextCursor: null } }),
  )
  await page.route("**/api/v1/abuseipdb/reports/history**", (route) =>
    route.fulfill({ json: { items: [], total: 0, limit: 10, offset: 0 } }),
  )
  await page.route("**/api/v1/abuseipdb/reported-ips", (route) => route.fulfill({ json: [] }))
}

/** The top-ips search, answered with two addresses under 198.51. */
async function mockIpSearch(page: Page) {
  const asked: URLSearchParams[] = []
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/analytics/top-ips",
    async (route) => {
      const params = new URL(route.request().url()).searchParams
      asked.push(params)
      const wanted = params.getAll("ipAddress")
      const items = [
        { ipAddress: "198.51.100.14", hits: 71, asn: 64496, asOrganization: "Example Hosting" },
        { ipAddress: "198.51.100.200", hits: 38, asn: 64496, asOrganization: "Example Hosting" },
      ]
        .filter((item) =>
          wanted.some((range) => range.startsWith("198.51") || range.startsWith(item.ipAddress)),
        )
        .map((item) => ({
          ...item,
          errorHits: 0,
          totalBytes: 0,
          countryCode: "NL",
          city: null,
        }))
      await route.fulfill({
        json: { startDate: "", endDate: "", items, distinctIps: items.length },
      })
    },
  )
  return asked
}

test("typing part of an IP lists the addresses seen and opens the top one", async ({ page }) => {
  const asked = await mockIpSearch(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("198.51")
  await expect(palette(page).getByRole("option", { name: /^198\.51\.100\.14 / })).toBeVisible()
  await expect(palette(page).getByRole("option", { name: /^198\.51\.100\.14 / })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(
    palette(page).getByRole("option", { name: /Access Logs where IP starts with 198\.51/ }),
  ).toContainText("109 requests")
  expect(asked.at(-1)?.getAll("ipAddress")).toEqual(["198.51.0.0/16"])
  expect(asked.at(-1)?.get("startDate")).toBe("2000-01-01T00:00:00Z")

  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/inspect=198\.51\.100\.14/)
})

test("Ctrl+Enter opens the address in Access Logs, and the inspector remembers it", async ({
  page,
}) => {
  await mockIpSearch(page)
  await page.goto("/access-logs?inspect=198.51.100.200")
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page).not.toHaveURL(/inspect=/)

  await page.keyboard.press("Control+k")
  const recent = palette(page).getByRole("option", { name: /^198\.51\.100\.200 / })
  await expect(recent).toBeVisible()
  await expect(recent).toContainText("38 requests")

  await page.keyboard.type("198.51.100.1")
  await expect(palette(page).getByRole("option", { name: /^198\.51\.100\.14 / })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await page.keyboard.press("Control+Enter")
  await expect(page).toHaveURL(/access-logs\?ip=/)
  expect(decodeURIComponent(page.url())).toContain('"198.51.100.14"')
})

test("a partial octet searches every range that starts with it", async ({ page }) => {
  const asked = await mockIpSearch(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("203.0.11")
  await expect
    .poll(() => asked.at(-1)?.getAll("ipAddress"))
    .toEqual(["203.0.11.0/24", "203.0.110.0/23", "203.0.112.0/21"])
  await expect(
    palette(page).getByRole("option", { name: /No address starting with 203\.0\.11/ }),
  ).toBeVisible()
  await expect(
    palette(page).getByRole("status").filter({ hasText: "No address starting with 203.0.11." }),
  ).toBeAttached()
  await palette(page)
    .getByRole("option", { name: /Access Logs where IP starts with/ })
    .click()
  await expect(page).toHaveURL(/access-logs\?ip=/)
  expect(decodeURIComponent(page.url())).toContain('"203.0.112.0/21"')
})

test("filtering Access Logs from the palette leaves the Live tail for History", async ({
  page,
}) => {
  await mockIpSearch(page)
  await page.goto("/access-logs")
  await page.getByRole("tab", { name: /Live tail/ }).click()
  await expect(page.getByRole("tab", { name: /Live tail/, selected: true })).toBeVisible()
  await page.keyboard.press("Control+k")
  await page.keyboard.type("198.51")
  await expect(palette(page).getByRole("option", { name: /^198\.51\.100\.14 / })).toBeVisible()
  await page.keyboard.press("Control+Enter")
  await expect(page).toHaveURL(/access-logs\?ip=/)
  await expect(page.getByRole("tab", { name: /History/, selected: true })).toBeVisible()
})

test("reopening after an IP search starts on the recently inspected list", async ({ page }) => {
  await mockIpSearch(page)
  await page.goto("/access-logs?inspect=198.51.100.200")
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page).not.toHaveURL(/inspect=/)

  await page.keyboard.press("Control+k")
  await page.keyboard.type("198.51")
  await expect(palette(page).getByRole("option", { name: /^198\.51\.100\.14 / })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(palette(page)).toBeHidden()

  await page.keyboard.press("Control+k")
  await expect(palette(page).getByRole("option", { name: /^198\.51\.100\.200 / })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(palette(page).getByText("IP addresses seen")).toHaveCount(0)
})

/** The name search, answered from a fixed set the way the server matches it. */
async function mockNameSearch(page: Page, { delay = 0 } = {}) {
  const asked: string[] = []
  const all = {
    countries: [
      { code: "NO", name: "Norway", hits: 38680 },
      { code: "MK", name: "North Macedonia", hits: 6 },
    ],
    cities: [
      { city: "Northfield", countryCode: "US", countryName: "United States", hits: 33 },
      { city: "Accra", countryCode: "GH", countryName: "Ghana", hits: 12 },
      { city: "Stuttgart", countryCode: "DE", countryName: "Germany", hits: 9 },
    ],
    hosts: [
      { host: "git.example.com", hits: 300 },
      { host: "docs.example.com", hits: 120 },
    ],
    servers: [{ server: "north-edge", hits: 900 }],
    asns: [{ asn: 2119, organization: "Telenor Norge AS", hits: 23986 }],
  }
  await page.route(
    (url) => url.pathname === "/api/v1/access-logs/facets/search",
    async (route) => {
      if (delay) await new Promise((resolve) => setTimeout(resolve, delay))
      const q = (new URL(route.request().url()).searchParams.get("q") ?? "").toLowerCase()
      asked.push(q)
      const holds = (name: string) => name.toLowerCase().includes(q)
      const digits = /^(?:as)?(\d+)$/.exec(q)?.[1]
      await route.fulfill({
        json: {
          countries: all.countries.filter((c) => holds(c.name) || c.code.toLowerCase() === q),
          cities: all.cities.filter((c) => holds(c.city)),
          hosts: all.hosts.filter((c) => holds(c.host)),
          servers: all.servers.filter((c) => holds(c.server)),
          asns: all.asns.filter(
            (c) => holds(c.organization) || (digits && String(c.asn).startsWith(digits)),
          ),
        },
      })
    },
  )
  return asked
}

test("a country picked from the name search filters the page picked next", async ({ page }) => {
  const asked = await mockNameSearch(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("nor")
  const norway = palette(page).getByRole("option", { name: /^Norway / })
  await expect(norway).toContainText("Country · NO · 38,680 requests")
  await expect(norway).toHaveAttribute("aria-selected", "true")
  await expect(palette(page).getByRole("option", { name: /Telenor Norge AS/ })).toContainText(
    "Network · AS2119",
  )
  expect(asked.at(-1)).toBe("nor")

  await page.keyboard.press("Enter")
  await expect(palette(page).getByRole("button", { name: "Remove Norway" })).toBeVisible()
  await expect(palette(page).getByRole("combobox")).toHaveValue("")
  await expect(palette(page).getByRole("option")).toHaveText([
    /^Analytics/,
    /^Access Logs/,
    /^Geo Logs/,
    /^Map/,
  ])
  await page.keyboard.type("geo")
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/geo-logs\?country=%5B%22NO%22%5D/)
  await expect(palette(page)).toBeHidden()
})

test("a city keeps its country, so the filter leaves out the same name elsewhere", async ({
  page,
}) => {
  await mockNameSearch(page)
  await page.goto("/")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("north")
  await palette(page)
    .getByRole("option", { name: /^Northfield City · United States/ })
    .click()
  await palette(page)
    .getByRole("option", { name: /^Access Logs/ })
    .click()
  await expect(page).toHaveURL(/\/access-logs\?.*city=%5B%22Northfield%22%5D/)
  await expect(page).toHaveURL(/country=%5B%22US%22%5D/)
})

test("Backspace and Escape step back from the page list to the search", async ({ page }) => {
  await mockNameSearch(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("nor")
  await palette(page)
    .getByRole("option", { name: /^north-edge / })
    .click()
  await expect(palette(page).getByRole("button", { name: "Remove north-edge" })).toBeVisible()
  // A server filters the pages that take one, which leaves out Analytics.
  await expect(palette(page).getByRole("option", { name: /^Analytics/ })).toHaveCount(0)
  await page.keyboard.press("Backspace")
  await expect(palette(page).getByRole("button", { name: /^Remove/ })).toHaveCount(0)

  await page.keyboard.type("nor")
  await palette(page)
    .getByRole("option", { name: /^Norway / })
    .click()
  await page.keyboard.press("Escape")
  await expect(palette(page)).toBeVisible()
  await expect(palette(page).getByRole("button", { name: /^Remove/ })).toHaveCount(0)
  await page.keyboard.press("Escape")
  await expect(palette(page)).toBeHidden()
})

test("a page whose name starts with the text stays first above the places", async ({ page }) => {
  await mockNameSearch(page)
  await page.goto("/")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview")
  await page.keyboard.press("Control+k")
  // Accra is on screen before the last letter, which is when a stale order would win.
  await page.keyboard.type("ac")
  await expect(palette(page).getByRole("option", { name: /^Accra / })).toBeVisible()
  await page.keyboard.type("c")
  await expect(palette(page).getByRole("option").first()).toHaveText(/^Access Logs/)
  await expect(palette(page).getByRole("option", { name: /^Access Logs/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await page.keyboard.press("Enter")
  await expect(page).toHaveURL(/\/access-logs/)
})

test("name rows take the highlight from a loose match that came first", async ({ page }) => {
  await mockNameSearch(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("git")
  // "Change the time range" holds g, i and t, so cmdk highlights it before the hosts come.
  await expect(palette(page).getByRole("option", { name: /^git\.example\.com/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await page.keyboard.press("Enter")
  await expect(palette(page).getByRole("button", { name: "Remove git.example.com" })).toBeVisible()
})

test("Enter pressed before the names come runs the top name row", async ({ page }) => {
  await mockNameSearch(page, { delay: 600 })
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("git")
  await page.keyboard.press("Enter")
  await expect(palette(page).getByRole("button", { name: "Remove git.example.com" })).toBeVisible()
  await expect(page.getByRole("menu")).toHaveCount(0)
})

test("an action that starts with the text comes before pages and places", async ({ page }) => {
  await mockNameSearch(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("st")
  await expect(palette(page).getByRole("option", { name: /^Stuttgart / })).toBeVisible()
  // Settings holds s and t too, but Go to used to sit above Actions whatever the scores.
  await expect(palette(page).getByRole("option").first()).toHaveText(/^Start the live tail/)
  await expect(palette(page).getByRole("option", { name: /^Start the live tail/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
})

test("an AS number finds its network", async ({ page }) => {
  await mockNameSearch(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("AS211")
  // Rows from an earlier answer that no longer hold the text drop out before the next one comes.
  await expect(palette(page).getByRole("option", { name: /^Norway / })).toHaveCount(0)
  await palette(page)
    .getByRole("option", { name: /^Telenor Norge AS/ })
    .click()
  await palette(page)
    .getByRole("option", { name: /^Analytics/ })
    .click()
  await expect(page).toHaveURL(/\/analytics\?asn=%5B2119%5D/)
})

test("Security decisions from the palette fills the decisions search", async ({ page }) => {
  await mockIpSearch(page)
  await mockSecurity(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("198.51.100.14")
  await palette(page)
    .getByRole("option", { name: /^Security decisions matching 198\.51\.100\.14/ })
    .click()
  await expect(page).toHaveURL(/\/security\?tab=decisions/)
  await expect(page.getByRole("searchbox", { name: "Search active decisions" })).toHaveValue(
    "198.51.100.14",
  )
})

const filterRows = (page: Page) =>
  palette(page).getByRole("group", { name: "Filter a page" }).getByRole("option")

test("a whole address offers every page that filters by IP", async ({ page }) => {
  await mockIpSearch(page)
  await mockSecurity(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("198.51.100.14")
  await expect(filterRows(page)).toHaveText([
    /^Access Logs/,
    /^Security decisions matching/,
    // The text holds both wordings: " where" on a desktop and "," on a phone.
    /^Geo Logs.* IP starts with 198\.51\.100\.14/,
    /^Analytics.* IP starts with 198\.51\.100\.14/,
    /^Debug Logs for 198\.51\.100\.14/,
    /^Security alerts for 198\.51\.100\.14/,
    /^AbuseIPDB reports for 198\.51\.100\.14/,
  ])
  // A documentation address is not public, so AbuseIPDB takes no report for it.
  await expect(palette(page).getByRole("option", { name: /to AbuseIPDB…$/ })).toHaveCount(0)
})

test("a partial address offers only the pages that take ranges", async ({ page }) => {
  await mockIpSearch(page)
  await mockSecurity(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("203.0.11")
  await expect(filterRows(page)).toHaveText([/^Access Logs/, /^Geo Logs/, /^Analytics/])
})

test("Geo Logs from the palette filters by the typed ranges", async ({ page }) => {
  await mockIpSearch(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("203.0.11")
  await filterRows(page)
    .filter({ hasText: /^Geo Logs/ })
    .click()
  await expect(page).toHaveURL(/\/geo-logs\?ip=/)
  expect(decodeURIComponent(page.url())).toContain('"203.0.112.0/21"')
})

test("Debug Logs from the palette filters the page it is already on", async ({ page }) => {
  await mockIpSearch(page)
  const asked: string[][] = []
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-log-debug",
    (route) => {
      asked.push(new URL(route.request().url()).searchParams.getAll("ipAddressIn"))
      return route.fulfill({ json: { items: [], total: 0, limit: 50, offset: 0 } })
    },
  )
  await page.goto("/debug-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Debug Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("198.51.100.14")
  await filterRows(page)
    .filter({ hasText: /^Debug Logs/ })
    .click()
  await expect(page).toHaveURL(/\/debug-logs\?ip=198\.51\.100\.14/)
  await expect.poll(() => asked.at(-1)).toEqual(["198.51.100.14"])

  // Picking the same row again after clearing the filter by hand applies it again.
  const removeIpChip = page.getByRole("button", { name: /^Remove IP address/ })
  await removeIpChip.click()
  await expect(removeIpChip).toHaveCount(0)
  await page.keyboard.press("Control+k")
  await page.keyboard.type("198.51.100.14")
  await filterRows(page)
    .filter({ hasText: /^Debug Logs/ })
    .click()
  await expect(removeIpChip).toBeVisible()
})

test("Security alerts from the palette fills the alert IP filter", async ({ page }) => {
  await mockIpSearch(page)
  await mockSecurity(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("198.51.100.14")
  await filterRows(page)
    .filter({ hasText: /^Security alerts/ })
    .click()
  await expect(page).toHaveURL(/\/security\?tab=alerts/)
  await expect(page.getByRole("textbox", { name: "Filter alerts by IP" })).toHaveValue(
    "198.51.100.14",
  )
})

test("Report to AbuseIPDB from the palette opens the report after the palette closes", async ({
  page,
}) => {
  await mockIpSearch(page)
  await mockSecurity(page)
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  // A documentation address is not public, so the report takes a real one.
  await page.keyboard.type("3.5.140.2")
  await palette(page).getByRole("option", { name: "Report 3.5.140.2 to AbuseIPDB…" }).click()
  await expect(palette(page)).toHaveCount(0)
  await expect(page.getByRole("dialog", { name: "Report 3.5.140.2 to AbuseIPDB" })).toBeVisible()
})

test("no AbuseIPDB rows without reporting", async ({ page }) => {
  await mockIpSearch(page)
  await mockSecurity(page, { reporting: false })
  await page.goto("/access-logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Access Logs")
  await page.keyboard.press("Control+k")
  await page.keyboard.type("198.51.100.14")
  await expect(filterRows(page).filter({ hasText: /^Security alerts/ })).toBeVisible()
  await expect(palette(page).getByRole("option", { name: /AbuseIPDB/ })).toHaveCount(0)
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true })

  test("the header's search button opens a full-screen sheet that Cancel closes", async ({
    page,
  }) => {
    await page.goto("/access-logs")
    const button = page.locator("header").getByRole("button", { name: "Search and commands" })
    await button.click()
    await expect(palette(page)).toBeVisible()
    const box = await palette(page).boundingBox()
    expect(box?.width).toBe(393)
    // The tab bar holds the other pages, so only the ones under More are listed.
    await expect(palette(page).getByRole("option", { name: "Geo Logs" })).toBeVisible()
    await expect(palette(page).getByRole("option", { name: "Map" })).toHaveCount(0)
    await page.keyboard.type("map")
    await expect(palette(page).getByRole("option", { name: "Map" })).toBeVisible()
    await palette(page).getByRole("button", { name: "Clear the search" }).click()
    await expect(palette(page).getByRole("combobox")).toHaveValue("")

    await palette(page).getByRole("button", { name: "Cancel" }).click()
    await expect(palette(page)).toBeHidden()
    await expect(button).toBeFocused()
  })

  test("Back closes the sheet and stays on the page", async ({ page }) => {
    await page.goto("/")
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview")
    await page.goto("/access-logs")
    await page.locator("header").getByRole("button", { name: "Search and commands" }).click()
    await expect(palette(page)).toBeVisible()
    await page.goBack()
    await expect(palette(page)).toBeHidden()
    await expect(page).toHaveURL(/\/access-logs/)
  })

  test("Enter on the clear button clears instead of running a row", async ({ page }) => {
    await page.goto("/access-logs")
    await page.locator("header").getByRole("button", { name: "Search and commands" }).click()
    await page.keyboard.type("map")
    await palette(page).getByRole("button", { name: "Clear the search" }).focus()
    await page.keyboard.press("Enter")
    await expect(palette(page).getByRole("combobox")).toHaveValue("")
    await expect(page).toHaveURL(/\/access-logs/)
  })

  test("Change the time range opens the range drawer", async ({ page }) => {
    await page.goto("/access-logs")
    await page.locator("header").getByRole("button", { name: "Search and commands" }).click()
    await palette(page)
      .getByRole("option", { name: /Change the time range/ })
      .click()
    await expect(palette(page)).toBeHidden()
    await expect(page.getByRole("dialog", { name: "Time range and refresh" })).toBeVisible()
  })

  test("an IP row opens the inspector", async ({ page }) => {
    await mockIpSearch(page)
    await page.goto("/access-logs")
    await page.locator("header").getByRole("button", { name: "Search and commands" }).click()
    await page.keyboard.type("198.51")
    const row = palette(page).getByRole("option", { name: /^198\.51\.100\.14 / })
    await expect(row).toContainText("Example Hosting · 71 requests")
    await row.click()
    await expect(page).toHaveURL(/inspect=198\.51\.100\.14/)
  })

  test("a country picked from the name search becomes a chip in the field", async ({ page }) => {
    await mockNameSearch(page)
    await page.goto("/access-logs")
    await page.locator("header").getByRole("button", { name: "Search and commands" }).click()
    await page.keyboard.type("nor")
    await palette(page)
      .getByRole("option", { name: /^Norway / })
      .click()
    const chip = palette(page).getByRole("button", { name: "Remove Norway" })
    await expect(chip).toBeVisible()
    await expect(palette(page).getByRole("option", { name: /^Map/ })).toContainText(
      "Country is Norway",
    )
    await palette(page).getByRole("option", { name: /^Map/ }).click()
    await expect(page).toHaveURL(/\/map\?countries=%5B%22NO%22%5D/)
    await expect(palette(page)).toBeHidden()
  })
})
