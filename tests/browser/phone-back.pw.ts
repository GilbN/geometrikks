import { expect, test } from "@playwright/test"
import { accessLog, apiKey } from "./api-stubs"
import { moreCell, moreMenu, tabBar } from "./drawers"
import { login } from "./login"
import { emptyMapLocations } from "./map-fixtures"

test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true })

test("Back closes a log row's detail sheet and stays on Access Logs", async ({ page }) => {
  await login(page)
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
    (route) =>
      route.fulfill({
        json: {
          items: [accessLog({ id: 1, ipAddress: "203.0.113.7", url: "/request/detail" })],
          total: 1,
          limit: 20,
          offset: 0,
        },
      }),
  )
  await page.goto("/access-logs")
  await page.locator("table tr[data-index='0']").getByText("/request/detail").click()
  const sheet = page.locator('[data-slot="sheet-content"][data-state="open"]')
  await expect(sheet).toBeVisible()

  await page.goBack()
  await expect(sheet).toHaveCount(0)
  await expect(page).toHaveURL(/\/access-logs$/)
  await expect(page.locator("table tr[data-index='0']")).toBeVisible()
})

test("Back on the new API key drawer is blocked while creating and asks first on the reveal", async ({
  page,
}) => {
  await login(page)
  let release = () => {}
  const created = new Promise<void>((resolve) => {
    release = resolve
  })
  await page.route("**/api/v1/auth/api-keys", async (route) => {
    if (route.request().method() !== "POST")
      return route.fulfill({ json: { available: true, keys: [] } })
    await created
    return route.fulfill({
      status: 201,
      json: {
        key: "gmk_test_only_not_a_real_key",
        apiKey: apiKey("Phone test"),
      },
    })
  })
  await page.goto("/settings/api-keys")
  await page.getByRole("button", { name: "Create key" }).click()
  const drawer = page.getByRole("dialog", { name: "Create API key" })
  await expect(drawer).toBeVisible()
  await drawer.getByLabel("Name").fill("Phone test")
  await drawer.getByRole("button", { name: "Create", exact: true }).click()
  await expect(drawer.getByRole("button", { name: "Creating" })).toBeVisible()

  await page.goBack()
  await expect(drawer).toBeVisible()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)
  release()

  const reveal = page.getByRole("dialog", { name: "Key created" })
  await expect(reveal).toBeVisible()
  await page.goBack()
  const leave = reveal.getByRole("alertdialog")
  await expect(leave).toBeVisible()
  await leave.getByRole("button", { name: "Stay" }).click()
  await expect(leave).toBeHidden()
  await expect(reveal).toBeVisible()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)

  await page.goBack()
  await leave.getByRole("button", { name: "Leave" }).click()
  await expect(reveal).toBeHidden()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)
  await expect(page.getByRole("button", { name: "Create key" })).toBeVisible()
})

test("Back on an API key drawer is blocked while revoking, however often it is pressed", async ({
  page,
}) => {
  await login(page)
  let release = () => {}
  const revoked = new Promise<void>((resolve) => {
    release = resolve
  })
  let keys = [apiKey("Phone test")]
  await page.route("**/api/v1/auth/api-keys", (route) =>
    route.fulfill({ json: { available: true, keys } }),
  )
  await page.route("**/api/v1/auth/api-keys/k1", async (route) => {
    await revoked
    keys = []
    return route.fulfill({ status: 204 })
  })
  await page.goto("/")
  await page.goto("/settings/api-keys")
  await page.locator("[data-api-key-row='k1']").click()
  const drawer = page.getByRole("dialog", { name: "Phone test" })
  await expect(drawer).toBeVisible()
  await drawer.getByRole("button", { name: "Revoke", exact: true }).click()
  await drawer.getByRole("button", { name: "Revoke", exact: true }).click()
  await expect(drawer.getByRole("button", { name: "Revoking" })).toBeVisible()

  await page.goBack()
  await expect(drawer).toBeVisible()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)
  await page.goBack()
  await expect(drawer).toBeVisible()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)
  release()

  await expect(drawer).toBeHidden()
  await expect(page).toHaveURL(/\/settings\/api-keys$/)
  await page.goBack()
  await expect(page).toHaveURL(/\/$/)
})

test("Back closes More and stays on the page", async ({ page }) => {
  await login(page)
  await page.goto("/access-logs")
  await moreCell(page).click()
  await expect(moreMenu(page)).toBeVisible()

  await page.goBack()
  await expect(moreMenu(page)).toBeHidden()
  await expect(page).toHaveURL(/\/access-logs$/)
  await expect(moreCell(page)).toHaveAttribute("aria-expanded", "false")
})

test("Back from a page opened in More returns to the page before it", async ({ page }) => {
  await login(page)
  await page.goto("/access-logs")
  await moreCell(page).click()
  await emptyMapLocations(page)
  await moreMenu(page).getByRole("link", { name: "Geo Logs" }).click()
  await expect(page).toHaveURL(/\/geo-logs$/)

  await page.goBack()
  await expect(page).toHaveURL(/\/access-logs$/)
  await expect(moreMenu(page)).toBeHidden()
  await expect(moreCell(page)).toHaveAttribute("aria-expanded", "false")
})

test.describe("phone held sideways", () => {
  test.use({ viewport: { width: 932, height: 430 } })

  test("a bar tab tapped while More is open takes More's place in history", async ({ page }) => {
    await login(page)
    await page.goto("/")
    await emptyMapLocations(page)
    await page.goto("/geo-logs")
    const entries = () => page.evaluate(() => history.length)
    const before = await entries()
    await moreCell(page).tap()
    await expect(moreMenu(page)).toBeVisible()

    await tabBar(page).getByRole("link", { name: "Logs", exact: true }).tap()
    await expect(page).toHaveURL(/\/access-logs$/)
    await expect(moreMenu(page)).toBeHidden()
    await expect(tabBar(page).getByRole("link", { name: "Logs", exact: true })).toHaveAttribute(
      "aria-current",
      "page",
    )
    await expect(moreCell(page)).not.toBeFocused()
    // A stale More entry under the new page would be one more; Back skips it unseen.
    expect(await entries()).toBe(before + 1)

    await page.goBack()
    await expect(page).toHaveURL(/\/geo-logs$/)
    await expect(moreMenu(page)).toBeHidden()

    await page.goBack()
    await expect(page).toHaveURL(/\/$/)
  })

  test("the current page's tab tapped while More is open closes More", async ({ page }) => {
    await login(page)
    await page.goto("/")
    await page.goto("/access-logs")
    await moreCell(page).tap()
    await expect(moreMenu(page)).toBeVisible()

    await tabBar(page).getByRole("link", { name: "Logs", exact: true }).tap()
    await expect(moreMenu(page)).toBeHidden()
    await expect(page).toHaveURL(/\/access-logs$/)
    await expect(moreCell(page)).toHaveAttribute("aria-expanded", "false")

    // Closing More popped its entry, so one Back reaches the previous page.
    await page.goBack()
    await expect(page).toHaveURL(/\/$/)
  })
})
