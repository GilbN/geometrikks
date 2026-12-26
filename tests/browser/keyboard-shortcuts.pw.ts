import { gate } from "./gate"
import { accessLog } from "./api-stubs"
import { expect, test, type Page } from "@playwright/test"
import { adminMenu, login } from "./login"
import type { AccessLog } from "../../resources/lib/api"

test.use({ viewport: { width: 1440, height: 900 } })

const PAGE_SIZE = 50

function accessRow(index: number): AccessLog {
  return accessLog({ id: index + 1, ipAddress: `192.0.2.${index % 250}`, url: `/request/${index}` })
}

/** Access Logs with 120 rows over three pages, whatever the database holds. */
async function mockAccessLogs(page: Page, nextPage?: Promise<void>) {
  // The first muted list response can replace the focused row.
  await page.addInitScript(() => localStorage.setItem("mutedIpsVersion", "empty"))
  await page.route("**/api/v1/muted-ips", (route) => route.fulfill({ json: [] }))
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
    async (route) => {
      const url = new URL(route.request().url())
      const current = Number(url.searchParams.get("currentPage") ?? 1)
      const size = Number(url.searchParams.get("pageSize") ?? PAGE_SIZE)
      const start = (current - 1) * size
      if (current > 1) await nextPage
      const items = Array.from({ length: Math.max(0, Math.min(size, 120 - start)) }, (_, i) =>
        accessRow(start + i),
      )
      await route.fulfill({ json: { items, total: 120, limit: size, offset: start } })
    },
  )
}

/** The wide table, measured, with rows: the first layout pass can mount a narrow one. */
async function tableReady(page: Page) {
  await expect(page.locator("table[data-density] tr[data-index]").first()).toBeVisible()
}

const focusedIndex = (page: Page) =>
  page.evaluate(() => document.activeElement?.getAttribute("data-index") ?? null)

test.beforeEach(async ({ page }) => {
  await login(page)
  await page.addInitScript(() => {
    localStorage.setItem(
      "geometrikks-time-range",
      JSON.stringify({ range: "7d", pollInterval: 0, granularity: "auto" }),
    )
    localStorage.setItem(
      "geometrikks-table-view-access-logs",
      JSON.stringify({ density: "compact" }),
    )
  })
})

test("? opens the cheat sheet, and so does the user menu", async ({ page }) => {
  await page.goto("/")
  await expect(page.locator('[data-slot="sidebar"]').first()).toBeVisible()
  await page.keyboard.press("?")
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" })
  await expect(dialog).toBeVisible()
  for (const group of ["Anywhere", "Go to", "Tables"]) {
    await expect(dialog.getByRole("region", { name: group })).toBeVisible()
  }
  await expect(dialog.getByText("Collapse the sidebar")).toBeVisible()
  await expect(dialog.getByText("Search and commands", { exact: true })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(dialog).toBeHidden()

  await adminMenu(page).click()
  await page.getByRole("menuitem", { name: /Keyboard shortcuts/ }).click()
  await expect(dialog).toBeVisible()
  await expect(dialog).toBeFocused()
})

test("G then a letter goes to a page, but not while typing", async ({ page }) => {
  await mockAccessLogs(page)
  await page.goto("/")
  await expect(page.locator('[data-slot="sidebar"]').first()).toBeVisible()
  await page.keyboard.press("g")
  await page.keyboard.press("a")
  await expect(page).toHaveURL(/\/access-logs/)
  const search = page.getByPlaceholder("URL, referrer or user agent")
  await expect(search).toBeVisible()

  await page.keyboard.press("/")
  await expect(search).toBeFocused()
  await page.keyboard.type("gm")
  await expect(page).toHaveURL(/\/access-logs/)
  await expect(search).toHaveValue("gm")
})

test("J and K move through rows, and I, C and F act on them", async ({ page, context }) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"])
  await mockAccessLogs(page)
  await page.goto("/access-logs")
  await tableReady(page)

  await page.keyboard.press("j")
  await expect.poll(() => focusedIndex(page)).toBe("0")
  await page.keyboard.press("j")
  await page.keyboard.press("j")
  await page.keyboard.press("k")
  await expect.poll(() => focusedIndex(page)).toBe("1")
  for (let step = 0; step < 30; step++) await page.keyboard.press("j")
  await expect.poll(() => focusedIndex(page)).toBe("31")

  await page.keyboard.press("c")
  await expect(page.getByText("Copied 192.0.2.31")).toBeVisible()

  await page.keyboard.press("i")
  await expect(page).toHaveURL(/inspect=192\.0\.2\.31/)
  await page.keyboard.press("Escape")
  await expect(page).not.toHaveURL(/inspect=/)
  // The inspector's closing sheet still covers the table for a moment, so a
  // hover before it is gone lands on the sheet and F has no cell to act on.
  await expect(page.getByRole("dialog")).toBeHidden()

  await page.locator('tr[data-index="4"] td[data-filter-noun="IP"]').hover()
  await page.keyboard.press("f")
  await expect(page.getByText("Filtered by IP 192.0.2.4")).toBeVisible()
  await expect(page).toHaveURL(/ip=/)
})

test("closing the cheat sheet puts focus back on the row", async ({ page }) => {
  await mockAccessLogs(page)
  await page.goto("/access-logs")
  await tableReady(page)
  await page.keyboard.press("j")
  await page.keyboard.press("j")
  await expect.poll(() => focusedIndex(page)).toBe("1")
  await page.keyboard.press("?")
  await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible()
  await page.keyboard.press("Escape")
  await expect.poll(() => focusedIndex(page)).toBe("1")
})

test("T and Esc go back to the row, and an open sheet keeps the keys", async ({ page }) => {
  await mockAccessLogs(page)
  await page.goto("/access-logs")
  await tableReady(page)
  await page.keyboard.press("j")
  await page.keyboard.press("j")
  await page.keyboard.press("t")
  await expect(page.getByRole("menu")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(page.getByRole("menu")).toBeHidden()
  await expect.poll(() => focusedIndex(page)).toBe("1")

  await page.keyboard.press("i")
  await expect(page).toHaveURL(/inspect=/)
  await expect(page.getByRole("dialog")).toBeVisible()
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
  await page.keyboard.press("g")
  await page.keyboard.press("o")
  await expect(page).toHaveURL(/\/access-logs/)
})

test("the arrow keys turn the page while a row has focus", async ({ page }) => {
  await mockAccessLogs(page)
  await page.goto("/access-logs")
  await tableReady(page)
  await page.keyboard.press("ArrowRight")
  await expect(page.locator("[data-pagination]")).toHaveAttribute("data-page", "1")

  await page.keyboard.press("j")
  await page.keyboard.press("ArrowRight")
  await expect(page.locator("[data-pagination]")).toHaveAttribute("data-page", "2")
  await expect(page.locator('tr[aria-label^="Request 51,"]')).toBeFocused()
  await page.keyboard.press("ArrowLeft")
  await expect(page.locator("[data-pagination]")).toHaveAttribute("data-page", "1")
})

test("a slow page still lands focus on its first row", async ({ page }) => {
  const nextPage = gate()
  await mockAccessLogs(page, nextPage.opened)
  await page.goto("/access-logs")
  await tableReady(page)
  for (let step = 0; step < 30; step++) await page.keyboard.press("j")
  await expect.poll(() => focusedIndex(page)).toBe("29")
  await page.keyboard.press("ArrowRight")
  const pager = page.locator("[data-pagination]")
  await expect(pager).toHaveAttribute("data-page", "2")
  await expect(pager).toHaveAttribute("data-pending", "")
  // Let the focus check run several times while the table still shows the previous page.
  await page.waitForTimeout(300)
  nextPage.release()
  await expect(page.locator('tr[aria-label^="Request 51,"]')).toBeFocused({ timeout: 6000 })
})

test("Appearance turns single-key shortcuts off, and Ctrl+B keeps working", async ({ page }) => {
  await page.goto("/settings/appearance")
  const toggle = page.getByRole("switch", { name: "Single-key shortcuts" })
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(toggle).not.toBeChecked()
  await page.locator("body").click({ position: { x: 5, y: 5 } })

  await page.keyboard.press("g")
  await page.keyboard.press("o")
  await page.keyboard.press("?")
  await expect(page).toHaveURL(/\/settings\/appearance/)
  await expect(page.getByRole("dialog")).toBeHidden()

  const sidebar = page.locator('[data-slot="sidebar"]').first()
  await expect(sidebar).toHaveAttribute("data-state", "expanded")
  await page.keyboard.press("Control+b")
  await expect(sidebar).toHaveAttribute("data-state", "collapsed")
  await page.keyboard.press("Control+b")
  await expect(sidebar).toHaveAttribute("data-state", "expanded")
})
