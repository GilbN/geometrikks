import { accessLog } from "./api-stubs"
import { expect, test, type Page } from "@playwright/test"
import { login } from "./login"
import type { AccessLog } from "../../resources/lib/api"

test.use({ viewport: { width: 1920, height: 1080 } })

const ips = ["198.51.100.1", "198.51.100.2"]
const rows: AccessLog[] = ips.map((ipAddress, index) =>
  accessLog({ id: index + 1, ipAddress, url: `/request/${index}` }),
)

async function openAccessLogs(page: Page) {
  await login(page)
  // The first muted list response can replace the row while its menu is open.
  await page.addInitScript(() => localStorage.setItem("mutedIpsVersion", "empty"))
  await page.route("**/api/v1/muted-ips", (route) => route.fulfill({ json: [] }))
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
    (route) => route.fulfill({ json: { items: rows, total: rows.length, limit: 20, offset: 0 } }),
  )
  await page.goto("/access-logs")
  await expect(page.locator("table[aria-rowcount]")).toHaveAttribute("aria-rowcount", "3")
}

async function inspect(page: Page, ip: string) {
  await page.getByRole("button", { name: `Actions for ${ip}` }).click()
  await page.getByRole("menuitem", { name: "Inspect IP" }).click()
}

const startsWith = (ip: string) => new RegExp(`^${ip.replaceAll(".", "\\.")}`)

const dock = (page: Page) => page.locator('[data-slot="inspector-dock"]')

test("from 1600px the inspector docks beside the page and one Back closes it", async ({ page }) => {
  await openAccessLogs(page)
  await inspect(page, ips[0])
  await expect(dock(page)).toHaveAccessibleName(startsWith(ips[0]))
  await expect(page.getByRole("dialog")).toHaveCount(0)
  await expect(page.locator("body")).not.toHaveCSS("pointer-events", "none")

  // The table stays usable, and the next row's IP replaces the history entry.
  await inspect(page, ips[1])
  await expect(dock(page)).toHaveAccessibleName(startsWith(ips[1]))
  await page.goBack()
  await expect(dock(page)).toHaveCount(0)
  await expect(page).toHaveURL(/\/access-logs$/)
})

test("undocking is remembered and the overlay docks again", async ({ page }) => {
  await openAccessLogs(page)
  await inspect(page, ips[0])
  await dock(page).getByRole("button", { name: "Undock the inspector" }).click()
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText(ips[0])
  await expect(dock(page)).toHaveCount(0)

  await page.reload()
  await expect(page.getByRole("dialog")).toContainText(ips[0])
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Dock the inspector beside the page" })
    .click()
  await expect(dock(page)).toHaveAccessibleName(startsWith(ips[0]))
  await expect(page.getByRole("dialog")).toHaveCount(0)

  await dock(page).getByRole("button", { name: "Close" }).click()
  await expect(dock(page)).toHaveCount(0)
})

test("Escape inside the dock closes it", async ({ page }) => {
  await openAccessLogs(page)
  await inspect(page, ips[0])
  await dock(page).getByRole("button", { name: "Undock the inspector" }).focus()
  await page.keyboard.press("Escape")
  await expect(dock(page)).toHaveCount(0)
})

test("below 1600px the inspector stays an overlay with no dock button", async ({ page }) => {
  await page.setViewportSize({ width: 1599, height: 900 })
  await openAccessLogs(page)
  await inspect(page, ips[0])
  const dialog = page.getByRole("dialog")
  await expect(dialog).toContainText(ips[0])
  await expect(dock(page)).toHaveCount(0)
  await expect(dialog.getByRole("button", { name: /Dock the inspector/ })).toHaveCount(0)
})

test("focus follows the inspector between the overlay and the dock", async ({ page }) => {
  await openAccessLogs(page)
  const opener = page.getByRole("button", { name: `Actions for ${ips[0]}` })
  await inspect(page, ips[0])
  await dock(page).getByRole("button", { name: "Undock the inspector" }).click()
  const toggle = page
    .getByRole("dialog")
    .getByRole("button", { name: "Dock the inspector beside the page" })
  await toggle.focus()
  await page.keyboard.press("Enter")
  await expect(dock(page).getByRole("button", { name: "Undock the inspector" })).toBeFocused()
  // Until the overlay's exit animation ends, its Escape listener takes the key first.
  await expect(page.getByRole("dialog")).toHaveCount(0)

  await page.keyboard.press("Escape")
  await expect(dock(page)).toHaveCount(0)
  await expect(opener).toBeFocused()
})

test("the docked body starts at the top for each IP", async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 360 })
  await openAccessLogs(page)
  await inspect(page, ips[0])
  const body = dock(page).locator("> div").first()
  // The test IPs have no traffic, so their profile is too short to scroll.
  await body.evaluate((element) => {
    element.style.paddingBottom = "2000px"
    element.scrollTo({ top: element.scrollHeight })
  })
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBeGreaterThan(0)
  await inspect(page, ips[1])
  await expect(dock(page)).toHaveAccessibleName(startsWith(ips[1]))
  await expect.poll(() => body.evaluate((element) => element.scrollTop)).toBe(0)
})

test("an open inspector moves between dock and overlay as the window crosses 1600px", async ({
  page,
}) => {
  const errors: string[] = []
  page.on("pageerror", (error) => errors.push(error.message))
  await openAccessLogs(page)
  await inspect(page, ips[0])
  await expect(dock(page)).toHaveCount(1)
  await page.setViewportSize({ width: 1280, height: 900 })
  await expect(page.getByRole("dialog")).toContainText(ips[0])
  await expect(dock(page)).toHaveCount(0)
  await page.setViewportSize({ width: 1920, height: 1080 })
  await expect(dock(page)).toHaveAccessibleName(startsWith(ips[0]))
  expect(errors).toEqual([])
})

test("Back with focus in the dock hands focus to the page", async ({ page }) => {
  await openAccessLogs(page)
  const opener = page.getByRole("button", { name: `Actions for ${ips[0]}` })
  await inspect(page, ips[0])
  await dock(page).getByRole("button", { name: "Undock the inspector" }).focus()
  await page.goBack()
  await expect(dock(page)).toHaveCount(0)
  await expect(opener).toBeFocused()
})
