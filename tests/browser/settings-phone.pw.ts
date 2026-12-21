import { readFileSync } from "node:fs"
import { expect, test, type Locator, type Page } from "@playwright/test"

test.use({ serviceWorkers: "block" })

async function login(page: Page) {
  const password = process.env.SMOKE_ADMIN_PASSWORD ?? process.env.APP_ADMIN_PASSWORD
  if (!password) throw new Error("Administrator credentials are required")
  const username = process.env.SMOKE_ADMIN_USER ?? process.env.APP_ADMIN_USER ?? "admin"
  expect(
    (await page.request.post("/api/v1/auth/login", { data: { username, password } })).ok(),
  ).toBe(true)
}

const settingsNav = (page: Page) => page.getByRole("navigation", { name: "Settings" })
const chipRow = (page: Page) => settingsNav(page).locator("ul")
const chip = (page: Page, name: string) =>
  settingsNav(page).getByRole("link", { name, exact: true })
const backLink = (page: Page) => page.locator("header").getByRole("link", { name: "Settings" })
// The shell nests the scrolling <main> inside the sidebar inset's <main>.
const pageScroller = (page: Page) => page.locator('main:not([data-slot="sidebar-inset"])')
const mainScrollTop = (page: Page) => pageScroller(page).evaluate((main) => main.scrollTop)

async function isInsideRow(page: Page, link: Locator, inset = 0): Promise<boolean> {
  const row = (await chipRow(page).boundingBox())!
  const box = (await link.boundingBox())!
  return box.x >= row.x + inset - 0.5 && box.x + box.width <= row.x + row.width - inset + 0.5
}

test.describe("portrait phone", () => {
  test.use({ viewport: { width: 393, height: 852 }, hasTouch: true, isMobile: true })

  test("lists the sections at /settings and leads back from one", async ({ page }) => {
    await login(page)
    await page.goto("/settings")
    await expect(page).toHaveURL(/\/settings$/)
    await expect(page.getByRole("heading", { name: "Health" })).toBeVisible()

    await page.goto("/settings/about")
    await expect(backLink(page)).toBeVisible()
    await expect(settingsNav(page)).toBeHidden()
  })
})

test.describe("small phone held sideways", () => {
  test.use({ viewport: { width: 667, height: 375 }, hasTouch: true, isMobile: true })

  test("opens Status with the section chips and no back link", async ({ page }) => {
    await login(page)
    await page.goto("/settings")
    await expect(page).toHaveURL(/\/settings\/status$/)
    await expect(settingsNav(page)).toBeVisible()
    await expect(chipRow(page)).toHaveCSS("display", "flex")
    await expect(backLink(page)).toHaveCount(0)
    await expect(settingsNav(page).locator('[data-fade="end"]')).toBeAttached()
    await expect(settingsNav(page).locator('[data-fade="start"]')).toHaveCount(0)
  })

  test("scrolls the row, not the page, to the current chip", async ({ page }) => {
    await login(page)
    await page.goto("/settings/about")
    await expect(settingsNav(page)).toBeVisible()
    await expect.poll(() => isInsideRow(page, chip(page, "About"))).toBe(true)
    expect(await mainScrollTop(page)).toBe(0)
    await expect(settingsNav(page).locator('[data-fade="start"]')).toBeAttached()
  })
})

test.describe("large phone held sideways", () => {
  test.use({ viewport: { width: 932, height: 430 }, hasTouch: true, isMobile: true })

  test("opens a new section at the top of the page", async ({ page }) => {
    await login(page)
    await page.goto("/settings/environment")
    await expect(settingsNav(page)).toBeVisible()
    await expect(page.locator('main [data-slot="card"]').first()).toBeVisible()

    await pageScroller(page).evaluate((main) => main.scrollTo({ top: 200 }))
    await expect.poll(() => mainScrollTop(page)).toBeGreaterThan(0)

    // click() would scroll the chip into view first, taking <main> back to the top on its own.
    await chip(page, "About").dispatchEvent("click")
    await expect(page).toHaveURL(/\/settings\/about$/)
    await expect.poll(() => mainScrollTop(page)).toBe(0)
  })
})

test("choosing a host logo returns to the list and Undo restores an upload", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await login(page)
  await page.route("**/api/v1/access-logs/facets*", (route) =>
    route.fulfill({
      json: {
        hosts: ["Media.example", "media.example", "drive.example"],
        cities: [],
        countries: [],
        asns: [],
        servers: [],
        logFormats: [],
      },
    }),
  )
  await page.goto("/settings/appearance")
  const icons = page.getByRole("region", { name: "Host icons" })
  await icons.getByRole("link", { name: /Manage icons/ }).click()
  const host = page.getByRole("button", { name: /^media\.example\s/ })
  await host.click()
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Upload image" }).click(),
  ])
  await chooser.setFiles("resources/static/pwa-192x192.png")
  await expect(host).toContainText("pwa-192x192.png")
  await host.click()
  await expect(page.getByRole("tab", { name: /Custom uploads/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await page.getByRole("tab", { name: /App logos/ }).click()
  await page.getByRole("searchbox", { name: "Search logos" }).fill("jellyfin")
  const logo = page.getByRole("button", { name: "Use Jellyfin for media.example", exact: true })
  await expect
    .poll(() => logo.locator("img").evaluate((img: HTMLImageElement) => img.naturalWidth))
    .toBeGreaterThan(0)
  await logo.click()
  await expect(host).toBeFocused()
  await expect(host).toContainText("Jellyfin")
  await page.getByRole("button", { name: "Undo" }).click()
  await expect(host).toContainText("pwa-192x192.png")
  await page.reload()
  await expect(host).toContainText("pwa-192x192.png")
  await expect
    .poll(() =>
      host
        .locator('img[src*="/api/v1/host-icons/"]')
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    )
    .toBeGreaterThan(0)
  await host.click()
  const initial = page.getByRole("button", { name: "Choose initial" })
  await initial.click()
  await page.getByRole("button", { name: "Generated initial" }).click()
  await expect(host).toContainText("Generated initial")
  const drive = page.getByRole("button", { name: /^drive\.example\s/ })
  await drive.click()
  await page.getByRole("searchbox", { name: "Search logos" }).fill("PWA-192x192.PNG")
  await page.getByRole("tab", { name: /Custom uploads/ }).click()
  await page.getByRole("button", { name: "Use pwa-192x192.png for drive.example" }).click()
  await expect(drive).toContainText("pwa-192x192.png")
  await drive.click()
  const remove = page.getByRole("button", { name: "Delete pwa-192x192.png" })
  await remove.click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog).toContainText("drive.example")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(remove).toBeFocused()
  await remove.click()
  await dialog.getByRole("button", { name: "Delete icon" }).click()
  await expect(dialog).not.toBeVisible()
  await expect(remove).toHaveCount(0)
  await initial.click()
  await expect(page.getByRole("button", { name: "Generated initial" })).toHaveAttribute(
    "aria-pressed",
    "true",
  )
  await page.keyboard.press("Escape")
  await expect(initial).toBeFocused()
  await page.getByRole("button", { name: "Back to hosts" }).click()
  await expect(drive).toContainText("Generated initial")
})

test("a custom host initial survives reload and Undo restores it after a reset", async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await login(page)
  const name = `initial-${Date.now()}.example`
  await page.route("**/api/v1/access-logs/facets*", (route) =>
    route.fulfill({ json: { hosts: [name] } }),
  )
  await page.goto("/settings/appearance")
  const icons = page.getByRole("region", { name: "Host icons" })
  const manage = icons.getByRole("link", { name: /Manage icons/ })
  const host = page.getByRole("button", { name: new RegExp(`^${name}\\s`) })
  const trigger = page.getByRole("button", { name: "Choose initial" })
  const dialog = page.getByRole("dialog", { name: "Choose initial" })
  const letter = dialog.getByRole("button", { name: "Å", exact: true })
  const runr = page.getByRole("switch", { name: "Use Runr for host initials" })
  const generated = host.getByText("I", { exact: true })
  const custom = host.getByText("Å", { exact: true })
  const glyph = letter.getByText("Å", { exact: true })
  await expect(runr).toBeChecked()
  await manage.click()
  await expect(generated).toHaveCSS("font-family", /runr/)
  await host.click()
  await trigger.click()
  await expect(glyph).toHaveCSS("font-family", /runr/)
  await letter.click()
  await expect(host).toContainText("Custom initial · Å")
  await expect(custom).toHaveCSS("font-family", /runr/)
  await page.goto("/settings/appearance")
  await runr.click()
  await page.reload()
  await expect(runr).not.toBeChecked()
  await manage.click()
  await expect(custom).toHaveCSS("font-family", /Inter/)
  await host.click()
  await expect(trigger).toContainText("Å")
  await trigger.click()
  await expect(letter).toHaveAttribute("aria-pressed", "true")
  await expect(glyph).toHaveCSS("font-family", /Inter/)
  await dialog.getByRole("button", { name: "Generated initial" }).click()
  await expect(host).toContainText("Generated initial")
  await expect(generated).toHaveCSS("font-family", /Inter/)
  await page.getByRole("button", { name: "Undo" }).click()
  await expect(custom).toHaveCSS("font-family", /Inter/)
  await expect(host).toContainText("Custom initial · Å")
  await host.click()
  await trigger.click()
  await dialog.getByRole("button", { name: "Generated initial" }).click()
  await expect(host).toContainText("Generated initial")
})

test("host icons save SVG files and direct links as PNGs", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 })
  await login(page)
  const hostName = `svg-${Date.now()}.example`
  const filename = hostName + ".svg"
  await page.route("**/api/v1/access-logs/facets*", (route) =>
    route.fulfill({ json: { hosts: [hostName] } }),
  )
  const link = "https://cdn.example/logo?token=private"
  await page.route(link, (route) =>
    route.fulfill({
      headers: { "Access-Control-Allow-Origin": "*" },
      contentType: "text/plain",
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 20 10"><rect width="20" height="10"/></svg>',
    }),
  )
  await page.goto("/settings/appearance/host-icons")
  const host = page.getByRole("button", { name: new RegExp(`^${hostName}\\s`) })
  await host.click()
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Upload image" }).click(),
  ])
  await chooser.setFiles({
    name: filename,
    mimeType: "image/svg+xml",
    buffer: Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><circle cx="5" cy="5" r="4"/></svg>',
    ),
  })
  await expect(host).toContainText(filename)
  await host.click()
  await page.getByRole("button", { name: "From URL" }).click()
  const url = page.getByRole("textbox", { name: "Image URL" })
  await url.fill("data:text/plain,invalid")
  await url.press("Enter")
  await expect(page.getByRole("alert")).toContainText("HTTP or HTTPS")
  await url.fill(link)
  const saved = page.waitForRequest(
    (request) => request.method() === "PUT" && request.url().endsWith("/api/v1/host-icons"),
  )
  await page.getByRole("button", { name: "Import", exact: true }).click()
  const payload = (await saved).postDataJSON()
  expect(payload.choice).toMatch(/^data:image\/png;base64,/)
  expect(payload.filename).toBeUndefined()
  await expect(host).toContainText(hostName + ".png")
  await expect
    .poll(() =>
      host
        .locator("img")
        .evaluate((img: HTMLImageElement) => [img.naturalWidth, img.naturalHeight]),
    )
    .toEqual([96, 48])
  await page.getByRole("button", { name: "Undo" }).click()
  await expect(host).toContainText(filename)
  await host.click()
  for (const name of [hostName + ".png", filename]) {
    await page.getByRole("button", { name: "Delete " + name, exact: true }).click()
    await page.getByRole("button", { name: "Delete icon", exact: true }).click()
    await expect(page.getByRole("alertdialog")).not.toBeVisible()
  }
})

test("clearing a host search keeps the picker on a host beyond the first page", async ({
  page,
}) => {
  await login(page)
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.route("**/api/v1/access-logs/facets*", (route) =>
    route.fulfill({
      json: {
        hosts: [
          "api.host-54.example",
          "host-54.example:443",
          ...Array.from({ length: 55 }, (_, i) => `host-${i}.example`),
        ],
        cities: [],
        countries: [],
        asns: [],
        servers: [],
        logFormats: [],
      },
    }),
  )
  await page.goto("/settings/appearance/host-icons")
  const search = page.getByRole("searchbox", { name: "Search hosts" })
  await search.fill(" HOST-54.example ")
  const subdomain = page.getByRole("button", { name: /^api\.host-54\.example/ })
  await expect(subdomain).toBeVisible()
  await page.getByRole("switch", { name: "Exact match" }).click()
  await expect(subdomain).toHaveCount(0)
  await expect(page.getByRole("button", { name: /^host-54\.example:443/ })).toHaveCount(0)
  const host = page.getByRole("button", { name: /^host-54\.example\s/ })
  await host.click()
  await search.fill("")
  await expect(subdomain).toBeVisible()
  await expect(page.getByRole("heading", { name: "Icon for host-54.example" })).toBeVisible()
  await expect(host).toHaveAttribute("aria-current", "true")
})

test("a saved upload opens Custom uploads even when the logo search excludes it", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 })
  await login(page)
  const host = `tabs-${Date.now()}.example`
  const filename = host + ".png"
  await page.route("**/api/v1/access-logs/facets*", (route) =>
    route.fulfill({ json: { hosts: [host] } }),
  )
  await page.goto("/settings/appearance/host-icons")
  await page.getByRole("button", { name: new RegExp(`^${host}\\s`) }).click()
  const search = page.getByRole("searchbox", { name: "Search logos" })
  await search.fill("jellyfin")
  await expect(page.getByRole("tab", { name: /App logos/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.getByRole("button", { name: "Upload image" }).click(),
  ])
  await chooser.setFiles({
    name: filename,
    mimeType: "image/png",
    buffer: readFileSync("resources/static/pwa-192x192.png"),
  })
  await expect(page.getByRole("tab", { name: /Custom uploads/ })).toHaveAttribute(
    "aria-selected",
    "true",
  )
  await expect(search).toHaveValue("")
  const tile = page.getByRole("button", { name: `Use ${filename} for ${host}` })
  await expect(tile).toHaveAttribute("aria-pressed", "true")
  await page.getByRole("button", { name: "Delete " + filename }).click()
  await page.getByRole("button", { name: "Delete icon", exact: true }).click()
  await expect(tile).toHaveCount(0)
})

test("a saved host logo follows the system theme without changing its assignment", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  await login(page)
  await page.addInitScript(() => localStorage.setItem("geometrikks-theme", "system"))
  await page.emulateMedia({ colorScheme: "light" })
  const host = "media.example"
  const writes: string[] = []
  await page.route("**/api/v1/access-logs/facets*", (route) =>
    route.fulfill({ json: { hosts: [host] } }),
  )
  await page.route("**/api/v1/host-icons", (route) => {
    if (route.request().method() !== "GET") {
      writes.push(route.request().method())
      return route.abort()
    }
    return route.fulfill({
      json: [
        {
          host,
          slug: "docker-light",
          revision: "00000000-0000-4000-8000-000000000001",
          uploadId: null,
          uploaded: false,
        },
      ],
    })
  })
  await page.goto("/settings/appearance/host-icons")
  const tile = page.getByRole("button", { name: "Use Docker for media.example", exact: true })
  const row = page.getByRole("button", { name: /^media\.example\s/ })
  await expect(tile).toHaveAttribute("aria-pressed", "true")
  await expect(row.locator("img")).toHaveAttribute("src", /\/docker\.webp\?/)
  await page.emulateMedia({ colorScheme: "dark" })
  await expect(row.locator("img")).toHaveAttribute("src", /\/docker-light\.webp\?/)
  await expect(tile.locator("img")).toHaveAttribute("src", /\/docker-light\.webp\?/)
  await tile.click()
  await page.getByRole("searchbox", { name: "Search logos" }).fill("docker light")
  await expect(tile).toHaveAttribute("aria-pressed", "true")
  expect(writes).toEqual([])
})

test("a missing logo in the last row leaves the rest of the grid usable", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 960 })
  await login(page)
  await page.route("**/api/v1/access-logs/facets*", (route) =>
    route.fulfill({ json: { hosts: ["media.example"] } }),
  )
  await page.route("**/api/v1/host-icons", (route) => route.fulfill({ json: [] }))
  await page.goto("/settings/appearance/host-icons")
  const logos = page.getByRole("group", { name: "App logos" }).getByRole("button")
  await expect.poll(() => logos.count()).toBeGreaterThan(20)
  await expect(logos.last()).toBeEnabled()
  const count = await logos.count()
  const src = await logos.last().locator("img").getAttribute("src")
  await page.route(new URL(src!, page.url()).href, (route) => route.abort())
  await page.reload()
  await expect(logos.last()).toHaveAccessibleDescription(/Logo unavailable/)
  await expect(logos.last()).toBeDisabled()
  await expect(logos).toHaveCount(count)
  await expect(logos.first()).toBeEnabled()
})

test("host icon pages keep the first visible logo when the window gets shorter", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1912, height: 1034 })
  await login(page)
  await page.route("**/api/v1/access-logs/facets*", (route) =>
    route.fulfill({ json: { hosts: ["media.example"] } }),
  )
  await page.route("**/api/v1/host-icons", (route) => route.fulfill({ json: [] }))
  await page.goto("/settings/appearance/host-icons")
  const logos = page.getByRole("group", { name: "App logos" }).getByRole("button")
  const pages = page.getByRole("navigation", { name: "App logo pages" })
  await expect.poll(() => logos.count()).toBeGreaterThan(20)
  await pages.getByRole("button", { name: "Page 3", exact: true }).click()
  const first = await logos.first().getAttribute("aria-label")
  await page.setViewportSize({ width: 1912, height: 768 })
  await expect(logos).toHaveCount(20)
  await expect(page.getByRole("button", { name: first!, exact: true })).toBeVisible()
  await pages.getByRole("button", { name: "Page 1", exact: true }).click()
  await expect(
    page.getByRole("button", { name: "Use Jellyfin for media.example", exact: true }),
  ).toBeVisible()
})
