import { expect, test, type Page } from "@playwright/test"
import type { AccessLog } from "../../resources/lib/api"

test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } })

const HOUR_MS = 3_600_000
const PER_HOUR = 10

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
}

function row(index: number, timestamp: string): AccessLog {
  return {
    id: index + 1,
    timestamp,
    ipAddress: `192.0.2.${index % 250}`,
    remoteUser: null,
    method: "GET",
    url: `/request/${index}`,
    httpVersion: "HTTP/2",
    statusCode: 200,
    bytesSent: 100,
    referrer: null,
    userAgent: null,
    requestTime: 10,
    upstreamResponseTime: null,
    host: "example.test",
    server: null,
    logFormat: null,
    connection: null,
    countryCode: "NO",
    countryName: "Norway",
    city: "Oslo",
    autonomousSystemNumber: null,
    autonomousSystemOrganization: null,
  }
}

/** Hours from the one holding `from` through `to`. */
function hours(from: number, to: number) {
  const first = Math.floor(from / HOUR_MS) * HOUR_MS
  return Array.from(
    { length: Math.floor((to - first) / HOUR_MS) + 1 },
    (_, i) => first + i * HOUR_MS,
  )
}

/**
 * The list and the timeline over the same mocked hours, so their totals agree
 * as the server's do. Rows sit a second apart back from the range's end, so the first stays in the newest hour.
 */
async function mockTraffic(page: Page, extraFirstHour = 0) {
  const timeline: URL[] = []
  const list: URL[] = []
  const range = (url: URL) => ({
    from: Date.parse(url.searchParams.get("fromTimestamp") ?? ""),
    to: Date.parse(url.searchParams.get("toTimestamp") ?? ""),
  })
  await page.route(
    (url) => url.pathname === "/api/v1/access-logs/timeline",
    async (route) => {
      const url = new URL(route.request().url())
      timeline.push(url)
      const { from, to } = range(url)
      await route.fulfill({
        json: {
          granularity: "hourly",
          startDate: new Date(from).toISOString(),
          endDate: new Date(to).toISOString(),
          buckets: hours(from, to).map((ms, index) => {
            const totalRequests = PER_HOUR + (index === 0 ? extraFirstHour : 0)
            return {
              timestamp: new Date(ms).toISOString(),
              totalRequests,
              status2xx: totalRequests - 2,
              status3xx: 0,
              status4xx: 2,
              status5xx: 0,
            }
          }),
        },
      })
    },
  )
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
    async (route) => {
      const url = new URL(route.request().url())
      list.push(url)
      const { from, to } = range(url)
      const size = Number(url.searchParams.get("pageSize") ?? 50)
      const items = Array.from({ length: size }, (_, i) =>
        row(i, new Date(to - (i + 1) * 1_000).toISOString()),
      )
      const total = hours(from, to).length * PER_HOUR + extraFirstHour
      await route.fulfill({ json: { items, total, limit: size, offset: 0 } })
    },
  )
  await page.route(
    (url) => /^\/api\/v1\/access-logs\/\d+$/.test(url.pathname),
    async (route) => {
      const url = new URL(route.request().url())
      const id = Number(url.pathname.split("/").pop())
      await route.fulfill({ json: row(id - 1, url.searchParams.get("at") ?? "") })
    },
  )
  return { timeline, list }
}

const strip = (page: Page) => page.locator('[data-slot="log-timeline"]')
const chart = (page: Page) => strip(page).getByRole("application")
const rangeButton = (page: Page) => page.locator('button[aria-label^="Time range"]').first()

async function stripReady(page: Page) {
  await expect(strip(page).locator(".recharts-bar path").first()).toBeVisible()
  await page.waitForLoadState("networkidle")
}

/** Where a fraction of the way across the chart's bars sits on screen. */
async function across(page: Page, fraction: number) {
  const box = await chart(page).boundingBox()
  if (!box) throw new Error("no chart")
  return { x: box.x + box.width * fraction, y: box.y + 20 }
}

test.beforeEach(async ({ page }) => {
  await login(page)
  await page.addInitScript(() => {
    localStorage.setItem(
      "geometrikks-time-range",
      JSON.stringify({ range: "7d", pollInterval: 0, granularity: "auto" }),
    )
  })
})

test("the timeline asks for the rows' window and filters, and its total is theirs", async ({
  page,
}) => {
  const { timeline, list } = await mockTraffic(page)
  await page.goto('/access-logs?q="php"&status=[503]&method=["POST"]')
  await stripReady(page)
  const sent = (url: URL) => {
    const params = new URLSearchParams(url.search)
    for (const key of ["currentPage", "pageSize", "orderBy", "sortOrder", "tz"]) params.delete(key)
    params.sort()
    return params.toString()
  }
  expect(sent(timeline.at(-1)!)).toBe(sent(list.at(-1)!))
  const total = (await page.locator("footer").last().innerText()).match(/^([\d,]+) rows/)?.[1]
  await expect(strip(page)).toContainText(`${total} requests`)
})

test("changing buckets keeps the list and its exact window", async ({ page }) => {
  const { timeline, list } = await mockTraffic(page)
  await page.goto("/access-logs")
  await stripReady(page)
  const count = list.length
  const original = timeline.at(-1)!
  const menu = strip(page).getByRole("button", { name: /^Buckets/ })
  for (const label of ["Daily", "Hourly"]) {
    await menu.click()
    await page.getByRole("menuitemradio", { name: label }).click()
    const expected = new URL(original)
    expected.searchParams.set("granularity", label.toLowerCase())
    await expect
      .poll(() => timeline.at(-1)?.searchParams.get("granularity"))
      .toBe(label.toLowerCase())
    expect(Object.fromEntries(timeline.at(-1)!.searchParams)).toEqual(
      Object.fromEntries(expected.searchParams),
    )
  }
  expect(list).toHaveLength(count)
})

test("a drag zooms, the rows start over at page 1, and Zoom out goes back", async ({ page }) => {
  await mockTraffic(page)
  await page.goto("/access-logs?page=2")
  await stripReady(page)
  await expect(rangeButton(page)).toContainText("Last 7 days")
  const from = await across(page, 0.3)
  const to = await across(page, 0.4)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(to.x, to.y, { steps: 8 })
  await expect(strip(page)).toContainText(/ to .* · \d+ hours/)
  await page.mouse.up()
  await expect(rangeButton(page)).not.toContainText("Last 7 days")
  expect(new URL(page.url()).searchParams.get("page")).toBeNull()
  await strip(page)
    .getByRole("button", { name: /Zoom out/ })
    .click()
  await expect(rangeButton(page)).toContainText("Last 7 days")
  await expect(strip(page).getByRole("button", { name: /Zoom out/ })).toHaveCount(0)
})

test("a linked interval zooms independently of the dashboard range", async ({ page }) => {
  await mockTraffic(page)
  const end = Math.floor(Date.now() / HOUR_MS) * HOUR_MS
  const window = {
    from: new Date(end - 12 * HOUR_MS).toISOString(),
    to: new Date(end - 1).toISOString().replace("Z", "999Z"),
  }
  await page.goto("/access-logs?" + new URLSearchParams({ logWindow: JSON.stringify(window) }))
  await stripReady(page)
  const at = await across(page, 0.5)
  await page.mouse.click(at.x, at.y)
  const zoomOut = strip(page).getByRole("button", { name: /Zoom out/ })
  await expect(zoomOut).toBeVisible()
  const bounds = () => JSON.parse(new URL(page.url()).searchParams.get("logWindow") ?? "null")
  expect(bounds().from).not.toBe(window.from)
  expect(bounds().to).toMatch(/59:59\.999999Z$/)
  await page.reload()
  await zoomOut.click()
  await expect.poll(bounds).toEqual(window)
  await page.getByRole("button", { name: /Clear time filter/ }).click()
  await expect(rangeButton(page)).toContainText("Last 7 days")
})

test("a click on a bar zooms to that hour", async ({ page }) => {
  const { timeline } = await mockTraffic(page)
  await page.goto("/access-logs")
  await stripReady(page)
  const before = timeline.length
  const at = await across(page, 0.5)
  await page.mouse.click(at.x, at.y)
  await expect(strip(page).getByRole("button", { name: /Zoom out/ })).toBeVisible()
  await expect.poll(() => timeline.length).toBeGreaterThan(before)
  const last = timeline.at(-1)!
  const span =
    Date.parse(last.searchParams.get("toTimestamp")!) -
    Date.parse(last.searchParams.get("fromTimestamp")!)
  expect(span).toBe(HOUR_MS - 1)
})

test("the Timeline switch folds the strip, and the page remembers it", async ({ page }) => {
  await mockTraffic(page)
  await page.goto("/access-logs")
  await stripReady(page)
  const toggle = page.getByRole("switch", { name: "Timeline" })
  await toggle.click()
  await expect(strip(page)).toHaveCount(0)
  await page.reload()
  await expect(page.locator("table tr[data-index]").first()).toBeVisible()
  await expect(strip(page)).toHaveCount(0)
  await expect(page.getByRole("switch", { name: "Timeline" })).not.toBeChecked()
})

test("a spike fits in the area chart with room for its hover marker", async ({ page }) => {
  await mockTraffic(page, 1000)
  await page.goto("/access-logs")
  await stripReady(page)
  await strip(page)
    .getByRole("button", { name: /^Chart options/ })
    .click()
  await page.getByRole("menuitemradio", { name: "Area", exact: true }).click()
  const curve = strip(page).locator("path.recharts-area-curve").first()
  await expect(curve).toHaveAttribute("d", /^M.+C/)
  expect(await curve.evaluate((path: SVGPathElement) => path.getBBox().y)).toBeGreaterThan(5)
})

test("the timeline remembers lines across a reload and a zoom to one hour", async ({ page }) => {
  await mockTraffic(page)
  await page.goto("/access-logs")
  await stripReady(page)
  const menu = strip(page).getByRole("button", { name: /^Chart options/ })
  const lines = strip(page).locator(".recharts-line-curve")
  await menu.click()
  await page.getByRole("menuitemradio", { name: "Lines", exact: true }).click()
  await expect(lines).toHaveCount(2)
  await page.reload()
  await expect(lines.first()).toHaveAttribute("d", /^M.+C/)
  const at = await across(page, 0.5)
  await page.mouse.click(at.x, at.y)
  await expect(strip(page).locator('.recharts-bar[data-bar-count="1"]').first()).toBeVisible()
  await strip(page)
    .getByRole("button", { name: /Zoom out/ })
    .click()
  await expect(lines.first()).toHaveAttribute("d", /^M.+C/)
  await menu.click()
  await page.getByRole("menuitemradio", { name: "Area", exact: true }).click()
  await expect(strip(page).locator(".recharts-area-area").first()).toHaveAttribute(
    "fill-opacity",
    "0.25",
  )
  await menu.click()
  await page.getByRole("menuitemradio", { name: "Stacked bars" }).click()
  await expect(strip(page).locator(".recharts-bar path").first()).toBeVisible()
})

test("arrow keys read the hours, and J still moves through the rows", async ({ page }) => {
  await mockTraffic(page)
  await page.goto("/access-logs")
  await stripReady(page)
  await chart(page).focus()
  await page.keyboard.press("ArrowLeft")
  await expect(strip(page).locator('[aria-live="polite"]')).toContainText(`${PER_HOUR} requests`)
  await page.keyboard.press("j")
  await expect
    .poll(() => page.evaluate(() => document.activeElement?.getAttribute("data-index") ?? null))
    .toBe("0")
})

test.describe("with a record docked", () => {
  test.use({ viewport: { width: 1700, height: 950 } })

  test("a zoom keeps a record inside the new range and closes one outside it", async ({ page }) => {
    await mockTraffic(page)
    await page.goto("/access-logs")
    await stripReady(page)
    await page.locator("table tr[data-index]").first().click()
    await expect(page).toHaveURL(/record=1/)
    // The newest hour holds the first row.
    const newest = await across(page, 0.998)
    await page.mouse.click(newest.x, newest.y)
    await expect(strip(page).getByRole("button", { name: /Zoom out/ })).toBeVisible()
    await expect(page).toHaveURL(/record=1/)
    await strip(page)
      .getByRole("button", { name: /Zoom out/ })
      .click()
    await expect(rangeButton(page)).toContainText("Last 7 days")
    const oldest = await across(page, 0.01)
    await page.mouse.click(oldest.x, oldest.y)
    await expect(strip(page).getByRole("button", { name: /Zoom out/ })).toBeVisible()
    await expect(page).not.toHaveURL(/record=/)
  })
})

test.describe("a linked day on a phone", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    isMobile: true,
    hasTouch: true,
    locale: "nb-NO",
    timezoneId: "Europe/Oslo",
  })

  test("editing a linked status in Filters keeps the selected day across a clock change", async ({
    page,
  }) => {
    await mockTraffic(page)
    const logWindow = { from: "2026-03-28T23:00:00.000Z", to: "2026-03-29T21:59:59.999999Z" }
    await page.goto(
      "/access-logs?" +
        new URLSearchParams({ logWindow: JSON.stringify(logWindow), statusClass: "5" }),
    )
    const day = page.getByRole("button", { name: /Clear time filter/ })
    await expect(day).toHaveText("29. mars 2026", { useInnerText: true })
    await page.getByRole("button", { name: /^Filters/ }).tap()
    await page.getByRole("button", { name: "Status: 5xx" }).tap()
    const group = page.getByRole("button", { name: "5xx", exact: true })
    await expect(group).toHaveAttribute("aria-pressed", "true")
    await group.tap()
    await expect(page).not.toHaveURL(/statusClass=/)
    expect(JSON.parse(new URL(page.url()).searchParams.get("logWindow")!)).toEqual(logWindow)
  })
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true })

  test("switching to hourly buckets clears the selected day", async ({ page }) => {
    await page.goto("/access-logs")
    const choose = async (name: string) => {
      await page.getByRole("button", { name: /^Time range and refresh/ }).tap()
      const buckets = page.getByRole("radiogroup", { name: "Chart buckets" })
      await buckets.getByRole("radio", { name }).tap()
      await page.keyboard.press("Escape")
      await expect(buckets).toBeHidden()
    }
    await choose("Daily")
    await expect(strip(page)).toContainText("Requests per day")
    const at = await across(page, 0.5)
    await page.touchscreen.tap(at.x, at.y)
    const show = strip(page).getByRole("button", { name: "Show these" })
    await expect(show).toBeVisible()
    await choose("Hourly")
    await expect(strip(page)).toContainText("Requests per hour")
    await expect(show).toHaveCount(0)
  })

  test("a tap reads one bucket before zooming", async ({ page }) => {
    const { timeline } = await mockTraffic(page)
    await page.goto("/access-logs")
    await stripReady(page)
    const at = await across(page, 0.5)
    await page.touchscreen.tap(at.x, at.y)
    await expect(strip(page)).toContainText("2xx")
    await expect(strip(page).getByRole("button", { name: "Clear", exact: true })).toBeVisible()
    const menu = strip(page).getByRole("button", { name: /^Chart options/ })
    await menu.tap()
    await expect(page.getByRole("radio", { name: "Stacked bars" })).toBeChecked()
    await page.keyboard.press("Escape")
    await expect(strip(page).getByRole("button", { name: "Show these" })).toBeVisible()
    await menu.tap()
    await page.getByRole("radio", { name: "Stacked area" }).tap()
    await expect(strip(page).locator(".recharts-area-area").first()).toBeVisible()
    await strip(page).getByRole("button", { name: "Show these" }).tap()
    await expect
      .poll(() => {
        const url = timeline.at(-1)!
        return (
          Date.parse(url.searchParams.get("toTimestamp")!) -
          Date.parse(url.searchParams.get("fromTimestamp")!)
        )
      })
      .toBe(HOUR_MS - 1)
  })

  test("a drag marks a span, and Show these zooms to it", async ({ page, context }) => {
    await mockTraffic(page)
    await page.goto("/access-logs")
    await stripReady(page)
    await expect(strip(page)).toContainText("Drag across to pick a span")
    const box = await chart(page).boundingBox()
    if (!box) throw new Error("no chart")
    const cdp = await context.newCDPSession(page)
    const y = box.y + 25
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", x = 0) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: type === "touchEnd" ? [] : [{ x, y }],
      })
    await touch("touchStart", box.x + box.width * 0.5)
    for (let step = 1; step <= 8; step++)
      await touch("touchMove", box.x + box.width * (0.5 + step * 0.03))
    await touch("touchEnd")
    await expect(strip(page)).toContainText(/requests in \d+ hours/)
    await strip(page).getByRole("button", { name: "Show these" }).click()
    await expect(strip(page).getByRole("button", { name: "Zoom out" })).toBeVisible()
    await expect(strip(page)).not.toContainText("Show these")
  })
})
