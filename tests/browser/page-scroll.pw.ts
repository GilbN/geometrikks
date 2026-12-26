import { expect, test, type Page } from "@playwright/test"
import {
  DESKTOP,
  firstRow,
  inViewActionsButton,
  mainScrollTop,
  openAccessLogs,
  scrollMain,
  setupPage,
} from "./page-scroll-fixtures"
import { pageScroller, settledScrollTop } from "./scroll"
import type { InstanceView, InstancesResponse } from "../../resources/generated/api/types.gen"

/** On a phone the table scrolls with the page. A filter change moves <main>
 *  back up to the table's first row, less the bars stuck to its top, so this
 *  returns a scroll position above that row. */
async function scrollAboveFirstRow(page: Page): Promise<number> {
  const firstRowTop = await pageScroller(page).evaluate((main) => {
    const table = main.querySelector("table")!
    const style = getComputedStyle(main)
    const stuckAbove = ["--sticky-top", "--table-header-height"].reduce(
      (total, name) => total + (parseFloat(style.getPropertyValue(name)) || 0),
      0,
    )
    return (
      table.getBoundingClientRect().top -
      main.getBoundingClientRect().top +
      main.scrollTop -
      stuckAbove
    )
  })
  return scrollMain(page, Math.min(400, firstRowTop - 10))
}

/** A client-side navigation, as a bar tab or sidebar link makes. */
async function clickVisibleLink(page: Page, href: string) {
  await page.evaluate((wanted) => {
    const link = [...document.querySelectorAll<HTMLAnchorElement>(`a[href='${wanted}']`)].find(
      (a) => a.offsetParent !== null,
    )
    link!.click()
  }, href)
}

const viewports = [
  { name: "desktop", use: { viewport: DESKTOP } },
  {
    name: "portrait phone",
    use: { viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true },
  },
]

for (const viewport of viewports) {
  test.describe(viewport.name, () => {
    test.use(viewport.use)

    test("another page opens at the top and Back returns to the scrolled spot", async ({
      page,
    }) => {
      await openAccessLogs(page)
      const scrolled = await scrollMain(page, 400)

      await clickVisibleLink(page, "/")
      await expect(page).toHaveURL(/\/$/)
      await expect.poll(() => mainScrollTop(page)).toBe(0)

      await page.goBack()
      await expect(page).toHaveURL(/\/access-logs$/)
      await expect(firstRow(page)).toBeVisible()
      await expect
        .poll(async () => Math.abs((await mainScrollTop(page)) - scrolled))
        .toBeLessThanOrEqual(10)
    })

    test("a filter change keeps the scroll", async ({ page }) => {
      await openAccessLogs(page)
      const scrolled = await scrollAboveFirstRow(page)

      // The filter bar sits above the scrolled-away top, and click() would scroll to it.
      await (await inViewActionsButton(page)).click()
      const filtered = page.waitForResponse((response) =>
        new URL(response.url()).searchParams.has("ipAddressNotIn"),
      )
      // The phone drawer has a Filter and an Exclude button per value; desktop a menu item.
      await page
        .getByRole(viewport.name === "desktop" ? "menuitem" : "radio", {
          name: "Exclude IP",
          exact: true,
        })
        .click()
      await expect.poll(() => new URL(page.url()).searchParams.get("ipx")).toMatch(/192\.0\.2\./)
      await filtered
      await expect(firstRow(page)).toBeVisible()
      expect(await settledScrollTop(page)).toBe(scrolled)
    })

    test("opening and closing the IP inspector keeps the scroll", async ({ page }) => {
      await openAccessLogs(page)
      const scrolled = await scrollMain(page, 400)

      await (await inViewActionsButton(page)).click()
      await page
        .getByRole(viewport.name === "desktop" ? "menuitem" : "button", {
          name: "Inspect IP",
          exact: true,
        })
        .click()
      await expect(page).toHaveURL(/inspect=/)
      await expect(page.getByRole("dialog").filter({ visible: true }).first()).toBeVisible()
      expect(await settledScrollTop(page)).toBe(scrolled)
      await page.keyboard.press("Escape")
      await expect(page).not.toHaveURL(/inspect=/)
      await expect(page.getByRole("dialog").filter({ visible: true })).toHaveCount(0)
      expect(await settledScrollTop(page)).toBe(scrolled)
    })
  })
}

function agent(instanceName: string, overrides: Partial<InstanceView> = {}): InstanceView {
  const now = new Date().toISOString()
  return {
    instanceName,
    mode: "agent",
    appVersion: "0.20.0",
    schemaRevision: "7c1e9a",
    bootId: `boot-${instanceName}`,
    startedAt: now,
    lastSeen: now,
    isSelf: false,
    checkingIn: true,
    status: "ok",
    problems: [],
    payload: null,
    health: null,
    serverLocations: [],
    ...overrides,
  }
}

test.describe("short desktop", () => {
  test.use({ viewport: { width: 1360, height: 520 } })

  test("an Agents deep link from a scrolled Status page shows the agent's row", async ({
    page,
  }) => {
    await setupPage(page)
    const target = "agent-15"
    const instances: InstancesResponse = {
      checkedAt: new Date().toISOString(),
      head: { instanceName: "head", appVersion: "0.20.0", schemaRevision: "7c1e9a" },
      instances: [
        agent("head", { mode: "full", isSelf: true }),
        ...Array.from({ length: 14 }, (_, index) =>
          agent(`agent-${String(index + 1).padStart(2, "0")}`),
        ),
        agent(target, {
          status: "critical",
          problems: [
            {
              id: "instance-schema-behind",
              severity: "critical",
              summary: `${target} runs an older database migration.`,
            },
          ],
        }),
      ],
    }
    await page.route(
      (url) => url.pathname.replace(/\/$/, "") === "/api/v1/instances",
      (route) => route.fulfill({ json: instances }),
    )
    await page.goto("/settings/status")
    const deepLink = page.getByRole("link", { name: `Open ${target} on the Agents page` })
    await expect(deepLink).toBeVisible()
    await scrollMain(page, 300)

    await deepLink.click()
    await expect(page).toHaveURL(new RegExp(`/settings/agents\\?instance=${target}$`))
    await expect(page.getByRole("row").filter({ hasText: target }).first()).toBeInViewport({
      ratio: 1,
    })
  })
})
