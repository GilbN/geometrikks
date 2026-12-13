import { expect, test, type Page } from "@playwright/test"

test.use({ serviceWorkers: "block" })

const IPHONE_SAFARI_26 =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 18_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Mobile/15E148 Safari/604.1"

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
}

/** Chrome decides by itself when to fire this; the test fires it on cue. */
async function offerInstall(page: Page) {
  await page.evaluate(() => {
    const event = Object.assign(new Event("beforeinstallprompt", { cancelable: true }), {
      prompt: () => Promise.resolve(),
      userChoice: Promise.resolve({ outcome: "dismissed" }),
    })
    window.dispatchEvent(event)
  })
}

const installCalls = (page: Page) =>
  page.evaluate(() => (window as unknown as { installCalls: number }).installCalls)

/** Rejects the pending navigator.install() call as a cancelled browser dialog. */
const cancelInstall = (page: Page) =>
  page.evaluate(() => (window as unknown as { cancelInstall: () => void }).cancelInstall())

test.describe("desktop", () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test("the sidebar card, the user menu and the palette start the install", async ({ page }) => {
    await login(page)
    await page.addInitScript(() => {
      const win = window as unknown as { installCalls: number; cancelInstall: () => void }
      win.installCalls = 0
      win.cancelInstall = () => {}
      Object.defineProperty(Navigator.prototype, "install", {
        configurable: true,
        value: () => {
          win.installCalls += 1
          return new Promise((_resolve, reject) => {
            win.cancelInstall = () => reject(new DOMException("cancelled", "AbortError"))
          })
        },
      })
    })
    await page.goto("/")
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview")
    await offerInstall(page)

    const footer = page.locator('[data-sidebar="footer"]')
    await expect(footer.getByText("Install GeoMetrikks as an app")).toBeVisible()
    await footer.getByRole("button", { name: "Install", exact: true }).click()
    expect(await installCalls(page)).toBe(1)
    await cancelInstall(page)

    const userRow = footer.locator('[data-sidebar="menu-button"]').last()
    await userRow.click()
    await expect(page.getByRole("menuitem", { name: "Install app" })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toBeHidden()

    await page.keyboard.press("Control+k")
    const palette = page.getByRole("dialog", { name: "Search and commands" })
    await palette.getByRole("option", { name: "Install GeoMetrikks as an app" }).click()
    expect(await installCalls(page)).toBe(2)
    // The install starts while the palette is still open, inside the click.
    await expect(palette).toBeVisible()
    await cancelInstall(page)
    await expect(palette).toBeHidden()

    await footer.getByRole("button", { name: "Not now" }).click()
    await expect(footer.getByText("Install GeoMetrikks as an app")).toBeHidden()
    await page.reload()
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview")
    await offerInstall(page)
    await userRow.click()
    await expect(page.getByRole("menuitem", { name: "Install app" })).toBeVisible()
    await expect(footer.getByText("Install GeoMetrikks as an app")).toBeHidden()
  })
})

test.describe("iPhone", () => {
  test.use({
    viewport: { width: 393, height: 852 },
    isMobile: true,
    hasTouch: true,
    userAgent: IPHONE_SAFARI_26,
  })

  test("the toast shows once, More opens the steps, and Don't show again sticks", async ({
    page,
  }) => {
    await login(page)
    await page.goto("/")
    const toastShowMe = page.getByRole("button", { name: "Show me" })
    const more = page.getByRole("button", { name: "More" })
    const steps = page.getByRole("dialog", { name: "Add to your home screen" })
    await expect(page.getByText("Install GeoMetrikks", { exact: true })).toBeVisible()
    await toastShowMe.tap()
    await expect(steps).toBeVisible()
    await steps.getByRole("button", { name: "Done" }).tap()
    await expect(steps).toBeHidden()
    // The toast has gone, so closing the steps hands focus to More.
    await expect(more).toBeFocused()

    await page.reload()
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Overview")
    await page.waitForTimeout(1000)
    await expect(page.getByText("Install GeoMetrikks", { exact: true })).toBeHidden()

    await more.tap()
    await page.getByRole("button", { name: "Show me" }).tap()
    await expect(steps).toBeVisible()
    await expect(steps.getByRole("listitem")).toHaveCount(4)
    await expect(steps.getByRole("button", { name: "Done" })).toBeInViewport()

    await steps.getByRole("button", { name: "Done" }).tap()
    await expect(steps).toBeHidden()
    await page.getByRole("link", { name: "Map", exact: true }).tap()
    await expect(page).toHaveURL(/\/map/)

    await more.tap()
    await page.getByRole("button", { name: "Show me" }).tap()
    await steps.getByRole("button", { name: "Don't show again" }).tap()
    await expect(steps).toBeHidden()
    await page.reload()
    await more.tap()
    await expect(page.getByText("Add to your home screen")).toBeHidden()
  })
})
