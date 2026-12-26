import type { Page } from "@playwright/test"
import type { Map } from "maplibre-gl"

declare global {
  interface Window {
    __shotsMap: Map
  }
}

// React stores the map in a hook, sometimes behind a MapRef.
export async function findMap(page: Page): Promise<void> {
  await page.evaluate(() => {
    const element = document.querySelector(".maplibregl-map") as
      | (Element & Record<string, unknown>)
      | null
    if (!element) throw new Error("No map")
    const key = Object.keys(element).find((name) => name.startsWith("__reactFiber$"))
    if (!key) throw new Error("No React fiber on map")
    type Fiber = { return: Fiber | null; memoizedState: unknown }
    type Hook = { memoizedState: unknown; next: Hook | null }
    for (let fiber = element[key] as Fiber | null; fiber; fiber = fiber.return) {
      for (
        let hook = fiber.memoizedState as Hook | null;
        hook && typeof hook === "object" && "next" in hook;
        hook = hook.next
      ) {
        const value = hook.memoizedState as {
          current?: unknown
          map?: unknown
        } | null
        for (const candidate of [value, value?.current, value?.map]) {
          const ref = candidate as { getMap?: () => Map } | null
          const map = typeof ref?.getMap === "function" ? ref.getMap() : (candidate as Map | null)
          if (typeof map?.getCenter === "function" && typeof map.getStyle === "function") {
            window.__shotsMap = map
            return
          }
        }
      }
    }
    throw new Error("No map instance")
  })
}
