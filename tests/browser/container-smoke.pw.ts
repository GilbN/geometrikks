import { mkdir } from "node:fs/promises"
import path from "node:path"

import { expect, test } from "@playwright/test"
import { refetchShell } from "./live-traffic"
import {
  COLOR_THEMES,
  THEME_CATALOG,
  THEME_STORAGE_KEYS,
  themeColor,
  type ColorTheme,
} from "../../resources/lib/theme"

const startupCases: Array<{ name: string; saved: Record<string, string>; theme: ColorTheme }> = [
  ...COLOR_THEMES.map((theme) => ({
    name: theme,
    saved: { [THEME_STORAGE_KEYS.lightTheme]: theme, [THEME_STORAGE_KEYS.darkTheme]: theme },
    theme,
  })),
  {
    name: "a legacy copper accent",
    saved: { [THEME_STORAGE_KEYS.legacyAccent]: "copper" },
    theme: "forge",
  },
]

for (const { name, saved, theme } of startupCases) {
  test(`production starts ${name} before the application JavaScript loads`, async ({ page }) => {
    await page.addInitScript(
      ({ modeKey, saved }) => {
        localStorage.setItem(modeKey, "dark")
        for (const [key, value] of Object.entries(saved)) localStorage.setItem(key, value)
      },
      { modeKey: THEME_STORAGE_KEYS.mode, saved },
    )
    // Leave the inline bootstrap and stylesheet intact while blocking the app.
    await page.route("**/static/assets/*.js", (route) => route.abort())
    const response = await page.goto("/")
    const html = await response!.text()
    expect(html).toContain("--startup-background")
    expect(html).not.toContain("<!-- theme-head -->")
    expect(html).toMatch(/<script[^>]+src="\/static\/assets\//)
    await expect(page.locator("html")).toHaveClass("dark")
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme)
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
      "content",
      themeColor("dark", theme),
    )
    await expect(page.locator("#app")).toBeEmpty()
  })
}

// A cold unauthenticated load fires several API calls (auth/me, settings,
// crowdsec/status, analytics/summary) that all 401 before the router
// redirects to /login, and Chromium logs each as a "Failed to load resource"
// console error. Those 401s are expected only while logged out; after login
// any 401 is a real failure.
function isApiCall(url: string): boolean {
  try {
    return new URL(url).pathname.startsWith("/api/v1/")
  } catch {
    return false
  }
}

test("production theme menu marks the saved mode and keeps Settings selection consistent", async ({
  page,
}) => {
  const password = process.env.SMOKE_ADMIN_PASSWORD
  if (!password) throw new Error("SMOKE_ADMIN_PASSWORD is required")
  const login = await page.request.post("/api/v1/auth/login", {
    data: { username: process.env.SMOKE_ADMIN_USER ?? "admin", password },
  })
  expect(login.ok()).toBe(true)
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.addInitScript((keys) => {
    localStorage.setItem(keys.mode, "light")
    localStorage.setItem(keys.legacyAccent, "green")
  }, THEME_STORAGE_KEYS)
  await page.goto("/settings/appearance")
  await expect(page.getByRole("button", { name: "Moss", exact: true })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  expect(
    await page.evaluate(
      (keys) => [localStorage.getItem(keys.lightTheme), localStorage.getItem(keys.darkTheme)],
      THEME_STORAGE_KEYS,
    ),
  ).toEqual(["moss", "moss"])
  // The color scheme lives in the sidebar's user menu, under Appearance.
  const openSchemes = async () => {
    await page
      .locator('[data-slot="sidebar"]')
      .first()
      .getByRole("button", { name: new RegExp(`^${process.env.SMOKE_ADMIN_USER ?? "admin"}\\b`) })
      .click()
    await page.getByRole("menuitem", { name: /^Appearance/ }).click()
  }
  for (const mode of ["Light", "System", "Dark"]) {
    await openSchemes()
    await page.getByRole("menuitemradio", { name: mode, exact: true }).click()
    await openSchemes()
    await expect(page.getByRole("menuitemradio", { name: mode, exact: true })).toHaveAttribute(
      "aria-checked",
      "true",
    )
    await page.keyboard.press("Escape")
    await page.keyboard.press("Escape")
  }
  const layouts: Array<{ padding: string; height: string; radius: string; background: string }> = []
  for (const id of COLOR_THEMES) {
    await page.getByRole("button", { name: THEME_CATALOG[id].label, exact: true }).click()
    const navigation = page.getByRole("navigation", { name: "Settings", exact: true })
    await navigation.getByRole("link", { name: "Status", exact: true }).click()
    await navigation.getByRole("link", { name: "Appearance", exact: true }).click()
    const selected = navigation.getByRole("link", { name: "Appearance", exact: true })
    await expect(selected).toHaveAttribute("aria-current", "page")
    await expect(selected).toHaveCSS("border-left-width", "2px")
    await expect(selected).toHaveCSS("font-weight", "500")
    layouts.push(
      await selected.evaluate((el) => {
        const style = getComputedStyle(el)
        return {
          padding: style.paddingLeft,
          height: style.height,
          radius: style.borderRadius,
          background: style.backgroundColor,
        }
      }),
    )
  }
  expect(layouts.every((layout) => JSON.stringify(layout) === JSON.stringify(layouts[0]))).toBe(
    true,
  )
})

test("production image serves the authenticated dashboard without browser errors", async ({
  page,
}) => {
  const adminUser = process.env.SMOKE_ADMIN_USER ?? "admin"
  const adminPassword = process.env.SMOKE_ADMIN_PASSWORD
  if (!adminPassword) {
    throw new Error("SMOKE_ADMIN_PASSWORD is required")
  }

  const consoleErrors: string[] = []
  const pageErrors: string[] = []
  const failedRequests: string[] = []
  const badResponses: string[] = []

  let authenticated = false
  const isExpectedUnauthenticated401 = (url: string) => !authenticated && isApiCall(url)

  page.on("console", (message) => {
    if (message.type() !== "error") {
      return
    }
    if (
      message.text().includes("status of 401") &&
      isExpectedUnauthenticated401(message.location().url)
    ) {
      return
    }
    consoleErrors.push(message.text())
  })
  page.on("pageerror", (error) => pageErrors.push(error.message))
  page.on("requestfailed", (request) => {
    const errorText = request.failure()?.errorText
    // Navigations (the post-login reload) abort whatever is still in flight;
    // that is expected teardown, not a broken request.
    if (errorText === "net::ERR_ABORTED") {
      return
    }
    failedRequests.push(`${request.method()} ${request.url()}: ${errorText}`)
  })
  page.on("response", (response) => {
    if (response.status() < 400) {
      return
    }
    if (response.status() === 401 && isExpectedUnauthenticated401(response.url())) {
      return
    }
    badResponses.push(`${response.status()} ${response.url()}`)
  })

  await page.goto("/")
  await expect(page).toHaveURL(/\/login$/)
  // The wordmark is letters plus an inline SVG ligature, so there is no
  // "GeoMetrikks" text node; its role="img" carries the name instead.
  await expect(page.getByRole("img", { name: "GeoMetrikks" })).toBeVisible()
  await expect(page.getByLabel("Username")).toBeFocused()

  const screenshotDir = path.resolve("smoke-artifacts/screenshots")
  await mkdir(screenshotDir, { recursive: true })
  await page.screenshot({
    path: path.join(screenshotDir, "login.png"),
    fullPage: true,
  })

  await page.getByLabel("Username").fill(adminUser)
  await page.getByLabel("Password").fill(adminPassword)

  await Promise.all([
    page.waitForURL((url) => !url.pathname.endsWith("/login")),
    page.getByRole("button", { name: "Sign in" }).click(),
  ])
  authenticated = true
  // Wait for the dashboard to render before reloading: reloading straight
  // after the URL change races the router's post-login navigation and the
  // reload gets aborted (net::ERR_ABORTED).
  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible()

  const healthResponse = await page.request.get("/health")
  expect(healthResponse.ok()).toBe(true)
  const health = (await healthResponse.json()) as {
    status: string
    database: { reachable: boolean; servicesActive?: boolean }
    ingestion: { running: boolean; status?: string }
  }
  expect(health.status).toBe("healthy")
  expect(health.database).toMatchObject({ reachable: true, servicesActive: true })
  expect(health.ingestion).toMatchObject({ running: true, status: "running" })
  const serviceStatus = page.getByRole("link", { name: "Service status" })
  // A healthy head shows a status only once an instance has a 5-minute
  // count, which a container this young may not have yet.
  const expectSidebarStatus = async () => {
    // Until the shell's own /health answer renders, the sidebar shows no
    // status at all, so an absence check would pass on its own.
    // Read the answers the sidebar rendered: a second request could see a
    // count that arrived after them.
    const rendered = await refetchShell(page)
    const shellHealth = (await rendered.health.json()) as { advisories?: unknown[] }
    if ((shellHealth.advisories?.length ?? 0) > 0) {
      await expect(serviceStatus).toContainText("Attention")
      return
    }
    const instances = (await rendered.instances.json()) as {
      instances: { payload: { written5M?: number | null } | null }[]
    }
    if (instances.instances.some((instance) => instance.payload?.written5M != null)) {
      await expect(serviceStatus).toContainText("Live traffic")
    } else {
      await expect(serviceStatus).toHaveCount(0)
    }
    await expect(page.getByText(/^(Degraded|Attention|Offline)$/)).toHaveCount(0)
  }
  await expectSidebarStatus()
  // Reload to prove the session cookie survives a fresh page load. The
  // element assertions below do the waiting; "networkidle" would race the
  // dashboard's live polling.
  await page.reload()

  await expect(page.getByRole("heading", { name: "Overview", exact: true })).toBeVisible()
  await expectSidebarStatus()
  await expect(page.getByRole("heading", { name: "Traffic", exact: true })).toBeVisible()
  await page.getByRole("tab", { name: "All metrics" }).click()
  await expect(page.getByRole("button", { name: "Requests and geo events" })).toBeVisible()
  await page.getByRole("tab", { name: "Summary", exact: true }).click()
  await expect(page.getByText("Total requests", { exact: true })).toBeVisible()
  await expect(page.getByText(/Could not update traffic totals/)).toHaveCount(0)
  await page.screenshot({
    path: path.join(screenshotDir, "dashboard.png"),
    fullPage: true,
  })

  // On phones /settings lists the sections instead of showing the side nav,
  // and a section's top bar links back to the list.
  await page.setViewportSize({ width: 375, height: 812 })
  await page.goto("/settings")
  const environmentLink = page.getByRole("link", { name: /^Environment/ })
  await expect(environmentLink).toBeVisible()
  await expect(page.getByRole("navigation", { name: "Settings" })).toBeHidden()

  const pageWidths = await page.evaluate(() => {
    const content = document.querySelector<HTMLElement>("main.overflow-auto")
    if (!content) {
      throw new Error("Scrollable page content was not found")
    }
    return {
      document: [document.documentElement.clientWidth, document.documentElement.scrollWidth],
      body: [document.body.clientWidth, document.body.scrollWidth],
      content: [content.clientWidth, content.scrollWidth],
    }
  })
  expect(pageWidths.document[1]).toBe(pageWidths.document[0])
  expect(pageWidths.body[1]).toBe(pageWidths.body[0])
  expect(pageWidths.content[1]).toBe(pageWidths.content[0])

  await environmentLink.click()
  await expect(page).toHaveURL(/\/settings\/environment$/)
  await expect(page.getByRole("link", { name: "Settings", exact: true })).toBeVisible()

  // Long breadcrumb labels must shrink beside the mobile toolbar rather than
  // making the document wider on very narrow phones.
  await page.setViewportSize({ width: 320, height: 812 })
  await page.goto("/settings/environment")
  // goto resolves on the document's load event, before React has mounted;
  // the width probe below needs the rendered page, so wait for it like the
  // other two breakpoints do.
  await expect(page.getByRole("heading", { name: "Environment" })).toBeVisible()
  const narrowWidths = await page.evaluate(() => {
    const content = document.querySelector<HTMLElement>("main.overflow-auto")
    if (!content) {
      throw new Error("Scrollable page content was not found")
    }
    return {
      document: [document.documentElement.clientWidth, document.documentElement.scrollWidth],
      body: [document.body.clientWidth, document.body.scrollWidth],
      content: [content.clientWidth, content.scrollWidth],
    }
  })
  expect(narrowWidths.document[1]).toBe(narrowWidths.document[0])
  expect(narrowWidths.body[1]).toBe(narrowWidths.body[0])
  expect(narrowWidths.content[1]).toBe(narrowWidths.content[0])

  // At the desktop-sidebar breakpoint, its flex sibling must be allowed to
  // shrink into the viewport instead of retaining the toolbar's min width.
  await page.setViewportSize({ width: 768, height: 812 })
  await expect(page.getByRole("navigation", { name: "Settings" })).toBeVisible()
  const breakpointWidths = await page.evaluate(() => {
    const content = document.querySelector<HTMLElement>("main.overflow-auto")
    if (!content) {
      throw new Error("Scrollable page content was not found")
    }
    return {
      document: [document.documentElement.clientWidth, document.documentElement.scrollWidth],
      body: [document.body.clientWidth, document.body.scrollWidth],
      content: [content.clientWidth, content.scrollWidth],
    }
  })
  expect(breakpointWidths.document[1]).toBe(breakpointWidths.document[0])
  expect(breakpointWidths.body[1]).toBe(breakpointWidths.body[0])
  expect(breakpointWidths.content[1]).toBe(breakpointWidths.content[0])

  // The Authentication row reports the mode the deployment is actually in.
  // Scoped to that row, not the whole page, so another row printing a
  // username cannot make this assertion pass for the wrong reason.
  await page.setViewportSize({ width: 1280, height: 900 })
  await page.goto("/settings/status")
  const authenticationRow = page.locator('[data-row="auth"]')
  await expect(authenticationRow).toBeVisible()
  await expect(authenticationRow.getByText("Session login active", { exact: true })).toBeVisible()
  await expect(authenticationRow.getByText(`Signed in as ${adminUser}`)).toBeVisible()

  // /logout is a real route, not just a sidebar button. This must come last:
  // it ends the session, and the 401s that follow are expected again, so the
  // flag that gates isExpectedUnauthenticated401 has to go back to false
  // first or the console-error filter below fails the run.
  authenticated = false
  await page.goto("/logout")
  await expect(page).toHaveURL(/\/login$/)
  await page.goto("/")
  await expect(page).toHaveURL(/\/login$/)

  expect(consoleErrors, "browser console errors").toEqual([])
  expect(pageErrors, "uncaught page errors").toEqual([])
  expect(failedRequests, "failed browser requests").toEqual([])
  expect(badResponses, "unexpected HTTP error responses").toEqual([])
})
