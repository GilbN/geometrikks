import { expect, type Page, type Route } from "@playwright/test"
import { accessLog } from "./api-stubs"
import type { AccessLog } from "../../resources/lib/api"

export const path = (route: Route) => new URL(route.request().url()).pathname.replace(/\/$/, "")
export const sheet = (page: Page) => page.locator('[data-slot="sheet-content"][data-state="open"]')

// Microseconds on purpose: the link carries the time exactly as the list gave it.
const linkedRequest = (id: number): AccessLog =>
  accessLog({
    id,
    timestamp: `2026-11-28T11:4${id}:11.123456Z`,
    ipAddress: `198.51.100.${id}`,
    url: `/request/${id}`,
    requestTime: 0.01,
    server: "edge",
    logFormat: "nginx",
  })
export const ACCESS_LOGS = [1, 2, 3].map(linkedRequest)

export async function routeAccessLogs(page: Page) {
  await page.route(
    (url) => url.pathname.replace(/\/$/, "").startsWith("/api/v1/access-logs"),
    async (route) => {
      const where = path(route)
      if (where === "/api/v1/access-logs") {
        return route.fulfill({ json: { items: ACCESS_LOGS, total: 3, limit: 50, offset: 0 } })
      }
      const lookup = where.match(/^\/api\/v1\/access-logs\/(\d+)$/)
      if (!lookup) return route.fallback()
      const at = new URL(route.request().url()).searchParams.get("at")
      const line = ACCESS_LOGS.find((log) => log.id === Number(lookup[1]) && log.timestamp === at)
      return line
        ? route.fulfill({ json: line })
        : route.fulfill({ status: 404, json: { detail: "No access log line" } })
    },
  )
}

export async function openAccessLogRecord(page: Page, index: number) {
  await page.goto("/access-logs")
  await page
    .locator(`table tr[data-index='${index}']`)
    .getByText(`/request/${index + 1}`)
    .click()
  await expect(sheet(page)).toContainText(`Request #${index + 1}`)
}
