import { expect, type Locator, type Page } from "@playwright/test"
import type { ClipContext, ClipScript } from "../capture.clips"
import { burst } from "./burst"
import { LOAD_TIMEOUT, inspectScanner, liveMarkers, mapReady, navLink, rowsReady } from "./common"

/** A retry must start from "alert, no ban", so a ban from an earlier attempt goes first. */
async function unban(page: Page, ip: string): Promise<void> {
  // The app answers 200 with nothing deleted when there is no ban, so anything else is a real refusal.
  const response = await page.request.post("/api/v1/crowdsec/unban", { data: { ip } })
  if (!response.ok())
    throw new Error(`unbanning ${ip} before the take answered ${response.status()}`)
}

const dock = (page: Page) => page.locator('[data-slot="inspector-dock"]')

async function requestSpike(scope: Locator, director: ClipContext["director"]): Promise<void> {
  director.chapter("Request spike")
  const chart = scope.getByRole("application", { name: /^Requests by time/ })
  const latest = chart.locator(".recharts-bar-rectangle path").last()
  const back = scope.getByRole("button", { name: /^Back to Last/ })
  await director.press(latest)
  // On touch the first tap can open the tooltip without zooming.
  if (director.kind === "touch") {
    await director.dwell(1_200)
    if (!(await back.isVisible())) await director.tap(latest)
  }
  await expect(back).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect(latest).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(2_500)
  await director.press(back)
  await expect(back).toBeHidden()
  await expect(latest).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(1_000)
}

async function report(
  page: Page,
  director: ClipContext["director"],
  ip: string,
  touch: boolean,
): Promise<void> {
  const row = page
    .locator("main main")
    .getByRole("button", { name: `Actions for ${ip}` })
    .first()
  await director.press(row)
  // A table row's desktop menu keeps the report actions in a Report abuse submenu.
  if (!touch) await director.press(page.getByRole("menuitem", { name: "Report abuse" }))
  const item = page.getByRole(touch ? "button" : "menuitem", { name: /^Report to AbuseIPDB/ })
  await director.press(item)
  const dialog = (
    touch ? page.locator('[data-slot="drawer-content"]') : page.getByRole("dialog")
  ).filter({
    hasText: "to AbuseIPDB",
  })
  await expect(dialog).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect(dialog.getByRole("button", { name: "Send report" })).toBeEnabled({
    timeout: LOAD_TIMEOUT,
  })
  await director.dwell(2_000)
  await director.press(dialog.getByRole("button", { name: "Send report" }))
  await expect(dialog).toBeHidden({ timeout: LOAD_TIMEOUT })
}

async function desktop({ page, director, take, record, poster }: ClipContext): Promise<void> {
  const ip = take.params.attackers[0]
  const place = take.params.attackerPlaces[ip]
  await unban(page, ip)
  await liveMarkers(page)
  await page.goto("/map")
  await mapReady(page)
  const rail = page.getByRole("complementary", { name: "Live traffic" })
  await expect(rail).toBeVisible({ timeout: LOAD_TIMEOUT })
  await page.waitForTimeout(4_000)
  await record()
  const size = page.viewportSize()!

  director.chapter("Live map")
  burst(take.params.burstDir, ip, 30, 3)
  await director.glideTo(size.width * 0.5, size.height * 0.45)
  await director.dwell(4_500)

  director.chapter("A scanner")
  // Threats holds only refused requests, so its rows stay put long enough to click; All scrolls 4 rows a second.
  await director.click(rail.getByRole("tab", { name: /^Threats/ }))
  const rows = rail.locator("[data-live-request]").filter({ hasText: place })
  await expect(rows.first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  const popup = page.locator(".maplibregl-popup")
  let found = false
  for (let attempt = 0; attempt < 12 && !found; attempt++) {
    const count = await rows.count()
    for (let index = 0; index < count && !found; index++) {
      await director.click(rows.nth(index))
      await expect(popup.first()).toBeVisible({ timeout: 5_000 })
      found = (await popup.first().innerText()).includes(ip)
    }
    if (!found) await director.dwell(1_000)
  }
  if (!found) throw new Error(`no live feed row from ${ip} in ${place}`)
  await director.dwell(1_500)

  director.chapter("IP inspector")
  await director.click(popup.first().getByRole("button", { name: `Inspect ${ip}` }))
  await expect(dock(page)).toBeVisible({ timeout: LOAD_TIMEOUT })
  const location = await inspectScanner(dock(page), director)
  await director.glide(location)
  await director.dwell(2_700)
  poster()
  await requestSpike(dock(page), director)

  director.chapter("Ban")
  await director.click(dock(page).getByRole("button", { name: `Ban ${ip}` }))
  await director.click(
    page.getByRole("menuitem", { name: "4 hours", exact: true }).filter({ visible: true }).last(),
  )
  await expect(
    dock(page)
      .getByText(/^Banned · /)
      .first(),
  ).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(2_500)

  director.chapter("Its requests")
  await director.keys("Control+k", "Ctrl K")
  const palette = page.getByRole("dialog", { name: "Search and commands" })
  await expect(palette).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.type(ip)
  const filter = palette.getByRole("option", { name: /^Access Logs where IP/ })
  await expect(filter).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(500)
  await director.click(filter)
  await rowsReady(page)
  await director.dwell(2_500)

  director.chapter("Report")
  await report(page, director, ip, false)
  await director.dwell(1_500)

  director.chapter("Security")
  await director.click(navLink(page, /^Security/))
  const tabs = page.getByRole("tablist").filter({ has: page.getByRole("tab", { name: "Reports" }) })
  await expect(tabs).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(1_200)
  await director.click(tabs.getByRole("tab", { name: "Reports" }))
  await expect(page.getByText(ip).first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(1_800)
  await director.click(tabs.getByRole("tab", { name: "Decisions" }))
  await findDecision(page, director, ip)
  await director.dwell(1_500)

  director.chapter("Banned map")
  await flyToBanned(page, director, ip, false)
  const controls = page.getByRole("complementary", { name: "Map controls" })
  await director.click(controls.getByRole("tab", { name: "Banned" }))
  await director.dwell(1_000)
  // The fly-to lands at street level; zooming out shows the place among the other bans.
  await director.glideTo(size.width * 0.45, size.height * 0.5)
  await director.scroll(1_000, 1_600)
  await director.dwell(3_500)
}

/** Narrows Security's decisions to the attacker with the search box. */
async function findDecision(
  page: Page,
  director: ClipContext["director"],
  ip: string,
): Promise<void> {
  await director.press(page.getByPlaceholder("IP, range or scenario"))
  await director.type(ip)
  await expect(
    page
      .locator("main main")
      .getByRole("button", { name: `Actions for ${ip}` })
      .first(),
  ).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
}

/** Fly to on the map from the decision's actions; the map opens on the attacker's location. */
async function flyToBanned(
  page: Page,
  director: ClipContext["director"],
  ip: string,
  touch: boolean,
): Promise<void> {
  await director.press(
    page
      .locator("main main")
      .getByRole("button", { name: `Actions for ${ip}` })
      .first(),
  )
  await director.press(
    page
      .getByRole(touch ? "button" : "menuitem", { name: "Fly to on the map" })
      .filter({ visible: true })
      .first(),
  )
  await mapReady(page)
  await director.dwell(1_500)
}

async function phone({ page, director, take, record, poster }: ClipContext): Promise<void> {
  const ip = take.params.attackers[1]
  await unban(page, ip)
  await liveMarkers(page)
  await page.goto("/map")
  await mapReady(page)
  await page.waitForTimeout(4_000)
  await record()

  director.chapter("Live map")
  burst(take.params.burstDir, ip, 30, 2.5)
  await director.dwell(5_000)

  director.chapter("A scanner")
  await director.tap(navLink(page, "Logs"))
  await rowsReady(page)
  await director.tap(page.getByRole("tab", { name: "Live tail" }))
  await expect(page.locator("main main").getByText(ip).first()).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
  await director.dwell(2_500)
  // Live tail rows have no actions on a phone; its newest History rows do.
  await director.tap(page.getByRole("tab", { name: "History" }))
  const actions = page
    .locator("main main")
    .getByRole("button", { name: `Actions for ${ip}` })
    .first()
  await expect(actions).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(800)

  director.chapter("IP inspector")
  await director.tap(actions)
  await director.tap(page.getByRole("button", { name: "Inspect IP" }))
  const drawer = page.getByRole("dialog", { name: new RegExp(`^${ip.replace(/[.:]/g, "\\$&")} `) })
  await expect(drawer).toBeVisible({ timeout: LOAD_TIMEOUT })
  await inspectScanner(drawer, director)
  await director.dwell(2_700)
  poster()
  await requestSpike(drawer, director)

  director.chapter("Ban")
  await director.tap(drawer.getByRole("button", { name: `Ban ${ip}` }))
  await director.tap(
    page.getByRole("button", { name: "4 hours", exact: true }).filter({ visible: true }).first(),
  )
  await expect(page.getByText(/^Banned · /).first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(2_500)
  await director.tap(drawer.getByRole("button", { name: "Close", exact: true }))

  director.chapter("Security")
  await director.tap(navLink(page, /^Security/))
  await findDecision(page, director, ip)
  await director.dwell(2_000)

  director.chapter("Banned map")
  await flyToBanned(page, director, ip, true)
  // On a phone the fly-to opens the place's sheet, which lists the attacker as banned.
  await expect(
    page.getByRole("button", { name: new RegExp(`^${ip.replace(/[.:]/g, "\\$&")} \\(Banned\\)`) }),
  ).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
  await director.dwell(4_000)
}

export const attackClip: ClipScript = async (clip) => {
  if (clip.take.cut === "phone") await phone(clip)
  else await desktop(clip)
}
