import { expect, type Locator, type Page } from "@playwright/test"
import { findMap } from "./stabilize"

export type PlannedShot = {
  name: string
  scene: string
  title: string
  path: string
  live: boolean
  theme: "dark" | "light"
  viewport: {
    name: "desktop" | "phone" | "landscape"
    width: number
    height: number
    deviceScaleFactor: number
    isMobile: boolean
    safeArea: { top: number; right: number; bottom: number; left: number } | null
  }
}

export type PlannedTake = {
  name: string
  clip: "tour-clip" | "attack-clip"
  cut: "desktop" | "phone"
  chapters: string[]
  viewport: PlannedShot["viewport"]
  params: {
    attackers: [string, string]
    /** "City, CC" per attacker, as the live feed writes it. */
    attackerPlaces: Record<string, string>
    liveDir: string
    burstDir: string
    framesDir: string
  }
}

export type CapturePlan = {
  baseUrl: string
  pngDir: string
  abuseipdb: {
    status: unknown
    blacklist: unknown
    checks: Record<string, unknown>
    flaggedTraffic: unknown
  }
  shots: PlannedShot[]
  clips: PlannedTake[]
}

export type Stage = (page: Page, shot: PlannedShot) => Promise<void>

/** localStorage a scene needs before its first load, on top of what prepareContext sets. */
export const SCENE_STORAGE: Record<string, Record<string, string>> = {
  map: { "geometrikks-map-layer": "markers", "geometrikks-map-live": "false" },
  "banned-inspector": { "geometrikks-map-layer": "banned", "geometrikks-map-live": "false" },
  "ip-inspector": { "geometrikks-map-layer": "markers", "geometrikks-map-live": "false" },
  "abuse-report": { "geometrikks-map-layer": "markers", "geometrikks-map-live": "false" },
  "banned-map": { "geometrikks-map-layer": "banned", "geometrikks-map-live": "false" },
  satellite: {
    "geometrikks-map-layer": "markers",
    "geometrikks-map-live": "false",
    "geometrikks-map-satellite": "true",
  },
  live: { "geometrikks-map-layer": "markers", "geometrikks-map-live": "true" },
}

/** Every scene whose path loads the map, which `settle` then waits on. */
export function onMap(shot: PlannedShot): boolean {
  return new URL(shot.path, "http://shots.invalid").pathname === "/map"
}

const LOAD_TIMEOUT = 60_000

async function noSkeletons(scope: Page | Locator): Promise<void> {
  await expect(scope.locator('[data-slot="skeleton"]')).toHaveCount(0, { timeout: LOAD_TIMEOUT })
}

async function animationsDone(locator: Locator): Promise<void> {
  await locator.evaluate((element) =>
    Promise.all(element.getAnimations({ subtree: true }).map((animation) => animation.finished)),
  )
}

async function tableRows(page: Page): Promise<void> {
  await expect(page.locator("tr[data-index]").first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  await noSkeletons(page)
}

async function charts(page: Page): Promise<void> {
  await expect(page.locator(".recharts-surface").first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  await noSkeletons(page)
}

/** The address the inspector and the report scene open, DOC_INSPECT_IP in doc_traffic.py. */
export const REPORTED_IP = "198.51.100.14"

const inspectorSheet = (page: Page) =>
  page.locator('[data-slot="sheet-content"][data-state="open"]')

/**
 * A badge whose text matches. A badge with a hint is its hint's trigger, which replaces its data-slot:
 * the tooltip's on a desktop, and on a touch screen the popover's, marked data-badge-hint.
 */
const badge = (scope: Locator, text: RegExp) =>
  scope
    .locator('[data-slot="badge"], [data-slot="tooltip-trigger"], [data-badge-hint]')
    .filter({ hasText: text })

/** Typed into the palette: the start of a documentation range the fixture traffic comes from. */
const PALETTE_QUERY = "198.51.100"

/** The Muted IPs fixture's notes, in MUTED_ENTRIES order in muted.py. */
export const MUTED_NOTES = ["This laptop", "Uptime monitor", "Home network"]
const MUTED_ENTRIES = MUTED_NOTES.length

/**
 * The muted list loads after the page, and the page then reloads its rows without the muted
 * addresses. The switch shows once the list is in: as a button with the count on the desktop
 * filter bar, as a count on the phone's Filters button. A URL that already filters gives the phone
 * button a count before the list is in, so pass `urlFilters` to wait for one more than that.
 */
async function mutedSwitch(page: Page, shot: PlannedShot, urlFilters?: number): Promise<void> {
  const count = urlFilters === undefined ? "\\d+" : String(urlFilters + 1)
  const control =
    shot.viewport.name === "desktop" || shot.path === "/"
      ? page
          .getByRole("button", { name: "Hide muted IPs", pressed: true })
          .filter({ hasText: String(MUTED_ENTRIES) })
      : page.getByRole("button", { name: new RegExp(`^Filters\\b.*\\(${count}\\)$`) })
  await expect(control).toBeVisible({ timeout: LOAD_TIMEOUT })
}

/**
 * The problem the seed's media.example.com outage starts inside the last day, so the page marks it
 * new. OUTAGE_HOST in tests/seed/errors.py.
 */
export const OUTAGE_SIGNATURE =
  "connect() failed (111: Connection refused) while connecting to upstream"

export const outageProblem = (page: Page) =>
  page.locator(`tr[aria-label^="error problem, ${OUTAGE_SIGNATURE}, "]`)

/** The Problems tab loaded, with the outage's problem marked new. */
async function errorProblems(page: Page, shot: PlannedShot): Promise<void> {
  await mutedSwitch(page, shot)
  await expect(page.getByRole("tab", { name: "Problems", selected: true })).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
  const row = outageProblem(page)
  await expect(row).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect(row.getByText(/^new\b/i).first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  await noSkeletons(page)
}

/** The record sheet a row opens: a side sheet on a desktop, full screen on a phone. */
async function recordSheet(page: Page, text: string | RegExp): Promise<Locator> {
  const sheet = inspectorSheet(page)
  await expect(sheet).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect(sheet.getByText(text).first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  await noSkeletons(sheet)
  await animationsDone(sheet)
  return sheet
}

/** The inspector beside the page, from 1600 px wide. */
const inspectorDock = (page: Page) => page.locator('[data-slot="inspector-dock"]')

async function locatedInspector(page: Page): Promise<Locator> {
  const sheet = inspectorSheet(page)
  await expect(sheet.getByRole("link", { name: /^Show approximate location on map/ })).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
  await expect(sheet.getByRole("application", { name: /^Requests by time/ })).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
  return sheet
}

/** The inspector for the documentation visitor, with its ban, DROP, AbuseIPDB blacklist and score badges, its ASN and every block loaded. */
async function inspector(page: Page, sheet: Locator = inspectorSheet(page)): Promise<Locator> {
  await expect(sheet).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect(sheet.getByText("AS64496 Fictional Example Hosting", { exact: true })).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
  await expect(sheet.getByText(/^Banned · /)).toBeVisible({ timeout: LOAD_TIMEOUT })
  const more = sheet.getByRole("button", { name: /^Show .+ more badges? and full details/ })
  const score = badge(sheet, /AbuseIPDB 100% · 412 reports$/)
  await expect(more.or(score).first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  if (await more.isVisible()) await more.click()
  await expect(badge(sheet, /^DROP\W*SBL/)).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect(badge(sheet, /^AbuseIPDB blacklist$/)).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect(score).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
  await noSkeletons(sheet)
  await animationsDone(sheet)
  return sheet
}

/** The page's own tab bar, the one holding Reports. The Decisions and Alerts tables have tab rows of their own. */
const securityTabs = (page: Page) =>
  page.getByRole("tablist").filter({ has: page.getByRole("tab", { name: "Reports" }) })

async function securityTab(page: Page, name: string): Promise<void> {
  const tabs = securityTabs(page)
  await expect(tabs.getByRole("tab")).toHaveText(["Decisions", "Alerts", "DROP", "Reports"], {
    timeout: LOAD_TIMEOUT,
  })
  await expect(tabs.getByRole("tab", { name, selected: true })).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
}

const reportRows = (page: Page) => page.locator('tr[aria-label^="Report of "]')

/** Opens Report to AbuseIPDB… from the row's actions menu, a dropdown's Report abuse submenu on desktop and a drawer on a phone. */
async function openReportDialog(page: Page, shot: PlannedShot, ip: string): Promise<void> {
  await reportRows(page)
    .filter({ hasText: ip })
    .first()
    .getByRole("button", { name: `Actions for ${ip}` })
    .click()
  if (!shot.viewport.isMobile) await page.getByRole("menuitem", { name: "Report abuse" }).click()
  const item = page.getByRole(shot.viewport.isMobile ? "button" : "menuitem", {
    name: /^Report to AbuseIPDB…/,
  })
  await expect(item).toBeEnabled({ timeout: LOAD_TIMEOUT })
  await item.click()
}

async function mapDetail(page: Page, shot: PlannedShot): Promise<void> {
  const detail = shot.viewport.isMobile
    ? page.locator('section[role="dialog"][aria-modal="false"]')
    : page.locator(".maplibregl-popup.geo-popup")
  await expect(detail).toBeVisible({ timeout: LOAD_TIMEOUT })
  // GeoMap drops ?focus once it has opened the location; the panel must outlive that.
  await expect(page).not.toHaveURL(/[?&]focus=/, { timeout: LOAD_TIMEOUT })
  await expect(page.locator(".maplibregl-map[data-focusing]")).toHaveCount(0, {
    timeout: LOAD_TIMEOUT,
  })
  await expect(detail.locator(".animate-spin")).toHaveCount(0, { timeout: LOAD_TIMEOUT })
  await expect(detail).toBeVisible()
  await animationsDone(detail)
}

type CameraMap = {
  once(type: string): Promise<unknown>
  isMoving(): boolean
  getContainer(): HTMLElement
  getCenter(): { lat: number }
  jumpTo(options: { center: [number, number]; zoom: number }): void
  getStyle(): { sources: Record<string, { type: string }> }
  isSourceLoaded(id: string): boolean
}

/** Runs `move` on the map and waits for its camera to stop. */
async function moveCamera(page: Page, move: () => Promise<void>): Promise<void> {
  await findMap(page)
  await page.evaluate(() => {
    const map = window.__shotsMap as unknown as CameraMap
    ;(window as unknown as { __shotsMoved: Promise<unknown> }).__shotsMoved = map.once("moveend")
  })
  await move()
  await page.evaluate(() =>
    Promise.race([
      (window as unknown as { __shotsMoved: Promise<unknown> }).__shotsMoved,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error("the map camera did not stop within 15 s")), 15_000),
      ),
    ]),
  )
}

/** Fits the camera to the plotted points: the panel's button on a desktop, All traffic in the phone's pill. */
async function fitToData(page: Page, shot: PlannedShot): Promise<void> {
  const fit = shot.viewport.isMobile
    ? page
        .getByRole("navigation", { name: "Map actions" })
        .getByRole("button", { name: "All traffic", exact: true })
    : page.getByRole("button", { name: "Fit to data bounds" })
  await expect(fit).toBeEnabled({ timeout: LOAD_TIMEOUT })
  await moveCamera(page, () => fit.click())
}

/** Mercator draws the world 512 px wide at zoom 0; one copy across the map means no repeats beside it. */
async function oneWorldAcross(page: Page): Promise<void> {
  await moveCamera(page, () =>
    page.evaluate(() => {
      const map = window.__shotsMap as unknown as CameraMap
      map.jumpTo({
        center: [0, map.getCenter().lat],
        zoom: Math.log2(map.getContainer().clientWidth / 512),
      })
    }),
  )
  await page.waitForFunction(
    () => {
      const map = window.__shotsMap as unknown as CameraMap
      return (
        !map.isMoving() &&
        Object.entries(map.getStyle().sources)
          .filter(([, source]) => source.type === "vector" || source.type === "raster")
          .every(([id]) => map.isSourceLoaded(id))
      )
    },
    undefined,
    { timeout: LOAD_TIMEOUT },
  )
}

async function liveRequests(page: Page, shot: PlannedShot): Promise<void> {
  await liveRate(page, shot)
  if (shot.viewport.name === "landscape") await oneWorldAcross(page)
}

async function liveRate(page: Page, shot: PlannedShot): Promise<void> {
  if (shot.viewport.isMobile) {
    const pill = page.locator("[data-live-pill] button")
    await expect
      .poll(
        async () =>
          Number(
            /^(\d+) requests per minute/.exec((await pill.getAttribute("aria-label")) ?? "")?.[1] ??
              0,
          ),
        {
          timeout: LOAD_TIMEOUT,
        },
      )
      .toBeGreaterThanOrEqual(8)
    return
  }
  const rail = page.getByRole("complementary", { name: "Live traffic" })
  await expect(rail).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect
    .poll(() => rail.locator("[data-live-request]").count(), { timeout: LOAD_TIMEOUT })
    .toBeGreaterThanOrEqual(8)
}

export const STAGES: Record<string, Stage> = {
  login: async (page) => {
    await expect(page.locator('input[autocomplete="username"]')).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
  },
  async dashboard(page, shot) {
    await mutedSwitch(page, shot)
    await expect(page.locator(".overview [data-chart] .recharts-surface").first()).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await page.getByRole("heading", { name: "Traffic origins" }).scrollIntoViewIfNeeded()
    await expect(page.getByText(/^Snapshot at /)).toBeVisible({ timeout: LOAD_TIMEOUT })
    await page.locator(".overview").evaluate((overview) => overview.closest("main")?.scrollTo(0, 0))
    await noSkeletons(page)
  },
  "flagged-traffic": async (page, shot) => {
    await STAGES.dashboard(page, shot)
    const panel = page.locator('[data-slot="card"]').filter({ hasText: "Flagged traffic" })
    await panel.getByRole("button", { name: "Show busiest IPs" }).click()
    if (shot.viewport.isMobile) {
      await panel.getByRole("tab", { name: "DROP only" }).click()
    }
    await expect(panel.getByRole("tabpanel")).toBeVisible()
    await animationsDone(panel)
    await panel.evaluate((card) => card.scrollIntoView({ block: "center" }))
  },
  "all-metrics": async (page, shot) => {
    await mutedSwitch(page, shot)
    await page.getByRole("tab", { name: "All metrics" }).click()
    await page.getByRole("button", { name: "Requests and geo events" }).click()
    await expect(page.getByText("Geo events", { exact: true }).first()).toBeVisible()
    await noSkeletons(page)
  },
  map: mapDetail,
  "access-logs": async (page, shot) => {
    await mutedSwitch(page, shot)
    await tableRows(page)
  },
  "copy-rows": async (page, shot) => {
    await tableRows(page)
    if (shot.viewport.isMobile) {
      await page.locator("tr[data-index]").first().click()
      const sheet = await recordSheet(page, /^Request #/)
      await sheet.getByRole("button", { name: /^Actions for / }).click()
      const drawer = page.locator('[data-slot="drawer-content"]')
      await expect(drawer.getByRole("button", { name: "Copy as Markdown" })).toBeVisible()
      await animationsDone(drawer)
      return
    }
    await page.getByRole("button", { name: "Select", exact: true }).click()
    const rows = page.locator("tr[data-index]").getByRole("checkbox")
    await rows.first().click()
    await rows.nth(2).click({ modifiers: ["Shift"] })
    await expect(
      page.locator("footer").getByText("3 selected", { exact: true }).last(),
    ).toBeVisible()
  },
  "filter-drawer": async (page, shot) => {
    await mutedSwitch(page, shot)
    await tableRows(page)
    await page.getByRole("button", { name: /^Filters/ }).click()
    const drawer = page.locator('[data-slot="drawer-content"]')
    await expect(drawer.getByRole("heading", { name: "Filters" })).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await expect(drawer.getByText(`${MUTED_ENTRIES} hidden`, { exact: true })).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await animationsDone(drawer)
  },
  "geo-logs": async (page, shot) => {
    await mutedSwitch(page, shot)
    await tableRows(page)
    await charts(page)
  },
  "debug-logs": tableRows,
  "error-logs": errorProblems,
  "error-problem": async (page, shot) => {
    await errorProblems(page, shot)
    await outageProblem(page).click()
    const sheet = await recordSheet(page, OUTAGE_SIGNATURE)
    await expect(sheet.getByText("Paths", { exact: true })).toBeVisible({ timeout: LOAD_TIMEOUT })
    await expect(sheet.getByText(/^502$/).first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  },
  "error-line": async (page, shot) => {
    await mutedSwitch(page, shot)
    await expect(page.getByRole("tab", { name: "Lines", selected: true })).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await tableRows(page)
    await page
      .locator(`tr[aria-label^="Error line "][aria-label$=", error, ${OUTAGE_SIGNATURE}"]`)
      .first()
      .click()
    const sheet = await recordSheet(page, OUTAGE_SIGNATURE)
    // On a phone the match sits below the fold, and the footer's Request button also carries
    // "in Access Logs" as screen-reader text, so wait for the section and scroll it into view.
    const match = sheet.locator("section").filter({
      has: page.getByRole("heading", { name: "Request in Access Logs" }),
    })
    await expect(match.getByText(/^502$/)).toBeVisible({ timeout: LOAD_TIMEOUT })
    await match.evaluate((section) => section.scrollIntoView({ block: "center" }))
    await expect(match).toBeInViewport({ ratio: 1 })
    await animationsDone(sheet)
  },
  "proxy-error": async (page, shot) => {
    await mutedSwitch(page, shot, 2)
    await tableRows(page)
    await page.locator("tr[data-index]").first().click()
    const sheet = await recordSheet(page, "Probable proxy error")
    await expect(sheet.getByText(OUTAGE_SIGNATURE).first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  },
  analytics: async (page, shot) => {
    await mutedSwitch(page, shot)
    await charts(page)
  },
  "request-preview": async (page, shot) => {
    await mutedSwitch(page, shot)
    await charts(page)
    const chart = page.getByRole("application", { name: /^Requests/ })
    await chart.press("End")
    await chart.press("ArrowLeft")
    await page.getByRole("button", { name: "Show requests" }).click()
    await recordSheet(page, /View all .+ in Access Logs/)
  },
  "traffic-flow": async (page, shot) => {
    await mutedSwitch(page, shot)
    await page.getByRole("tab", { name: "Traffic flow" }).click()
    const diagram = page.getByRole("group", { name: "Request flow" })
    await expect(diagram.getByRole("button", { name: /^Host / }).first()).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await noSkeletons(page)
  },
  "ip-inspector": async (page) => {
    await inspector(page)
  },
  "inspector-location": async (page) => {
    const sheet = await locatedInspector(page)
    const badges = sheet.getByRole("group", { name: "IP badges" })
    for (const label of [/^DROP/, /^AbuseIPDB blacklist$/, /AbuseIPDB 100%/]) {
      await expect(badges.getByText(label)).toBeVisible({ timeout: LOAD_TIMEOUT })
    }
    await tableRows(page)
    await animationsDone(sheet)
  },
  "banned-inspector": async (page) => {
    const sheet = await locatedInspector(page)
    await expect(sheet.getByText(/^Banned · /)).toBeVisible({ timeout: LOAD_TIMEOUT })
    await noSkeletons(sheet)
    await animationsDone(sheet)
  },
  "abuse-report": async (page) => {
    const sheet = await inspector(page)
    await sheet.getByRole("button", { name: "Abuse report", exact: true }).click()
    const dialog = page.getByRole("dialog").filter({ hasText: "Abuse report:" })
    await expect(dialog).toBeVisible({ timeout: LOAD_TIMEOUT })
    await expect(dialog.getByText(/hijacked or run by spam and cybercrime operations/)).toBeVisible(
      { timeout: LOAD_TIMEOUT },
    )
    await expect(dialog.getByLabel("Report preview")).toBeVisible({ timeout: LOAD_TIMEOUT })
    await dialog.getByRole("button", { name: "Find abuse contact" }).click()
    await expect(dialog.getByText("abuse@example.net", { exact: true })).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await expect(dialog.getByLabel("Updating")).toHaveCount(0, { timeout: LOAD_TIMEOUT })
    await animationsDone(dialog)
  },
  "docked-inspector": async (page, shot) => {
    await mutedSwitch(page, shot)
    await tableRows(page)
    await inspector(page, inspectorDock(page))
  },
  security: async (page) => {
    await expect(page.getByRole("heading", { name: "Security" })).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await securityTab(page, "Decisions")
    await noSkeletons(page)
  },
  "drop-networks": async (page) => {
    await securityTab(page, "DROP")
    const card = page.locator("#drop-networks")
    await expect(card.getByText("203.0.113.0/24")).toBeVisible({ timeout: LOAD_TIMEOUT })
    await noSkeletons(page)
    await securityTabs(page).evaluate((element) => element.scrollIntoView({ block: "start" }))
  },
  "abuseipdb-report": async (page, shot) => {
    await securityTab(page, "Reports")
    await expect(reportRows(page).filter({ hasText: REPORTED_IP })).toHaveCount(1, {
      timeout: LOAD_TIMEOUT,
    })
    await noSkeletons(page)
    await openReportDialog(page, shot, REPORTED_IP)
    const dialog = (
      shot.viewport.isMobile
        ? page.locator('[data-slot="drawer-content"]')
        : page.getByRole("dialog")
    ).filter({
      hasText: "to AbuseIPDB",
    })
    await expect(dialog).toBeVisible({ timeout: LOAD_TIMEOUT })
    await expect(dialog.getByText(/^\d+ picked from CrowdSec$/)).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await expect(
      dialog.getByRole("button", { name: "21 Web App Attack", pressed: true }),
    ).toBeVisible()
    await expect(dialog.getByLabel("Comment")).toHaveValue(/CrowdSec: /)
    await expect(dialog.getByText(/ UTC · 21 · by admin$/)).toBeVisible({ timeout: LOAD_TIMEOUT })
    await expect(dialog.getByRole("button", { name: "Send report" })).toBeEnabled()
    await expect(dialog.getByText("not a public address")).toHaveCount(0)
    // The browser answers Check from the plan. Send is never pressed.
    await dialog.getByRole("button", { name: "Check (uses 1 check)" }).click()
    await expect(dialog.getByText("confidence · High risk", { exact: true })).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await dialog
      .locator(".overflow-y-auto")
      .first()
      .evaluate((element) => element.scrollTo({ top: 0 }))
    await animationsDone(dialog)
  },
  "abuseipdb-reports": async (page) => {
    await securityTab(page, "Reports")
    const rows = reportRows(page)
    await expect(rows).toHaveCount(4, { timeout: LOAD_TIMEOUT })
    await noSkeletons(page)
    await expect(page.getByText("Unconfirmed", { exact: true })).toBeVisible()
    await rows.first().press("Enter")
    await expect(rows.first()).toHaveAttribute("aria-expanded", "true")
    await expect(page.getByText("Attack time", { exact: true })).toBeVisible()
    await securityTabs(page).evaluate((element) => element.scrollIntoView({ block: "start" }))
  },
  "banned-map": async (page, shot) => {
    await expect(page.locator(".maplibregl-canvas")).toBeVisible({ timeout: LOAD_TIMEOUT })
    await findMap(page)
    // The banned source fills once the decisions lookup returns, after the traffic rows.
    await expect
      .poll(
        () =>
          page.evaluate(() => {
            const map = window.__shotsMap as unknown as {
              getLayer(id: string): unknown
              querySourceFeatures(id: string): unknown[]
            }
            return map.getLayer("banned-count") ? map.querySourceFeatures("banned-data").length : 0
          }),
        { timeout: LOAD_TIMEOUT },
      )
      .toBeGreaterThan(0)
    await fitToData(page, shot)
  },
  satellite: async (page, shot) => {
    await expect(page.locator(".maplibregl-canvas")).toBeVisible({ timeout: LOAD_TIMEOUT })
    await findMap(page)
    // The satellite style swaps in after the street map, once CARTO's style it is built from has loaded.
    await page.waitForFunction(
      () => "satellite" in (window.__shotsMap as unknown as CameraMap).getStyle().sources,
      undefined,
      {
        timeout: LOAD_TIMEOUT,
      },
    )
    await fitToData(page, shot)
  },
  status: async (page, shot) => {
    await expect(page.getByText("CrowdSec").first()).toBeVisible({ timeout: LOAD_TIMEOUT })
    await noSkeletons(page)
    // The seed writes rows straight to the database, so only the feeder's lines move these counters.
    if (shot.viewport.isMobile) {
      await expect(page.getByText(/^[1-9][\d,.  ]* lines parsed$/)).toBeVisible({
        timeout: LOAD_TIMEOUT,
      })
      return
    }
    // The desktop shot shows the board with Ingestion open, as in the docs.
    const ingestion = page.locator('[data-row="ingestion"]')
    const toggle = ingestion.locator("button[aria-expanded]").first()
    if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click()
    await expect(ingestion.getByText("Parsed lines", { exact: true }).locator("..")).toHaveText(
      /^Parsed lines[1-9]/,
      {
        timeout: LOAD_TIMEOUT,
      },
    )
    await expect(ingestion.getByText("Last event", { exact: true }).locator("..")).toHaveText(
      /^Last event\d+s ago$/,
      {
        timeout: LOAD_TIMEOUT,
      },
    )
    // Column 3 of the first table, the log files, is the file size.
    const sizes = ingestion.locator("table").first().locator("tbody tr td:nth-child(3)")
    await expect
      .poll(
        async () => {
          const values = await sizes.allTextContents()
          return values.length > 0 && values.every((size) => !/^(0 B|-)$/.test(size))
        },
        { timeout: LOAD_TIMEOUT },
      )
      .toBe(true)
    // Park the pointer off the board so no row shows its hover color.
    await page.mouse.move(0, 0)
  },
  settings: async (page) => {
    await expect(page.getByRole("heading", { name: "Appearance" }).first()).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
  },
  "color-vision": async (page) => {
    const section = page.getByRole("region", { name: "Color vision" })
    await section.getByRole("radio", { name: "Colorblind friendly" }).click()
    await expect(section.getByRole("switch", { name: "Show patterns" })).toBeChecked()
    await section.evaluate((panel) => panel.scrollIntoView({ block: "start" }))
  },
  "host-icons": async (page) => {
    await page.getByRole("button", { name: /^media\.example\.com\s/ }).click()
    const logos = page.getByRole("group", { name: "App logos" })
    await expect(logos.getByRole("button").last()).toBeEnabled({ timeout: LOAD_TIMEOUT })
    await logos
      .locator("img")
      .evaluateAll((images) =>
        Promise.all(images.map((image) => (image as HTMLImageElement).decode())),
      )
  },
  "muted-ips": async (page) => {
    const list = page.locator('[aria-label="Muted IPs"]')
    await expect(list.getByText(`${MUTED_ENTRIES} of 20`, { exact: true })).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    for (const note of MUTED_NOTES) {
      await expect(list.getByText(note, { exact: true })).toBeVisible({ timeout: LOAD_TIMEOUT })
    }
    await noSkeletons(page)
  },
  palette: async (page, shot) => {
    await STAGES.dashboard(page, shot)
    if (shot.viewport.isMobile) {
      await page
        .getByRole("button", { name: "Search and commands", exact: true })
        .filter({ visible: true })
        .click()
    } else {
      await page.keyboard.press("Control+k")
    }
    const palette = page.getByRole("dialog", { name: "Search and commands" })
    await expect(palette).toBeVisible({ timeout: LOAD_TIMEOUT })
    await palette.getByRole("combobox").fill(PALETTE_QUERY)
    await expect(
      palette.getByRole("status").filter({ hasText: /address(es)? found\.$/ }),
    ).toHaveCount(1, { timeout: LOAD_TIMEOUT })
    await expect(palette.getByText(/^Searching/)).toHaveCount(0, { timeout: LOAD_TIMEOUT })
    await animationsDone(palette)
  },
  "cheat-sheet": async (page) => {
    await charts(page)
    await page.keyboard.press("?")
    const sheet = page.getByRole("dialog", { name: "Keyboard shortcuts" })
    await expect(sheet).toBeVisible({ timeout: LOAD_TIMEOUT })
    // Ban shows once the CrowdSec status says the app has write access.
    await expect(sheet.getByText("Ban an IP or range", { exact: true })).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await animationsDone(sheet)
  },
  live: liveRequests,
  "live-tail": async (page) => {
    await page.getByRole("tab", { name: "Live tail" }).click()
    // The card's row count is the span after its title.
    const rowCount = page
      .getByRole("heading", { name: "Live tail", exact: true })
      .locator("xpath=following-sibling::span[1]")
    await expect(page.getByText("Streaming", { exact: true })).toBeVisible({
      timeout: LOAD_TIMEOUT,
    })
    await expect
      .poll(
        async () =>
          Number(
            ((await rowCount.textContent({ timeout: 2000 }).catch(() => "")) ?? "").replace(
              /\D/g,
              "",
            ),
          ),
        {
          timeout: LOAD_TIMEOUT,
        },
      )
      .toBeGreaterThanOrEqual(15)
  },
}
