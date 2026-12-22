import { expect, type Page } from "@playwright/test"
import type { ClipContext, ClipScript } from "../capture.clips"
import { OUTAGE_SIGNATURE, outageProblem } from "../scenes"
import {
  LOAD_TIMEOUT,
  chartsReady,
  liveMarkers,
  mapReady,
  navLink,
  rowsReady,
  inspectScanner,
} from "./common"

async function searchScanner({ page, director, take }: ClipContext): Promise<void> {
  const ip = take.params.attackers[0]
  director.chapter("Search")
  if (take.cut === "phone") {
    await director.tap(
      page
        .getByRole("button", { name: "Search and commands", exact: true })
        .filter({ visible: true }),
    )
  } else {
    await director.keys("Control+k", "Ctrl K")
  }
  const palette = page.getByRole("dialog", { name: "Search and commands" })
  await expect(palette).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.type(ip)
  const address = palette
    .getByRole("group", { name: "IP addresses seen" })
    .getByRole("option", { name: new RegExp(`^${ip.replaceAll(".", "\\.")} `) })
  await expect(address).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(700)

  director.chapter("IP inspector")
  await director.press(address)
  const inspector = page.locator(
    take.cut === "phone"
      ? '[data-slot="sheet-content"][data-state="open"]'
      : '[data-slot="inspector-dock"]',
  )
  await inspectScanner(inspector, director)
  await director.dwell(3_000)
}

/** The seed's media.example.com outage, listed on Error Logs. */
async function outageReady(page: Page) {
  const problem = outageProblem(page)
  await expect(problem).toBeVisible({ timeout: LOAD_TIMEOUT })
  return problem
}

/**
 * The outage opened. A wide desktop docks it beside the page, anything narrower opens a sheet. The IP
 * inspector and every other problem have a Paths section too, so wait for this problem's own text.
 */
async function problemOpen(page: Page) {
  const panel = page
    .locator('[data-slot="record-dock"], [data-slot="sheet-content"][data-state="open"]')
    .filter({ hasText: OUTAGE_SIGNATURE })
  await expect(panel.getByText("Paths", { exact: true })).toBeVisible({ timeout: LOAD_TIMEOUT })
  return panel
}

/** A closing sheet still covers the phone's bottom bar until its exit animation unmounts it. */
async function sheetGone(page: Page): Promise<void> {
  await expect(page.locator('[data-slot="sheet-content"]')).toHaveCount(0, {
    timeout: LOAD_TIMEOUT,
  })
}

async function flaggedTraffic(page: Page, director: ClipContext["director"]) {
  director.chapter("Flagged traffic")
  const card = page.locator('[data-slot="card"]').filter({ hasText: "Flagged traffic" })
  const show = card.getByRole("button", { name: "Show busiest IPs" })
  await expect(show).toBeVisible({ timeout: LOAD_TIMEOUT })
  const top = await card.evaluate((panel) => panel.getBoundingClientRect().top)
  const distance = top - 85
  // Each touch swipe starts below the header and has to end inside the scrolling panel.
  const swipes =
    director.kind === "touch" ? Math.max(1, Math.ceil(distance / page.viewportSize()!.height)) : 1
  for (let i = 0; i < swipes; i++) await director.scroll(distance / swipes, 950 / swipes)
  await director.dwell(700)
  await director.press(show)
  await expect(card.getByRole("tabpanel")).toBeVisible()
  await director.dwell(1_400)
  await director.press(card.getByRole("tab", { name: "DROP only" }))
  await director.dwell(2_000)
}

async function trafficFlow(page: Page, director: ClipContext["director"]) {
  director.chapter("Traffic flow")
  await director.press(page.getByRole("tab", { name: "Traffic flow" }))
  const trace = page.getByRole("button", { name: "Trace 5xx" })
  await expect(trace).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(2_000)
  if (director.kind === "touch") {
    await director.tap(page.getByRole("tab", { name: "Host → Status" }))
    await director.dwell(1_500)
  }
  await director.press(trace)
  await expect(page.getByRole("button", { name: "Focus host" })).toBeVisible()
  await director.dwell(2_500)
}

async function desktop(clip: ClipContext): Promise<void> {
  const { page, director, record, poster } = clip
  await liveMarkers(page)
  await page.goto("/")
  await chartsReady(page)
  await page.waitForTimeout(2_500)
  await record()
  const size = page.viewportSize()!

  director.chapter("Overview")
  await director.glideTo(size.width * 0.45, size.height * 0.3)
  await director.dwell(1_200)
  poster()
  await director.glideTo(size.width * 0.7, size.height * 0.32)
  await director.dwell(1_800)

  await flaggedTraffic(page, director)

  director.chapter("Map")
  await director.click(navLink(page, "Map"))
  await mapReady(page)
  await director.dwell(2_500)
  await director.click(page.getByRole("switch", { name: "Globe" }))
  await director.dwell(2_000)
  await director.click(page.getByRole("switch", { name: "Satellite" }))
  await director.dwell(2_500)

  director.chapter("Analytics")
  await director.click(navLink(page, "Analytics"))
  await chartsReady(page, 3)
  await director.dwell(1_000)
  const chart = (await page.locator(".recharts-surface").first().boundingBox())!
  const y = chart.y + chart.height * 0.55
  await director.glideTo(chart.x + chart.width * 0.08, y)
  for (const at of [0.25, 0.45, 0.6]) await director.glideTo(chart.x + chart.width * at, y)
  await director.drag(chart.x + chart.width * 0.62, y, chart.x + chart.width * 0.8, y)
  await director.dwell(2_000)
  // The zoom narrows the time range for every page after this one.
  await director.click(page.getByRole("button", { name: /^Zoom out/ }).first())
  await director.dwell(600)

  await trafficFlow(page, director)

  director.chapter("Access logs")
  await director.click(navLink(page, "Access Logs"))
  await rowsReady(page)
  await director.click(page.getByRole("tab", { name: "Live tail" }))
  await director.dwell(2_500)
  await director.click(page.getByRole("tab", { name: "History" }))
  await rowsReady(page)
  await director.click(page.getByRole("button", { name: "Add a filter" }))
  await director.click(page.getByRole("option", { name: /^ASN is/ }))
  await director.type("64496")
  await director.click(page.getByRole("option", { name: /64496/ }).first())
  await page.keyboard.press("Escape")
  await rowsReady(page)
  await director.dwell(1_200)

  await director.click(page.getByRole("button", { name: "Remove ASN is filter", exact: true }))
  await rowsReady(page)
  await searchScanner(clip)

  director.chapter("Error logs")
  await director.click(navLink(page, /^Error Logs/))
  const problem = await outageReady(page)
  await director.dwell(1_500)
  await director.click(problem)
  const panel = await problemOpen(page)
  await director.dwell(2_800)
  // Opens the Lines tab filtered to this problem. The Problems rows stay up until the tab switches.
  await director.click(panel.getByRole("button", { name: /^Show .+ lines?$/ }))
  await expect(page.getByRole("tab", { name: "Lines", selected: true })).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
  await expect(page.locator('tr[aria-label^="Error line "]').first()).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
  await director.dwell(2_200)

  director.chapter("Geo logs")
  await director.click(navLink(page, "Geo Logs"))
  await rowsReady(page)
  await director.dwell(2_500)

  director.chapter("Security")
  await director.click(navLink(page, /^Security/))
  const tabs = page.getByRole("tablist").filter({ has: page.getByRole("tab", { name: "Reports" }) })
  await expect(tabs).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(2_000)
  await director.click(tabs.getByRole("tab", { name: "DROP" }))
  await director.dwell(1_600)
  await director.click(tabs.getByRole("tab", { name: "Reports" }))
  await director.dwell(1_600)

  director.chapter("Status")
  await director.click(navLink(page, "Settings"))
  await expect(page.getByText("CrowdSec").first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(4_500)
}

async function phone(clip: ClipContext): Promise<void> {
  const { page, director, record, poster } = clip
  await liveMarkers(page)
  await page.goto("/")
  await chartsReady(page)
  await page.waitForTimeout(2_500)
  await record()

  /** Error Logs, Analytics, Geo Logs and Settings sit behind More in the bottom bar. */
  const more = async (name: string) => {
    await director.tap(
      page.getByRole("navigation", { name: "Main" }).getByRole("button", { name: "More" }),
    )
    const sheet = page.getByRole("dialog", { name: "More" })
    await expect(sheet).toBeVisible({ timeout: LOAD_TIMEOUT })
    await director.dwell(400)
    await director.tap(sheet.getByRole("link", { name }))
  }

  director.chapter("Overview")
  await director.dwell(1_200)
  poster()
  await director.dwell(800)
  await flaggedTraffic(page, director)

  director.chapter("Map")
  await director.tap(navLink(page, "Map"))
  await mapReady(page)
  await director.dwell(5_000)

  director.chapter("Analytics")
  await more("Analytics")
  await chartsReady(page)
  await director.dwell(1_500)
  await trafficFlow(page, director)

  director.chapter("Access logs")
  await director.tap(navLink(page, "Logs"))
  await rowsReady(page)
  await director.dwell(1_500)
  await director.tap(page.getByRole("button", { name: /^Filters/ }))
  await director.dwell(2_500)
  await page.keyboard.press("Escape")
  await director.dwell(800)

  await searchScanner(clip)
  await page.keyboard.press("Escape")
  await sheetGone(page)

  director.chapter("Error logs")
  await more("Error Logs")
  const problem = await outageReady(page)
  await director.dwell(1_500)
  await director.tap(problem)
  await problemOpen(page)
  await director.dwell(3_000)
  await page.keyboard.press("Escape")
  await sheetGone(page)
  await director.dwell(600)

  director.chapter("Security")
  await director.tap(navLink(page, /^Security/))
  await director.dwell(2_200)
  await director.tap(page.getByRole("tab", { name: "Reports" }))
  await director.dwell(2_000)

  director.chapter("Status")
  await more("Settings")
  await director.dwell(600)
  await director.tap(page.getByRole("link", { name: /^Status/ }).first())
  await expect(page.getByText("CrowdSec").first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(3_200)
}

export const tourClip: ClipScript = async (clip) => {
  if (clip.take.cut === "phone") await phone(clip)
  else await desktop(clip)
}
