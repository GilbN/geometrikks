import type { Page } from "@playwright/test"

// The shell nests the scrolling <main> inside the sidebar inset's <main>.
export const pageScroller = (page: Page) => page.locator('main:not([data-slot="sidebar-inset"])')

/** <main>'s scrollTop once its scroll and height have held still for a few frames. */
export async function settledScrollTop(page: Page, frames = 10): Promise<number> {
  return pageScroller(page).evaluate(
    (main, frames) =>
      new Promise<number>((resolve) => {
        let last = ""
        let stillFrames = 0
        const check = () => {
          const now = `${main.scrollTop} ${main.scrollHeight} ${main.clientHeight}`
          stillFrames = now === last ? stillFrames + 1 : 0
          last = now
          if (stillFrames >= frames) resolve(main.scrollTop)
          else requestAnimationFrame(check)
        }
        requestAnimationFrame(check)
      }),
    frames,
  )
}
