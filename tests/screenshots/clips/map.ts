import { expect } from "@playwright/test"
import type { ClipScript } from "../capture.clips"
import { findMap } from "../stabilize"

const LOAD_TIMEOUT = 60_000

/** The live map with requests arriving, a zoom out, the globe and the Satellite view. */
export const mapClip: ClipScript = async ({ page, director, record, poster }) => {
  await page.context().addInitScript(() => {
    localStorage.setItem("geometrikks-map-layer", "markers")
    localStorage.setItem("geometrikks-map-live", "true")
  })
  await page.goto("/map")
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
  const rail = page.getByRole("complementary", { name: "Live traffic" })
  await expect(rail).toBeVisible({ timeout: LOAD_TIMEOUT })
  await page.waitForTimeout(6_000)
  await record()

  const size = page.viewportSize()!
  await director.glideTo(size.width * 0.55, size.height * 0.5)
  await director.dwell(3_000)
  poster()
  await director.dwell(3_500)
  await director.scroll(220, 900)
  await director.dwell(2_500)
  await director.click(page.getByRole("switch", { name: "Globe" }))
  await director.dwell(1_500)
  await director.drag(size.width * 0.62, size.height * 0.5, size.width * 0.42, size.height * 0.52)
  await director.dwell(2_500)
  await director.click(page.getByRole("switch", { name: "Satellite" }))
  await director.dwell(4_500)
}
