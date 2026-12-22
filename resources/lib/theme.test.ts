import { describe, expect, it, vi } from "vite-plus/test"
import { runInNewContext } from "node:vm"
import { visionPalettes, visionPalette } from "./color-vision"
import { themeHead } from "./theme-bootstrap"
import {
  COLOR_THEMES,
  THEMES,
  parseColorTheme,
  parseTheme,
  resolveTheme,
  themeColor,
} from "./theme"

vi.mock("../themes/standard", () => ({
  standardOverrides: {
    forge: {
      light: { ban: { color: "#991122" } },
      dark: {
        "4xx": { color: "#ffab66", text: "#ffca90" },
        captcha: { color: "#ffdc70", tint: "#ffb000" },
      },
    },
  },
}))

describe("parseTheme", () => {
  it("returns a valid theme unchanged", () => {
    for (const t of THEMES) expect(parseTheme(t)).toBe(t)
  })

  it("falls back for null or junk, honoring the caller's default", () => {
    expect(parseTheme(null)).toBe("system")
    expect(parseTheme("solarized")).toBe("system")
    expect(parseTheme(null, "dark")).toBe("dark")
    expect(parseTheme("", "dark")).toBe("dark")
  })
})

describe("resolveTheme", () => {
  it("returns an explicit choice regardless of the OS setting", () => {
    expect(resolveTheme("dark", false)).toBe("dark")
    expect(resolveTheme("light", true)).toBe("light")
  })

  it("follows the OS setting for system", () => {
    expect(resolveTheme("system", true)).toBe("dark")
    expect(resolveTheme("system", false)).toBe("light")
  })
})

describe("parseColorTheme", () => {
  it("accepts every saved theme", () => {
    for (const id of COLOR_THEMES) expect(parseColorTheme(id, "copper")).toBe(id)
  })
  it("maps a legacy accent when no valid theme is saved", () => {
    expect(parseColorTheme(null, "teal")).toBe("aurora")
    expect(parseColorTheme(null, "green")).toBe("moss")
    expect(parseColorTheme("junk", "copper")).toBe("forge")
  })
  it("defaults to Aurora with nothing usable saved", () => {
    for (const [saved, accent] of [
      [null, null],
      ["", ""],
      ["junk", "mauve"],
    ] as const) {
      expect(parseColorTheme(saved, accent)).toBe("aurora")
    }
  })
})

describe("first-paint preferences", () => {
  const html = themeHead()
  const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)![1]

  function boot(saved: Record<string, string>, prefersDark: boolean, blocked = false) {
    const classes = new Set<string>()
    const attributes: Record<string, string> = {}
    const style: Record<string, string | ((key: string, value: string) => void)> = {
      setProperty(key: string, value: string) {
        style[key] = value
      },
    }
    const meta: Record<string, string> = {}
    runInNewContext(bootstrap, {
      localStorage: {
        getItem: (key: string) => {
          if (blocked) throw new Error("Storage is unavailable")
          return saved[key] ?? null
        },
      },
      window: { matchMedia: () => ({ matches: prefersDark }) },
      document: {
        documentElement: {
          classList: { add: (value: string) => classes.add(value) },
          setAttribute: (key: string, value: string) => {
            attributes[key] = value
          },
          style,
        },
        querySelector: () => ({
          setAttribute: (key: string, value: string) => {
            meta[key] = value
          },
        }),
      },
    })
    return { classes, attributes, style, meta }
  }

  for (const theme of [null, "invalid", ...THEMES]) {
    for (const lightTheme of [null, "invalid", "moss"]) {
      for (const darkTheme of [null, "invalid", "forge"]) {
        for (const accent of [null, "green"]) {
          for (const prefersDark of [false, true]) {
            it(`matches the provider for ${theme}/light ${lightTheme}/dark ${darkTheme}/accent ${accent} with OS dark=${prefersDark}`, () => {
              const saved: Record<string, string> = {}
              if (theme !== null) saved["geometrikks-theme"] = theme
              if (lightTheme !== null) saved["geometrikks-light-theme"] = lightTheme
              if (darkTheme !== null) saved["geometrikks-dark-theme"] = darkTheme
              if (accent !== null) saved["geometrikks-accent"] = accent
              const result = boot(saved, prefersDark)
              const mode = resolveTheme(parseTheme(theme, "dark"), prefersDark)
              const expectedTheme = parseColorTheme(
                mode === "dark" ? darkTheme : lightTheme,
                accent,
              )
              expect([...result.classes]).toEqual([mode])
              expect(result.style.colorScheme).toBe(mode)
              expect(result.attributes["data-theme"]).toBe(expectedTheme)
              expect(result.attributes).not.toHaveProperty("data-accent")
              expect(result.attributes).not.toHaveProperty("data-dark-appearance")
              expect(result.meta.content).toBe(themeColor(mode, expectedTheme))
              expect(result.style["--startup-background"]).toBe(themeColor(mode, expectedTheme))
            })
          }
        }
      }
    }
  }

  for (const saved of ["standard", "colorblind", "invalid", "constructor", "COLORBLIND", null]) {
    it(`bootstraps ${saved} before React and follows the system scheme`, () => {
      for (const dark of [true, false]) {
        const result = boot(
          {
            "geometrikks-theme": "system",
            ...(saved == null ? {} : { "geometrikks-color-vision": saved }),
          },
          dark,
        )
        const expected = saved === "colorblind" ? "colorblind" : "standard"
        expect(result.attributes["data-color-vision"]).toBe(expected)
        expect(result.style).toMatchObject(
          visionPalettes[expected][dark ? "dark" : "light"].variables,
        )
      }
    })
  }

  it("uses shared Standard colors until the browser opts into theme colors", () => {
    for (const value of [null, "off", "invalid"]) {
      const saved = {
        "geometrikks-dark-theme": "forge",
        ...(value === null ? {} : { "geometrikks-theme-colors": value }),
      }
      expect(boot(saved, true).style).toMatchObject(visionPalettes.standard.dark.variables)
    }
  })

  it("applies Standard overrides before first paint and keeps Colorblind friendly independent", () => {
    const saved = {
      "geometrikks-theme-colors": "on",
      "geometrikks-theme": "system",
      "geometrikks-light-theme": "forge",
      "geometrikks-dark-theme": "forge",
    }
    const dark = visionPalette("standard", "forge", "dark")
    expect(dark.variables).toMatchObject({
      "--status-4xx": "#ffab66",
      "--status-4xx-text": "#ffca90",
      "--status-4xx-tint": "#ffab66",
      "--data-warning": "#ffab66",
      "--decision-captcha": "#ffdc70",
      "--decision-captcha-tint": "#ffb000",
      "--status-5xx": visionPalettes.standard.dark.variables["--status-5xx"],
    })
    expect(dark.shield).toBe("#991122")
    expect(dark.id).not.toBe(visionPalette("standard", "aurora", "dark").id)
    expect(boot(saved, true).style).toMatchObject(dark.variables)
    expect(boot(saved, false).style).toMatchObject({
      "--decision-ban": "#991122",
      "--status-4xx": visionPalettes.standard.light.variables["--status-4xx"],
    })
    for (const scheme of ["light", "dark"] as const) {
      const accessible = visionPalette("colorblind", "forge", scheme)
      expect(accessible).toBe(visionPalettes.colorblind[scheme])
      expect(
        boot({ ...saved, "geometrikks-color-vision": "colorblind" }, scheme === "dark").style,
      ).toMatchObject(accessible.variables)
    }
  })

  it("still applies the default dark palette when storage is blocked", () => {
    const result = boot({}, false, true)
    expect(result.attributes["data-color-vision"]).toBe("standard")
    expect([...result.classes]).toEqual(["dark"])
    expect(result.meta.content).toBe("#010810")
    expect(result.attributes["data-theme"]).toBe("aurora")
  })
})
