import { expect, test, type Locator, type Page } from "@playwright/test"
import {
  PATTERN_KEYS,
  VISION_OPTIONS,
  COLOR_THEMES,
  THEME_CATALOG,
  THEME_STORAGE_KEYS,
  themeColor,
  type ColorTheme,
  type ColorVision,
} from "../../resources/lib/theme"

import { dataColors, standardThemes, visionPalette } from "../../resources/lib/color-vision"

type RGBA = [number, number, number, number]

function composite(fg: RGBA, bg: RGBA): RGBA {
  return [0, 1, 2].map((i) => fg[i] * fg[3] + bg[i] * (1 - fg[3])).concat(1) as RGBA
}

function contrast(a: RGBA, b: RGBA): number {
  const luminance = (rgba: RGBA) =>
    rgba.slice(0, 3).reduce((sum, value, i) => {
      const v = value / 255
      return (
        sum +
        (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4) * [0.2126, 0.7152, 0.0722][i]
      )
    }, 0)
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (lighter + 0.05) / (darker + 0.05)
}

async function panelColors(panel: Locator) {
  return panel.evaluate((element) => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext("2d", { willReadFrequently: true })!
    const color = (css: string): RGBA => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = css
      ctx.fillRect(0, 0, 1, 1)
      const pixel = Array.from(ctx.getImageData(0, 0, 1, 1).data)
      return [pixel[0], pixel[1], pixel[2], pixel[3] / 255]
    }
    const style = (selector: string) => getComputedStyle(element.querySelector(selector)!)
    const badge = style('[data-slot="badge"][data-variant="secondary"]')
    const handle = element.querySelector('[data-slot="drawer-handle"]')
    return {
      background: color(getComputedStyle(element).backgroundColor),
      tabs: color(style('[data-slot="tabs-list"]').backgroundColor),
      badge: color(badge.backgroundColor),
      badgeText: color(badge.color),
      handle: handle ? color(getComputedStyle(handle).backgroundColor) : null,
    }
  })
}

const palettes: { mode: "light" | "dark"; theme: ColorTheme }[] = COLOR_THEMES.flatMap((theme) => [
  { mode: "light" as const, theme },
  { mode: "dark" as const, theme },
])

type Scheme = { mode: "light" | "dark"; theme: ColorTheme }

function saveScheme(page: Page, { mode, theme }: Scheme) {
  return page.addInitScript(
    ({ keys, mode, theme }) => {
      localStorage.setItem(keys.mode, mode)
      localStorage.setItem(keys.lightTheme, theme)
      localStorage.setItem(keys.darkTheme, theme)
    },
    { keys: THEME_STORAGE_KEYS, mode, theme },
  )
}

const galleryPalette = (page: Page) => page.getByRole("group", { name: "Preview palette" })

async function expectBodyMatchesChrome(page: Page) {
  const colors = await page.evaluate(() => {
    const canvas = document.createElement("canvas")
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext("2d")!
    const rgb = (color: string) => {
      ctx.fillStyle = color
      ctx.fillRect(0, 0, 1, 1)
      return Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3)
    }
    return {
      body: rgb(getComputedStyle(document.body).backgroundColor),
      chrome: rgb(document.querySelector<HTMLMetaElement>('meta[name="theme-color"]')!.content),
    }
  })
  colors.body.forEach((channel, i) =>
    expect(Math.abs(channel - colors.chrome[i])).toBeLessThanOrEqual(2),
  )
}

for (const { mode, theme } of palettes) {
  test(`${mode}/${theme} paints the palette before React loads`, async ({ page }) => {
    await saveScheme(page, { mode, theme })
    await page.addInitScript(
      (key) => localStorage.setItem(key, "colorblind"),
      THEME_STORAGE_KEYS.colorVision,
    )
    await page.route("**/resources/dev/themes.tsx*", (route) => route.abort())
    await page.goto("/static/resources/dev/themes.html")
    await expect(page.locator("html")).toHaveClass(mode)
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme)
    await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
      "content",
      themeColor(mode, theme),
    )
    await expectBodyMatchesChrome(page)
    await expect(page.locator("#app")).toBeEmpty()
    await expect(page.locator("html")).toHaveAttribute("data-color-vision", "colorblind")
    expect(
      await page
        .locator("html")
        .evaluate((root) => getComputedStyle(root).getPropertyValue("--status-5xx").trim()),
    ).toBe(dataColors.colorblind[mode]["5xx"])
  })
}

test("a saved legacy accent paints its theme before React loads", async ({ page }) => {
  await page.addInitScript(
    (key) => localStorage.setItem(key, "green"),
    THEME_STORAGE_KEYS.legacyAccent,
  )
  await page.route("**/resources/dev/themes.tsx*", (route) => route.abort())
  await page.goto("/static/resources/dev/themes.html")
  await expect(page.locator("html")).toHaveClass("dark")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "moss")
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    themeColor("dark", "moss"),
  )
  await expectBodyMatchesChrome(page)
  await expect(page.locator("#app")).toBeEmpty()
})

test("the provider keeps a legacy accent's theme without saving it", async ({ page }) => {
  await page.addInitScript(
    (key) => localStorage.setItem(key, "green"),
    THEME_STORAGE_KEYS.legacyAccent,
  )
  await page.goto("/static/resources/dev/themes.html")
  await expect(page.getByRole("heading", { name: "Theme component preview" })).toBeVisible()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "moss")
  await expect(
    galleryPalette(page).getByRole("button", { name: "Moss", exact: true }),
  ).toHaveAttribute("aria-pressed", "true")
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    themeColor("dark", "moss"),
  )
  for (const key of [THEME_STORAGE_KEYS.lightTheme, THEME_STORAGE_KEYS.darkTheme]) {
    expect(await page.evaluate((key) => localStorage.getItem(key), key)).toBeNull()
  }
})

const storedSides = (page: Page) =>
  page.evaluate(
    (keys) => [localStorage.getItem(keys.lightTheme), localStorage.getItem(keys.darkTheme)],
    THEME_STORAGE_KEYS,
  )

const settingsThemes = (page: Page) =>
  page.getByTestId("settings-preview").getByRole("group", { name: "Themes" })

test("the provider falls back to a legacy accent on the light side", async ({ page }) => {
  await page.addInitScript((keys) => {
    localStorage.setItem(keys.mode, "light")
    localStorage.setItem(keys.legacyAccent, "green")
  }, THEME_STORAGE_KEYS)
  await page.goto("/static/resources/dev/themes.html")
  await expect(page.getByRole("heading", { name: "Theme component preview" })).toBeVisible()
  await expect(page.locator("html")).toHaveClass("light")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "moss")
  await expect(
    settingsThemes(page).getByRole("button", { name: "Moss light theme", exact: true }),
  ).toHaveAttribute("aria-pressed", "true")
  expect(await storedSides(page)).toEqual([null, null])
})

test("a saved side wins over the legacy accent, which still fills the other side", async ({
  page,
}) => {
  await page.addInitScript((keys) => {
    localStorage.setItem(keys.mode, "light")
    localStorage.setItem(keys.lightTheme, "forge")
    localStorage.setItem(keys.legacyAccent, "green")
  }, THEME_STORAGE_KEYS)
  await page.goto("/static/resources/dev/themes.html")
  await expect(page.getByRole("heading", { name: "Theme component preview" })).toBeVisible()
  await expect(page.locator("html")).toHaveClass("light")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "forge")
  await page.getByRole("button", { name: "Dark", exact: true }).click()
  await expect(page.locator("html")).toHaveClass("dark")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "moss")
  await expect(
    settingsThemes(page).getByRole("button", { name: "Moss dark theme", exact: true }),
  ).toHaveAttribute("aria-pressed", "true")
  expect(await storedSides(page)).toEqual(["forge", null])
})

for (const width of [1280, 390]) {
  for (const { mode, theme } of palettes) {
    test(`${mode}/${theme} controls stay visible at ${width}px`, async ({ page }, testInfo) => {
      await page.setViewportSize({ width, height: 900 })
      await saveScheme(page, { mode, theme })
      await page.goto("/static/resources/dev/themes.html")
      await expect(page.getByRole("heading", { name: "Theme component preview" })).toBeVisible()
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme)
      await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
        "content",
        themeColor(mode, theme),
      )

      const mapPanel = page.getByRole("complementary", { name: "Preview map panel" })
      expect((await panelColors(mapPanel)).background[3]).toBeCloseTo(0.85, 1)
      expect(await mapPanel.evaluate((el) => getComputedStyle(el).backdropFilter)).not.toBe("none")
      const floatingFill = await page.evaluate(() => {
        const probe = document.createElement("div")
        probe.className = "bg-floating"
        document.body.append(probe)
        const fill = getComputedStyle(probe).backgroundColor
        probe.remove()
        return fill
      })
      expect(await mapPanel.evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(
        floatingFill,
      )

      const card = page.getByTestId("card")
      const heatmap = card.getByRole("tab", { name: "Heatmap" })
      const inactiveColor = await heatmap.evaluate((el) => getComputedStyle(el).color)
      await heatmap.hover()
      await expect
        .poll(() => heatmap.evaluate((el) => getComputedStyle(el).color))
        .not.toBe(inactiveColor)
      await heatmap.click()
      await expect(heatmap).toHaveAttribute("aria-selected", "true")
      const input = card.getByRole("textbox")
      const unfocusedShadow = await input.evaluate((el) => getComputedStyle(el).boxShadow)
      await input.focus()
      await expect
        .poll(() => input.evaluate((el) => getComputedStyle(el).boxShadow))
        .not.toBe(unfocusedShadow)
      const select = card.getByRole("combobox")
      const restingBackground = await select.evaluate((el) => getComputedStyle(el).backgroundColor)
      await select.hover()
      if (mode === "dark")
        await expect
          .poll(() => select.evaluate((el) => getComputedStyle(el).backgroundColor))
          .not.toBe(restingBackground)
      await select.click()
      await page.getByRole("option", { name: "Norway" }).click()
      await expect(select).toContainText("Norway")

      await page.getByRole("button", { name: "Open drawer", exact: true }).click()
      const drawer = page.locator('[data-slot="drawer-content"]')
      await expect(drawer).toBeVisible()
      await expect(drawer.locator('[data-slot="drawer-handle"]')).toBeVisible()
      const colors = await panelColors(drawer)
      expect(colors.background[3]).toBe(1)
      // Catch fills collapsing into the containing panel, the original Night regression.
      expect(contrast(colors.tabs, colors.background)).toBeGreaterThan(
        mode === "light" ? 1.04 : 1.1,
      )
      expect(contrast(colors.badge, colors.background)).toBeGreaterThan(
        mode === "light" ? 1.04 : 1.1,
      )
      expect(contrast(colors.badgeText, colors.badge)).toBeGreaterThan(4.5)
      const handle = composite(colors.handle!, colors.background)
      expect(contrast(handle, colors.background)).toBeGreaterThan(
        mode === "dark" && theme === "night" ? 3 : 1.04,
      )
      await page.screenshot({ path: testInfo.outputPath("drawer.png") })
      await page.keyboard.press("Escape")
      await expect(drawer).not.toBeVisible()

      await page.getByRole("button", { name: "Open dialog", exact: true }).click()
      const dialog = page.getByRole("dialog", { name: "Preview dialog" })
      await expect(dialog).toBeVisible()
      const dialogColors = await panelColors(dialog)
      expect(contrast(dialogColors.badgeText, dialogColors.badge)).toBeGreaterThan(4.5)
      await page.keyboard.press("Escape")
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width)

      if (width === 1280) await checkVisionContrast(page, mode, theme)
      const rootToken = (name: string) =>
        page.evaluate(
          (name) => getComputedStyle(document.documentElement).getPropertyValue(name),
          name,
        )
      const chartColor = await rootToken("--chart-1")
      const primaryColors = new Set<string>()
      for (const id of COLOR_THEMES) {
        await galleryPalette(page)
          .getByRole("button", { name: THEME_CATALOG[id].label, exact: true })
          .click()
        await expect(page.locator("html")).toHaveAttribute("data-theme", id)
        primaryColors.add(await rootToken("--primary"))
        expect(await rootToken("--chart-1")).toBe(chartColor)
      }
      expect(primaryColors.size).toBe(COLOR_THEMES.length)
    })
  }
}

async function openGallery(page: Page, scheme: Scheme) {
  await saveScheme(page, scheme)
  await page.goto("/static/resources/dev/themes.html")
  await expect(page.getByRole("heading", { name: "Theme component preview" })).toBeVisible()
}

const tokensOf = (element: Locator) =>
  element.evaluate(
    (el, names) =>
      Object.fromEntries(names.map((name) => [name, getComputedStyle(el).getPropertyValue(name)])),
    ["--background", "--glass-card"],
  )

for (const { host, probe, own } of [
  {
    host: { mode: "dark", theme: "night" },
    probe: "preview-light",
    own: { mode: "light", theme: "moss" },
  },
  {
    host: { mode: "light", theme: "aurora" },
    probe: "preview-dark",
    own: { mode: "dark", theme: "forge" },
  },
] satisfies Array<{ host: Scheme; probe: string; own: Scheme }>) {
  test(`${probe} renders ${own.mode}/${own.theme} inside a ${host.mode}/${host.theme} page`, async ({
    context,
    page,
  }) => {
    // Expected values come from a page where that palette is the root, so a
    // rule leaking from the host page cannot shift expected and actual together.
    const isolated = await context.newPage()
    await openGallery(isolated, own)
    const expected = await tokensOf(isolated.locator("html"))
    await isolated.close()

    await openGallery(page, host)
    const hostTokens = await tokensOf(page.locator("html"))
    const previewTokens = await tokensOf(page.getByTestId(probe))
    for (const name of Object.keys(expected)) {
      expect(previewTokens[name], name).toBe(expected[name])
      expect(previewTokens[name], name).not.toBe(hostTokens[name])
    }
  })
}

test("System switches palettes live and retains the saved theme", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" })
  await page.goto("/static/resources/dev/themes.html")
  await galleryPalette(page).getByRole("button", { name: "Night", exact: true }).click()
  await page.getByRole("button", { name: "System", exact: true }).click()
  await expect(page.locator("html")).toHaveClass("dark")
  await page.emulateMedia({ colorScheme: "light" })
  await expect(page.locator("html")).toHaveClass("light")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night")
  await page.emulateMedia({ colorScheme: "dark" })
  await expect(page.locator("html")).toHaveClass("dark")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night")
  await page.reload()
  await expect(page.locator("html")).toHaveClass("dark")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night")
})

test("System swaps between the light and dark side themes", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "light" })
  await page.goto("/static/resources/dev/themes.html")
  await page
    .getByRole("group", { name: "Light side" })
    .getByRole("button", { name: "Moss light", exact: true })
    .click()
  await page
    .getByRole("group", { name: "Dark side" })
    .getByRole("button", { name: "Forge dark", exact: true })
    .click()
  await page.getByRole("button", { name: "System", exact: true }).click()
  await expect(page.locator("html")).toHaveClass("light")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "moss")
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    themeColor("light", "moss"),
  )
  await page.emulateMedia({ colorScheme: "dark" })
  await expect(page.locator("html")).toHaveClass("dark")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "forge")
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute(
    "content",
    themeColor("dark", "forge"),
  )
  await page.emulateMedia({ colorScheme: "light" })
  await expect(page.locator("html")).toHaveClass("light")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "moss")
})

test("theme menu only switches color mode", async ({ page }) => {
  await page.goto("/static/resources/dev/themes.html")
  for (const mode of ["Light", "Dark", "System"]) {
    await page.getByRole("button", { name: "Toggle theme", exact: true }).click()
    await page.getByRole("menuitemradio", { name: mode, exact: true }).click()
    await page.getByRole("button", { name: "Toggle theme", exact: true }).click()
    await expect(page.getByRole("menuitemradio")).toHaveCount(3)
    for (const label of ["Light", "Dark", "System"]) {
      await expect(page.getByRole("menuitemradio", { name: label, exact: true })).toHaveAttribute(
        "aria-checked",
        String(label === mode),
      )
    }
    for (const label of ["Night", "Aurora"]) {
      await expect(page.getByRole("menuitemradio", { name: label, exact: true })).toHaveCount(0)
    }
    await page.keyboard.press("Escape")
  }
})

test("settings page mixes light and dark themes", async ({ context, page }) => {
  const isolated = await context.newPage()
  await openGallery(isolated, { mode: "light", theme: "moss" })
  const lightMossBackground = (await tokensOf(isolated.locator("html")))["--background"].trim()
  await isolated.close()

  await openGallery(page, { mode: "dark", theme: "aurora" })
  const settings = page.getByTestId("settings-preview")
  const schemes = settings.getByRole("radiogroup", { name: "Color scheme" })
  const themes = settings.getByRole("group", { name: "Themes" })
  const themeCard = (id: ColorTheme) =>
    themes
      .locator('[data-slot="theme-card"]')
      .filter({ has: page.getByRole("button", { name: THEME_CATALOG[id].label, exact: true }) })
  const schemeRadio = (name: string) => schemes.getByRole("radio", { name, exact: true })
  const sideToggle = (id: ColorTheme, side: "light" | "dark") =>
    themes.getByRole("button", { name: `${THEME_CATALOG[id].label} ${side} theme`, exact: true })
  const nameButton = (id: ColorTheme) =>
    themes.getByRole("button", { name: THEME_CATALOG[id].label, exact: true })
  const stored = () => storedSides(page)
  const expectSides = async (light: ColorTheme, dark: ColorTheme) => {
    for (const id of COLOR_THEMES) {
      await expect(sideToggle(id, "light")).toHaveAttribute("aria-pressed", String(id === light))
      await expect(sideToggle(id, "dark")).toHaveAttribute("aria-pressed", String(id === dark))
      await expect(nameButton(id)).toHaveAttribute(
        "aria-pressed",
        String(id === light && id === dark),
      )
    }
  }

  await expect(themes.getByRole("radio")).toHaveCount(0)
  await expectSides("aurora", "aurora")

  // A light orb on a dark page must keep its own palette.
  const lightMossOrb = sideToggle("moss", "light").locator('.light[data-theme="moss"]')
  expect(await lightMossOrb.evaluate((el) => getComputedStyle(el).backgroundImage)).toContain(
    lightMossBackground,
  )

  await schemeRadio("Light").click()
  await expect(page.locator("html")).toHaveClass("light")
  await sideToggle("moss", "light").click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "moss")
  expect((await stored())[0]).toBe("moss")
  await sideToggle("forge", "dark").click()
  expect(await stored()).toEqual(["moss", "forge"])
  await expect(page.locator("html")).toHaveClass("light")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "moss")
  await expectSides("moss", "forge")

  await schemeRadio("Dark").click()
  await expect(page.locator("html")).toHaveClass("dark")
  await expect(page.locator("html")).toHaveAttribute("data-theme", "forge")
  await expect(schemeRadio("Light").locator("[data-theme]")).toHaveAttribute("data-theme", "moss")
  await expect(schemeRadio("Dark").locator("[data-theme]")).toHaveAttribute("data-theme", "forge")
  const systemPreviews = schemeRadio("System").locator("[data-theme]")
  await expect(systemPreviews).toHaveCount(2)
  await expect(systemPreviews.nth(0)).toHaveAttribute("data-theme", "moss")
  await expect(systemPreviews.nth(1)).toHaveAttribute("data-theme", "forge")

  // A fresh page has no init script, so it reads what the toggles saved.
  const reloaded = await context.newPage()
  await reloaded.goto("/static/resources/dev/themes.html")
  await expect(reloaded.locator("html")).toHaveClass("dark")
  await expect(reloaded.locator("html")).toHaveAttribute("data-theme", "forge")
  const reloadedThemes = reloaded
    .getByTestId("settings-preview")
    .getByRole("group", { name: "Themes" })
  await expect(
    reloadedThemes.getByRole("button", { name: "Moss light theme", exact: true }),
  ).toHaveAttribute("aria-pressed", "true")
  await expect(
    reloadedThemes.getByRole("button", { name: "Forge dark theme", exact: true }),
  ).toHaveAttribute("aria-pressed", "true")
  await reloaded.close()

  await nameButton("night").click()
  await expect(page.locator("html")).toHaveAttribute("data-theme", "night")
  expect(await stored()).toEqual(["night", "night"])
  await expectSides("night", "night")

  const forgeCard = themeCard("forge")
  const box = (await forgeCard.boundingBox())!
  await forgeCard.click({ position: { x: box.width - 10, y: 10 } })
  await expect(page.locator("html")).toHaveAttribute("data-theme", "forge")
  expect(await stored()).toEqual(["forge", "forge"])
  await expectSides("forge", "forge")

  await schemeRadio("Dark").focus()
  await page.keyboard.press("Tab")
  const auroraLight = sideToggle("aurora", "light")
  await expect(auroraLight).toBeFocused()
  await page.keyboard.press("Space")
  await expect(auroraLight).toHaveAttribute("aria-pressed", "true")
  expect(await stored()).toEqual(["aurora", "forge"])
  const outline = await auroraLight.evaluate((el) => {
    const style = getComputedStyle(el)
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) }
  })
  expect(outline.style).not.toBe("none")
  expect(outline.width).toBeGreaterThan(0)

  await page.keyboard.press("Tab")
  await page.keyboard.press("Tab")
  await expect(nameButton("aurora")).toBeFocused()
  const cardOutline = await nameButton("aurora").evaluate((el) => {
    const style = getComputedStyle(el, "::after")
    return { style: style.outlineStyle, width: parseFloat(style.outlineWidth) }
  })
  expect(cardOutline.style).not.toBe("none")
  expect(cardOutline.width).toBeGreaterThan(0)

  await nameButton(COLOR_THEMES[COLOR_THEMES.length - 1]).focus()
  await page.keyboard.press("Tab")
  await expect(themeColors(page)).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(patterns(page)).toBeFocused()
  await page.keyboard.press("Tab")
  await expect(settings.getByRole("radio", { name: "Standard", exact: true })).toBeFocused()

  // Mixed sides, so a circle that wrongly set both sides would change the pair.
  await auroraLight.click()
  await expect(auroraLight).toHaveAttribute("aria-pressed", "true")
  expect(await stored()).toEqual(["aurora", "forge"])
  await expectSides("aurora", "forge")

  await page.setViewportSize({ width: 390, height: 900 })
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(390)
  for (const id of COLOR_THEMES) {
    const card = themeCard(id)
    await card.scrollIntoViewIfNeeded()
    await expect(card).toBeInViewport()
  }
})

const visionGroup = (page: Page) => page.getByRole("radiogroup", { name: "Color vision" })
const patterns = (page: Page) => page.getByRole("switch", { name: "Show patterns" })
const themeColors = (page: Page) => page.getByRole("switch", { name: "Use theme colors" })

test("Color vision remembers theme colors without changing Colorblind friendly", async ({
  page,
}) => {
  await openGallery(page, { mode: "dark", theme: "forge" })
  const toggle = themeColors(page)
  const group = visionGroup(page)
  const standard = group.locator('[data-sample="standard"]')
  const friendly = group.locator('[data-sample="colorblind"]')
  const green = (element: Locator) =>
    element.evaluate((node) => getComputedStyle(node).getPropertyValue("--status-2xx").trim())
  const custom = visionPalette("standard", "forge", "dark").variables["--status-2xx"]
  const root = page.locator("html")
  await expect(toggle).not.toBeChecked()
  expect(await green(root)).toBe(dataColors.standard.dark["2xx"])
  await toggle.focus()
  await page.keyboard.press("Space")
  await expect(toggle).toBeChecked()
  expect(await green(root)).toBe(custom)
  expect(await green(standard)).toBe(custom)
  await group.getByRole("radio", { name: "Colorblind friendly" }).click()
  await page.reload()
  await expect(toggle).toBeChecked()
  expect(await green(root)).toBe(dataColors.colorblind.dark["2xx"])
  expect(await green(friendly)).toBe(dataColors.colorblind.dark["2xx"])
  await toggle.click()
  expect(await green(standard)).toBe(dataColors.standard.dark["2xx"])
  expect(await green(root)).toBe(dataColors.colorblind.dark["2xx"])
  await group.getByRole("radio", { name: "Standard" }).click()
  expect(await green(root)).toBe(dataColors.standard.dark["2xx"])
})

test("Color vision remembers chart patterns separately for each palette", async ({ page }) => {
  await openGallery(page, { mode: "dark", theme: "forge" })
  const group = visionGroup(page)
  const standard = group.getByRole("radio", { name: "Standard", exact: true })
  const friendly = group.getByRole("radio", { name: "Colorblind friendly" })
  const toggle = patterns(page)
  const dots = (sample: Locator) => sample.locator("pattern circle").first()
  await expect(toggle).not.toBeChecked()
  await expect(dots(standard)).not.toBeAttached()
  await expect(dots(friendly)).toBeAttached()

  await toggle.press("Space")
  await expect(dots(standard)).toBeAttached()
  await friendly.click()
  await expect(toggle).toBeChecked()
  await toggle.click()
  await expect(dots(friendly)).not.toBeAttached()
  await expect(dots(standard)).toBeAttached()

  await page.reload()
  await expect(friendly).toBeChecked()
  await expect(toggle).not.toBeChecked()
  await expect(dots(friendly)).not.toBeAttached()
  await standard.click()
  await expect(toggle).toBeChecked()
  await expect(dots(standard)).toBeAttached()
})

test("Color vision keeps each sample independent and saves only the selection", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1912, height: 978 })
  await openGallery(page, { mode: "dark", theme: "aurora" })
  const group = visionGroup(page)
  const standard = group.getByRole("radio", { name: "Standard", exact: true })
  const friendly = group.getByRole("radio", { name: "Colorblind friendly" })
  await expect(standard).toBeChecked()
  expect((await group.boundingBox())!.height).toBeLessThanOrEqual(168)
  await standard.focus()
  await page.keyboard.down("ArrowRight")
  await expect(friendly).toBeFocused()
  await page.keyboard.up("ArrowRight")
  await expect(friendly).toBeChecked()
  await expect(page.locator("html")).toHaveAttribute("data-color-vision", "colorblind")
  await page.reload()
  await expect(friendly).toBeChecked()
  await expect(group.locator("[data-sample] :is(button,a,input,[tabindex])")).toHaveCount(0)
  await standard.click()
  await page.reload()
  await expect(standard).toBeChecked()
  await expect(page.locator("html")).toHaveAttribute("data-color-vision", "standard")
})

test("Color vision works for the session when storage is blocked", async ({ page }) => {
  await page.addInitScript(
    (keys) => {
      for (const method of ["getItem", "setItem"] as const) {
        Object.defineProperty(Storage.prototype, method, {
          value: new Proxy(Storage.prototype[method], {
            apply(target, storage, args) {
              if (keys.includes(args[0])) throw new DOMException("Storage blocked", "SecurityError")
              return Reflect.apply(target, storage, args)
            },
          }),
        })
      }
    },
    [
      THEME_STORAGE_KEYS.colorVision,
      THEME_STORAGE_KEYS.themeColors,
      ...Object.values(PATTERN_KEYS),
    ],
  )
  await openGallery(page, { mode: "light", theme: "forge" })
  await themeColors(page).click()
  await expect(themeColors(page)).toBeChecked()
  await patterns(page).click()
  await expect(patterns(page)).toBeChecked()
  await visionGroup(page).getByRole("radio", { name: "Colorblind friendly" }).click()
  await patterns(page).click()
  await expect(patterns(page)).not.toBeChecked()
  await visionGroup(page).getByRole("radio", { name: "Standard", exact: true }).click()
  await expect(patterns(page)).toBeChecked()
  await visionGroup(page).getByRole("radio", { name: "Colorblind friendly" }).click()
  await expect(patterns(page)).not.toBeChecked()
  await expect(page.locator("html")).toHaveAttribute("data-color-vision", "colorblind")
  await page.reload()
  await expect(themeColors(page)).not.toBeChecked()
  await expect(patterns(page)).not.toBeChecked()
  await expect(page.locator("html")).toHaveAttribute("data-color-vision", "standard")
})

test.describe("Color vision on phones", () => {
  test.use({ hasTouch: true })
  test("both cards fit and respond to touch in either orientation", async ({ page }) => {
    await openGallery(page, { mode: "dark", theme: "forge" })
    for (const [width, height] of [
      [375, 812],
      [320, 640],
      [812, 375],
    ]) {
      await page.setViewportSize({ width, height })
      const group = visionGroup(page)
      const toggle = themeColors(page)
      const wasChecked = await toggle.isChecked()
      await toggle.tap()
      await expect(toggle).toBeChecked({ checked: !wasChecked })
      const patternSwitch = patterns(page)
      const hadPatterns = await patternSwitch.isChecked()
      await patternSwitch.tap()
      await expect(patternSwitch).toBeChecked({ checked: !hadPatterns })
      const cards = group.getByRole("radio")
      for (const card of await cards.all()) {
        await card.tap()
        await expect(card).toBeChecked()
        expect(
          await card.evaluate(
            (el) =>
              el.scrollWidth <= el.clientWidth && el.getBoundingClientRect().right <= innerWidth,
          ),
        ).toBe(true)
      }
      expect(await group.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
    }
  })
})

async function checkVisionContrast(page: Page, mode: Scheme["mode"], theme: ColorTheme) {
  const group = visionGroup(page)
  if (standardThemes[theme]) {
    await check("standard", undefined)
    await themeColors(page).click()
  }
  for (const vision of VISION_OPTIONS) await check(vision, theme)

  async function check(vision: ColorVision, paletteTheme: ColorTheme | undefined) {
    const card = group.locator(`[value="${vision}"]`)
    await card.focus()
    await page.keyboard.press("Space")
    await expect(card).toBeChecked()
    await expect(page.locator("html")).toHaveAttribute("data-color-vision", vision)
    const palette = visionPalette(vision, paletteTheme, mode)
    const colors = await page.getByTestId("status-chips").evaluate(async (panel, shield) => {
      await Promise.all(
        panel.getAnimations({ subtree: true }).map((animation) => animation.finished),
      )
      const ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!
      function pixel(css: string): RGBA {
        ctx.clearRect(0, 0, 1, 1)
        ctx.fillStyle = css
        ctx.fillRect(0, 0, 1, 1)
        const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
        return [r, g, b, a / 255]
      }
      const sheet = getComputedStyle(panel)
      const selected = document.querySelector("[role=radio][aria-checked=true]:has([data-sample])")!
      return {
        chips: [...panel.children].map((chip) => ({
          decision: chip.getAttribute("data-decision"),
          text: pixel(getComputedStyle(chip).color),
          fill: pixel(getComputedStyle(chip).backgroundColor),
        })),
        surface: pixel(sheet.backgroundColor),
        base: pixel(sheet.getPropertyValue("--background")),
        outline: pixel(getComputedStyle(selected).outlineColor),
        samples: [...document.querySelectorAll("[data-sample]")].map((sample) =>
          getComputedStyle(sample).getPropertyValue("--status-2xx").trim(),
        ),
        marks: ["2xx", "3xx", "4xx", "5xx", "neutral"].map((role) =>
          pixel(sheet.getPropertyValue("--status-" + role)),
        ),
        text: ["2xx", "3xx", "4xx", "5xx"].map((role) =>
          pixel(sheet.getPropertyValue("--status-" + role + "-text")),
        ),
        edge: pixel(sheet.getPropertyValue("--mark-contrast")),
        shield: pixel(shield),
      }
    }, palette.shield)
    expect(colors.samples).toEqual(
      VISION_OPTIONS.map(
        (choice) => visionPalette(choice, paletteTheme, mode).variables["--status-2xx"],
      ),
    )
    expect(contrast(colors.outline, colors.base), "focus").toBeGreaterThanOrEqual(3)
    expect(contrast([255, 255, 255, 1], colors.shield), "shield count").toBeGreaterThanOrEqual(4.5)
    for (const [index, chip] of colors.chips.entries()) {
      expect(chip.fill[3]).toBeGreaterThan(0)
      if (index < colors.text.length) expect(chip.text).toEqual(colors.text[index])
      expect(
        contrast(chip.text, composite(chip.fill, colors.surface)),
        vision + " text " + (chip.decision ?? index),
      ).toBeGreaterThanOrEqual(4.5)
      if (chip.decision) continue
      expect(
        contrast(colors.marks[index], colors.surface),
        vision + " mark " + index,
      ).toBeGreaterThanOrEqual(3)
      expect(
        contrast(colors.marks[index], colors.edge),
        vision + " pattern " + index,
      ).toBeGreaterThanOrEqual(3)
    }
  }
}
