import {
  COLOR_THEMES,
  DEFAULT_VISION,
  VISION_OPTIONS,
  DEFAULT_COLOR_THEME,
  DEFAULT_MODE,
  LEGACY_ACCENT_THEMES,
  THEME_CATALOG,
  THEMES,
  THEME_STORAGE_KEYS,
  themeColor,
} from "./theme.ts"

import { visionPalettes, standardThemes } from "./color-vision.ts"

/** Inline, synchronous startup code. Both the HTML build and tests use this. */
export function themeHead(): string {
  const config = JSON.stringify({
    modes: THEMES,
    vision: VISION_OPTIONS,
    defaultVision: DEFAULT_VISION,
    palettes: visionPalettes,
    standardThemes,
    defaultMode: DEFAULT_MODE,
    themes: COLOR_THEMES,
    catalog: THEME_CATALOG,
    defaultTheme: DEFAULT_COLOR_THEME,
    legacy: LEGACY_ACCENT_THEMES,
    keys: THEME_STORAGE_KEYS,
  }).replaceAll("<", "\\u003c")

  return `<meta name="theme-color" content="${themeColor(DEFAULT_MODE, DEFAULT_COLOR_THEME)}" />
  <script>
    (function(config) {
      function read(key) {
        try { return localStorage.getItem(key); } catch { return null; }
      }
      const savedMode = read(config.keys.mode);
      const mode = config.modes.includes(savedMode) ? savedMode : config.defaultMode;
      const dark = mode === 'dark' || (mode === 'system' && window.matchMedia('(prefers-color-scheme: dark)').matches);
      const savedTheme = read(dark ? config.keys.darkTheme : config.keys.lightTheme);
      const legacyTheme = config.legacy[read(config.keys.legacyAccent)];
      const theme = config.themes.includes(savedTheme)
        ? savedTheme
        : config.themes.includes(legacyTheme) ? legacyTheme : config.defaultTheme;
      const root = document.documentElement;
      root.classList.add(dark ? 'dark' : 'light');
      root.setAttribute('data-theme', theme);
      const savedVision = read(config.keys.colorVision);
      const vision = config.vision.includes(savedVision) ? savedVision : config.defaultVision;
      root.setAttribute('data-color-vision',vision);
      const overrides = vision === 'standard' && read(config.keys.themeColors) === 'on'
        ? config.standardThemes[theme] : undefined;
      const colors = (overrides ?? config.palettes[vision])[dark ? 'dark' : 'light'];
      for (const [key,value] of Object.entries(colors.variables)) root.style.setProperty(key,value);
      root.style.colorScheme = dark ? 'dark' : 'light';
      const palette = config.catalog[theme][dark ? 'dark' : 'light'];
      root.style.setProperty('--startup-background', palette.themeColor);
      root.style.setProperty('--startup-foreground', palette.foreground);
      document.querySelector('meta[name="theme-color"]')?.setAttribute('content', palette.themeColor);
    })(${config});
  </script>
  <style>
    /* Palette variables take over as soon as the render-blocking CSS loads. */
    html, body {
      background-color: var(--background, var(--startup-background));
      color: var(--foreground, var(--startup-foreground));
    }
  </style>`
}
