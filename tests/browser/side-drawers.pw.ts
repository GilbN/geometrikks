import { accessLog, apiKey, crowdsecStatus } from "./api-stubs"
import { expectBackCloses, expectRightFullHeight, openDrawer, tabBar } from "./drawers"
import { expect, test, type Page } from "@playwright/test"
import { login } from "./login"

const IP = "203.0.113.7"
const ASN = 64500

async function routeAccessLogs(page: Page) {
  await page.route(
    (url) => url.pathname.replace(/\/$/, "") === "/api/v1/access-logs",
    (route) =>
      route.fulfill({
        json: {
          items: [
            accessLog({
              id: 1,
              ipAddress: IP,
              url: "/request/detail",
              host: "example.test",
              autonomousSystemNumber: ASN,
              autonomousSystemOrganization: "Example Net",
            }),
          ],
          total: 1,
          limit: 20,
          offset: 0,
        },
      }),
  )
}

/** The inspector's IP with no CrowdSec decision, so its shield offers a ban. */
async function routeUnbannedInspector(page: Page) {
  await page.route("**/api/v1/crowdsec/decisions/lookup?*", (route) => route.fulfill({ json: [] }))
}

// Only opens the form: no ban is sent.
async function routeWritableCrowdsec(page: Page) {
  await crowdsecStatus(page, { writeEnabled: true, liveUpdates: true })
}

// Only creates a key in the browser: the POST never reaches the server.
async function routeApiKeyCreate(page: Page) {
  await page.route("**/api/v1/auth/api-keys", (route) => {
    if (route.request().method() !== "POST")
      return route.fulfill({ json: { available: true, keys: [] } })
    return route.fulfill({
      status: 201,
      json: {
        key: "gmk_test_only_not_a_real_key",
        apiKey: apiKey("Side test"),
      },
    })
  })
}

const closingDrawer = (page: Page) =>
  page.locator('[data-slot="drawer-content"][data-state="closed"]')
const inspectorSheet = (page: Page) =>
  page.locator('[data-slot="sheet-content"][data-state="open"]')
const ipActions = (page: Page) => page.getByRole("button", { name: `Actions for ${IP}` })

test.describe("phone held sideways at 932x430", () => {
  test.use({ viewport: { width: 932, height: 430 }, hasTouch: true, isMobile: true })

  test("the ban form opens from the right at full height and Back closes it", async ({ page }) => {
    await login(page)
    await routeWritableCrowdsec(page)
    await page.goto("/health")
    await page.goto("/security")
    await page.getByRole("button", { name: "Ban IP" }).click()
    const drawer = openDrawer(page)
    await expect(drawer.getByRole("heading", { name: "Ban an IP or range" })).toBeVisible()
    await expectRightFullHeight(page, drawer)
    await expect(tabBar(page)).toBeHidden()

    const reason = drawer.getByLabel("Reason (optional)")
    await reason.scrollIntoViewIfNeeded()
    await expect(reason).toBeInViewport()
    await expect(drawer.getByRole("button", { name: "Ban", exact: true })).toBeInViewport()

    await expectBackCloses(page, drawer, /\/security$/)
    await expect(tabBar(page)).toBeVisible()
  })

  test("the IP actions menu opens from the right at full height and Back closes it", async ({
    page,
  }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/health")
    await page.goto("/access-logs")
    await ipActions(page).click()
    const drawer = openDrawer(page)
    await expect(drawer.getByRole("button", { name: "Inspect IP" })).toBeVisible()
    await expectRightFullHeight(page, drawer)
    await expect(tabBar(page)).toBeHidden()

    await expectBackCloses(page, drawer, /\/access-logs$/)
    await expect(tabBar(page)).toBeVisible()
  })

  test("the Access Logs Filters drawer opens from the right at full height and Back closes it", async ({
    page,
  }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/health")
    await page.goto("/access-logs")
    await expect(page.getByRole("region", { name: "Request filters" })).toHaveCount(0)
    await page.getByRole("button", { name: /^Filters/ }).click()
    const drawer = openDrawer(page)
    await expect(drawer.getByRole("heading", { name: "Filters" })).toBeVisible()
    await expectRightFullHeight(page, drawer)
    await expect(tabBar(page)).toBeHidden()

    await expectBackCloses(page, drawer, /\/access-logs$/)
    await expect(tabBar(page)).toBeVisible()
  })

  test("the hosting ASN list opens from the right at full height and Back closes it", async ({
    page,
  }) => {
    await login(page)
    await page.goto("/health")
    await page.goto("/settings/about")
    await page.getByRole("button", { name: "Browse list" }).click()
    const drawer = openDrawer(page)
    await expect(drawer.getByRole("heading", { name: "Hosting ASN list" })).toBeVisible()
    await expectRightFullHeight(page, drawer)
    await expect(tabBar(page)).toBeHidden()
    await expect(drawer.getByText(/entries/)).toBeInViewport()

    await expectBackCloses(page, drawer, /\/settings\/about$/)
  })

  test("the inspector's range picker opens a drawer over the inspector sheet", async ({ page }) => {
    await login(page)
    await page.goto("/access-logs?inspect=192.0.2.1")
    const sheet = page.locator('[data-slot="sheet-content"][data-state="open"]')
    await expect(sheet).toBeVisible()
    const bodyPointerEvents = () => page.evaluate(() => document.body.style.pointerEvents)
    // The modal sheet itself turns the body's pointer events off.
    const underSheet = await bodyPointerEvents()

    await sheet.getByRole("button", { name: "Last 7d" }).click()
    const drawer = openDrawer(page)
    await expect(drawer.getByRole("heading", { name: "Time range" })).toBeVisible()
    await drawer.getByRole("button", { name: "24h", exact: true }).click()
    await expect(drawer).toHaveCount(0)
    await expect(sheet.getByRole("button", { name: "Last 24h" })).toBeVisible()
    await expect(page).toHaveURL(/inspect=192\.0\.2\.1/)
    await expect.poll(bodyPointerEvents).toBe(underSheet)
    // The sheet still answers a tap once the drawer over it has gone.
    await sheet.getByRole("button", { name: "Last 24h" }).click()
    await expect(drawer.getByRole("heading", { name: "Time range" })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(drawer).toHaveCount(0)
    await expect(sheet).toBeVisible()
    await page.goBack()
    await expect(sheet).toHaveCount(0)
    await expect.poll(bodyPointerEvents).not.toBe("none")
  })

  test("the inspector's shield opens the ban drawer from the right", async ({ page }) => {
    await login(page)
    await routeWritableCrowdsec(page)
    await routeUnbannedInspector(page)
    await page.goto("/access-logs?inspect=192.0.2.1")
    const sheet = inspectorSheet(page)
    await expect(sheet).toBeVisible()
    await sheet.getByRole("button", { name: "Ban 192.0.2.1" }).click()
    const drawer = openDrawer(page)
    await expectRightFullHeight(page, drawer)
    await expect(drawer.getByText("Ban this IP in CrowdSec for")).toBeVisible()
    await expectBackCloses(page, drawer, /inspect=192\.0\.2\.1/)
    await expect(sheet).toBeVisible()
  })
})

test.describe("turning a phone with a drawer open", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true })

  test("closes the drawer and reopens it from the right, then from the bottom again", async ({
    page,
  }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/health")
    await page.goto("/access-logs")
    await ipActions(page).click()
    const drawer = openDrawer(page)
    await expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "bottom")

    await page.setViewportSize({ width: 932, height: 430 })
    await expect(drawer).toHaveCount(0)
    await expect(page).toHaveURL(/\/access-logs$/)
    await expect(tabBar(page)).toBeVisible()
    await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).not.toBe("none")

    await ipActions(page).click()
    await expectRightFullHeight(page, drawer)
    await expect(tabBar(page)).toBeHidden()

    await page.setViewportSize({ width: 393, height: 852 })
    await expect(drawer).toHaveCount(0)
    await expect(tabBar(page)).toBeVisible()
    await ipActions(page).click()
    await expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "bottom")
    await expect(drawer.getByRole("button", { name: "Inspect IP" })).toBeVisible()
  })
})

test.describe("portrait phone", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true })

  test("still opens bottom drawers", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/access-logs")
    const drawer = openDrawer(page)

    await ipActions(page).click()
    await expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "bottom")
    await expect(drawer.getByRole("button", { name: "Close" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(drawer).toHaveCount(0)

    await page.getByRole("button", { name: /^Filters/ }).click()
    await expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "bottom")
  })

  test("Ban opens the ban drawer after the actions drawer, and closing it returns focus to the row", async ({
    page,
  }) => {
    await login(page)
    await routeAccessLogs(page)
    await routeWritableCrowdsec(page)
    await page.goto("/access-logs")
    await ipActions(page).click()
    await openDrawer(page).getByRole("button", { name: "Ban IP" }).click()

    const banDrawer = openDrawer(page)
    await expect(banDrawer.getByText("Ban this IP in CrowdSec for")).toBeVisible()
    await expect(banDrawer.getByRole("button", { name: "Inspect IP" })).toHaveCount(0)
    await page.keyboard.press("Escape")
    await expect(openDrawer(page)).toHaveCount(0)
    await expect(ipActions(page)).toBeFocused()
    await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).not.toBe("none")
  })

  test("More options in the ban drawer opens the ban form and leaves the page usable", async ({
    page,
  }) => {
    await login(page)
    await routeAccessLogs(page)
    await routeWritableCrowdsec(page)
    await page.goto("/access-logs")
    await ipActions(page).click()
    await openDrawer(page).getByRole("button", { name: "Ban IP" }).click()
    await openDrawer(page).getByRole("button", { name: "More options…" }).click()

    const form = page.getByRole("heading", { name: "Ban an IP or range" })
    await expect(form).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(form).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).not.toBe("none")
  })

  test("Back closes the ban drawer", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await routeWritableCrowdsec(page)
    await page.goto("/health")
    await page.goto("/access-logs")
    await ipActions(page).click()
    await openDrawer(page).getByRole("button", { name: "Ban IP" }).click()
    await expect(openDrawer(page).getByText("Ban this IP in CrowdSec for")).toBeVisible()
    await expectBackCloses(page, openDrawer(page), /\/access-logs$/)
  })

  test("a pressed filter button takes the value out again", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/access-logs")
    await ipActions(page).click()
    await openDrawer(page).getByRole("button", { name: "More filters" }).click()
    await openDrawer(page).getByRole("radio", { name: "Host is example.test" }).click()
    await expect(page).toHaveURL(/[?&]host=/)
    const pressed = openDrawer(page).getByRole("radio", { name: "Host is example.test" })
    await expect(pressed).toHaveAttribute("aria-checked", "true")
    await openDrawer(page).getByRole("radio", { name: "City is not Oslo" }).click()
    await expect(page).toHaveURL(/[?&]cityx=/)
    await openDrawer(page).getByRole("button", { name: "Actions", exact: true }).click()
    await expect(openDrawer(page).getByRole("button", { name: "Copy IP" })).toBeVisible()
    await openDrawer(page).getByRole("button", { name: "More filters" }).click()
    await expect(pressed).toBeChecked()
    await pressed.click()
    await expect(page).not.toHaveURL(/host=/)
    await expectBackCloses(page, openDrawer(page), /[?&]cityx=/)
  })

  test("opens a record sheet's IP actions and its ban drawer over the sheet", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await routeWritableCrowdsec(page)
    await page.goto("/access-logs")
    await page.locator("table tr[data-index='0']").getByText("/request/detail").click()
    const sheet = inspectorSheet(page)
    await expect(sheet).toBeVisible()
    const sheetActions = sheet.getByRole("button", { name: `Actions for ${IP}` })

    await sheetActions.click()
    await expect(openDrawer(page)).toHaveAttribute("data-vaul-drawer-direction", "bottom")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expect(openDrawer(page).getByRole("button", { name: "Inspect IP" })).toHaveCount(0)
    await openDrawer(page).getByRole("button", { name: "Ban IP" }).click()
    await expect(openDrawer(page).getByText("Ban this IP in CrowdSec for")).toBeVisible()
    await openDrawer(page).getByRole("button", { name: "More options…" }).click()
    const form = page.getByRole("dialog", { name: "Ban an IP or range" })
    await expect(form).toBeVisible()
    await form.getByLabel("Reason").fill("typed over the sheet")
    await expect(form.getByLabel("Reason")).toHaveValue("typed over the sheet")
    await page.keyboard.press("Escape")
    await expect(form).toHaveCount(0)
    await expect(sheet).toBeVisible()

    await sheetActions.click()
    await openDrawer(page).getByRole("button", { name: "More filters" }).click()
    await openDrawer(page).getByRole("radio", { name: "Host is example.test" }).click()
    await expect(sheet).toHaveCount(0)
    await openDrawer(page).getByRole("radio", { name: "Method is GET" }).click()
    await openDrawer(page).getByRole("button", { name: "Done" }).click()
    await expect(openDrawer(page)).toHaveCount(0)
    await expect(page).toHaveURL(/[?&]host=/)
    await expect(page).toHaveURL(/[?&]method=/)
    await expect(sheet).toHaveCount(0)
    await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).not.toBe("none")
  })

  test("the inspector's shield opens the ban drawer over the inspector", async ({ page }) => {
    await login(page)
    await routeWritableCrowdsec(page)
    await routeUnbannedInspector(page)
    await page.goto("/access-logs?inspect=192.0.2.1")
    const sheet = inspectorSheet(page)
    await expect(sheet).toBeVisible()
    const shield = sheet.getByRole("button", { name: "Ban 192.0.2.1" })

    await shield.click()
    const drawer = openDrawer(page)
    await expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "bottom")
    await expect(drawer.getByText("Ban this IP in CrowdSec for")).toBeVisible()
    await expect(page.getByRole("menu")).toHaveCount(0)
    await drawer.getByRole("button", { name: "More options…" }).click()
    const form = page.getByRole("dialog", { name: "Ban an IP or range" })
    await expect(form).toBeVisible()
    await form.getByLabel("Reason").fill("typed over the inspector")
    await expect(form.getByLabel("Reason")).toHaveValue("typed over the inspector")
    await page.keyboard.press("Escape")
    await expect(form).toHaveCount(0)
    await expect(sheet).toBeVisible()
    await expect(shield).toBeFocused()

    await shield.click()
    await expect(drawer.getByText("Ban this IP in CrowdSec for")).toBeVisible()
    await expectBackCloses(page, drawer, /inspect=192\.0\.2\.1/)
    await expect(sheet).toBeVisible()
  })
})

test.describe("desktop", () => {
  test.use({ viewport: { width: 1360, height: 900 } })

  test("the row menu keeps IP actions visible and groups other filters", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.route(
      (url) =>
        url.pathname.replace(/\/$/, "") === "/api/v1/access-logs" &&
        url.searchParams.has("statusNotIn"),
      (route) => route.fulfill({ json: { items: [], total: 0, limit: 20, offset: 0 } }),
    )
    await page.goto("/access-logs?statusClass=2")
    await ipActions(page).click()
    await expect(page.getByRole("menuitem", { name: "Exclude IP" })).toBeVisible()
    const exclude = page.getByRole("menuitemcheckbox", { name: "Status is not 200" })
    await expect(exclude).toHaveCount(0)
    await page.getByRole("menuitem", { name: "More filters" }).press("ArrowRight")
    await expect(page.getByRole("menuitemcheckbox", { name: "City is Oslo" })).toBeVisible()
    await expect(page.getByRole("menuitemcheckbox", { name: /Source format/ })).toHaveCount(0)
    await page.keyboard.type("status")
    await expect(page.getByRole("menuitemcheckbox", { name: "Status is 200" })).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await expect(exclude).toBeFocused()
    await page.keyboard.press("Enter")
    await expect.poll(() => new URL(page.url()).searchParams.get("statusx")).toBe("[200]")
    expect(new URL(page.url()).searchParams.get("statusClass")).toBe("2")
    await expect(page.locator("table tr[data-index='0']")).toHaveCount(0)
    await expect(page.getByRole("menuitem", { name: "Inspect IP" })).toBeVisible()
    await expect(page.getByText("Filtered out", { exact: true })).toBeVisible()
    await expect(exclude).toBeFocused()
    await expect(exclude).toBeChecked()
    await page.getByRole("menuitemcheckbox", { name: "City is Oslo" }).click()
    await expect(page).toHaveURL(/[?&]city=/)
    await expect(exclude).toBeChecked()
    await exclude.click()
    await expect(page).not.toHaveURL(/statusx=/)
    await page.getByRole("menuitem", { name: "Clear", exact: true }).click()
    await expect(page).not.toHaveURL(/[?&]city=/)
    expect(new URL(page.url()).searchParams.get("statusClass")).toBe("2")
    await expect(exclude).not.toBeChecked()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("menu")).toHaveCount(0)
    await expect(ipActions(page)).toBeVisible()
  })

  test("keeps the ban dialog, the IP actions dropdown and inline filters", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await routeWritableCrowdsec(page)
    await page.goto("/access-logs")
    await expect(page.getByRole("region", { name: "Request filters" })).toBeVisible()
    await expect(page.getByRole("button", { name: /^Filters/ })).toHaveCount(0)

    await ipActions(page).click()
    await expect(page.getByRole("menu", { name: `Actions for ${IP}` })).toBeVisible()
    await expect(openDrawer(page)).toHaveCount(0)
    await page.getByRole("menuitem", { name: "More filters" }).hover()
    await expect(page.getByRole("menuitemcheckbox", { name: "City is Oslo" })).toBeVisible()
    // A single pointer jump can land inside Radix's grace area for the open submenu.
    const ban = (await page.getByRole("menuitem", { name: "Ban IP", exact: true }).boundingBox())!
    await page.mouse.move(ban.x + ban.width / 2, ban.y + ban.height / 2, { steps: 12 })
    await expect(page.getByRole("menuitem", { name: "More options…" })).toBeVisible()
    await expect(page.getByRole("menuitemcheckbox")).toHaveCount(0)
    await page.keyboard.press("Escape")
    await page.keyboard.press("Escape")

    await page.getByRole("link", { name: /^Security\b/ }).click()
    await page.getByRole("button", { name: "Ban IP" }).click()
    await expect(
      page
        .locator('[data-slot="dialog-content"]')
        .getByRole("heading", { name: "Ban an IP or range" }),
    ).toBeVisible()
    await expect(openDrawer(page)).toHaveCount(0)
  })
})

test.describe("turning a phone with a form open", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true })

  test("the new API key drawer stays open through a turn and closes cleanly with Done", async ({
    page,
  }) => {
    await login(page)
    await routeApiKeyCreate(page)
    await page.goto("/settings/api-keys")
    const createKey = page.getByRole("button", { name: "Create key" })
    await createKey.click()
    const drawer = openDrawer(page)
    await drawer.getByLabel("Name").fill("Side test")
    await drawer.getByRole("button", { name: "Create", exact: true }).click()
    await expect(drawer.getByRole("heading", { name: "Key created" })).toBeVisible()

    await page.setViewportSize({ width: 932, height: 430 })
    await page.waitForTimeout(600)
    await expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "bottom")
    await expect(drawer.getByRole("heading", { name: "Key created" })).toBeVisible()

    await drawer.getByRole("button", { name: "Done" }).click()
    // It slides out where it opened instead of vanishing.
    await expect(closingDrawer(page)).toHaveAttribute("data-vaul-drawer-direction", "bottom")
    await expect(closingDrawer(page)).toHaveCount(0)
    await expect(createKey).toBeFocused()
    await expect.poll(() => page.evaluate(() => document.body.style.pointerEvents)).not.toBe("none")

    await createKey.click()
    await expectRightFullHeight(page, drawer)
  })

  test("the ban form keeps what was typed through a turn", async ({ page }) => {
    await login(page)
    await routeWritableCrowdsec(page)
    await page.goto("/security")
    await page.getByRole("button", { name: "Ban IP" }).click()
    const drawer = openDrawer(page)
    await drawer.getByLabel("IP address or range").fill(IP)
    await drawer.getByLabel("Reason (optional)").fill("probing the login page")

    await page.setViewportSize({ width: 932, height: 430 })
    await page.waitForTimeout(600)
    await expect(drawer).toHaveAttribute("data-vaul-drawer-direction", "bottom")
    await expect(drawer.getByLabel("IP address or range")).toHaveValue(IP)
    await expect(drawer.getByLabel("Reason (optional)")).toHaveValue("probing the login page")

    await page.goBack()
    await expect(drawer).toHaveCount(0)
    await expect(page).toHaveURL(/\/security$/)
  })

  test("Inspect IP tapped just before a turn opens the inspector once", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/health")
    await page.goto("/access-logs")
    await ipActions(page).click()
    const drawer = openDrawer(page)
    await drawer.getByRole("button", { name: "Inspect IP" }).click()
    await page.setViewportSize({ width: 932, height: 430 })

    const sheet = inspectorSheet(page)
    await expect(sheet).toBeVisible()
    await expect(page).toHaveURL(/inspect=203\.0\.113\.7/)
    await page.goBack()
    await expect(sheet).toHaveCount(0)
    await expect(page).toHaveURL(/\/access-logs$/)

    await ipActions(page).click()
    await expectRightFullHeight(page, drawer)
    await page.keyboard.press("Escape")
    await expect(drawer).toHaveCount(0)
    await page.waitForTimeout(800)
    await expect(sheet).toHaveCount(0)
    await expect(page).toHaveURL(/\/access-logs$/)
  })

  test("a closed drawer's trigger keeps focus through a turn", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/access-logs")
    const filters = page.getByRole("button", { name: /^Filters/ })
    await filters.click()
    const drawer = openDrawer(page)
    await expect(drawer).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(drawer).toHaveCount(0)
    await expect(filters).toBeFocused()

    await page.setViewportSize({ width: 932, height: 430 })
    await page.waitForTimeout(300)
    await expect(filters).toBeFocused()
    await filters.click()
    await expectRightFullHeight(page, drawer)
  })
})

test.describe("portrait phone Filters", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true })

  test("Back closes the Filters drawer and keeps the filter just set", async ({ page }) => {
    await login(page)
    await routeAccessLogs(page)
    await page.goto("/")
    await page.goto("/access-logs")
    await page.getByRole("button", { name: /^Filters/ }).click()
    const drawer = openDrawer(page)
    await drawer.getByPlaceholder("URL, referrer or user agent").fill("probe")
    await expect(page).toHaveURL(/probe/)

    await page.goBack()
    await expect(drawer).toHaveCount(0)
    await expect(page).toHaveURL(/\/access-logs\?.*probe/)
    await page.goBack()
    await expect(page).toHaveURL(/\/$/)
  })
})
