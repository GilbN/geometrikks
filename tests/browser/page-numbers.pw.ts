import { expect, test, type Page } from "@playwright/test"
import type { AccessLog } from "../../resources/lib/api"

test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } })

const PAGE_SIZE = 50

function accessRow(index: number): AccessLog {
  return {
    id: index + 1,
    timestamp: "2026-08-16T12:00:00Z",
    ipAddress: "192.0.2.10",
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

async function mockAccessLogs(page: Page, pageCount: number) {
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
    async (route) => {
      const params = new URL(route.request().url()).searchParams
      const offset = (Number(params.get("currentPage") ?? 1) - 1) * PAGE_SIZE
      const items = Array.from({ length: PAGE_SIZE }, (_, i) => accessRow(offset + i))
      await route.fulfill({
        json: { items, total: pageCount * PAGE_SIZE, limit: PAGE_SIZE, offset },
      })
    },
  )
}

const pager = (page: Page) => page.getByRole("navigation", { name: "Table pages" })
const pageButton = (page: Page, number: number) =>
  pager(page).getByRole("button", { name: `Page ${number}`, exact: true })

test.beforeEach(async ({ page }) => {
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
})

test("a page number opens that page, up to the last one", async ({ page }) => {
  await mockAccessLogs(page, 120)
  await page.goto(`/access-logs?page=6&pageSize=${PAGE_SIZE}`)
  const firstRowOf = (number: number) =>
    page.getByText(`/request/${(number - 1) * PAGE_SIZE}`, { exact: true })
  await expect(firstRowOf(6)).toBeVisible()

  await pageButton(page, 7).click()
  await expect(page).toHaveURL(/[?&]page=7(&|$)/)
  await expect(firstRowOf(7)).toBeVisible()
  await expect(pageButton(page, 7)).toHaveAttribute("aria-current", "page")

  await pageButton(page, 120).click()
  await expect(firstRowOf(120)).toBeVisible()
  await expect(pager(page).getByRole("button", { name: "Previous page" })).toBeEnabled()
  await expect(pager(page).getByRole("button", { name: "Next page" })).toBeDisabled()

  await pageButton(page, 1).click()
  await expect(firstRowOf(1)).toBeVisible()
  await expect(pager(page).getByRole("button", { name: "Next page" })).toBeEnabled()
  await expect(pager(page).getByRole("button", { name: "Previous page" })).toBeDisabled()
})

// 718px leaves the footer 654px, just enough for the full row of six-digit numbers.
for (const { width, nextText } of [
  { width: 320, nextText: "" },
  { width: 718, nextText: "Next" },
]) {
  test(`six-digit page numbers fit at ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height: 800 })
    await mockAccessLogs(page, 999_999)
    for (const current of [1, 500_000, 999_999]) {
      await page.goto(`/access-logs?page=${current}&pageSize=${PAGE_SIZE}`)
      await expect(pageButton(page, 999_999)).toBeVisible()
      await expect(pager(page).getByRole("button", { name: "Next page" })).toHaveText(nextText)
      const overflow = await page.locator("[data-pagination]").evaluate((element) => {
        const box = element.getBoundingClientRect()
        return [...element.querySelectorAll("button")]
          .filter((button) => {
            const { left, right } = button.getBoundingClientRect()
            return (
              left < box.left - 1 ||
              right > box.right + 1 ||
              button.scrollWidth > button.clientWidth + 1
            )
          })
          .map((button) => button.getAttribute("aria-label"))
      })
      expect(overflow, `page ${current}`).toEqual([])
    }
  })
}
