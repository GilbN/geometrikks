import { expect, type Page } from "@playwright/test"
import { accessLog, crowdsecStatus } from "./api-stubs"
import { login } from "./login"
import { pageScroller } from "./scroll"
import type { AccessLog } from "../../resources/lib/api"

// A wide Access Logs table scrolls inside its card under the filter bar, so
// the desktop cases use a window narrow enough for rows that scroll the page.
export const DESKTOP = { width: 1024, height: 768 }

export const accessRows: AccessLog[] = Array.from({ length: 20 }, (_, index) =>
  accessLog({ id: index + 1, ipAddress: `192.0.2.${index + 1}`, url: `/request/${index}` }),
)

/** Logs in and pins the server state that sizes the shell, so every server
 *  gives the pages the same heights. */
export async function setupPage(page: Page) {
  await login(page)
  // A missing GeoIP database adds a banner over the header, which shortens <main>.
  await page.route("**/health", async (route) => {
    const health = await (await route.fetch()).json()
    health.geoip.available = true
    return route.fulfill({ json: health })
  })
  await crowdsecStatus(page, { enabled: false, lapiReachable: false })
  // The IP's locations, which the inspector and the map's ?focusIp lookup read.
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/geo-events/logs",
    (route) =>
      route.fulfill({
        json: {
          items: [],
          total: 0,
          limit: 50,
          offset: 0,
        },
      }),
  )
}

export const mainScrollTop = (page: Page) => pageScroller(page).evaluate((main) => main.scrollTop)
export const firstRow = (page: Page) => page.locator("table tr[data-index='0']")

export async function openAccessLogs(page: Page) {
  // A late empty muted list would reload the table after the test scrolls.
  await page.addInitScript(() => localStorage.setItem("mutedIpsVersion", "empty"))
  await setupPage(page)
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
    (route) =>
      route.fulfill({
        json: { items: accessRows, total: accessRows.length, limit: 20, offset: 0 },
      }),
  )
  await page.goto("/access-logs")
  await expect(firstRow(page)).toBeVisible()
}

/** Scrolls <main> to `top`, or to the most it can, and returns where it landed. */
export async function scrollMain(page: Page, top: number): Promise<number> {
  await expect
    .poll(() => pageScroller(page).evaluate((main) => main.scrollHeight - main.clientHeight))
    .toBeGreaterThan(100)
  await pageScroller(page).evaluate((main, wanted) => main.scrollTo({ top: wanted }), top)
  await expect.poll(() => mainScrollTop(page)).toBeGreaterThan(50)
  return mainScrollTop(page)
}

/** A row's actions button in view and on top at its centre. click() scrolls
 *  <main> to uncover a button that a sticky bar covers. */
export async function inViewActionsButton(page: Page) {
  const height = page.viewportSize()!.height
  const buttons = page.locator("table").getByRole("button", { name: /^Actions for / })
  for (const button of await buttons.all()) {
    const box = await button.boundingBox()
    // Clear of the sticky bars at the top too: focus there scrolls the row out from under them.
    if (!box || box.y < 160 || box.y + box.height > height - 160) continue
    const onTop = await button.evaluate((element) => {
      const rect = element.getBoundingClientRect()
      return element.contains(
        document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
      )
    })
    if (onTop) return button
  }
  throw new Error("No row's actions button is in view")
}
