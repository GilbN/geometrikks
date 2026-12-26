import { accessLog, crowdsecStatus, ipProfile, dropListing } from "./api-stubs"
import { expect, test, type Locator, type Page } from "@playwright/test"
import { login } from "./login"
import type {
  AbuseIpdbBlacklistResponse,
  AbuseIpdbStatusResponse,
  AbuseReportResponse,
} from "../../resources/generated/api/types.gen"
import { abuseRequest, evidence, ipEvidence } from "./abuse-report-fixtures"

const LISTED_IP = "3.5.140.2"
const LISTED_IPV6 = "2600:1f18::1"
const UNLISTED_IP = "3.5.140.9"
const BADGE_LABEL = "AbuseIPDB blacklist"
const BADGE_HINT = "On AbuseIPDB's blacklist of IPs with a 100% abuse confidence score"
const SETTLE_MS = 300
const BLACKLIST_TITLE = "On AbuseIPDB's blacklist"
const IP_NOTICE_HEADLINE = "On AbuseIPDB's blacklist, with a 100% abuse confidence score."
const NOTICE_NOTE =
  "AbuseIPDB forbids republishing its blacklist, so the report text leaves this out."
const REPORT_ASN = 16509

const statusOn: AbuseIpdbStatusResponse = {
  enabled: false,
  reportingEnabled: false,
  blacklistEnabled: true,
  reports: null,
  checks: null,
}

const listed: AbuseIpdbBlacklistResponse = {
  generatedAt: "2026-11-08T06:00:00Z",
  refreshedAt: "2026-11-08T06:05:00Z",
  ips: [LISTED_IP, LISTED_IPV6],
}

async function setup(
  page: Page,
  options: {
    status?: AbuseIpdbStatusResponse
    rowIps?: string[]
    writeEnabled?: boolean
    bannedIps?: { ip: string; type: string }[]
  } = {},
) {
  const recorded = { blacklistRequests: 0, status: options.status ?? statusOn }
  const rowIps = options.rowIps ?? [LISTED_IP]
  await login(page)
  await page.route("**/api/v1/abuseipdb/status", (route) =>
    route.fulfill({ json: recorded.status }),
  )
  await page.route("**/api/v1/abuseipdb/blacklist", (route) => {
    recorded.blacklistRequests += 1
    return route.fulfill({ json: listed })
  })
  await crowdsecStatus(page, { writeEnabled: options.writeEnabled ?? false })
  await page.route("**/api/v1/crowdsec/banned-ips", (route) =>
    route.fulfill({ json: options.bannedIps ?? [] }),
  )
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
    (route) =>
      route.fulfill({
        json: {
          items: rowIps.map((ipAddress, index) =>
            accessLog({
              id: index + 1,
              ipAddress,
              timestamp: new Date().toISOString(),
              ...abuseRequest,
            }),
          ),
          total: rowIps.length,
          limit: 20,
          offset: 0,
        },
      }),
  )
  return recorded
}

function ipReport(ipAddress: string): AbuseReportResponse {
  const report = evidence(ipEvidence({ ipAddress }))
  return { ...report, target: { ...report.target, ipAddress } }
}

const asnReport = (): AbuseReportResponse => ({
  ...evidence(),
  target: {
    kind: "asn",
    ipAddress: null,
    asn: REPORT_ASN,
    asnDrop: false,
    asnOrganization: "Amazon.com, Inc.",
  },
  ipCount: 3,
  ips: [
    ipEvidence({ ipAddress: LISTED_IP }),
    ipEvidence({ ipAddress: LISTED_IPV6 }),
    ipEvidence({ ipAddress: UNLISTED_IP }),
  ],
})

/** Answers abuse reports from the request's target. `holdAsn` keeps the ASN report until `releaseAsn`. */
async function routeAbuseReports(page: Page, { holdAsn = false } = {}) {
  let releaseAsn = () => {}
  const asnReleased = new Promise<void>((resolve) => (releaseAsn = resolve))
  let asnArrived = () => {}
  const asnRequested = new Promise<void>((resolve) => (asnArrived = resolve))
  await page.route("**/api/v1/analytics/ip-profile?*", (route) => {
    const ipAddress = new URL(route.request().url()).searchParams.get("ipAddress") ?? LISTED_IP
    return route.fulfill({
      json: ipProfile(ipAddress, { asn: REPORT_ASN, asnOrganization: "Amazon.com, Inc." }),
    })
  })
  await page.route("**/api/v1/reports/abuse?*", async (route) => {
    const params = new URL(route.request().url()).searchParams
    if (params.get("asn") !== null) {
      asnArrived()
      if (holdAsn) await asnReleased
      return route.fulfill({ json: asnReport() })
    }
    return route.fulfill({ json: ipReport(params.get("ipAddress") ?? LISTED_IP) })
  })
  return { asnRequested, releaseAsn }
}

async function openAbuseReport(page: Page, ip: string) {
  await page.goto(`/access-logs?inspect=${ip}`)
  await openSheet(page).getByRole("button", { name: "Abuse report" }).click()
  const dialog = page.locator('[data-slot="dialog-content"][data-state="open"]')
  await expect(dialog.getByLabel("Report preview")).toContainText(ip)
  return dialog
}

const dialogTitle = (dialog: Locator) => dialog.locator('[data-slot="dialog-title"]')

const srTexts = (mark: Locator) =>
  mark
    .locator("[data-sr-text]")
    .evaluateAll((suffixes) => suffixes.map((suffix) => suffix.getAttribute("data-sr-text")))

const ipActions = (page: Page, ip = LISTED_IP) =>
  page.getByRole("button", { name: `Actions for ${ip}` }).first()
const openDrawer = (page: Page) => page.locator('[data-slot="drawer-content"][data-state="open"]')
const openSheet = (page: Page) => page.locator('[data-slot="sheet-content"][data-state="open"]')
const openMenu = (page: Page) =>
  page.locator('[data-slot="dropdown-menu-content"][data-state="open"]')
const badgeIn = (container: Locator) => container.getByText(BADGE_LABEL, { exact: true })
const hint = (page: Page) => page.locator('[data-slot="popover-content"]')

test.describe("desktop", () => {
  test.use({ viewport: { width: 1360, height: 900 } })

  test("a record sheet marks a listed IP", async ({ page }) => {
    await setup(page)
    await page.goto("/access-logs")
    await page.getByText("/.env").first().click()
    await expect(badgeIn(openSheet(page))).toBeVisible()
  })

  test("the inspector header marks a listed IP", async ({ page }) => {
    await setup(page)
    await page.goto(`/access-logs?inspect=${LISTED_IP}`)
    const sheet = openSheet(page)
    const badge = badgeIn(sheet)
    await expect(badge).toBeVisible()
    await badge.hover()
    await expect(page.getByRole("tooltip")).toHaveText(BADGE_HINT)
  })

  test("the inspector leaves an unlisted IP unmarked", async ({ page }) => {
    await setup(page, { rowIps: [UNLISTED_IP] })
    const blacklistAnswered = page.waitForResponse("**/api/v1/abuseipdb/blacklist")
    await page.goto(`/access-logs?inspect=${UNLISTED_IP}`)
    await blacklistAnswered
    const sheet = openSheet(page)
    await expect(sheet).toBeVisible()
    await page.waitForTimeout(SETTLE_MS)
    await expect(badgeIn(sheet)).toHaveCount(0)
  })

  test("with the feature off nothing is fetched or marked", async ({ page }) => {
    const recorded = await setup(page, { status: { ...statusOn, blacklistEnabled: false } })
    const statusAnswered = page.waitForResponse("**/api/v1/abuseipdb/status")
    await page.goto(`/access-logs?inspect=${LISTED_IP}`)
    await statusAnswered
    const sheet = openSheet(page)
    await expect(sheet).toBeVisible()
    await expect(sheet.getByRole("link", { name: "AbuseIPDB" })).toBeVisible()
    await page.waitForTimeout(SETTLE_MS)
    await expect(badgeIn(sheet)).toHaveCount(0)
    expect(recorded.blacklistRequests).toBe(0)
  })

  test("turning the feature off mid-session removes the mark", async ({ page }) => {
    await page.clock.install()
    const recorded = await setup(page)
    await page.goto(`/access-logs?inspect=${LISTED_IP}`)
    const badge = badgeIn(openSheet(page))
    await expect(badge).toBeVisible()

    recorded.status = { ...statusOn, blacklistEnabled: false }
    const statusAnswered = page.waitForResponse("**/api/v1/abuseipdb/status")
    await page.clock.fastForward("01:05")
    await page.evaluate(() =>
      document.dispatchEvent(new Event("visibilitychange", { bubbles: true })),
    )
    await statusAnswered
    await expect(badge).toHaveCount(0)
  })

  test("the access log outlines a listed IP", async ({ page }) => {
    await setup(page, { rowIps: [LISTED_IP, UNLISTED_IP] })
    const blacklistAnswered = page.waitForResponse("**/api/v1/abuseipdb/blacklist")
    await page.goto("/access-logs")
    await blacklistAnswered
    const mark = page.getByTitle(BLACKLIST_TITLE, { exact: true })
    await expect(mark).toHaveCount(1)
    await expect(mark).toHaveText(LISTED_IP)
    await expect(mark).toHaveCSS("outline-style", "dashed")
    await page.waitForTimeout(SETTLE_MS)
    await expect(page.getByText(UNLISTED_IP, { exact: true })).not.toHaveAttribute("title")
  })

  test("a banned IP on both lists keeps the fill, one outline and every name", async ({ page }) => {
    await dropListing(page, "3.5.140.0/24", "SBL000001")
    await setup(page, { bannedIps: [{ ip: LISTED_IP, type: "ban" }] })
    await page.goto("/access-logs")
    const mark = page.getByTitle(
      "Active CrowdSec ban decision. On the DROP list (SBL000001). On AbuseIPDB's blacklist",
      { exact: true },
    )
    await expect(mark).toHaveCSS("outline-style", "dashed")
    await expect(mark).not.toHaveCSS("background-color", "rgba(0, 0, 0, 0)")
    await expect(mark.locator("[data-sr-text]")).toHaveCount(3)
    expect(await srTexts(mark)).toEqual([
      " (Banned)",
      " (on the DROP list as SBL000001)",
      " (on AbuseIPDB's blacklist)",
    ])
  })

  test("the outline finds another spelling of a listed IPv6 address", async ({ page }) => {
    await setup(page, { rowIps: ["2600:1F18:0:0::1"] })
    await page.goto("/access-logs")
    await expect(page.getByTitle(BLACKLIST_TITLE, { exact: true })).toHaveText("2600:1F18:0:0::1")
  })

  test("every row shares one download", async ({ page }) => {
    const recorded = await setup(page, { rowIps: [LISTED_IP, UNLISTED_IP, LISTED_IPV6] })
    await page.goto("/access-logs")
    await expect(ipActions(page)).toBeVisible()
    await ipActions(page).click()
    await expect(badgeIn(openMenu(page))).toBeVisible()
    expect(recorded.blacklistRequests).toBe(1)
  })
})

test.describe("abuse report dialog", () => {
  test.use({ viewport: { width: 1360, height: 900 } })

  test("an IP report notes a listed IP and keeps it out of the text", async ({ page }) => {
    await setup(page)
    await routeAbuseReports(page)
    const dialog = await openAbuseReport(page, LISTED_IP)
    await expect(dialogTitle(dialog).getByText("Blacklist", { exact: true })).toBeVisible()
    await expect(dialog.getByText(IP_NOTICE_HEADLINE, { exact: true })).toBeVisible()
    await expect(dialog.getByText(NOTICE_NOTE, { exact: true })).toBeVisible()
    const reportText = await dialog.getByLabel("Report preview").textContent()
    expect(reportText).not.toContain("AbuseIPDB")
    expect(reportText?.toLowerCase()).not.toContain("blacklist")
  })

  test("an ASN report counts its listed addresses", async ({ page }) => {
    await setup(page)
    const { asnRequested, releaseAsn } = await routeAbuseReports(page, { holdAsn: true })
    const dialog = await openAbuseReport(page, LISTED_IP)
    await expect(dialog.getByText(IP_NOTICE_HEADLINE, { exact: true })).toBeVisible()

    await dialog.getByRole("radio", { name: `All of AS${REPORT_ASN}` }).click()
    await asnRequested
    await expect(dialog.getByText(NOTICE_NOTE, { exact: true })).toHaveCount(0)

    releaseAsn()
    await expect(
      dialog.getByText("2 of the 3 addresses the report lists are on AbuseIPDB's blacklist.", {
        exact: true,
      }),
    ).toBeVisible()
    await expect(dialog.getByText(NOTICE_NOTE, { exact: true })).toBeVisible()
    await expect(dialogTitle(dialog).getByText("Blacklist", { exact: true })).toHaveCount(0)
  })

  test("an unlisted IP gets no notice", async ({ page }) => {
    await setup(page, { rowIps: [UNLISTED_IP] })
    await routeAbuseReports(page)
    const blacklistAnswered = page.waitForResponse("**/api/v1/abuseipdb/blacklist")
    const reportAnswered = page.waitForResponse("**/api/v1/reports/abuse?*")
    const dialog = await openAbuseReport(page, UNLISTED_IP)
    await Promise.all([blacklistAnswered, reportAnswered])
    await page.waitForTimeout(SETTLE_MS)
    await expect(dialogTitle(dialog).getByText("Blacklist", { exact: true })).toHaveCount(0)
    await expect(dialog.getByText(IP_NOTICE_HEADLINE, { exact: true })).toHaveCount(0)
  })
})

test.describe("portrait phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })

  test("the bottom drawer header marks a listed IP", async ({ page }) => {
    await setup(page)
    await page.goto("/access-logs")
    await ipActions(page).click()
    const drawer = openDrawer(page)
    await expect(badgeIn(drawer)).toBeVisible()
  })

  test("a tap on the mark explains it and leaves the inspector open", async ({ page }) => {
    await setup(page)
    await page.goto(`/access-logs?inspect=${LISTED_IP}`)
    const sheet = openSheet(page)
    await badgeIn(sheet).tap()
    await expect(hint(page)).toHaveText(BADGE_HINT)
    await page.touchscreen.tap(200, 700)
    await expect(hint(page)).toHaveCount(0)
    await expect(sheet).toBeVisible()
  })
})
