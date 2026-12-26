import { expect, type Locator, type Page } from "@playwright/test"
import { findMap } from "../../browser/find-map"
import type { Director } from "./director"

export const LOAD_TIMEOUT = 60_000

/** The map on markers with Live on, set before the app reads it. */
export async function liveMarkers(page: Page): Promise<void> {
  await page.context().addInitScript(() => {
    localStorage.setItem("geometrikks-map-layer", "markers")
    localStorage.setItem("geometrikks-map-live", "true")
  })
}

export async function mapReady(page: Page): Promise<void> {
  await expect(page.locator(".maplibregl-canvas")).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect
    .poll(
      () =>
        findMap(page).then(
          () => true,
          () => false,
        ),
      { timeout: LOAD_TIMEOUT },
    )
    .toBe(true)
}

export async function chartsReady(page: Page, count = 1): Promise<void> {
  await expect
    .poll(() => page.locator(".recharts-surface").count(), { timeout: LOAD_TIMEOUT })
    .toBeGreaterThanOrEqual(count)
}

export async function rowsReady(page: Page): Promise<void> {
  await expect(page.locator("main main table tbody tr").first()).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
}

/** A sidebar link on a desktop, a bottom bar link on a phone. */
export function navLink(page: Page, name: string | RegExp) {
  return page.getByRole("link", { name }).filter({ visible: true }).first()
}

export async function inspectScanner(scope: Locator, director: Director): Promise<void> {
  const location = scope.getByRole("link", { name: /^Show approximate location on map/ })
  await expect(location).toBeVisible({ timeout: LOAD_TIMEOUT })
  await showBadges(scope, director)
  await expect(scope.getByText(/^DROP/).first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  await expect(scope.getByText(/AbuseIPDB blacklist/).first()).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
  if (director.kind === "mouse") await director.glide(location)
  await director.dwell(1_200)
}

async function showBadges(scope: Locator, director: Director): Promise<void> {
  await expect(scope.getByRole("application", { name: /^Requests by time/ })).toBeVisible({
    timeout: LOAD_TIMEOUT,
  })
  const more = scope.getByRole("button", { name: /^Show .+ more badges? and full details/ })
  const score = scope.getByRole("group", { name: "IP badges" }).getByText(/AbuseIPDB 100%/)
  await expect(more.or(score).first()).toBeVisible({ timeout: LOAD_TIMEOUT })
  await director.dwell(800)
  if (await more.isVisible()) await director.press(more)
  await expect(score).toBeVisible({ timeout: LOAD_TIMEOUT })
}
