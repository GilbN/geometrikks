import { expect, type Locator, type Page } from "@playwright/test"

export const openDrawer = (page: Page) =>
  page.locator('[data-slot="drawer-content"][data-state="open"]')
export const tabBar = (page: Page) => page.locator("[data-tab-bar]")

export async function expectRightFullHeight(page: Page, drawer: Locator) {
  const { width, height } = page.viewportSize()!
  await expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "right")
  // Polled until vaul's slide-in settles.
  await expect
    .poll(async () => {
      const box = await drawer.boundingBox()
      return (
        box && {
          top: Math.round(box.y),
          bottom: Math.round(box.y + box.height),
          right: Math.round(box.x + box.width),
        }
      )
    })
    .toEqual({ top: 0, bottom: height, right: width })
}

export async function expectBackCloses(page: Page, drawer: Locator, path: RegExp) {
  await page.goBack()
  await expect(drawer).toHaveCount(0)
  await expect(page).toHaveURL(path)
}
