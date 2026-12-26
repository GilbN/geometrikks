import type { IpProfileResponse } from "../../resources/generated/api/types.gen"
import { crowdsecStatus, ipProfile, dropListing } from "./api-stubs"
import { expect, test, type Page } from "@playwright/test"
import { login } from "./login"

test.use({
  viewport: { width: 393, height: 852 },
  hasTouch: true,
  isMobile: true,
})

const IP = "192.0.2.1"
const HOSTING_HINT = /hosting or cloud provider's network/
const DECISION_HINT = "Active CrowdSec ban decision"

async function routeProfile(page: Page, overrides: Partial<IpProfileResponse> = {}) {
  await page.route("**/api/v1/analytics/ip-profile?*", (route) =>
    route.fulfill({
      json: ipProfile(IP, { asn: 64500, ...overrides }),
    }),
  )
}

const openSheet = (page: Page) => page.locator('[data-slot="sheet-content"][data-state="open"]')
const hint = (page: Page) => page.locator('[data-slot="popover-content"]')

test("a tap on a signal badge shows its explanation and a tap outside hides it", async ({
  page,
}) => {
  await login(page)
  await routeProfile(page)
  await page.goto(`/access-logs?inspect=${IP}`)
  const badge = openSheet(page).getByText("Warning · Hosting ASN", { exact: true })
  await badge.tap()
  await expect(hint(page)).toHaveText(HOSTING_HINT)
  await page.touchscreen.tap(200, 700)
  await expect(hint(page)).toHaveCount(0)
  await expect(openSheet(page)).toBeVisible()
})

test("a tap on a decision badge in an expandable row leaves the row closed", async ({ page }) => {
  await login(page)
  await crowdsecStatus(page)
  await page.route("**/api/v1/crowdsec/decisions?*", (route) =>
    route.fulfill({
      json: {
        items: [
          {
            city: null,
            countryCode: "NO",
            countryName: "Norway",
            decisionCount: 2,
            duration: "3h",
            ip: IP,
            origins: ["crowdsec"],
            requestCount24h: 0,
            scope: "Ip",
            type: "ban",
            decisions: [
              {
                duration: "3h",
                id: 1,
                origin: "crowdsec",
                scenario: "crowdsecurity/ssh-bf",
                type: "ban",
              },
              {
                duration: "2h",
                id: 2,
                origin: "crowdsec",
                scenario: "crowdsecurity/http-probing",
                type: "ban",
              },
            ],
          },
        ],
        total: 1,
        limit: 10,
        offset: 0,
        totalDecisions: 2,
      },
    }),
  )
  await page.goto("/security")
  const row = page.getByRole("button", { expanded: false }).filter({ hasText: IP })
  await row.locator("[data-badge-hint]").tap()
  await expect(hint(page)).toHaveText(DECISION_HINT)
  await expect(page.getByText("crowdsecurity/ssh-bf")).toHaveCount(0)
  // A real tap focuses a button in Chromium, and that closes the hint. iOS moves no focus on a tap.
  await row
    .locator("span", { has: page.getByRole("button", { name: /copy/i }) })
    .last()
    .dispatchEvent("click")
  await expect(hint(page)).toHaveCount(0)
})

test("the DROP badge's explanation and its record link stay separate taps", async ({ page }) => {
  await login(page)
  await routeProfile(page)
  await dropListing(page, "192.0.2.0/24", "SBL1")
  await page.goto(`/access-logs?inspect=${IP}`)
  const badge = openSheet(page).locator('[data-slot="popover-trigger"]').filter({ hasText: "DROP" })
  await badge.tap({ position: { x: 12, y: 8 } })
  await expect(hint(page)).toHaveText("On the DROP list as SBL1")
  await page.touchscreen.tap(200, 700)
  await expect(hint(page)).toHaveCount(0)
  const opened = page.context().waitForEvent("page")
  await openSheet(page).getByRole("link", { name: "SBL1" }).tap()
  await (await opened).close()
  await expect(hint(page)).toHaveCount(0)
})

test("the badge count reveals full labels and keeps keyboard focus", async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await login(page)
  await routeProfile(page, {
    totalRequests: 200,
    status4xx: 180,
    distinctPaths: 125,
    malformedRequests: 5,
    peak: { hits: 125, errorHits: 0, timestamp: "2026-11-07T00:00:00Z" },
  })
  await dropListing(page, "192.0.2.0/24", "SBL1")
  await page.goto(`/access-logs?inspect=${IP}`)
  const badges = page.getByRole("group", { name: "IP badges" })
  const toggle = openSheet(page).locator("button[aria-controls][aria-label*='badge']")
  await expect(badges).toContainText("DROP")
  await expect(badges).toContainText("90% 4xx")
  const shown = await badges.locator(":scope > span").count()
  await expect(toggle).toHaveAccessibleName(new RegExp(`Show ${6 - shown} more`))
  await toggle.press("Enter")
  await expect(toggle).toBeFocused()
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(badges.getByRole("link", { name: "SBL1" })).toBeVisible()
  await expect(badges).toContainText("Warning · Hosting ASN")
  await toggle.press("Space")
  await expect(toggle).toBeFocused()
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await expect(badges).not.toContainText("Hosting ASN")
})
