import { expect, test, type Locator, type Page } from "@playwright/test"

test.use({ serviceWorkers: "block" })

const SERIES_PATHS = new Set([
  "/api/v1/analytics/time-series",
  "/api/v1/analytics/geo-time-series",
  "/api/v1/analytics/malformed-time-series",
])

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.mutedIpsVersion ??= "empty"
  })
  await page.route("**/api/v1/muted-ips", (route) => route.fulfill({ json: [] }))
})

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username: "admin", password } })).ok(),
  ).toBe(true)
}

async function openOverview(
  page: Page,
  { range, granularity = "auto" }: { range: string; granularity?: string },
) {
  await login(page)
  await page.addInitScript(
    ({ range, granularity }) => {
      localStorage.setItem(
        "geometrikks-time-range",
        JSON.stringify({ range, pollInterval: 0, granularity }),
      )
    },
    { range, granularity },
  )
  await page.goto("/")
}

/** Record which series each view requests at the selected granularity. */
async function mockSeries(page: Page) {
  const requests: string[] = []
  await page.route(
    (url) => SERIES_PATHS.has(url.pathname.replace(/\/$/, "")),
    async (route) => {
      const url = new URL(route.request().url())
      const granularity = url.searchParams.get("granularity") ?? "hourly"
      const startDate = url.searchParams.get("startDate")!
      const endDate = url.searchParams.get("endDate")!
      if (url.pathname.includes("malformed-time-series")) {
        requests.push(`malformed:${granularity}`)
        await route.fulfill({
          json: { data: [], granularity, startDate, endDate, keptSince: startDate },
        })
        return
      }
      requests.push(`${url.pathname.includes("geo-time-series") ? "geo" : "access"}:${granularity}`)
      const step = granularity === "daily" ? 86_400_000 : 3_600_000
      // A day that crosses local midnight comes back as two daily buckets.
      const buckets = Math.max(
        Math.floor((Date.parse(endDate) - Date.parse(startDate)) / step),
        granularity === "daily" ? 2 : 0,
      )
      const data = Array.from({ length: buckets }, (_, index) => ({
        timestamp: new Date(Date.parse(startDate) + index * step).toISOString(),
        totalRequests: 100 + index,
        status2xx: 90,
        status3xx: 5,
        status4xx: 3,
        status5xx: 2,
        errorRate: 0,
        totalBytesSent: 1000,
        totalGeoEvents: 50 + index,
        timedRequests: 100,
        avgRequestTime: 0.1,
        maxRequestTime: 1,
        p50RequestTime: 0.1,
        p95RequestTime: 0.2,
        p99RequestTime: 0.3,
        uniqueIps: 10,
        uniqueCountries: 3,
        uniqueCities: 4,
      }))
      await route.fulfill({ json: { data, granularity, startDate, endDate } })
    },
  )
  return requests
}

const firstChart = (page: Page): Locator =>
  page.locator('.overview [data-slot="card"] [data-chart]').first()

test("Overview shares the muted IP switch across tabs and request previews", async ({ page }) => {
  await page.route("**/api/v1/muted-ips", (route) =>
    route.fulfill({
      json: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          network: "203.0.113.7/32",
          note: null,
          createdAt: "2026-11-20T10:00:00Z",
        },
      ],
    }),
  )
  await page.route("**/analytics/summary?*", async (route) => {
    const response = await route.fetch()
    const json = await response.json()
    json.currentPeriod.totalRequests =
      new URL(route.request().url()).searchParams.get("excludeMutedIps") === "true" ? 7 : 12
    await route.fulfill({ json })
  })
  await openOverview(page, { range: "7d" })
  const toggle = page.getByRole("button", { name: "Hide muted IPs" })
  const total = page.getByText("Total requests", { exact: true }).locator("..").locator("strong")
  await expect(toggle).toHaveAttribute("aria-pressed", "true")
  await expect(total).toHaveText("7")
  const preview = page.waitForRequest((request) =>
    new URL(request.url()).searchParams.has("statusIn"),
  )
  await page
    .getByRole("button", { name: /^Server errors/ })
    .first()
    .click()
  expect(new URL((await preview).url()).searchParams.get("excludeMutedIps")).toBe("true")
  await page.keyboard.press("Escape")
  await page.getByRole("tab", { name: "All metrics" }).click()
  await toggle.click()
  await expect(toggle).toHaveAttribute("aria-pressed", "false")
  await page.getByRole("tab", { name: "Summary", exact: true }).click()
  await expect(total).toHaveText("12")
  await page.reload()
  await expect(toggle).toHaveAttribute("aria-pressed", "false")
  await expect(total).toHaveText("12")
})

async function mockErrorTraffic(
  page: Page,
  beforeReply?: (params: URLSearchParams) => Promise<void>,
) {
  await page.addInitScript(() => {
    localStorage.mutedIpsVersion = "empty"
  })
  await page.route("**/api/v1/error-logs/status", (route) =>
    route.fulfill({ json: { enabled: true, hasLines: true, newCount: 0, attentionCount: 0 } }),
  )
  const requests: URLSearchParams[] = []
  await page.route("**/error-logs/overview?*", async (route) => {
    const params = new URL(route.request().url()).searchParams
    requests.push(params)
    await beforeReply?.(params)
    const start = Date.parse(params.get("fromTimestamp")!)
    const at = Math.ceil(start / 3600000) * 3600000
    const buckets = params.has("granularity")
      ? [0, 1].map((index) => ({
          timestamp: new Date(at + index * 3600000).toISOString(),
          total: 3,
          error: 2,
          warn: 1,
          crit: 0,
          alert: 0,
          emerg: 0,
          info: 0,
          debug: 0,
          notice: 0,
        }))
      : []
    return route.fulfill({
      json: {
        total: 6,
        problems: 2,
        clients: 1,
        keptSince: new Date(start - 3 * 86400000).toISOString(),
        sparse: false,
        buckets,
      },
    })
  })
  return requests
}

test.describe("overview card charts", () => {
  test("follow Chart buckets", async ({ page }) => {
    const requests = await mockSeries(page)
    await openOverview(page, { range: "7d", granularity: "daily" })
    await expect(firstChart(page).locator(".recharts-area").first()).toBeVisible()
    await page.waitForLoadState("networkidle")
    expect(requests).toEqual(["access:daily", "access:daily"])
    await page.getByRole("tab", { name: "All metrics" }).click()
    const requestsRow = page.getByRole("button", { name: "Requests and geo events" })
    await expect(requestsRow).toHaveAttribute("aria-expanded", "false")
    await requestsRow.press("Enter")
    const geo = page
      .locator('[data-slot="collapsible-content"]')
      .filter({ has: page.getByText("Geo events", { exact: true }) })
    await expect(geo.locator(".recharts-area-curve")).toBeVisible()
    await requestsRow.press("Space")
    await expect(geo).toBeHidden()
    await expect(page).toHaveURL(/view=metrics/)
    await expect.poll(() => requests.length).toBe(4)
    await page.getByRole("tab", { name: "Summary", exact: true }).click()
    await expect(page.getByRole("slider", { name: "Requests by bucket" })).toBeVisible()
    await page.waitForLoadState("networkidle")
    expect([...requests].sort((a, b) => a.localeCompare(b))).toEqual([
      "access:daily",
      "access:daily",
      "geo:daily",
      "malformed:daily",
    ])
  })

  test("retries the malformed trend without losing the count or other charts", async ({ page }) => {
    let fail = true
    await page.route("**/analytics/summary?*", async (route) => {
      const response = await route.fetch()
      const json = await response.json()
      json.currentPeriod.malformedRequests = 3
      await route.fulfill({ json })
    })
    await page.route("**/analytics/malformed-time-series?*", (route) => {
      if (fail) return route.fulfill({ status: 503, json: { detail: "Unavailable" } })
      const params = new URL(route.request().url()).searchParams
      const startDate = params.get("startDate")!
      const timestamp = new Date(Math.ceil(Date.parse(startDate) / 3600000) * 3600000).toISOString()
      return route.fulfill({
        json: {
          startDate,
          endDate: params.get("endDate"),
          keptSince: startDate,
          granularity: "hourly",
          data: [{ timestamp, malformedRequests: 3 }],
        },
      })
    })
    await openOverview(page, { range: "7d", granularity: "hourly" })
    await page.getByRole("tab", { name: "All metrics" }).click()
    const row = page.getByText("Malformed requests", { exact: true }).locator("../..")
    const retry = page.getByRole("button", { name: "Retry Malformed request trend unavailable" })
    await expect(retry).toBeVisible()
    await expect(row.locator("strong")).toHaveText("3")
    await expect(row.locator("[data-chart]")).toHaveCount(0)
    await expect(firstChart(page)).toBeVisible()
    fail = false
    await retry.click()
    await expect(row.locator(".recharts-area-curve")).toBeVisible()
    await expect(retry).toHaveCount(0)
  })

  test("sweep again when Chart buckets changes the lines", async ({ page }) => {
    const requests = await mockSeries(page)
    await openOverview(page, { range: "7d" })
    const chart = firstChart(page)
    await expect(chart.locator(".recharts-area").first()).toBeVisible()
    await chart.evaluate((element: HTMLElement) => {
      element.dataset.marked = "true"
    })

    await page.getByRole("button", { name: /^Buckets/ }).click()
    await page.getByRole("menuitemradio", { name: "Daily", exact: true }).click()
    await expect.poll(() => requests.filter((request) => request.endsWith(":daily")).length).toBe(2)
    await expect
      .poll(() => chart.evaluate((element: HTMLElement) => element.dataset.marked === "true"))
      .toBe(false)
  })

  test("hovering over Traffic shows the bucket while the chart keeps drawing", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "no-preference" })
    await mockSeries(page)
    await openOverview(page, { range: "7d" })
    await page.addStyleTag({ content: ".traffic-sweep { animation-duration: 60s !important }" })
    await page.getByRole("tab", { name: "5xx", exact: true }).click()
    const chart = firstChart(page)
    const sweep = await chart
      .locator(".traffic-sweep")
      .evaluateHandle((rect) => rect.getAnimations()[0])
    const before = await sweep.evaluate((animation) => Number(animation.currentTime))
    await page.getByRole("slider", { name: "5xx by bucket" }).hover()
    await expect(page.getByText("Click to select a bucket")).toBeVisible()
    await expect
      .poll(() => sweep.evaluate((animation) => Number(animation.currentTime)))
      .toBeGreaterThan(before)
    expect(await sweep.evaluate((animation) => animation.playState)).toBe("running")
    await expect(chart.locator(".recharts-area").first()).toHaveCSS("clip-path", /-sweep/)
  })

  test("hide when Chart buckets leaves too few points to draw", async ({ page }) => {
    const requests = await mockSeries(page)
    await openOverview(page, { range: "24h", granularity: "daily" })
    await expect(page.locator('[data-slot="card"]').first()).toBeVisible()
    await page.getByRole("tab", { name: "All metrics" }).click()
    await expect(page.getByText("Malformed requests", { exact: true })).toBeVisible()
    await page.waitForLoadState("networkidle")
    await expect(page.locator('[data-slot="card"] [data-chart]')).toHaveCount(0)
    expect(requests).toEqual([])
  })

  test("previews the selected 5xx bucket without changing the global range", async ({ page }) => {
    const series: URLSearchParams[] = []
    page.on("request", (request) => {
      const url = new URL(request.url())
      if (url.pathname === "/api/v1/analytics/time-series") series.push(url.searchParams)
    })
    await mockSeries(page)
    await openOverview(page, { range: "7d" })
    await page.getByRole("tab", { name: "Requests", exact: true }).press("ArrowRight")
    await expect(page.getByRole("tab", { name: "5xx", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    const slider = page.getByRole("slider", { name: "5xx by bucket" })
    await page.keyboard.press("Tab")
    await expect(slider).toBeFocused()
    await expect(slider.locator("..")).toHaveCSS("outline-style", "solid")
    await slider.press("ArrowRight")
    await expect(slider).toHaveAttribute("aria-valuetext", /2 server errors/)
    await expect(page.getByRole("button", { name: "Show requests" })).toBeEnabled()
    const preview = page.waitForRequest((request) =>
      new URL(request.url()).searchParams.has("statusIn"),
    )
    await slider.press("Enter")
    const params = new URL((await preview).url()).searchParams
    await expect(page.getByRole("dialog", { name: "5xx responses" })).toHaveAttribute(
      "data-state",
      "open",
    )
    expect(params.getAll("statusIn")).toEqual(
      Array.from({ length: 100 }, (_, offset) => String(500 + offset)),
    )
    expect(params.has("excludeMutedIps")).toBe(false)
    expect(params.get("toTimestamp")).toMatch(/999Z$/)
    const windows = series
      .map((p) => [Date.parse(p.get("startDate")!), Date.parse(p.get("endDate")!)])
      .sort((a, b) => a[0] - b[0])
    expect(windows).toHaveLength(2)
    expect(windows[1][0] - windows[0][1]).toBe(1000)
    expect(Date.parse(params.get("fromTimestamp")!)).toBe(windows[1][0] + 3600000)
    expect(Date.parse(params.get("toTimestamp")!)).toBe(windows[1][0] + 7200000 - 1)
    await page.keyboard.press("Escape")
    await expect(slider).toBeFocused()
    expect(
      await page.evaluate(() => JSON.parse(localStorage["geometrikks-time-range"]).range),
    ).toBe("7d")
  })

  test("a slow refresh keeps the focused action and skips the next poll", async ({ page }) => {
    await login(page)
    await page.clock.install()
    await page.addInitScript(() => {
      localStorage.setItem(
        "geometrikks-time-range",
        JSON.stringify({ range: "7d", pollInterval: 5000, granularity: "auto" }),
      )
    })
    const series = await mockSeries(page)
    let requests = 0
    let release = () => {}
    const delayed = new Promise<void>((resolve) => {
      release = resolve
    })
    await page.route(
      (url) => url.pathname.replace(/\/$/, "") === "/api/v1/analytics/summary",
      async (route) => {
        const response = await route.fetch()
        const json = await response.json()
        requests++
        json.currentPeriod.totalRequests = requests * 100
        if (requests === 2) await delayed
        await route.fulfill({ json })
      },
    )
    await page.goto("/")
    const total = page.getByText("Total requests", { exact: true }).locator("..").locator("strong")
    await expect(total).toHaveText("100")
    await expect(page.getByRole("slider", { name: "Requests by bucket" })).toBeVisible()
    const errors = page.getByRole("button", { name: /^Server errors/ }).first()
    await errors.focus()
    try {
      await page.clock.fastForward(5100)
      await expect.poll(() => requests).toBe(2)
      await expect.poll(() => series.length).toBe(4)
      await page.clock.fastForward(5100)
      await expect(errors).toBeEnabled()
      await expect(errors).toBeFocused()
      await expect(page.getByText(/^Totals from /)).toHaveCount(0)
      await expect(total).toHaveText("100")
      expect(series).toHaveLength(4)
      await page.getByRole("tab", { name: "All metrics" }).click()
      await expect(page).toHaveURL(/view=metrics/)
      await page.getByRole("tab", { name: "Summary", exact: true }).click()
      await expect(page.getByRole("slider", { name: "Requests by bucket" })).toBeVisible()
      await expect(total).toHaveCount(0)
    } finally {
      release()
    }
    await expect(total).toHaveText("200")
    expect(requests).toBe(2)
    expect(series.filter((request) => request.startsWith("access:"))).toHaveLength(4)
  })

  test("multiple failures share a retry until only the comparison is missing", async ({ page }) => {
    const series = await mockSeries(page)
    let failTotals = true
    let failComparison = true
    await page.route("**/analytics/summary?*", (route) =>
      failTotals ? route.fulfill({ status: 503, json: {} }) : route.continue(),
    )
    await page.route("**/analytics/time-series?*", (route) => {
      const end = new URL(route.request().url()).searchParams.get("endDate")!
      return failComparison && Date.parse(end) < Date.now() - 6 * 86400000
        ? route.fulfill({ status: 503, json: {} })
        : route.fallback()
    })
    await openOverview(page, { range: "7d" })
    const notice = page.getByRole("region", { name: "Overview availability" })
    const retryAll = notice.getByRole("button", { name: "Retry all" })
    await expect(retryAll).toBeVisible()
    await notice.getByRole("button", { name: "Details" }).click()
    await expect(notice.getByText(/Previous period/)).toBeVisible()
    await expect(notice.getByText(/Error rates and response times/)).toBeVisible()
    const plot = page.getByRole("slider", { name: "Requests by bucket" })
    await expect(plot).toBeVisible()
    failTotals = false
    await retryAll.focus()
    await retryAll.press("Enter")
    const retry = page.getByRole("button", { name: "Retry Comparison unavailable" })
    await expect(retry).toBeFocused()
    await expect(notice).toHaveCount(0)
    await expect(page.getByText("Overview updated")).toHaveCount(0)
    await expect(page.getByRole("button", { name: /^Server errors/ }).first()).toBeEnabled()
    expect(series).toHaveLength(1)
    failComparison = false
    await retry.click()
    await expect(retry).toHaveCount(0)
    await expect(plot).toBeVisible()
    expect(series).toHaveLength(2)
  })

  test("a failed retry keeps the notice open and focused without saved readings", async ({
    page,
  }) => {
    await mockSeries(page)
    let attempts = 0
    await page.route("**/api/v1/error-logs/status", (route) => {
      attempts++
      return route.fulfill({ status: 503, json: {} })
    })
    await page.route("**/analytics/summary?*", (route) => route.fulfill({ status: 503, json: {} }))
    await openOverview(page, { range: "7d" })
    const notice = page.getByRole("region", { name: "Overview availability" })
    const details = notice.getByRole("button", { name: "Details" })
    await details.click()
    const before = attempts
    const retry = notice.getByRole("button", { name: "Retry all" })
    await retry.press("Enter")
    await expect.poll(() => attempts).toBeGreaterThan(before)
    await expect(retry).toBeEnabled()
    await expect(retry).toBeFocused()
    await expect(details).toHaveAttribute("aria-expanded", "true")
  })

  test("a failed totals refresh offers Retry while the comparison is still loading", async ({
    page,
  }) => {
    await mockSeries(page)
    await openOverview(page, { range: "7d" })
    const errors = page.getByRole("button", { name: /^Server errors/ }).first()
    await expect(errors).toBeEnabled()
    const refresh = page.getByRole("button", { name: "Refresh data" })
    await expect(refresh).toBeEnabled()
    let release = () => {}
    const delayed = new Promise<void>((resolve) => {
      release = resolve
    })
    let waiting = false
    let fail = true
    await page.route(
      (url) =>
        url.pathname.endsWith("/analytics/time-series") &&
        Date.parse(url.searchParams.get("endDate")!) < Date.now() - 6 * 86400000,
      async (route) => {
        waiting = true
        await delayed
        await route.fallback()
      },
    )
    await page.route(
      (url) => url.pathname.endsWith("/analytics/summary"),
      (route) =>
        fail ? route.fulfill({ status: 503, json: { detail: "Unavailable" } }) : route.continue(),
    )
    try {
      await refresh.click()
      await expect.poll(() => waiting).toBe(true)
      const retry = page.getByRole("button", { name: "Retry Could not update traffic totals" })
      await expect(retry).toBeVisible()
      await expect(errors).toBeDisabled()
      await expect(page.getByText(/^Totals from /)).toBeVisible()
      fail = false
      await retry.click()
      await expect(retry).toHaveCount(0)
      await expect(errors).toBeEnabled()
    } finally {
      release()
    }
  })

  test("remembers the error line switch and includes the selected hour in the Requests readout", async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date("2026-12-14T10:00:00Z"))
    await mockSeries(page)
    const reads = await mockErrorTraffic(page)
    await openOverview(page, { range: "24h", granularity: "hourly" })
    const slider = page.getByRole("slider", { name: "Requests by bucket" })
    const toggle = page.getByRole("switch", { name: "Show error log lines" })
    await expect(toggle).toBeChecked()
    await slider.focus()
    await expect(slider).toHaveAttribute("aria-valuetext", /3 error lines/)
    await toggle.click()
    await expect(slider).not.toHaveAttribute("aria-valuetext", /error lines/)
    await page.reload()
    await expect(toggle).not.toBeChecked()
    await expect(page.getByRole("button", { name: "6 Error log lines" })).toBeVisible()
    expect(reads.at(-1)?.has("granularity")).toBe(false)
    await toggle.press("Space")
    await slider.focus()
    await expect(slider).toHaveAttribute("aria-valuetext", /3 error lines/)
    await page.getByRole("button", { name: "Clear", exact: true }).click()
    await expect(slider).toBeFocused()
    await expect(page.getByRole("button", { name: "Show requests" })).toHaveCount(0)
    await slider.press("ArrowRight")
    await expect(slider).toHaveAttribute("aria-valuetext", /101 requests/)
    await page.getByRole("tab", { name: "5xx", exact: true }).click()
    await expect(toggle).toHaveCount(0)
  })

  test("keeps the selected error bucket visible when the pointer moves", async ({ page }) => {
    await page.clock.setFixedTime(new Date("2026-12-14T10:00:00Z"))
    await mockErrorTraffic(page)
    await openOverview(page, { range: "24h", granularity: "hourly" })
    await page.getByRole("tab", { name: "Error logs", exact: true }).click()
    const slider = page.getByRole("slider", { name: "Error log lines by bucket" })
    await expect(slider).toBeVisible()
    const hour = (await slider.boundingBox())!.width / 24
    const show = page.getByRole("button", { name: "Show lines" })
    await slider.click({ position: { x: hour / 2, y: 40 } })
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(show).toBeVisible()
    await expect(slider.locator("..")).toHaveCSS("outline-style", "none")
    await slider.hover({ position: { x: hour * 1.5, y: 40 } })
    await expect(slider).toHaveValue("0")
    await expect(show).toBeVisible()
    await slider.press("Enter")
    const sheet = page.getByRole("dialog", { name: "Error log lines" })
    await expect(sheet).toHaveAttribute("data-state", "open")
    await page.keyboard.press("Escape")
    await expect(slider).toBeFocused()
    await slider.hover({ position: { x: hour * 1.75, y: 40 } })
    await expect(show).toBeVisible()
    await slider.press("Escape")
    await expect(show).toHaveCount(0)
    await expect(slider.locator("..")).toHaveCSS("outline-style", "solid")
    await slider.hover({ position: { x: hour * 1.5, y: 40 } })
    await expect(slider).toHaveValue("1")
    await expect(page.getByText("Click to select a bucket")).toBeVisible()
    await slider.click({ position: { x: hour * 1.5, y: 40 } })
    await expect(show).toBeVisible()
    await slider.click({ position: { x: hour / 2, y: 40 } })
    await expect(slider).toHaveValue("0")
    await expect(show).toBeVisible()
    await slider.click({ position: { x: hour / 3, y: 40 } })
    await expect(show).toHaveCount(0)
  })

  test("keeps the comparison visible and catches up after a slow error log refresh", async ({
    page,
  }) => {
    await login(page)
    await page.clock.install()
    await page.addInitScript(() => {
      localStorage.setItem("geometrikks-overview-request-errors", "false")
      localStorage.setItem(
        "geometrikks-time-range",
        JSON.stringify({ range: "24h", pollInterval: 5000, granularity: "hourly" }),
      )
    })
    const starts: number[] = []
    let comparisons = 0
    let release = () => {}
    const delayed = new Promise<void>((resolve) => {
      release = resolve
    })
    await mockErrorTraffic(page, async (params) => {
      if (params.get("distinct") === "true") starts.push(Date.parse(params.get("fromTimestamp")!))
      else if (params.has("granularity") && ++comparisons === 2) await delayed
    })
    await page.goto("/")
    await page.getByRole("tab", { name: "Error logs", exact: true }).click()
    const slider = page.getByRole("slider", { name: "Error log lines by bucket" })
    await slider.focus()
    const legend = page.getByText("Previous period", { exact: true })
    await expect(legend).toBeVisible()
    try {
      await page.clock.fastForward(5100)
      await expect.poll(() => comparisons).toBe(2)
      await page.clock.fastForward(5100)
      await expect(legend).toBeVisible()
      await expect(slider).toBeFocused()
      expect(starts).toHaveLength(2)
    } finally {
      release()
    }
    await expect.poll(() => comparisons).toBe(3)
    expect(starts[2]).toBeGreaterThan(starts[1])
    await expect(legend).toBeVisible()
    await expect(slider).toBeFocused()
  })

  test.describe("on a phone", () => {
    test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

    test("tapping an error bucket shows its levels before opening the matching lines", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 690 })
      await page.clock.setFixedTime(new Date("2026-12-14T10:00:00Z"))
      await mockSeries(page)
      const requests = await mockErrorTraffic(page)
      await page.route("**/api/v1/error-logs?*", (route) => {
        const from = new URL(route.request().url()).searchParams.get("fromTimestamp")
        return route.fulfill({
          json: {
            items: [
              {
                id: 7,
                timestamp: from,
                level: "error",
                message: "Connection refused",
                host: "example.test",
              },
            ],
            total: 1,
          },
        })
      })
      await openOverview(page, { range: "24h", granularity: "hourly" })
      const count = page.getByRole("button", { name: "6 Error log lines" })
      await expect(count).toBeVisible()
      expect(requests.map((params) => params.get("granularity"))).toEqual(["hourly"])
      const toggle = page.getByRole("switch", { name: "Show error log lines" })
      await toggle.tap()
      await expect(toggle).not.toBeChecked()
      await expect
        .poll(() => requests.map((params) => params.get("granularity")))
        .toEqual(["hourly", null])
      await expect(count).toBeVisible()
      await count.tap()
      const slider = page.getByRole("slider", { name: "Error log lines by bucket" })
      await expect(slider).toBeVisible()
      const start = Date.parse(requests[0].get("fromTimestamp")!)
      const firstHour = Math.ceil(start / 3600000) * 3600000
      const width = (await slider.boundingBox())!.width
      const position = { x: (width * (firstHour + 1800000 - start)) / 86400000, y: 40 }
      await slider.tap({ position })
      await expect(slider).toHaveAttribute("aria-valuetext", /error 2 · warn 1/)
      await expect(slider.locator("..")).toHaveCSS("outline-style", "none")
      const show = page.getByRole("button", { name: "Show lines" })
      await expect(show).toBeVisible()
      await slider.tap({ position })
      await expect(page.getByRole("dialog")).toHaveCount(0)
      await expect(show).toHaveCount(0)
      await slider.tap({ position })
      await expect(show).toBeVisible()
      await page.getByRole("button", { name: "Clear", exact: true }).tap()
      await expect(show).toHaveCount(0)
      await slider.tap({ position })
      const read = page.waitForRequest(
        (req) => new URL(req.url()).pathname === "/api/v1/error-logs",
      )
      await show.tap()
      const params = new URL((await read).url()).searchParams
      expect(params.get("fromTimestamp")).toBe(new Date(firstHour).toISOString())
      expect(params.get("toTimestamp")).toBe(
        new Date(firstHour + 3599999).toISOString().replace("Z", "999Z"),
      )
      const sheet = page.getByRole("dialog", { name: "Error log lines" })
      const all = sheet.getByRole("button", { name: "View all 1 in Error Logs" })
      const window = { from: params.get("fromTimestamp"), to: params.get("toTimestamp") }
      const checkLines = async () => {
        await expect(page).toHaveURL(/\/error-logs\?/)
        const search = new URL(page.url()).searchParams
        expect(search.get("tab")).toBe("lines")
        expect(JSON.parse(search.get("logWindow")!)).toEqual(window)
        return search
      }
      await all.tap()
      expect((await checkLines()).has("record")).toBe(false)
      await page.goBack()
      await expect(all).toBeFocused()
      const row = sheet.getByRole("button", { name: /Connection refused/ })
      await row.tap()
      const search = await checkLines()
      expect(search.get("record")).toBe("7")
      expect(search.get("at")).toBe(window.from)
      await page.goBack()
      await expect(row).toBeFocused()
      await page.reload()
      await expect(all).toBeVisible()
      await page.goBack()
      await expect(show).toBeFocused()
      await expect(slider).toHaveValue("0")
    })

    test("loads origins near the screen and keeps the snapshot through automatic refresh", async ({
      page,
    }) => {
      await page.setViewportSize({ width: 320, height: 460 })
      await login(page)
      await page.clock.install()
      await page.addInitScript(() => {
        localStorage.setItem(
          "geometrikks-time-range",
          JSON.stringify({ range: "7d", pollInterval: 5000, granularity: "auto" }),
        )
      })
      const series = await mockSeries(page)
      const reads: string[] = []
      let unavailable = false
      await page.route(/\/geo-locations\/(traffic-origins|geojson)\?/, async (route) => {
        reads.push(new URL(route.request().url()).pathname)
        if (unavailable) {
          await route.fulfill({ status: 503, json: { detail: "Unavailable" } })
          return
        }
        await route.fulfill({
          json: {
            points: [[10, 60]],
            events: 100,
            countries: 5,
            topCountries: [{ countryName: "Norway", countryCode: "NO", eventCount: 40 }],
          },
        })
      })
      await page.goto("/")
      await expect(page.getByRole("slider", { name: "Requests by bucket" })).toBeVisible()
      expect(reads).toEqual([])
      await page.getByRole("heading", { name: "Traffic origins" }).scrollIntoViewIfNeeded()
      const country = page.getByRole("link", { name: /Norway/ })
      await expect(country).toContainText("40%")
      await page.clock.fastForward(5100)
      await expect.poll(() => series.length).toBeGreaterThan(2)
      const path = "/api/v1/geo-locations/traffic-origins"
      expect(reads).toEqual([path])
      unavailable = true
      await page.getByRole("button", { name: "Refresh data" }).tap()
      const retry = page.getByRole("button", { name: "Retry Could not update traffic origins" })
      await expect(retry).toBeVisible()
      await expect(page.getByText(/^Last available snapshot at/)).toBeVisible()
      await expect(country).toContainText("40%")
      await expect(country).toBeDisabled()
      const beforeReturn = reads.length
      await page.getByRole("tab", { name: "All metrics" }).tap()
      await page.getByRole("tab", { name: "Summary" }).tap()
      await page.getByRole("heading", { name: "Traffic origins" }).scrollIntoViewIfNeeded()
      await expect(country).toContainText("40%")
      await expect(country).toBeDisabled()
      // Returning to Summary starts a read and one automatic retry. Either can remove the button before the tap.
      await expect.poll(() => reads.length).toBe(beforeReturn + 2)
      await expect(retry).toBeVisible()
      unavailable = false
      await retry.tap()
      await expect(country).toHaveAttribute("href", /geo-logs/)
      expect(new Set(reads)).toEqual(new Set([path]))
    })

    test("returns focus to Charts and keeps the last response in reach", async ({ page }) => {
      await page.setViewportSize({ width: 320, height: 690 })
      await mockSeries(page)
      await openOverview(page, { range: "7d" })
      const charts = page.getByRole("button", { name: "Charts", exact: true })
      await charts.tap()
      await expect(page.getByRole("dialog", { name: "Time range and refresh" })).toBeVisible()
      await page.keyboard.press("Escape")
      await expect(charts).toBeFocused()
      await page.getByRole("button", { name: /5xx Server errors/ }).tap()
      await expect(page.getByRole("dialog", { name: "5xx responses" })).toBeVisible()
      await page.goBack()
      await expect(page.getByRole("dialog", { name: "5xx responses" })).toHaveCount(0)
      await expect(charts).toBeVisible()
    })
    test("offers Chart buckets in the range drawer", async ({ page }) => {
      await mockSeries(page)
      await openOverview(page, { range: "7d" })
      await page
        .locator("header")
        .first()
        .getByRole("button", { name: /^Time range and refresh/ })
        .tap()
      await expect(
        page
          .getByRole("dialog", { name: "Time range and refresh" })
          .getByRole("radiogroup", { name: "Chart buckets" }),
      ).toBeVisible()
    })
  })
})

test("Summary shows list matches independently and opens the IP inspector on a phone", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const ip = "192.0.2.26"
  const reads: URL[] = []
  const external: string[] = []
  await page.route("**/api/v1/system/about", async (route) => {
    const json = await (await route.fetch()).json()
    json.dropEnabled = false
    json.dropLists = null
    json.abuseipdbBlacklist = null
    await route.fulfill({ json })
  })
  await page.route("**/api/v1/abuseipdb/status", (route) =>
    route.fulfill({
      json: {
        enabled: false,
        reportingEnabled: false,
        blacklistEnabled: true,
        checks: null,
        reports: null,
      },
    }),
  )
  await page.route(/\/abuseipdb\/(check|report)/, async (route) => {
    external.push(route.request().url())
    await route.abort()
  })
  await page.route("**/analytics/threat-intelligence?*", async (route) => {
    reads.push(new URL(route.request().url()))
    await route.fulfill({
      json: {
        drop: null,
        abuseipdb: {
          ips: 1,
          requests: 13,
          networks: null,
          clients: [{ ip, requests: 13, network: null }],
        },
      },
    })
  })
  await openOverview(page, { range: "7d" })
  const panel = page.locator('[data-slot="card"]').filter({ hasText: "Threat intelligence" })
  const source = panel.getByRole("button", { name: /AbuseIPDB blacklist/ })
  await expect(source).toContainText("13 requests")
  await expect(panel).toHaveCount(1)
  await expect(panel).not.toContainText("Spamhaus")
  expect(reads).toHaveLength(1)
  const params = reads[0].searchParams
  expect(Date.parse(params.get("endDate")!) - Date.parse(params.get("startDate")!)).toBe(
    7 * 86400000,
  )
  expect(params.has("excludeMutedIps")).toBe(false)
  await source.click()
  await panel.getByRole("button", { name: /Inspect 192\.0\.2\.26/ }).click()
  await expect(page).toHaveURL(/inspect=192\.0\.2\.26/)
  expect(external).toEqual([])
})

test("All metrics keeps the last network reading across tab switches after a failed refresh", async ({
  page,
}) => {
  let failed = false
  await page.route("**/analytics/top-asns?*", (route) =>
    route.fulfill(
      failed
        ? { status: 503, json: {} }
        : {
            json: {
              totalRequests: 100,
              categories: [{ category: "hosting", hits: 100 }],
              items: [{ organization: "Demo network", asn: 64496, hits: 40 }],
            },
          },
    ),
  )
  await openOverview(page, { range: "24h" })
  const metrics = page.getByRole("tab", { name: "All metrics" })
  await metrics.click()
  const network = page.getByText("Demo network", { exact: true })
  await expect(network).toBeVisible()
  failed = true
  await page.getByRole("button", { name: "Refresh data", exact: true }).click()
  const stamp = page.getByText(/^As of /)
  await expect(stamp).toBeVisible()
  const before = await stamp.innerText()
  await page.getByRole("tab", { name: "Summary", exact: true }).click()
  await expect(network).toHaveCount(0)
  await metrics.click()
  await expect(network).toBeVisible()
  await expect(stamp).toHaveText(before)
  failed = false
  await page.getByRole("button", { name: "Retry Could not update network statistics" }).click()
  await expect(stamp).toHaveCount(0)
  await expect(network).toBeVisible()
})

test("Unavailable list metadata and a failed refresh keep the last DROP count until recovery", async ({
  page,
}) => {
  let failed = false
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let recovering = false
  await page.route("**/api/v1/system/about", async (route) => {
    const json = await (await route.fetch()).json()
    await route.fulfill({
      json: { ...json, dropLists: null, dropEnabled: true, abuseipdbBlacklist: null },
    })
  })
  await page.route("**/api/v1/abuseipdb/status", (route) =>
    route.fulfill({
      json: {
        enabled: false,
        reportingEnabled: false,
        blacklistEnabled: false,
        checks: null,
        reports: null,
      },
    }),
  )
  await page.route("**/analytics/threat-intelligence?*", async (route) => {
    if (failed) {
      await route.fulfill({ status: 503, json: { detail: "Unavailable" } })
      return
    }
    if (recovering) await held
    const requests = recovering ? 17 : 12
    await route.fulfill({
      json: {
        drop: {
          ips: 1,
          requests,
          networks: 1,
          clients: [{ ip: "192.0.2.26", network: "192.0.2.0/24", requests }],
        },
        abuseipdb: null,
      },
    })
  })
  await openOverview(page, { range: "24h" })
  const panel = page.locator('[data-slot="card"]').filter({ hasText: "Threat intelligence" })
  const source = panel.getByRole("button", { name: /Spamhaus DROP/ })
  await expect(source).toContainText("12 requests")
  const refresh = page.getByRole("button", { name: "Refresh data" })
  failed = true
  await refresh.click()
  await expect(panel).toContainText("Last available data")
  failed = false
  recovering = true
  try {
    const request = page.waitForRequest("**/analytics/threat-intelligence?*")
    await refresh.click()
    await request
    await expect(source).toHaveCount(0)
    await expect(panel).toContainText("12 requests")
    await expect(panel).toContainText("Last available data")
  } finally {
    release()
  }
  await expect(source).toContainText("17 requests")

  failed = true
  await refresh.click()
  const stamp = panel.getByText(/^Last available data at/)
  await expect(stamp).toBeVisible()
  const before = await stamp.innerText()
  await page.getByRole("tab", { name: "All metrics" }).click()
  await expect(panel).toHaveCount(0)
  await page.getByRole("tab", { name: "Summary", exact: true }).click()
  await expect(panel).toContainText("17 requests")
  await expect(stamp).toHaveText(before)
  await expect(source).toHaveCount(0)
})

test("Threat intelligence filters the busiest IPs without double-counting shared requests", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route("**/api/v1/system/about", async (route) => {
    const json = await (await route.fetch()).json()
    await route.fulfill({ json: { ...json, dropEnabled: true } })
  })
  await page.route("**/api/v1/abuseipdb/status", (route) =>
    route.fulfill({
      json: {
        enabled: false,
        reportingEnabled: false,
        blacklistEnabled: true,
        checks: null,
        reports: null,
      },
    }),
  )
  const shared = { ip: "192.0.2.26", network: "192.0.2.0/24", requests: 17 }
  const drop = { ip: "192.0.2.50", network: shared.network, requests: 9 }
  const abuse = { ip: "203.0.113.81", network: null, requests: 10 }
  let reads = 0
  await page.route("**/analytics/threat-intelligence?*", (route) => {
    reads++
    return route.fulfill({
      json: {
        drop: { ips: 2, networks: 1, requests: 26, clients: [shared, drop] },
        abuseipdb: {
          ips: 2,
          networks: null,
          requests: 27,
          clients: [{ ...shared, network: null }, abuse],
        },
        groups: {
          dropOnly: { ips: 1, networks: 1, requests: 9, clients: [drop] },
          both: { ips: 1, networks: 1, requests: 17, clients: [shared] },
          abuseipdbOnly: { ips: 1, networks: null, requests: 10, clients: [abuse] },
        },
      },
    })
  })
  const lists: string[] = []
  page.on("request", (request) => {
    if (/\/api\/v1\/(drop\/lists|abuseipdb\/blacklist)$/.test(new URL(request.url()).pathname))
      lists.push(request.url())
  })
  await openOverview(page, { range: "24h" })
  const panel = page.locator('[data-slot="card"]').filter({ hasText: "Threat intelligence" })
  const tabs = panel.getByRole("tablist")
  const show = panel.getByRole("button", { name: "Show busiest IPs" })
  const groups = panel.getByRole("group", { name: "Filter IPs by list membership" })
  const [dropShare, bothShare, abuseShare] = await page.evaluate(() =>
    [25, 47.22, 27.78].map((percent) => percent.toLocaleString() + "%"),
  )
  await expect(groups.getByRole("button")).toContainText([dropShare, bothShare, abuseShare])
  await expect(show).toHaveAttribute("aria-expanded", "false")
  await expect(tabs).toBeHidden()
  await show.click()
  await expect(panel.getByRole("tab", { name: "All" })).toHaveAttribute("aria-selected", "true")
  await panel.getByRole("button", { name: "Busiest IPs", exact: true }).click()
  await page.setViewportSize({ width: 375, height: 812 })
  await expect(show).toBeVisible()
  await expect(tabs).toBeHidden()
  await panel
    .getByRole("button", {
      name: `Both lists, ${bothShare} of matched requests, 17 requests, 1 IP`,
    })
    .click()
  await expect(panel.getByRole("tab", { name: "Both" })).toHaveAttribute("aria-selected", "true")
  await expect(panel).toContainText(`${bothShare} of matched requests`)
  await expect(panel).not.toContainText(drop.ip)
  await panel.getByRole("tab", { name: "All" }).click()
  await expect(panel).toContainText("17 of 36 requests matched both lists.")
  const rows = panel
    .getByRole("button", { name: /requests$/ })
    .filter({ hasText: /192\.0\.2|203\.0\.113/ })
  await expect(rows).toHaveCount(3)
  await expect(rows.first()).toContainText(shared.ip)
  await panel.getByRole("button", { name: "Sort shown IPs by fewest requests" }).click()
  await expect(rows.first()).toContainText(drop.ip)
  await rows.last().click()
  await expect(panel).toContainText(shared.network)
  expect(reads).toBe(1)
  expect(lists).toEqual([])
  await panel.getByRole("button", { name: /Inspect 192\.0\.2\.26/ }).click()
  await expect(page).toHaveURL(/inspect=192\.0\.2\.26/)
})
