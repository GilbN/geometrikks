import { findMap } from "./find-map"
import { expect, type Page } from "@playwright/test"

/** The MapLibre camera's centre, read from the map instance through React's fiber tree. */
export async function mapCenter(page: Page, image?: string) {
  await findMap(page)
  return page.evaluate((image) => {
    const map = window.__shotsMap
    if (image && !map.hasImage(image)) throw new Error("Map image missing: " + image)
    if (map.isMoving()) throw new Error("Camera still moving")
    const { lng, lat } = map.getCenter()
    return [Math.round(lng * 1000) / 1000, Math.round(lat * 1000) / 1000]
  }, image)
}

export async function settledCenter(page: Page) {
  let previous: number[] = []
  await expect(async () => {
    await page.waitForTimeout(300)
    const current = await mapCenter(page)
    const settled = current[0] === previous[0] && current[1] === previous[1]
    previous = current
    expect(settled).toBe(true)
  }).toPass({ timeout: 10_000 })
  return previous
}
