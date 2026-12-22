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

/** Facets, and a name search that answers "nor" with Norway and anything else after a pause. */
async function mockFacets(page: Page) {
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs/facets",
    (route) =>
      route.fulfill({
        json: {
          hosts: ["git.example.com", "status.example.com"],
          servers: ["edge-1"],
          logFormats: ["traefik-json"],
          countries: [
            { code: "MK", name: "North Macedonia" },
            { code: "NO", name: "Norway" },
            { code: "SE", name: "Sweden" },
          ],
          cities: ["Oslo"],
          asns: [{ asn: 2119, organization: "Telenor Norge AS" }],
        },
      }),
  )
  await page.route(
    (url) => url.pathname === "/api/v1/access-logs/facets/search",
    async (route) => {
      const q = new URL(route.request().url()).searchParams.get("q") ?? ""
      if (q !== "nor") await new Promise((resolve) => setTimeout(resolve, 1_500))
      await route.fulfill({
        json: {
          countries: q === "nor" ? [{ code: "NO", name: "Norway", hits: 987 }] : [],
          cities:
            q === "par"
              ? [{ city: "Paris", countryCode: "FR", countryName: "France", hits: 4 }]
              : [],
          hosts: [],
          servers: [],
          asns: [],
        },
      })
    },
  )
}

const bar = (page: Page) => page.getByRole("region", { name: "Request filters" })
const addFilter = (page: Page) => bar(page).getByRole("button", { name: "Add a filter" })
const param = (page: Page, key: string) => new URL(page.url()).searchParams.get(key)

test.beforeEach(async ({ page }) => {
  await login(page)
  await mockFacets(page)
  await page.addInitScript(() => {
    localStorage.setItem("geometrikks-time-range", JSON.stringify({ range: "7d", pollInterval: 0 }))
  })
})

test("a field from the Filter menu becomes a chip whose ticks filter at once", async ({ page }) => {
  await page.goto("/access-logs")
  await expect(addFilter(page)).toHaveText("Filter")
  await addFilter(page).click()
  await page.getByRole("option", { name: /Country/ }).click()
  await expect(page.getByPlaceholder("Search country…")).toBeFocused()
  await page.keyboard.type("no")
  // The exact code comes first, so Enter picks Norway over North Macedonia.
  await page.keyboard.press("Enter")
  await expect.poll(() => param(page, "country")).toBe('["NO"]')
  await page.keyboard.press("Escape")
  await expect(bar(page).getByRole("combobox", { name: "Country is Norway (NO)" })).toBeVisible()
  await expect(addFilter(page)).toHaveText("")

  await bar(page).getByRole("button", { name: "Remove Country is filter" }).click()
  await expect.poll(() => param(page, "country")).toBeNull()
  await expect(addFilter(page)).toBeFocused()
})

test("a field with an is chip gets an is not chip beside it", async ({ page }) => {
  await page.goto(`/access-logs?ip=${encodeURIComponent('["203.0.113.0/24"]')}`)
  await addFilter(page).click()
  await page.getByRole("option", { name: /IP address/ }).click()
  const field = page.getByRole("textbox", { name: "IP address is not" })
  await field.fill("203.0.113.5/24")
  await expect(field).toHaveAccessibleDescription("Use 203.0.113.0/24")
  await field.fill("203.0.113.7")
  await field.press("Enter")
  await expect.poll(() => param(page, "ipx")).toBe('["203.0.113.7"]')
  expect(param(page, "ip")).toBe('["203.0.113.0/24"]')

  // The switch on a chip with values moves them, merged with what is there, and the picker
  // stays the same one, with an address still being typed.
  await field.fill("198.51.100.9")
  await field.evaluate((input) => input.setAttribute("data-before-merge", ""))
  await page.getByRole("radio", { name: "is", exact: true }).click()
  await expect.poll(() => param(page, "ip")).toBe('["203.0.113.0/24","203.0.113.7"]')
  expect(param(page, "ipx")).toBeNull()
  await expect(page.locator("input[data-before-merge]")).toHaveValue("198.51.100.9")
  // Escape hands focus to the chip the merge left, though it mounts again under its own key.
  await page.keyboard.press("Escape")
  await expect(bar(page).locator('[data-field="ip"][data-mode="is"] button').first()).toBeFocused()
})

test("Enter in the Filter menu never picks a match for older text", async ({ page }) => {
  await page.goto("/access-logs")
  await addFilter(page).click()
  const search = page.getByRole("combobox", { name: "Filter by" })
  await search.fill("nor")
  await expect(page.getByRole("option", { name: /Norway/ })).toBeVisible()
  await search.fill("par")
  await expect(page.getByRole("option", { name: /Norway/ })).toHaveCount(0)
  await search.press("Enter")
  await expect(page.getByRole("option", { name: /Paris/ })).toBeVisible()
  expect(param(page, "country")).toBeNull()
  await search.press("Enter")
  await expect.poll(() => param(page, "city")).toBe('["Paris"]')
  await expect(addFilter(page)).toBeFocused()
})

test("a pinned field stays in the bar and its x keeps the button", async ({ page }) => {
  await page.goto("/access-logs")
  await addFilter(page).click()
  await page.getByRole("button", { name: "Pin Status" }).click()
  await page.keyboard.press("Escape")
  const pinned = bar(page).getByRole("combobox", { name: "Status filter" })
  await expect(pinned).toBeVisible()
  expect(
    await page.evaluate(() => localStorage.getItem("geometrikks-filter-pins-access-logs")),
  ).toBe('["status"]')

  await pinned.click()
  const picker = page.getByPlaceholder("Search status…")
  await expect(picker).toBeFocused()
  await picker.evaluate((input) => input.setAttribute("data-before-tick", ""))
  await page.keyboard.type("404")
  await page.keyboard.press("Enter")
  await expect.poll(() => param(page, "status")).toBe("[404]")
  // The first tick keeps the same picker mounted and focused.
  await expect(page.locator("input[data-before-tick]")).toBeFocused()
  await page.keyboard.press("Escape")
  await bar(page).getByRole("button", { name: "Remove Status is filter" }).click()
  await expect.poll(() => param(page, "status")).toBeNull()
  await expect(bar(page).getByRole("combobox", { name: "Status filter" })).toBeFocused()
})

test("a linked status class opens in the Status picker and moves to Exclude", async ({ page }) => {
  await page.goto("/access-logs?statusClass=5")
  await bar(page).getByRole("combobox", { name: "Status is 5xx" }).click()
  await page.getByRole("radio", { name: "is not" }).click()
  await expect.poll(() => param(page, "statusx")).toBe('["5xx"]')
  expect(param(page, "statusClass")).toBeNull()
  const search = page.getByPlaceholder("Search status…")
  await search.fill("503")
  await search.press("Enter")
  await expect.poll(() => param(page, "statusx")).toBe("[503]")
  await search.fill("5xx")
  await search.press("Enter")
  await expect.poll(() => param(page, "statusx")).toBe('["5xx"]')
})

test("filters set elsewhere show as chips, and Clear takes them all", async ({ page }) => {
  await page.goto(
    `/access-logs?hostx=${encodeURIComponent('["status.example.com"]')}&method=${encodeURIComponent('["GET"]')}`,
  )
  await expect(
    bar(page).getByRole("combobox", { name: "Host is not status.example.com" }),
  ).toBeVisible()
  await expect(bar(page).getByRole("combobox", { name: "Method is GET" })).toBeVisible()
  await bar(page).getByRole("button", { name: "Clear", exact: true }).click()
  await expect.poll(() => param(page, "hostx")).toBeNull()
  expect(param(page, "method")).toBeNull()
  await expect(bar(page).locator('[data-slot="filter-chip"]')).toHaveCount(0)
  await expect(addFilter(page)).toBeFocused()
})

test("an empty picker keeps the page and gives focus back to the add button", async ({ page }) => {
  // Enough rows for a page 3, whatever the server holds.
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
    (route) => route.fulfill({ json: { items: [], total: 5_000, limit: 50, offset: 100 } }),
  )
  await page.goto("/access-logs?page=3")
  await page.waitForLoadState("networkidle")
  expect(param(page, "page")).toBe("3")
  await addFilter(page).click()
  await page.getByRole("option", { name: /Host/ }).click()
  await page.getByRole("radio", { name: "is not" }).click()
  await expect(page.getByRole("radio", { name: "is not" })).toHaveAttribute("data-state", "on")
  expect(param(page, "page")).toBe("3")
  await page.keyboard.press("Escape")
  await expect(addFilter(page)).toBeFocused()
  await expect(bar(page).locator('[data-slot="filter-chip"]')).toHaveCount(0)
})

test("is / is not on a chip with values keeps its picker", async ({ page }) => {
  await page.goto(`/access-logs?host=${encodeURIComponent('["git.example.com"]')}`)
  await bar(page).getByRole("combobox", { name: "Host is git.example.com" }).click()
  const picker = page.getByPlaceholder("Search host…")
  await picker.evaluate((input) => input.setAttribute("data-before-switch", ""))
  await page.getByRole("radio", { name: "is not" }).click()
  await expect.poll(() => param(page, "hostx")).toBe('["git.example.com"]')
  expect(param(page, "host")).toBeNull()
  await expect(page.locator("input[data-before-switch]")).toBeVisible()
  await expect(
    bar(page).getByRole("combobox", { name: "Host is not git.example.com" }),
  ).toBeVisible()
})

test("/ opens the Filter menu on a page whose bar has no search field", async ({ page }) => {
  await page.goto("/geo-logs")
  const geoBar = page.getByRole("region", { name: "Location filters" })
  await expect(geoBar.getByRole("button", { name: "Add a filter" })).toBeVisible()
  await page.keyboard.press("/")
  await expect(page.getByRole("combobox", { name: "Filter by" })).toBeFocused()
})

test("status shortcuts and Listed keep a linked host and window on both requests", async ({
  page,
}) => {
  const logWindow = JSON.stringify({ from: "2026-03-28T23:00:00Z", to: "2026-03-29T21:59:59Z" })
  const host = JSON.stringify(["media.example"])
  const query = new URLSearchParams({ statusClass: "5", host, logWindow })
  await page.goto("/access-logs?" + query)
  const group = bar(page).getByRole("radiogroup", { name: "HTTP status" })
  await expect(group.getByRole("radio", { name: "5xx" })).toBeChecked()
  await addFilter(page).click()
  await page.getByRole("option", { name: /Status/ }).click()
  const search = page.getByPlaceholder("Search status…")
  await search.fill("502")
  await search.press("Enter")
  await expect.poll(() => param(page, "statusx")).toBe("[502]")
  await page.keyboard.press("Escape")
  await expect(group.getByRole("radio", { checked: true })).toHaveCount(0)
  const listed = bar(page).getByRole("button", { name: "Listed", exact: true })
  await listed.click()
  await expect(listed).toHaveAttribute("aria-pressed", "true")
  expect(param(page, "statusClass")).toBe("5")
  expect(param(page, "statusx")).toBe("[502]")

  const sent = ["", "/timeline"].map((suffix) =>
    page.waitForRequest((request) => {
      const url = new URL(request.url())
      return (
        url.pathname.replace(/\/$/, "") === "/api/v1/access-logs" + suffix &&
        url.searchParams.has("listed") &&
        url.searchParams.get("statusIn") === "400"
      )
    }),
  )
  await group.getByRole("radio", { name: "4xx" }).click()
  for (const request of await Promise.all(sent)) {
    const params = new URL(request.url()).searchParams
    expect(params.get("listed")).toBe("true")
    expect(params.get("hostIn")).toBe("media.example")
    expect(params.getAll("statusIn")).toHaveLength(100)
    expect(params.has("statusNotIn")).toBe(false)
  }
  await page.reload()
  await expect(group.getByRole("radio", { name: "4xx" })).toBeChecked()
  await expect(listed).toHaveAttribute("aria-pressed", "true")
  await group.getByRole("radio", { name: "All" }).click()
  await expect.poll(() => param(page, "statusClass")).toBeNull()
  expect(param(page, "listed")).toBe("true")
  expect(param(page, "host")).toBe(host)
  expect(param(page, "logWindow")).toBe(logWindow)
  await bar(page).getByRole("button", { name: "Clear", exact: true }).click()
  await expect(listed).toHaveAttribute("aria-pressed", "false")
})
