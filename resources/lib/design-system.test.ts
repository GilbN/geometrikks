/**
 * Guardrails for the brand system. These read source files rather than
 * rendering, so they catch drift the moment a new component lands on the
 * old styling. The retired-alias case is the one that bit: develop shipped
 * six geo-cyan usages after this branch deleted the alias, and they
 * rendered with no color at all.
 */
import { readdirSync, readFileSync } from "node:fs"
import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vite-plus/test"

import { BrandMark } from "../components/brand/brand-mark"
import { CardTitle } from "../components/ui/card"
import { PANEL_TITLE } from "./typography"
import { themeHead } from "./theme-bootstrap"
import { COLOR_THEMES, THEME_STORAGE_KEYS } from "./theme"

const resources = new URL("../", import.meta.url)
const repo = new URL("../../", import.meta.url)

function read(relative: string, base: URL = resources) {
  return readFileSync(new URL(relative, base), "utf8")
}

function sources(dir: URL = resources, prefix = ""): Array<{ path: string; text: string }> {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = `${prefix}${entry.name}`
    if (entry.isDirectory()) {
      if (entry.name === "generated") return []
      return sources(new URL(`${entry.name}/`, dir), `${path}/`)
    }
    if (!/\.(tsx?|css)$/.test(entry.name) || entry.name.endsWith(".test.ts")) return []
    return [{ path, text: readFileSync(new URL(entry.name, dir), "utf8") }]
  })
}

function linesMatching(pattern: RegExp) {
  return sources().flatMap(({ path, text }) =>
    text
      .split("\n")
      .map((line, i) => ({ path, line: i + 1, text: line.trim() }))
      .filter(({ text }) => pattern.test(text)),
  )
}

describe("tokens", () => {
  it("has no retired geo-cyan aliases anywhere", () => {
    expect(linesMatching(/geo-cyan|geo-glow/)).toEqual([])
  })

  it("boots the stored theme before first paint with the keys the provider uses", () => {
    const html = themeHead()
    const provider = read("components/theme-provider.tsx")
    expect(read("index.html", repo)).toContain("<!-- theme-head -->")
    for (const key of Object.values(THEME_STORAGE_KEYS)) expect(html).toContain(JSON.stringify(key))
    for (const id of COLOR_THEMES) expect(html).toContain(JSON.stringify(id))
    for (const key of ["mode", "lightTheme", "darkTheme"])
      expect(provider).toContain(`THEME_STORAGE_KEYS.${key}`)
  })

  it("keeps theme colors out of the HTML entry points", () => {
    for (const html of [read("index.html", repo), read("dev/themes.html")]) {
      expect(html).not.toMatch(/name="theme-color"/)
      expect(html).not.toMatch(/#[0-9a-fA-F]{3,8}\b/)
    }
    expect(themeHead().match(/<meta name="theme-color"/g)).toHaveLength(1)
    expect(themeHead().indexOf('<meta name="theme-color"')).toBeLessThan(
      themeHead().indexOf("<script>"),
    )
  })

  it("takes the default mode from the catalog instead of repeating the literal", () => {
    for (const file of ["routes/__root.tsx", "dev/themes.tsx"])
      expect(read(file)).not.toContain('defaultTheme="dark"')
  })

  it("has no retired accent or dark appearance attributes", () => {
    expect(linesMatching(/data-accent|data-dark-appearance/)).toEqual([])
  })
})

describe("page chrome", () => {
  it("uses the shared panel title on cards, charts and table frames", () => {
    const card = renderToStaticMarkup(createElement(CardTitle, null, "Top URLs"))
    expect(card).toContain(PANEL_TITLE)
    for (const file of ["data-table-frame.tsx", "signal-panel.tsx"]) {
      expect(read(`components/data/${file}`), file).toMatch(/<h2 [^>]*className=\{PANEL_TITLE\}/)
    }
  })

  it("keeps local typography off card titles except for compact metrics", () => {
    for (const { path, text } of sources()) {
      if (path === "components/dashboard/statcard.tsx") {
        expect(text).toContain(
          "text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground",
        )
        continue
      }
      for (const [title] of text.matchAll(/<CardTitle\b[^>]*>/g)) {
        expect(title, path).not.toMatch(/\b(?:text-|font-|leading-|tracking-|uppercase\b)/)
      }
    }
  })

  it("keeps the data primitives presentation-only", () => {
    const banned = /@\/lib\/(queries|api|.*-filters-context)|@\/generated|@\/routes/
    for (const { path, text } of sources().filter((s) => s.path.startsWith("components/data/"))) {
      expect(text, path).not.toMatch(banned)
    }
  })

  it("renders error states through ErrorBanner, not ad-hoc destructive cards", () => {
    const adHoc = linesMatching(/border-destructive\/50 bg-destructive\/10/).filter(
      ({ path }) => path !== "components/error-banner.tsx",
    )
    expect(adHoc).toEqual([])
  })

  it("puts every page route on PageHeader", () => {
    // settings.tsx is a layout. Its children reach PageHeader through SettingsPage.
    const exempt = new Set([
      "__root.tsx",
      "index.tsx",
      "login.tsx",
      "logout.tsx",
      "map.tsx",
      "settings.tsx",
      "signed-out.tsx",
    ])
    const routes = readdirSync(new URL("routes/", resources)).filter(
      (f) => f.endsWith(".tsx") && !exempt.has(f),
    )
    for (const f of routes) {
      expect(read(`routes/${f}`), f).toContain("@/components/page-header")
    }
    const settings = readdirSync(new URL("routes/settings/", resources)).filter(
      (f) => f.endsWith(".tsx") && f !== "index.tsx",
    )
    expect(settings.length).toBeGreaterThan(0)
    for (const f of settings) {
      expect(read(`routes/settings/${f}`), f).toContain("@/components/settings/settings-page")
    }
    expect(read("routes/settings.tsx")).not.toContain("<PageHeader")
  })

  it("limits Runr to the wordmark, page titles, sidebar labels, host initials and font previews", () => {
    const users = linesMatching(/font-runr/).map(({ path }) => path)
    expect(new Set(users)).toEqual(
      new Set([
        "components/app-sidebar.tsx",
        "components/brand/wordmark.tsx",
        "components/host-icon.tsx",
        "components/settings/font-control.tsx",
        "routes/__root.tsx",
        "main.css",
      ]),
    )
  })
})

/**
 * Shape signature of an SVG: every line/circle with the rotation it sits
 * under, colors and widths stripped. Lets the React mark and the static
 * favicon/PWA sources be compared as geometry.
 */
function shapes(svg: string): string[] {
  const out: string[] = []
  const stack: string[] = []
  const tokens = svg.matchAll(/<(\/?)(g|line|circle)\b([^>]*?)\/?>/g)
  for (const [, close, tag, attrs] of tokens) {
    if (tag === "g") {
      if (close) stack.pop()
      else stack.push(attrs.match(/rotate\([^)]*\)/)?.[0] ?? "")
      continue
    }
    if (close) continue
    const rot = stack.filter(Boolean).join("")
    const num = (k: string) => attrs.match(new RegExp(`${k}="([^"]+)"`))?.[1] ?? ""
    out.push(
      tag === "line"
        ? `line ${rot} ${num("x1")},${num("y1")},${num("x2")},${num("y2")}`
        : `circle ${rot} ${num("cx")},${num("cy")},${num("r")}`,
    )
  }
  return out.sort()
}

describe("mark geometry", () => {
  it("matches the full mark to the static mark.svg", () => {
    const component = renderToStaticMarkup(createElement(BrandMark, { decorative: true }))
    expect(shapes(component)).toEqual(shapes(read("static/brand/mark.svg")))
  })

  it("matches the light mark to the dark one, color aside", () => {
    expect(shapes(read("static/brand/mark-light.svg"))).toEqual(
      shapes(read("static/brand/mark.svg")),
    )
  })

  it("matches the scheme-aware favicon to mark-small.svg", () => {
    expect(shapes(read("static/favicon.svg"))).toEqual(shapes(read("static/brand/mark-small.svg")))
    expect(read("static/favicon.svg")).toContain("prefers-color-scheme: light")
  })

  it("matches the small mark to the static mark-small.svg", () => {
    const component = renderToStaticMarkup(
      createElement(BrandMark, { decorative: true, variant: "small" }),
    )
    expect(shapes(component)).toEqual(shapes(read("static/brand/mark-small.svg")))
  })

  it("draws the same hagall ligature in the Wordmark and the README banner", () => {
    const wordmark = read("components/brand/wordmark.tsx")
    const generator = read("scripts/generate-brand-assets.mjs", repo)
    const lines = (s: string) =>
      [...s.matchAll(/<line x1="([^"]+)" y1="([^"]+)" x2="([^"]+)" y2="([^"]+)"/g)]
        .map((m) => m.slice(1).join(","))
        .sort()
    expect(lines(wordmark)).toHaveLength(3)
    expect(lines(generator)).toEqual(lines(wordmark))
  })
})
