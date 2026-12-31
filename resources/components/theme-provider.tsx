import {
  createContext,
  useCallback,
  useContext,
  useLayoutEffect,
  useEffect,
  useMemo,
  useState,
} from "react"
import {
  type ColorTheme,
  type ColorVision,
  type DisplayFont,
  LEGACY_ACCENT_THEMES,
  parseColorVision,
  PATTERN_KEYS,
  parsePatternStyle,
  type PatternStyle,
  type ResolvedTheme,
  type Theme,
  parseColorTheme,
  parseTheme,
  resolveTheme,
  themeColor,
  THEME_STORAGE_KEYS,
} from "@/lib/theme"

import { visionPalette } from "@/lib/color-vision"

// Routing between signed-out and signed-in views can remount the provider.
let unsavedVision: ColorVision | undefined
const unsavedSwitches = new Map<string, boolean>()
const unsavedFonts = new Map<string, DisplayFont>()
const unsavedPatterns: Partial<Record<ColorVision, PatternStyle>> = {}

type ThemeProviderProps = {
  children: React.ReactNode
  defaultTheme?: Theme
  storageKey?: string
}

type ThemeProviderState = {
  /** The stored preference, "system" included. */
  theme: Theme
  colorVision: ColorVision
  setColorVision: (value: ColorVision) => void
  patternStyles: Record<ColorVision, PatternStyle>
  patternStyle: PatternStyle
  setShowPatterns: (enabled: boolean) => void
  tintMaps: boolean
  setTintMaps: (value: boolean) => void
  themeColors: boolean
  setThemeColors: (enabled: boolean) => void
  pageTitleFont: DisplayFont
  setPageTitleFont: (font: DisplayFont) => void
  sidebarFont: DisplayFont
  setSidebarFont: (font: DisplayFont) => void
  hostInitialFont: DisplayFont
  setHostInitialFont: (font: DisplayFont) => void
  paletteTheme: ColorTheme | undefined
  /** What the page is showing right now; "system" resolved against the OS. */
  resolvedTheme: ResolvedTheme
  setTheme: (theme: Theme) => void
  /** The theme painting the page now: the side that matches `resolvedTheme`. */
  colorTheme: ColorTheme
  lightTheme: ColorTheme
  darkTheme: ColorTheme
  setLightTheme: (next: ColorTheme) => void
  setDarkTheme: (next: ColorTheme) => void
  /** Sets both sides. */
  setColorTheme: (next: ColorTheme) => void
}

const ThemeProviderContext = createContext<ThemeProviderState | undefined>(undefined)

function prefersDark(): boolean {
  return window.matchMedia("(prefers-color-scheme: dark)").matches
}

function readStorage(key: string): string | null {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function writeStorage(key: string, value: string) {
  try {
    localStorage.setItem(key, value)
    return true
  } catch {
    return false
  }
}

function useThemeSwitch(key: string) {
  const [enabled, setEnabled] = useState(
    () => unsavedSwitches.get(key) ?? readStorage(key) === "on",
  )
  const save = useCallback(
    (next: boolean) => {
      if (writeStorage(key, next ? "on" : "off")) unsavedSwitches.delete(key)
      else unsavedSwitches.set(key, next)
      setEnabled(next)
    },
    [key],
  )
  return [enabled, save] as const
}

function useDisplayFont(key: string, fallback: DisplayFont) {
  const [font, setFont] = useState<DisplayFont>(() => {
    const stored = unsavedFonts.get(key) ?? readStorage(key)
    return stored === "inter" || stored === "runr" ? stored : fallback
  })
  const saveFont = useCallback(
    (next: DisplayFont) => {
      if (writeStorage(key, next)) unsavedFonts.delete(key)
      else unsavedFonts.set(key, next)
      setFont(next)
    },
    [key],
  )
  return [font, saveFont] as const
}

function readPatternStyle(vision: ColorVision) {
  return unsavedPatterns[vision] ?? parsePatternStyle(vision, readStorage(PATTERN_KEYS[vision]))
}

export function ThemeProvider({
  children,
  defaultTheme = "system",
  storageKey = THEME_STORAGE_KEYS.mode,
}: ThemeProviderProps) {
  const [colorVision, setVision] = useState(
    () => unsavedVision ?? parseColorVision(readStorage(THEME_STORAGE_KEYS.colorVision)),
  )
  const [patternStyles, setPatternStyles] = useState(() => ({
    standard: readPatternStyle("standard"),
    colorblind: readPatternStyle("colorblind"),
  }))
  const [themeColors, setThemeColors] = useThemeSwitch(THEME_STORAGE_KEYS.themeColors)
  const [tintMaps, setTintMaps] = useThemeSwitch("geometrikks-tint-maps")
  const [hostInitialFont, setHostInitialFont] = useDisplayFont(
    "geometrikks-host-initial-font",
    "runr",
  )
  const [pageTitleFont, setPageTitleFont] = useDisplayFont("geometrikks-page-title-font", "inter")
  const [sidebarFont, setSidebarFont] = useDisplayFont("geometrikks-sidebar-font", "inter")
  const [theme, setThemeState] = useState<Theme>(() =>
    parseTheme(readStorage(storageKey), defaultTheme),
  )
  const [lightTheme, setLightThemeState] = useState<ColorTheme>(() =>
    parseColorTheme(
      readStorage(THEME_STORAGE_KEYS.lightTheme),
      readStorage(THEME_STORAGE_KEYS.legacyAccent),
    ),
  )
  const [darkTheme, setDarkThemeState] = useState<ColorTheme>(() =>
    parseColorTheme(
      readStorage(THEME_STORAGE_KEYS.darkTheme),
      readStorage(THEME_STORAGE_KEYS.legacyAccent),
    ),
  )
  const [resolvedTheme, setResolvedTheme] = useState<ResolvedTheme>(() =>
    resolveTheme(theme, prefersDark()),
  )

  useEffect(() => {
    const { legacyAccent, lightTheme, darkTheme } = THEME_STORAGE_KEYS
    const accent = readStorage(legacyAccent)
    if (!accent || !Object.hasOwn(LEGACY_ACCENT_THEMES, accent)) return
    for (const key of [lightTheme, darkTheme]) {
      if (readStorage(key) === null) writeStorage(key, LEGACY_ACCENT_THEMES[accent])
    }
  }, [])

  useEffect(() => {
    setResolvedTheme(resolveTheme(theme, prefersDark()))
    if (theme !== "system") return
    const query = window.matchMedia("(prefers-color-scheme: dark)")
    const onChange = (event: MediaQueryListEvent) =>
      setResolvedTheme(resolveTheme(theme, event.matches))
    query.addEventListener("change", onChange)
    return () => query.removeEventListener("change", onChange)
  }, [theme])

  const colorTheme = resolvedTheme === "dark" ? darkTheme : lightTheme
  const paletteTheme = themeColors ? colorTheme : undefined

  useLayoutEffect(() => {
    const root = window.document.documentElement
    root.classList.remove("light", "dark")
    root.classList.add(resolvedTheme)
    root.setAttribute("data-theme", colorTheme)
    root.dataset.colorVision = colorVision
    for (const [key, value] of Object.entries(
      visionPalette(colorVision, paletteTheme, resolvedTheme).variables,
    ))
      root.style.setProperty(key, value)
    root.style.colorScheme = resolvedTheme
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", themeColor(resolvedTheme, colorTheme))
  }, [resolvedTheme, colorTheme, colorVision, paletteTheme])

  const value = useMemo<ThemeProviderState>(() => {
    const setLightTheme = (next: ColorTheme) => {
      writeStorage(THEME_STORAGE_KEYS.lightTheme, next)
      setLightThemeState(next)
    }
    const setDarkTheme = (next: ColorTheme) => {
      writeStorage(THEME_STORAGE_KEYS.darkTheme, next)
      setDarkThemeState(next)
    }
    return {
      theme,
      colorVision,
      patternStyles,
      patternStyle: patternStyles[colorVision],
      setShowPatterns: (enabled) => {
        const style = enabled ? "patterned" : "solid"
        unsavedPatterns[colorVision] = writeStorage(PATTERN_KEYS[colorVision], style)
          ? undefined
          : style
        setPatternStyles((current) => ({ ...current, [colorVision]: style }))
      },
      themeColors,
      hostInitialFont,
      setHostInitialFont,
      pageTitleFont,
      setPageTitleFont,
      sidebarFont,
      setSidebarFont,
      paletteTheme,
      setThemeColors,
      tintMaps,
      setTintMaps,
      setColorVision: (value) => {
        unsavedVision = writeStorage(THEME_STORAGE_KEYS.colorVision, value) ? undefined : value
        setVision(value)
      },
      resolvedTheme,
      setTheme: (next) => {
        writeStorage(storageKey, next)
        setThemeState(next)
      },
      colorTheme,
      lightTheme,
      darkTheme,
      setLightTheme,
      setDarkTheme,
      setColorTheme: (next) => {
        setLightTheme(next)
        setDarkTheme(next)
      },
    }
  }, [
    theme,
    colorVision,
    patternStyles,
    themeColors,
    setThemeColors,
    tintMaps,
    setTintMaps,
    hostInitialFont,
    setHostInitialFont,
    pageTitleFont,
    setPageTitleFont,
    sidebarFont,
    setSidebarFont,
    paletteTheme,
    resolvedTheme,
    colorTheme,
    lightTheme,
    darkTheme,
    storageKey,
  ])

  return <ThemeProviderContext.Provider value={value}>{children}</ThemeProviderContext.Provider>
}

export const useTheme = () => {
  const context = useContext(ThemeProviderContext)
  if (context === undefined) throw new Error("useTheme must be used within a ThemeProvider")
  return context
}
