import { expect, test, type Page } from "@playwright/test"

test.use({ serviceWorkers: "block", viewport: { width: 1440, height: 900 } })

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
}

const header = (page: Page) => page.locator("header").first()

test.beforeEach(async ({ page }) => {
  await login(page)
  await page.addInitScript(() => {
    localStorage.setItem(
      "geometrikks-time-range",
      JSON.stringify({ range: "7d", pollInterval: 0, granularity: "auto" }),
    )
  })
})

test("the bar names the page once, with its subtitle as a hint", async ({ page }) => {
  await page.goto("/geo-logs")
  const title = page.getByRole("heading", { level: 1 })
  await expect(title).toHaveText("Geo Logs")
  await expect(page.getByRole("heading", { level: 1 })).toHaveCount(1)
  await expect(header(page).getByRole("link", { name: "GeoMetrikks" })).toHaveCount(0)
  await expect(header(page).getByRole("button", { name: "Toggle theme" })).toHaveCount(0)

  await title.locator("span").hover()
  await expect(page.getByRole("tooltip")).toContainText("Trace where traffic originates")
})

test("page titles, sidebar labels and host initials remember separate fonts", async ({ page }) => {
  await page.goto("/settings/appearance")
  const title = page.getByRole("heading", { level: 1 })
  const typography = page.getByRole("region", { name: "Typography" })
  const titles = typography.getByRole("switch", { name: "Use Runr for page titles" })
  const labels = typography.getByRole("switch", { name: "Use Runr for sidebar labels" })
  const sidebar = page.locator('[data-slot="sidebar"]')
  const link = sidebar.getByRole("link", { name: "Access Logs", exact: true })
  const label = link.locator("span:not(.sr-only)").first()
  const initials = typography.getByRole("switch", { name: "Use Runr for host initials" })
  const titleSample = typography.locator("span").filter({ hasText: /^Analytics$/ })
  const sidebarSample = typography.getByText("Overview", { exact: true })
  const initialSample = typography.getByText("Å", { exact: true })
  await expect(titles).not.toBeChecked()
  await expect(labels).not.toBeChecked()
  await expect(label).toHaveCSS("font-family", /Inter/)
  await expect(initials).toBeChecked()
  await expect(initialSample).toHaveCSS("font-family", /runr/)
  await expect(title).toHaveCSS("font-family", /Inter/)
  await initials.click()
  await expect(initialSample).toHaveCSS("font-family", /Inter/)
  await titles.click()
  await expect(titleSample).toHaveCSS("font-family", /runr/)
  await expect(sidebarSample).toHaveCSS("font-family", /Inter/)
  await expect(title).toHaveCSS("font-family", /runr/)
  await expect(title).toHaveCSS("text-transform", "uppercase")
  await expect(labels).not.toBeChecked()
  await labels.click()
  await expect(sidebarSample).toHaveCSS("font-family", /runr/)
  await expect(label).toHaveCSS("font-family", /runr/)
  await page.reload()
  await expect(title).toHaveCSS("font-family", /runr/)
  await expect(titles).toBeChecked()
  await expect(initials).not.toBeChecked()
  await expect(labels).toBeChecked()
  await titles.click()
  await expect(title).toHaveCSS("font-family", /Inter/)
  await expect(label).toHaveCSS("font-family", /runr/)
  await labels.click()
  await expect(label).toHaveCSS("font-family", /Inter/)
  await page.setViewportSize({ width: 375, height: 812 })
  await expect(labels).toHaveCount(0)
  await expect(sidebarSample).toHaveCount(0)
  await expect(titles).toBeVisible()
})

test("the range button says what it is, and auto refresh is a menu", async ({ page }) => {
  await page.goto("/")
  const range = header(page).getByRole("button", { name: /^Time range: Last 7 days, / })
  await expect(range).toBeVisible()
  await expect(range).toContainText("Last 7 days")

  const auto = header(page).getByRole("button", { name: "Auto off, auto refresh" })
  await expect(auto).toHaveText("Auto off")
  await auto.click()
  await page.getByRole("menuitemradio", { name: "Every 30s" }).click()
  await expect(header(page).getByRole("button", { name: "Auto 30s, auto refresh" })).toHaveText(
    "Auto 30s",
  )

  await range.click()
  await page.getByRole("menuitem", { name: "24h", exact: true }).click()
  await expect(
    header(page).getByRole("button", { name: /^Time range: Last 24 hours, / }),
  ).toBeVisible()
})

test("the documentation link follows the current view and resets on navigation", async ({
  page,
}) => {
  await page.goto("/access-logs")
  const docs = header(page).getByRole("link", { name: / guide$/ })
  await expect(docs).toHaveAccessibleName("Access Logs guide")
  await expect(docs).toHaveText("")
  await expect(docs).toHaveAttribute("href", /#access-logs$/)
  await docs.hover()
  await expect(page.getByRole("tooltip")).toHaveText("Access Logs guide")
  await page.mouse.move(720, 1, { steps: 8 })
  await expect(page.getByRole("tooltip")).toHaveCount(0)
  await page.getByRole("tab", { name: "Live tail" }).click()
  await expect(docs).toHaveAttribute("href", /#live-tail$/)
  await docs.focus()
  await expect(page.getByRole("tooltip")).toHaveText("Live tail guide")
  await page.keyboard.press("Escape")
  await expect(page.getByRole("tooltip")).toHaveCount(0)
  await page.getByRole("link", { name: "Analytics", exact: true }).click()
  await expect(docs).toHaveAttribute("href", /#analytics$/)
  await page.getByRole("tab", { name: "Traffic flow" }).click()
  await expect(docs).toHaveAccessibleName("Traffic flow guide")
  await expect(docs).toHaveAttribute("href", /#traffic-flow$/)
  await page.getByRole("tab", { name: "Charts", exact: true }).click()
  await expect(docs).toHaveAttribute("href", /#analytics$/)
  await expect(docs).toHaveAccessibleName("Analytics guide")
  await page.setViewportSize({ width: 375, height: 812 })
  await expect(header(page).getByRole("link", { name: "Documentation" })).toHaveAttribute(
    "href",
    /#analytics$/,
  )
})

test("Settings pages show no range controls and route back to Settings", async ({ page }) => {
  await page.goto("/settings/environment")
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Environment")
  await expect(header(page).getByRole("button", { name: /^Time range/ })).toHaveCount(0)
  await expect(header(page).getByRole("button", { name: /auto refresh$/ })).toHaveCount(0)

  const docs = header(page).getByRole("link", { name: / guide$/ })
  await expect(docs).toHaveAttribute(
    "href",
    "https://geometrikks.dev/docs/reference/configuration/",
  )
  await expect(docs).toHaveAttribute("target", "_blank")

  // A full reload would lose this marker.
  await page.evaluate(() => ((window as unknown as { stayed: boolean }).stayed = true))
  await header(page).getByRole("link", { name: "Settings", exact: true }).click()
  await expect(page).toHaveURL(/\/settings\/status$/)
  await expect(docs).toHaveAttribute(
    "href",
    "https://geometrikks.dev/docs/features/app-tour/#status",
  )
  expect(await page.evaluate(() => (window as unknown as { stayed?: boolean }).stayed)).toBe(true)
})

test("Overview, Analytics and Geo Logs pick chart buckets from one Buckets menu", async ({
  page,
}) => {
  for (const path of ["/", "/analytics", "/geo-logs"]) {
    await page.goto(path)
    const buckets = page.getByRole("button", { name: /^Buckets/ })
    await expect(buckets).toHaveCount(1)
    await expect(page.getByRole("button", { name: /^Chart buckets:/ })).toHaveCount(0)
    await expect(buckets).toContainText("Auto")
    await buckets.focus()
    await page.keyboard.press("Enter")
    await expect(page.getByRole("menuitemradio", { name: "Daily" })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(buckets).toBeFocused()
    await buckets.click()
    await page.getByRole("menuitemradio", { name: "Daily" }).click()
    await expect(buckets).toContainText("Daily")
    await expect(buckets).toBeFocused()
    await expect
      .poll(() =>
        page.evaluate(() => JSON.parse(localStorage.getItem("geometrikks-time-range") ?? "{}")),
      )
      .toMatchObject({ granularity: "daily" })
  }
})
