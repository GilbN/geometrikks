import { expect, test, type Locator, type Page } from "@playwright/test"

test.use({ serviceWorkers: "block" })

const SERIES_PATH = "/api/v1/geo-events/time-series"
const POLL_MS = 1_500

interface SeriesRequest {
  at: number
  granularity: string | null
}

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username: "admin", password } })).ok(),
  ).toBe(true)
}

async function openGeoLogs(
  page: Page,
  {
    range,
    pollInterval,
    chartsOn = true,
    granularity = "auto",
  }: { range: string; pollInterval: number; chartsOn?: boolean; granularity?: string },
) {
  await login(page)
  await page.addInitScript(
    ({ range, pollInterval, chartsOn, granularity }) => {
      localStorage.setItem(
        "geometrikks-time-range",
        JSON.stringify({ range, pollInterval, granularity }),
      )
      localStorage.setItem("geometrikks-geo-logs-charts", String(chartsOn))
      // A returning browser with an empty muted list sends no flag.
      localStorage.setItem("mutedIpsVersion", "empty")
    },
    { range, pollInterval, chartsOn, granularity },
  )
  await page.goto("/geo-logs")
}

/** Answers the series endpoint and records each request. `gate.hold` delays the answers while it is set. */
async function mockSeries(page: Page) {
  const requests: SeriesRequest[] = []
  const gate: { hold: Promise<void> | null } = { hold: null }
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === SERIES_PATH,
    async (route) => {
      const url = new URL(route.request().url())
      const granularity = url.searchParams.get("granularity")
      requests.push({ at: Date.now(), granularity })
      await gate.hold
      const startDate = url.searchParams.get("fromTimestamp")!
      const endDate = url.searchParams.get("toTimestamp")!
      const step = granularity === "daily" ? 86_400_000 : 3_600_000
      // A day that crosses local midnight comes back as two daily buckets.
      const buckets = Math.max(
        Math.floor((Date.parse(endDate) - Date.parse(startDate)) / step),
        granularity === "daily" ? 2 : 0,
      )
      const data = Array.from({ length: buckets }, (_, index) => ({
        timestamp: new Date(Date.parse(startDate) + index * step).toISOString(),
        totalEvents: 100 + index + requests.length,
        uniqueIps: 40 + index,
        uniqueCountries: 5,
        uniqueCities: 8,
      }))
      await route.fulfill({ json: { data, granularity, startDate, endDate } })
    },
  )
  return { requests, gate }
}

/** The range button's name for a preset label: "7d" reads "Last 7 days". */
function rangeName(label: string): string {
  const match = /^(\d+)([mhd])$/.exec(label)
  if (!match) return label
  const unit = { m: "minute", h: "hour", d: "day" }[match[2] as "m" | "h" | "d"]
  return match[1] === "1" ? `Last ${unit}` : `Last ${match[1]} ${unit}s`
}

function totalEventsChart(page: Page): Locator {
  return page
    .locator('[data-slot="card"]', { has: page.getByText("Total Events", { exact: true }) })
    .locator("[data-chart]")
}

async function chooseRange(page: Page, current: string, label: string) {
  await page
    .locator("header")
    .first()
    .getByRole("button", { name: new RegExp(`^Time range: ${rangeName(current)},`) })
    .click()
  await page.getByRole("menuitem", { name: label, exact: true }).click()
}

async function markChart(chart: Locator) {
  await chart.evaluate((element: HTMLElement) => {
    element.dataset.marked = "true"
  })
}

const isMarked = (chart: Locator) =>
  chart.evaluate((element: HTMLElement) => element.dataset.marked === "true")

const areaPath = (chart: Locator) => chart.locator("path.recharts-area-area").getAttribute("d")

function summaryArrives(page: Page) {
  return page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname.replace(/\/$/, "") === "/api/v1/geo-events/summary",
  )
}

/** Marks the chart once it stops being replaced, whether or not the cards remount. */
async function markSettledChart(page: Page, chart: Locator) {
  await expect(async () => {
    await markChart(chart)
    await page.waitForTimeout(300)
    expect(await isMarked(chart)).toBe(true)
  }).toPass()
}

test.describe("geo logs card charts", () => {
  test("share the Over-time chart's request when the granularities match", async ({ page }) => {
    const { requests } = await mockSeries(page)
    await openGeoLogs(page, { range: "24h", pollInterval: 0 })
    await expect(totalEventsChart(page).locator(".recharts-area")).toBeVisible()
    await page.waitForLoadState("networkidle")
    expect(requests.map((request) => request.granularity)).toEqual(["hourly"])
  })

  test("share the request at 7d, where Auto is hourly for both", async ({ page }) => {
    const { requests } = await mockSeries(page)
    await openGeoLogs(page, { range: "7d", pollInterval: 0 })
    await expect(totalEventsChart(page).locator(".recharts-area")).toBeVisible()
    await page.waitForLoadState("networkidle")
    expect(requests.map((request) => request.granularity)).toEqual(["hourly"])
  })

  test("follow Chart buckets with the same single request", async ({ page }) => {
    const { requests } = await mockSeries(page)
    await openGeoLogs(page, { range: "7d", pollInterval: 0, granularity: "daily" })
    await expect(totalEventsChart(page).locator(".recharts-area")).toBeVisible()
    await page.waitForLoadState("networkidle")
    expect(requests.map((request) => request.granularity)).toEqual(["daily"])
  })

  test("sweep again when Chart buckets changes", async ({ page }) => {
    const { requests } = await mockSeries(page)
    await openGeoLogs(page, { range: "7d", pollInterval: 0 })
    const chart = totalEventsChart(page)
    await expect(chart.locator(".recharts-area")).toBeVisible()
    await markChart(chart)

    await page
      .getByRole("region", { name: "Location filters" })
      .getByRole("button", { name: /^Buckets/ })
      .click()
    await page.getByRole("menuitemradio", { name: "Daily", exact: true }).click()
    await expect
      .poll(() => requests.map((request) => request.granularity))
      .toEqual(["hourly", "daily"])
    await expect.poll(() => isMarked(chart)).toBe(false)
  })

  test("hide when Chart buckets leaves too few points to draw", async ({ page }) => {
    const { requests } = await mockSeries(page)
    await openGeoLogs(page, { range: "24h", pollInterval: 0, granularity: "daily" })
    await expect(page.getByText("Total Events", { exact: true })).toBeVisible()
    await page.waitForLoadState("networkidle")
    await expect(totalEventsChart(page)).toHaveCount(0)
    expect(requests.map((request) => request.granularity)).toEqual(["daily"])
  })

  test("redraw in place on a poll and sweep once a new range's data arrives", async ({ page }) => {
    const { requests, gate } = await mockSeries(page)
    await openGeoLogs(page, { range: "24h", pollInterval: POLL_MS })
    const chart = totalEventsChart(page)
    await expect(chart.locator(".recharts-area")).toBeVisible()
    await markChart(chart)

    const firstPath = await areaPath(chart)
    await expect.poll(() => areaPath(chart), { timeout: POLL_MS * 4 }).not.toBe(firstPath)
    expect(await isMarked(chart)).toBe(true)

    let release = () => {}
    gate.hold = new Promise<void>((resolve) => {
      release = resolve
    })
    const beforeRange = requests.length
    const summary = summaryArrives(page)
    await chooseRange(page, "24h", "12h")
    await expect.poll(() => requests.length).toBeGreaterThan(beforeRange)
    await summary
    await markSettledChart(page, chart)

    gate.hold = null
    release()
    await expect.poll(() => isMarked(chart)).toBe(false)
  })

  test("come back from a range too short to draw with the last lines they drew", async ({
    page,
  }) => {
    const { requests, gate } = await mockSeries(page)
    await openGeoLogs(page, { range: "24h", pollInterval: 0 })
    const chart = totalEventsChart(page)
    await expect(chart.locator(".recharts-area")).toBeVisible()
    const drawnPath = await areaPath(chart)

    const beforeShortRange = requests.length
    await chooseRange(page, "24h", "3h")
    await expect(chart).toHaveCount(0)
    await expect.poll(() => requests.length).toBeGreaterThan(beforeShortRange)
    await page.waitForLoadState("networkidle")

    gate.hold = new Promise<void>(() => {})
    const summary = summaryArrives(page)
    await chooseRange(page, "3h", "24h")
    await summary
    await expect(chart.locator(".recharts-area")).toBeVisible()
    expect(await areaPath(chart)).toBe(drawnPath)
  })

  test("do not double the polls when switched on after the page loaded", async ({ page }) => {
    const { requests } = await mockSeries(page)
    await openGeoLogs(page, { range: "24h", pollInterval: POLL_MS, chartsOn: false })
    await expect.poll(() => requests.length).toBeGreaterThan(0)
    await page.waitForTimeout(POLL_MS / 2)

    await page.getByRole("switch", { name: "Charts" }).click()
    await expect(totalEventsChart(page).locator(".recharts-area")).toBeVisible()
    const seen = requests.length
    await expect
      .poll(() => requests.length, { timeout: POLL_MS * 6 })
      .toBeGreaterThanOrEqual(seen + 3)

    const polls = requests.slice(seen).map((request) => request.at)
    const gaps = polls.slice(1).map((at, index) => at - polls[index])
    expect(Math.min(...gaps)).toBeGreaterThan(POLL_MS / 2)
  })
})

test.describe("Geo event counts", () => {
  test.use({ hasTouch: true, viewport: { width: 320, height: 720 } })
  test("a tap and the arrow keys read both series in place", async ({ page }) => {
    await mockSeries(page)
    await openGeoLogs(page, { range: "24h", pollInterval: 0 })
    const chart = page.getByRole("application", { name: /^Geo events/ })
    const legend = page.locator('[aria-label="Geo event chart legend"]')
    await expect(chart.locator(".recharts-area-curve").last()).toHaveAttribute(
      "stroke-dasharray",
      "5 3",
    )
    await chart.tap()
    await expect(legend.locator("b")).toHaveCount(2)
    await chart.focus()
    await page.keyboard.press("Escape")
    await expect(legend.locator("b")).toHaveCount(0)
    await page.keyboard.press("Home")
    await expect(legend.locator("b")).toHaveText(["101", "40"])
    await page.keyboard.press("ArrowRight")
    await expect(legend.locator("b")).toHaveText(["102", "41"])
    expect(await legend.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
  })
})
