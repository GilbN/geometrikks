import { expect, test, type Locator, type Page, type Route } from "@playwright/test"
import type { AlertView } from "../../resources/generated/api/types.gen"

const TZ = "Europe/Oslo"
test.use({ serviceWorkers: "block", timezoneId: TZ, viewport: { width: 1440, height: 900 } })

const dayKey = (at: Date) => at.toLocaleDateString("sv-SE", { timeZone: TZ })
const today = () => dayKey(new Date())
const daysAgo = (days: number) => dayKey(new Date(Date.now() - days * 24 * 3600 * 1000))

/** The instant a YYYY-MM-DD day starts in Oslo, as the browser sends it. */
function osloMidnight(key: string): string {
  for (const offset of ["+01:00", "+02:00"]) {
    const at = new Date(`${key}T00:00:00${offset}`)
    if (at.toLocaleString("sv-SE", { timeZone: TZ }).endsWith("00:00:00") && dayKey(at) === key)
      return at.toISOString()
  }
  throw new Error(`no Oslo midnight for ${key}`)
}

function alert(id: number): AlertView {
  return {
    id,
    scenario: "crowdsecurity/http-probing",
    kind: "crowdsec",
    message: `Ip 203.0.113.${id % 250} performed crowdsecurity/http-probing`,
    eventsCount: 1,
    createdAt: new Date(Date.now() - id * 60_000).toISOString(),
    machineId: "localhost",
    scope: "Ip",
    value: `203.0.113.${id % 250}`,
    countryCode: "NO",
    countryName: "Norway",
    asName: null,
    decisionCount: 0,
    activeDecisionCount: 0,
    decisionTypes: [],
  }
}

interface AlertPages {
  /** Answers one request: the alerts from `before` on, up to `limit`. */
  answer: (params: URLSearchParams) => { alerts: AlertView[]; nextCursor: string | null } | number
}

/** Pages over `total` alerts, the cursor being the index of the next one. */
function pagesOf(total: () => number, options: { cursorAtEnd?: boolean } = {}): AlertPages {
  return {
    answer: (params) => {
      const start = Number(params.get("before") ?? 0)
      const limit = Number(params.get("limit") ?? 50)
      const end = Math.min(start + limit, total())
      const alerts = Array.from({ length: Math.max(0, end - start) }, (_, index) =>
        alert(start + index + 1),
      )
      const more =
        end < total() ||
        (options.cursorAtEnd === true && end === total() && alerts.length === limit)
      return { alerts, nextCursor: more ? String(end) : null }
    },
  }
}

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
}

async function setup(page: Page, pages: AlertPages, { writeEnabled = true } = {}) {
  await login(page)
  const requests: URLSearchParams[] = []
  const scenarioRequests: URLSearchParams[] = []
  await page.route("**/api/v1/crowdsec/status", (route) =>
    route.fulfill({
      json: { enabled: true, writeEnabled, lapiReachable: true, liveUpdates: false },
    }),
  )
  await page.route("**/api/v1/abuseipdb/status", (route) =>
    route.fulfill({
      json: {
        enabled: false,
        reportingEnabled: false,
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
  await page.route("**/api/v1/crowdsec/alerts/daily?*", (route) =>
    route.fulfill({
      json: {
        days: Array.from({ length: 7 }, (_, index) => ({
          date: daysAgo(6 - index),
          count: 10 + index,
        })),
        total: 91,
        capped: false,
      },
    }),
  )
  await page.route("**/api/v1/crowdsec/alerts/scenarios?*", (route: Route) => {
    scenarioRequests.push(new URL(route.request().url()).searchParams)
    return route.fulfill({ json: [{ scenario: "crowdsecurity/http-probing", count: 3 }] })
  })
  await page.route("**/api/v1/crowdsec/decisions**", (route) =>
    route.fulfill({ json: { items: [], total: 0, limit: 10, offset: 0 } }),
  )
  await page.route("**/api/v1/crowdsec/banned-ips", (route) => route.fulfill({ json: [] }))
  await page.route("**/api/v1/crowdsec/alerts?*", (route: Route) => {
    const params = new URL(route.request().url()).searchParams
    requests.push(params)
    const answer = pages.answer(params)
    if (typeof answer === "number")
      return route.fulfill({
        status: answer,
        json: {
          status_code: answer,
          detail:
            answer === 409
              ? "Too many alerts at the same moment to page past; filter by IP or scenario."
              : "LAPI down",
        },
      })
    return route.fulfill({ json: answer })
  })
  return { requests, scenarioRequests }
}

const footer = (page: Page) => page.getByText(/^(Showing|Loading) /)
const rangeTab = (page: Page, name: string) =>
  page.getByRole("tablist", { name: "Time range" }).getByRole("tab", { name, exact: true })
const clearDay = (page: Page) => page.getByRole("button", { name: /^Clear day/ })
const chipLabel = (page: Page, key: string) =>
  page.evaluate((date) => {
    const [year, month, day] = date.split("-").map(Number)
    return new Intl.DateTimeFormat(undefined, {
      weekday: "short",
      day: "numeric",
      month: "short",
    }).format(new Date(year, month - 1, day, 12))
  }, key)

test.describe("whole-day loading", () => {
  test("Today loads every page of today", async ({ page }) => {
    const { requests } = await setup(
      page,
      pagesOf(() => 600),
    )
    await page.goto("/security?tab=alerts")
    await rangeTab(page, "Today").click()
    await expect(footer(page)).toHaveText(/^Showing 600 alerts\./)
    const windowed = requests.filter((params) => params.has("fromTimestamp"))
    expect(windowed[0].get("fromTimestamp")).toBe(osloMidnight(today()))
    expect(windowed[0].has("toTimestamp")).toBe(false)
    expect(windowed.map((params) => params.get("before"))).toEqual([null, "200", "400"])
    await expect(page.getByRole("button", { name: "Load older" })).toHaveCount(0)
  })

  test("Refresh reloads Today after new alerts arrive", async ({ page }) => {
    let total = 300
    await setup(
      page,
      pagesOf(() => total),
    )
    await page.goto("/security?tab=alerts")
    await rangeTab(page, "Today").click()
    await expect(footer(page)).toHaveText(/^Showing 300 alerts\. Updates pause/)
    total = 301
    await page.getByRole("button", { name: "Refresh" }).click()
    await expect(footer(page)).toHaveText(/^Showing 301 alerts\./)
  })

  test("a day with exactly 1,000 alerts shows no cut-off", async ({ page }) => {
    const { requests } = await setup(
      page,
      pagesOf(() => 1000, { cursorAtEnd: true }),
    )
    const probed = page.waitForResponse(
      (response) => new URL(response.url()).searchParams.get("limit") === "1",
    )
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await probed
    await expect(footer(page)).toHaveText("Showing 1,000 alerts.")
    expect(
      requests.some((params) => params.get("limit") === "1" && params.get("before") === "1000"),
    ).toBe(true)
  })

  test("a day with 1,001 alerts stops at 1,000 and says so", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 1001),
    )
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await expect(footer(page)).toHaveText(
      "Showing the newest 1,000 alerts of the day. Filter by scenario or IP to see the rest.",
    )
  })

  test("a probe that fails says more may be missing", async ({ page }) => {
    const pages = pagesOf(() => 1000, { cursorAtEnd: true })
    await setup(page, {
      answer: (params) => (params.get("limit") === "1" ? 400 : pages.answer(params)),
    })
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await expect(footer(page)).toHaveText(
      "Showing 1,000 alerts. More of this day may be missing; filter by scenario or IP.",
    )
  })

  test("short pages don't push the table past 1,000", async ({ page }) => {
    const full = pagesOf(() => 5000)
    const { requests } = await setup(page, {
      answer: (params) => {
        const before = params.get("before")
        // The first answer is short with a cursor, as at the server's bound.
        if (before === null)
          return { alerts: Array.from({ length: 50 }, (_, i) => alert(i + 1)), nextCursor: "50" }
        return full.answer(params)
      },
    })
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await expect(footer(page)).toHaveText(/^Showing the newest 1,000 alerts of the day\./)
    const pageRequests = requests.filter((params) => params.get("limit") !== "1")
    expect(pageRequests.at(-1)?.get("limit")).toBe("150")
  })

  test("the page backstop says more may be missing", async ({ page }) => {
    await setup(page, {
      answer: (params) => {
        const start = Number(params.get("before") ?? 0)
        return { alerts: [alert(start + 1)], nextCursor: String(start + 1) }
      },
    })
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await expect(footer(page)).toHaveText(
      "Showing 10 alerts. More of this day may be missing; filter by scenario or IP.",
    )
  })

  test("the page backstop with no rows says more may be missing", async ({ page }) => {
    await setup(page, {
      answer: (params) => ({
        alerts: [],
        nextCursor: String(Number(params.get("before") ?? 0) + 1),
      }),
    })
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await expect(footer(page)).toHaveText(
      "Showing 0 alerts. More of this day may be missing; filter by scenario or IP.",
    )
  })

  test("a failed page shows Retry, and Retry finishes the day", async ({ page }) => {
    let failures = 2
    const pages = pagesOf(() => 600)
    await setup(page, {
      answer: (params) =>
        params.get("before") === "200" && failures-- > 0 ? 500 : pages.answer(params),
    })
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible()
    await expect(footer(page)).toHaveText("Showing 200 alerts.")
    await page.getByRole("button", { name: "Retry" }).click()
    await expect(footer(page)).toHaveText("Showing 600 alerts.")
  })

  test("a failure right after an empty first page shows Retry", async ({ page }) => {
    let failures = 2
    await setup(page, {
      answer: (params) => {
        if (params.get("before") === null) return { alerts: [], nextCursor: "0" }
        if (failures-- > 0) return 500
        return { alerts: [alert(1)], nextCursor: null }
      },
    })
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await page.getByRole("button", { name: "Retry" }).click()
    await expect(footer(page)).toHaveText("Showing 1 alert.")
  })

  test("a 409 on a page shows its detail without Retry", async ({ page }) => {
    const pages = pagesOf(() => 600)
    await setup(page, {
      answer: (params) => (params.get("before") === "200" ? 409 : pages.answer(params)),
    })
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await expect(page.getByText(/filter by IP or scenario/)).toBeVisible()
    await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0)
  })

  test("a failed Refresh shows Retry and does not page on", async ({ page }) => {
    let failRefresh = false
    let total = 300
    const pages = pagesOf(() => total)
    const { requests } = await setup(page, {
      answer: (params) =>
        failRefresh && params.get("before") === null ? 500 : pages.answer(params),
    })
    await page.goto("/security?tab=alerts")
    await rangeTab(page, "Today").click()
    await expect(footer(page)).toHaveText(/^Showing 300 alerts\./)
    failRefresh = true
    total = 301
    const before = requests.length
    await page.getByRole("button", { name: "Refresh" }).click()
    await expect(page.getByRole("button", { name: "Retry" })).toBeVisible()
    await expect(footer(page)).not.toHaveText(/^Loading/)
    expect(requests.slice(before).some((params) => params.get("before") !== null)).toBe(false)
    failRefresh = false
    await page.getByRole("button", { name: "Retry" }).click()
    await expect(footer(page)).toHaveText(/^Showing 301 alerts\./)
  })

  test("a past day whose first page fails shows Retry", async ({ page }) => {
    let failures = 2
    const pages = pagesOf(() => 40)
    await setup(page, { answer: (params) => (failures-- > 0 ? 500 : pages.answer(params)) })
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await page.getByRole("button", { name: "Retry" }).click()
    await expect(footer(page)).toHaveText("Showing 40 alerts.")
  })

  test("an empty past day says No alerts on this day", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 0),
    )
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await expect(page.getByText("No alerts on this day.")).toBeVisible()
  })

  test("the scenario picker asks for the day's window", async ({ page }) => {
    const { scenarioRequests } = await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await expect(footer(page)).toHaveText("Showing 20 alerts.")
    await page.getByRole("combobox").filter({ hasText: "Scenario" }).click()
    await expect.poll(() => scenarioRequests.length).toBeGreaterThan(0)
    expect(scenarioRequests[0].get("fromTimestamp")).toBe(osloMidnight(daysAgo(2)))
    expect(scenarioRequests[0].has("since")).toBe(false)
  })
})

test.describe("day links, tabs and the calendar", () => {
  test("a day link loads that day", async ({ page }) => {
    const { requests } = await setup(
      page,
      pagesOf(() => 20),
    )
    const day = daysAgo(1)
    await page.goto(`/security?tab=alerts&day=${day}`)
    await expect(clearDay(page)).toContainText(await chipLabel(page, day))
    await expect.poll(() => requests.find((request) => request.has("fromTimestamp"))).toBeDefined()
    const params = requests.find((request) => request.has("fromTimestamp"))
    expect(params?.get("fromTimestamp")).toBe(osloMidnight(day))
    expect(params?.get("toTimestamp")).toBe(osloMidnight(today()))
  })

  test("clearing a direct day link returns to Last 24h", async ({ page }) => {
    const { requests } = await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await clearDay(page).click()
    await expect(page).not.toHaveURL(/day=/)
    await expect(rangeTab(page, "Last 24h")).toHaveAttribute("aria-selected", "true")
    await expect.poll(() => requests.at(-1)?.get("since")).toBe("24h")
  })

  test("a day param that is not a past date is ignored", async ({ page }) => {
    const { requests } = await setup(
      page,
      pagesOf(() => 20),
    )
    for (const day of ["2099-01-01", "nonsense", "1999-12-31"]) {
      await page.goto(`/security?tab=alerts&day=${day}`)
      await expect(rangeTab(page, "Last 24h")).toHaveAttribute("aria-selected", "true")
      await expect(clearDay(page)).toHaveCount(0)
    }
    expect(requests.every((params) => !params.has("fromTimestamp"))).toBe(true)
  })

  test("today's date in the link selects Today", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto(`/security?tab=alerts&day=${today()}`)
    await expect(rangeTab(page, "Today")).toHaveAttribute("aria-selected", "true")
    await expect(clearDay(page)).toHaveCount(0)
  })

  test("clicking the selected Today tab drops today's date from the URL", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto(`/security?tab=alerts&day=${today()}`)
    await expect(page).toHaveURL(/day=/)
    await rangeTab(page, "Today").click()
    await expect(page).not.toHaveURL(/day=/)
    await expect(rangeTab(page, "Today")).toHaveAttribute("aria-selected", "true")
  })

  test("switching to Decisions and back drops the day", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await expect(clearDay(page)).toBeVisible()
    await page.getByRole("tab", { name: "Decisions", exact: true }).click()
    await expect(page.getByRole("tab", { name: "Decisions", exact: true })).toHaveAttribute(
      "aria-selected",
      "true",
    )
    await expect(page).not.toHaveURL(/day=/)
    await page.getByRole("tab", { name: "Alerts", exact: true }).click()
    await expect(clearDay(page)).toHaveCount(0)
  })

  test("tabbing past the range tabs keeps the day", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await clearDay(page).focus()
    await page.keyboard.press("Tab")
    await page.keyboard.press("ArrowRight")
    await expect(page).toHaveURL(/day=/)
    await expect(clearDay(page)).toBeVisible()
  })

  test("the calendar picks a past day and Back returns to the range before", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto("/security?tab=alerts")
    await expect(rangeTab(page, "Last 24h")).toHaveAttribute("aria-selected", "true")
    const day = daysAgo(1)
    await page.getByRole("button", { name: "Pick a day" }).click()
    await page.locator(`[data-day="${day}"] button`).click()
    await expect(page).toHaveURL(new RegExp(`day=${day}`))
    await expect(clearDay(page)).toContainText(await chipLabel(page, day))
    await page.goBack()
    await expect(page).not.toHaveURL(/day=/)
    await expect(rangeTab(page, "Last 24h")).toHaveAttribute("aria-selected", "true")
  })

  test("the calendar disables future days and picking today selects Today", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto("/security?tab=alerts")
    await page.getByRole("button", { name: "Pick a day" }).click()
    const tomorrow = dayKey(new Date(Date.now() + 24 * 3600 * 1000))
    const tomorrowCell = page.locator(`[data-day="${tomorrow}"] button`)
    if ((await tomorrowCell.count()) > 0) await expect(tomorrowCell).toBeDisabled()
    await page.locator(`[data-day="${today()}"] button`).click()
    await expect(rangeTab(page, "Today")).toHaveAttribute("aria-selected", "true")
    await expect(clearDay(page)).toHaveCount(0)
  })
})

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("the Filters drawer's Day row picks a day", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto("/security?tab=alerts")
    await expect(rangeTab(page, "Last 24h")).toHaveAttribute("aria-selected", "true")
    await page.getByRole("button", { name: /^Filters/ }).click()
    const drawer = page.locator('[data-slot="drawer-content"][data-state="open"]')
    await drawer.getByRole("button", { name: /^Day/ }).click()
    const day = daysAgo(1)
    await drawer.locator(`[data-day="${day}"] button`).click()
    await expect(drawer).toHaveCount(0)
    await page.waitForTimeout(500)
    await expect(page).toHaveURL(new RegExp(`day=${day}`))
    await expect(clearDay(page)).toBeVisible()
    await page.goBack()
    await expect(page).not.toHaveURL(/day=/)
    await expect(rangeTab(page, "Last 24h")).toHaveAttribute("aria-selected", "true")
  })

  test("at 320px Today and Filters fit on one row", async ({ page }) => {
    await page.setViewportSize({ width: 320, height: 700 })
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto("/security?tab=alerts")
    const today = rangeTab(page, "Today")
    const filters = page.getByRole("button", { name: /^Filters/ })
    await expect(today).toBeVisible()
    const todayBox = (await today.boundingBox())!
    const filtersBox = (await filters.boundingBox())!
    expect(Math.abs(todayBox.y - filtersBox.y)).toBeLessThan(12)
    expect(filtersBox.x + filtersBox.width).toBeLessThanOrEqual(320)
  })
})

const dayColumn = (page: Page, key: string, count: number) =>
  page.evaluate(
    ({ date, count }) => {
      const [year, month, day] = date.split("-").map(Number)
      const label = new Intl.DateTimeFormat(undefined, {
        weekday: "long",
        day: "numeric",
        month: "long",
      }).format(new Date(year, month - 1, day, 12))
      return `Show ${count} ${count === 1 ? "alert" : "alerts"} from ${label}`
    },
    { date: key, count },
  )
// The daily mock counts 10 for six days ago up to 16 for today.
const TODAY_COUNT = 16
const YESTERDAY_COUNT = 15

async function topScenarios(page: Page, scenarios: { scenario: string; count: number }[]) {
  await page.route("**/api/v1/crowdsec/stats**", (route) =>
    route.fulfill({
      json: {
        total: 0,
        byOrigin: [],
        topScenarios: scenarios,
        split: { bans: 0, ranges: 0, captchas: 0, other: 0 },
        expiringSoon: 0,
        expiringSoonHours: 4,
      },
    }),
  )
}

test.describe("summary shortcuts", () => {
  test("a day in the summary opens that day's alerts, and clearing it restores 7d", async ({
    page,
  }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto("/security?tab=alerts")
    await rangeTab(page, "Last 7 days").click()
    const day = daysAgo(1)
    await page.getByRole("button", { name: await dayColumn(page, day, YESTERDAY_COUNT) }).click()
    await expect(page).toHaveURL(new RegExp(`day=${day}`))
    await expect(clearDay(page)).toContainText(await chipLabel(page, day))
    await clearDay(page).click()
    await expect(rangeTab(page, "Last 7 days")).toHaveAttribute("aria-selected", "true")
  })

  test("today's column selects Today", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto("/security")
    await page.getByRole("button", { name: `Show today's ${TODAY_COUNT} alerts` }).click()
    await expect(rangeTab(page, "Today")).toHaveAttribute("aria-selected", "true")
    await expect(clearDay(page)).toHaveCount(0)
  })

  test("hovering a day brightens its bar, and hovering a scenario shows its arrow", async ({
    page,
  }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await topScenarios(page, [
      { scenario: "crowdsecurity/http-probing", count: 4 },
      { scenario: "crowdsecurity/ssh-bf", count: 2 },
    ])
    await page.goto("/security")
    const yesterday = page.getByRole("button", {
      name: await dayColumn(page, daysAgo(1), YESTERDAY_COUNT),
    })
    const twoDaysAgo = page.getByRole("button", { name: await dayColumn(page, daysAgo(2), 14) })
    const bar = (day: Locator) => day.locator(".bg-chart-5")
    await expect(bar(yesterday)).toHaveCSS("opacity", "0.6")
    await yesterday.hover()
    await expect(bar(yesterday)).toHaveCSS("opacity", "1")
    await expect(bar(twoDaysAgo)).toHaveCSS("opacity", "0.6")
    await expect(page.getByRole("tooltip")).toHaveCount(0)

    const probing = page.getByRole("button", { name: /^Show 4 decisions for / })
    const ssh = page.getByRole("button", { name: /^Show 2 decisions for / })
    await probing.hover()
    await expect(ssh).toHaveCSS("opacity", "1")
    await expect(probing.locator("svg")).toHaveCSS("opacity", "0.8")
    await expect(ssh.locator("svg")).toHaveCSS("opacity", "0")
  })

  test("Back undoes a day click", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto("/security?tab=alerts")
    await rangeTab(page, "Last 7 days").click()
    await page
      .getByRole("button", { name: await dayColumn(page, daysAgo(1), YESTERDAY_COUNT) })
      .click()
    await expect(clearDay(page)).toBeVisible()
    await page.goBack()
    await expect(page).not.toHaveURL(/day=/)
    await expect(rangeTab(page, "Last 7 days")).toHaveAttribute("aria-selected", "true")
  })

  test("Back after today's bar returns to the range before", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto("/security?tab=alerts")
    await rangeTab(page, "Last 7 days").click()
    await page.getByRole("button", { name: `Show today's ${TODAY_COUNT} alerts` }).click()
    await expect(page).toHaveURL(new RegExp(`day=${today()}`))
    await expect(rangeTab(page, "Today")).toHaveAttribute("aria-selected", "true")
    await page.goBack()
    await expect(page).not.toHaveURL(/day=/)
    await expect(rangeTab(page, "Last 7 days")).toHaveAttribute("aria-selected", "true")
  })

  test("a Today opened from the bar moves to the new day at midnight", async ({ page }) => {
    await page.clock.install({ time: new Date("2026-11-29T22:59:00Z") })
    const { requests } = await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto("/security?tab=alerts&day=2026-11-29")
    await expect(rangeTab(page, "Today")).toHaveAttribute("aria-selected", "true")
    await page.clock.fastForward("02:00")
    await expect(page).not.toHaveURL(/day=/)
    await expect(rangeTab(page, "Today")).toHaveAttribute("aria-selected", "true")
    await expect.poll(() => requests.at(-1)?.get("fromTimestamp")).toBe("2026-11-29T23:00:00.000Z")
  })

  test("reopening yesterday after leaving Security reloads it", async ({ page }) => {
    let total = 20
    await setup(
      page,
      pagesOf(() => total),
    )
    const day = daysAgo(1)
    await page.goto(`/security?tab=alerts&day=${day}`)
    await expect(footer(page)).toHaveText("Showing 20 alerts.")
    await page.getByRole("link", { name: "Access Logs" }).first().click()
    await expect(page).toHaveURL(/access-logs/)
    await page
      .getByRole("link", { name: /^Security/ })
      .first()
      .click()
    total = 25
    await page.getByRole("button", { name: await dayColumn(page, day, YESTERDAY_COUNT) }).click()
    await expect(footer(page)).toHaveText("Showing 25 alerts.")
  })

  for (const writeEnabled of [true, false]) {
    test(`a blocklist scenario opens All origins with its decisions (machine credentials ${writeEnabled ? "on" : "off"})`, async ({
      page,
    }) => {
      await setup(
        page,
        pagesOf(() => 20),
        { writeEnabled },
      )
      await topScenarios(page, [{ scenario: "http:scan", count: 3 }])
      await page.route("**/api/v1/crowdsec/decisions?*", (route) => {
        const params = new URL(route.request().url()).searchParams
        const match =
          (params.get("origins") ?? "").includes("CAPI") && params.get("q") === "http:scan"
        return route.fulfill({
          json: {
            items: match
              ? [
                  {
                    city: null,
                    countryCode: "NO",
                    countryName: "Norway",
                    decisionCount: 1,
                    duration: "3h",
                    ip: "198.51.100.7",
                    origins: ["CAPI"],
                    requestCount24h: 0,
                    scope: "Ip",
                    type: "ban",
                    decisions: [
                      { duration: "3h", id: 1, origin: "CAPI", scenario: "http:scan", type: "ban" },
                    ],
                  },
                ]
              : [],
            total: match ? 1 : 0,
            limit: 10,
            offset: 0,
            totalDecisions: match ? 1 : 0,
          },
        })
      })
      await page.goto(writeEnabled ? "/security?tab=alerts" : "/security")
      await page.getByRole("button", { name: "Show 3 decisions for http:scan" }).click()
      await expect(page.getByRole("tab", { name: "Decisions", exact: true })).toHaveAttribute(
        "aria-selected",
        "true",
      )
      await expect(page.getByRole("searchbox", { name: "Search active decisions" })).toHaveValue(
        "http:scan",
      )
      await expect(page.getByRole("tab", { name: "All origins" })).toHaveAttribute(
        "aria-selected",
        "true",
      )
      await expect(page.getByText("198.51.100.7").first()).toBeVisible()
    })
  }

  test("a long manual reason searches its first 200 characters", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    const reason = `manual 'ban' from 'admin': ${"probing ".repeat(30)}`.trim()
    await topScenarios(page, [{ scenario: reason, count: 2 }])
    await page.goto("/security")
    await page.getByRole("button", { name: /^Show 2 decisions for / }).click()
    await expect(page.getByRole("searchbox", { name: "Search active decisions" })).toHaveValue(
      reason.slice(0, 200),
    )
  })
})

test.describe("round 1 review", () => {
  test("switching days shows loading, not the previous range's rows", async ({ page }) => {
    let release = () => {}
    const held = new Promise<void>((resolve) => {
      release = resolve
    })
    const day = pagesOf(() => 5)
    const recent = pagesOf(() => 30)
    await setup(page, {
      answer: (params) =>
        params.has("fromTimestamp") ? day.answer(params) : recent.answer(params),
    })
    await page.route("**/api/v1/crowdsec/alerts?*fromTimestamp*", async (route) => {
      await held
      await route.fallback()
    })
    await page.goto("/security?tab=alerts")
    await expect(page.getByText(/^Showing 30 alerts/)).toBeVisible()
    await page
      .getByRole("button", { name: await dayColumn(page, daysAgo(1), YESTERDAY_COUNT) })
      .click()
    await expect(clearDay(page)).toBeVisible()
    await expect(page.getByText(/^Showing 30 alerts/)).toHaveCount(0)
    await expect(page.getByRole("button", { name: /^Alert 30,/ })).toHaveCount(0)
    release()
    await expect(footer(page)).toHaveText("Showing 5 alerts.")
  })

  test("clearing the day chip puts focus on the selected range tab", async ({ page }) => {
    await setup(
      page,
      pagesOf(() => 20),
    )
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await clearDay(page).focus()
    await page.keyboard.press("Enter")
    await expect(rangeTab(page, "Last 24h")).toBeFocused()
  })

  test("a filtered day with no matches doesn't say the day is empty", async ({ page }) => {
    await setup(page, {
      answer: (params) => ({ alerts: params.get("kind") ? [] : [alert(1)], nextCursor: null }),
    })
    await page.goto(`/security?tab=alerts&day=${daysAgo(2)}`)
    await expect(footer(page)).toHaveText("Showing 1 alert.")
    await page.getByRole("tab", { name: "WAF", exact: true }).click()
    await expect(page.getByText(/^No WAF alerts/)).toBeVisible()
    await expect(page.getByText("No alerts on this day.")).toHaveCount(0)
  })

  test("today's bar reloads Today after leaving Security", async ({ page }) => {
    let total = 300
    await setup(
      page,
      pagesOf(() => total),
    )
    await page.goto("/security?tab=alerts")
    await rangeTab(page, "Today").click()
    await expect(footer(page)).toHaveText(/^Showing 300 alerts\./)
    await page.getByRole("link", { name: "Access Logs" }).first().click()
    await expect(page).toHaveURL(/access-logs/)
    await page
      .getByRole("link", { name: /^Security/ })
      .first()
      .click()
    total = 310
    await page.getByRole("button", { name: `Show today's ${TODAY_COUNT} alerts` }).click()
    await expect(footer(page)).toHaveText(/^Showing 310 alerts\./)
  })
})

test("Overview opens the top scenario across all reported origins without machine credentials", async ({
  page,
}) => {
  await setup(
    page,
    pagesOf(() => 0),
    { writeEnabled: false },
  )
  const alerts: string[] = []
  page.on("request", (request) => {
    if (request.url().includes("/crowdsec/alerts")) alerts.push(request.url())
  })
  await page.route("**/api/v1/crowdsec/stats**", (route) =>
    route.fulfill({
      json: {
        total: 2,
        byOrigin: [
          { origin: "console", count: 1 },
          { origin: "cscli-import", count: 1 },
        ],
        topScenarios: [{ scenario: "crowdsecurity/http-probing", count: 2 }],
        split: { bans: 2, ranges: 0, captchas: 0, other: 0 },
        expiringSoon: 0,
        expiringSoonHours: 4,
      },
    }),
  )
  await page.goto("/")
  const breakdown = page.getByRole("list").filter({ hasText: "2 set by hand" })
  await expect(breakdown.getByRole("listitem")).toHaveText([
    "2 bans",
    "None expire within 4 hours",
    "2 set by hand",
  ])
  const filtered = page.waitForRequest(
    (request) =>
      new URL(request.url()).pathname.endsWith("/crowdsec/decisions") &&
      new URL(request.url()).searchParams.get("q") === "crowdsecurity/http-probing" &&
      request.url().includes("cscli-import"),
  )
  await page.getByRole("button", { name: /Top scenario/ }).click()
  const origins = new URL((await filtered).url()).searchParams.get("origins")?.split(",")
  expect(origins).toEqual(expect.arrayContaining(["console", "cscli-import", "CAPI"]))
  await expect(page.getByRole("tab", { name: "All origins" })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  expect(alerts).toEqual([])
})

test("a surge puts CrowdSec first on a phone and opens today's alerts", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  const { requests } = await setup(
    page,
    pagesOf(() => 10),
  )
  await page.route("**/api/v1/crowdsec/alerts/daily?*", (route) =>
    route.fulfill({
      json: {
        days: Array.from({ length: 7 }, (_, index) => ({
          // The server can reach midnight before the phone.
          date: daysAgo(5 - index),
          count: index === 5 ? 10 : 5,
        })),
        total: 40,
        capped: false,
      },
    }),
  )
  await page.goto("/")
  const surge = page.getByRole("button", { name: /10 alerts today/ })
  await expect(surge).toBeVisible()
  await expect(page.getByRole("button", { name: /^Show today's/ })).toHaveAccessibleName(
    "Show today's 10 alerts",
  )
  await expect(page.locator(".overview h2").first()).toContainText("CrowdSec")
  await surge.click()
  await expect.poll(() => requests.at(-1)?.get("fromTimestamp")).toBe(osloMidnight(today()))
})

test("recovery in All metrics keeps old alert days inactive until Summary gets fresh counts", async ({
  page,
}) => {
  await page.clock.install()
  await setup(
    page,
    pagesOf(() => 0),
  )
  let reachable = true
  let reads = 0
  let release = () => {}
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/v1/crowdsec/status", (route) =>
    route.fulfill({
      json: { enabled: true, writeEnabled: true, lapiReachable: reachable, liveUpdates: false },
    }),
  )
  await page.route("**/api/v1/crowdsec/alerts/daily?*", async (route) => {
    const count = ++reads
    if (count > 1) await held
    await route.fulfill({
      json: {
        days: Array.from({ length: 7 }, (_, i) => ({ date: daysAgo(6 - i), count })),
        total: count * 7,
        capped: false,
      },
    })
  })
  await page.goto("/")
  const bars = page.locator(".overview").getByRole("button", { name: /^Show .* alerts?\b/ })
  await expect(bars).toHaveCount(7)
  reachable = false
  await page.clock.fastForward(31000)
  await expect(page.locator(".overview").getByText("Offline", { exact: true })).toBeVisible()
  await page.getByRole("tab", { name: "All metrics" }).click()
  await expect(page).toHaveURL(/view=metrics/)
  reachable = true
  const recovery = page.waitForResponse("**/api/v1/crowdsec/status")
  await page.clock.fastForward(31000)
  await recovery
  await page.getByRole("tab", { name: "Summary", exact: true }).click()
  try {
    await expect.poll(() => reads).toBe(2)
    await expect(bars).toHaveCount(0)
  } finally {
    release()
  }
  await expect(bars.last()).toHaveAccessibleName("Show today's 2 alerts")
})
