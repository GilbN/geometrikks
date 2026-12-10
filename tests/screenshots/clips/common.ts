import { expect, type Page } from "@playwright/test"
import { findMap } from "../stabilize"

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
