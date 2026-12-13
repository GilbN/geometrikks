import { expect, type Page } from "@playwright/test"

/** The MapLibre camera's centre, read from the map instance through React's fiber tree. */
export function mapCenter(page: Page, image?: string) {
  return page.evaluate((image) => {
    type Camera = {
      getCenter(): { lng: number; lat: number }
      hasImage?(id: string): boolean
      isMoving?(): boolean
    }
    const isCamera = (value: unknown): value is Camera =>
      typeof (value as Camera | null)?.getCenter === "function"
    const element = document.querySelector(".maplibregl-map") as
      | (Element & Record<string, unknown>)
      | null
    if (!element) throw new Error("No map")
    const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"))
    type Fiber = { return: Fiber | null; memoizedState: unknown }
    type Hook = { memoizedState: unknown; next: Hook | null }
    for (let fiber = element[key!] as Fiber | null; fiber; fiber = fiber.return) {
      for (
        let hook = fiber.memoizedState as Hook | null;
        hook && typeof hook === "object" && "next" in hook;
        hook = hook.next
      ) {
        const value = hook.memoizedState as {
          current?: unknown
          map?: unknown
          getMap?: () => unknown
        } | null
        for (const candidate of [
          value,
          value?.current,
          value?.map,
          typeof value?.getMap === "function" ? value.getMap() : undefined,
        ]) {
          if (isCamera(candidate) && (!image || candidate.hasImage?.(image))) {
            if (candidate.isMoving?.()) throw new Error("Camera still moving")
            const { lng, lat } = candidate.getCenter()
            return [Math.round(lng * 1000) / 1000, Math.round(lat * 1000) / 1000]
          }
        }
      }
    }
    throw new Error(image ? "Map image missing: " + image : "No map instance")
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
