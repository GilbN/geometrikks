# Themes

A theme is a pair of palettes, one light and one dark. Aurora, Moss, Forge, Night,
Glacier, Dusk, Lyng and Storm ship today. Settings > Appearance saves these
preferences in this browser.

| Preference | Values | Storage key |
| --- | --- | --- |
| Color mode | `system`, `light`, `dark` | `geometrikks-theme` |
| Light mode theme | `aurora`, `moss`, `forge`, `night`, `glacier`, `dusk`, `lyng`, `storm` | `geometrikks-light-theme` |
| Dark mode theme | `aurora`, `moss`, `forge`, `night`, `glacier`, `dusk`, `lyng`, `storm` | `geometrikks-dark-theme` |
| Color vision | `standard`, `colorblind` | `geometrikks-color-vision` |
| Tint maps | `on`, `off` (default) | `geometrikks-tint-maps` |
| Use theme colors | `on`, `off` | `geometrikks-theme-colors` |
| Standard patterns | `solid` (default), `patterned` | `geometrikks-patterns-standard` |
| Colorblind friendly patterns | `solid`, `patterned` (default) | `geometrikks-patterns-colorblind` |
| Page title font | `inter` (default), `runr` | `geometrikks-page-title-font` |
| Sidebar label font | `inter` (default), `runr` | `geometrikks-sidebar-font` |
| Host initial font | `inter`, `runr` (default) | `geometrikks-host-initial-font` |

Mode defaults to `dark` and both themes to `aurora`. `system` follows
`prefers-color-scheme` and re-resolves when the OS setting changes. The page paints
the theme saved for the scheme it resolves to, so with Moss for light and Forge for
dark, System swaps between them as the OS does. `data-theme` on `<html>` always holds
the active side's theme. Settings > Appearance sets both sides from a theme card's
name, or one side from its sun or moon.

Older versions stored the accent in `geometrikks-accent`. The provider maps
`teal` to `aurora`, `green` to `moss` and `copper` to `forge`. Light and dark
mode each use their saved theme if valid, then the mapped accent, then Aurora.
When the provider mounts, it saves the mapped theme for each missing key.
It leaves the accent in place so older versions can still read it.
The startup script follows the same order as `parseColorTheme` in
`resources/lib/theme.ts` for the side it paints.

The app no longer reads `geometrikks-dark-appearance`.

## Adding a theme

1. Add an entry to `THEME_CATALOG` in `resources/lib/theme.ts` with a label, a
   description, and `themeColor` and `foreground` for each of `light` and `dark`.
   `themeColor` is the hex of that scheme's computed `--background`. It paints before
   the stylesheet loads, and the first-paint test compares the two. IDs come from the
   catalog keys, so parsing, the settings cards, the startup script and the previews
   pick up the entry.
2. Add `resources/themes/<id>.css` with the two selectors below, and import it after
   the last theme in `resources/main.css`. Use the catalog ID as the file name.
3. Add the light and dark map colors to [basemap.ts](./basemap.ts). Use six-digit hex
   values. Check the coastline, borders and country names at regional zoom, then
   check rivers and residential areas at city zoom.
4. Run the checks below and inspect the development preview.

| Scheme | Selector |
| --- | --- |
| Light | `[data-theme="<id>"]:not(.dark) { ... }` |
| Dark | `.dark[data-theme="<id>"] { ... }` |

Aurora is the baseline. `light.css` holds its light palette under
`:root, .light, .dark`, and `aurora.css` holds its dark palette under `.dark`. Every
other theme overrides only the tokens it changes. A token a theme omits takes the
`light.css` value in light mode and Aurora's `.dark` value in dark mode. Every theme
must set its own brand values (`--brand-l`, `--brand-c`, `--brand-h`) or `--primary`,
because the browser tests require each theme to have a distinct `--primary`.
`light.css` also provides the shared token contract, and the palette test checks each
override against it, so a new component role needs a default there.

### Selector rules

`data-theme` and `.light` or `.dark` sit on the same element: `<html>` for the page,
and the preview wrapper for the cards in Settings > Appearance. Scope every palette
with a compound selector on that element. Never use a descendant selector such as
`.dark [data-theme="x"]`. A light preview inside a dark page sits below an ancestor
with `.dark`, so a descendant selector would match it and paint the dark palette in
the light preview. Compound selectors only match the element's own classes. The
`:root, .light, .dark` baseline resets every token on the preview element first, so
each preview shows its own values, derived tokens like `--glass-card` included.
`theme-palettes.test.ts` fails on the `.dark [data-theme` form only, so check other
descendant forms in review.

The same applies to Tailwind. A `dark:` variant matches any `.dark` ancestor, so it
fires inside a light preview on a dark page. Preview markup uses token classes only
(`bg-card`, `border-border`), never `dark:`.

### Roles

Keep related roles separate even when their colors happen to match:

| Role | Tokens |
| --- | --- |
| Page and cards | `--background`, `--card`, `--glass-card`, `--glass-card-strong` |
| Filled primary hover and press | `--primary-state-mix` |
| Text fields and selects | `--control-bg`, `--control-hover-bg`, `--input`, `--ring` |
| Dialogs, sheets, drawers | `--panel-bg`, `--panel-border`, `--drawer-handle` |
| Grouped controls and badges | `--muted`, `--secondary`, and their foregrounds |
| Desktop map panels | `--map-panel-bg`, `--map-panel-border` |
| Login glass and scene | `--brand-panel`, `--brand-backdrop-*` |
| Decoration visibility | `--theme-decoration-display` |
| Sidebar selection | `--nav-active-bg`, `--nav-indicator-opacity`, `--nav-inactive-*` |

Components consume these roles without checking theme IDs. Use `--chart-1` to
`--chart-5` for categorical series. HTTP statuses and CrowdSec decisions use
the data colors below.

Preserve functional selection cues in every palette: navigation indicator bars and
selected option fills stay visible. `--theme-decoration-display` is reserved for
background artwork, never for controls, selection markers, or status indicators.

### Standard data colors

All themes share the default **Standard** colors until you turn on **Use
theme colors** in Appearance. Aurora keeps the defaults. The other seven
themes each have a Standard palette for light and dark mode. The switch applies
to both schemes and updates the Standard sample even when Colorblind
friendly is selected. To customize a theme, edit its entry in `standardOverrides` in
[standard.ts](./standard.ts) and rebuild. Each theme can override `light`,
`dark` or both.

Use six-digit hex colors. The map draws the same colors as charts, badges
and the Appearance samples. Omit a role or scheme to keep its defaults.

- For `2xx`, `3xx`, `4xx` and `5xx`, `color` sets the chart and live route color.
  Badge text and background tint use that color unless you supply `text`
  or `tint`. Success, warning and error follow 2xx, 4xx and 5xx respectively.
- For `ban` and `captcha`, `color` sets the label, icon and live ring. Use
  `tint` to change the badge background. The numbered shield uses the light
  scheme's ban color on both maps so its white count stays legible.
- Set `neutral` directly to a hex string for Other and missing statuses.

Satellite uses the active theme's dark map colors even on a light page.
When a Standard override is active, the live legend keeps the map colors
and outlines the symbols against the light panel.
**Colorblind friendly** always uses the same palette across themes.
These overrides leave heatmaps and event counts alone.

Run the `themes` Playwright project below to check status badges, decision
badges and the numbered shield in both schemes. Keep
at least 4.5:1 contrast for labels and counts against their fill and 3:1
for marks against the card.

### Startup and preview

`index.html` contains a `theme-head` marker. `lib/theme-html-plugin.ts` fills it with
the script from `lib/theme-bootstrap.ts`, built from the same catalog as the app. The
script sets the scheme class, `data-theme`, `color-scheme`, the `theme-color` meta tag
and the startup colors before the first paint. `index.html` is a Vite build entry so
production receives the same synchronous script as development. Do not add
theme-specific branches or colors to the HTML. The startup colors cover loading
before the stylesheet; CSS variables then supply the exact palette values.

With the full development app running, open `/static/resources/dev/themes.html`. It
uses the real UI components and is not included in the production build. Switch
themes and modes, open the drawer and dialog, and inspect hover, selection, keyboard
focus, and map translucency. It also renders a light and a dark preview side by side
inside the current page.

```sh
bun run test resources/lib/theme.test.ts resources/lib/theme-palettes.test.ts resources/lib/design-system.test.ts
SMOKE_BASE_URL=http://ripley.lan:8888 npx playwright test --project=themes
bun run build
```

The first-paint and control-contrast tests loop over every scheme of every registered
theme, the latter at desktop and phone widths. The gallery probes check a light Moss
preview inside a dark Night page and a dark Forge preview inside a light Aurora page.
The previews use fixed themes in `resources/dev/themes.tsx`. Two tests cover
legacy accents. One checks the first paint. The other checks that the provider
saves the missing theme and preserves the saved one.

The System tests check that Night stays selected when the palette changes and
that System can switch between Moss for light mode and Forge for dark mode.
The menu test checks that only the color mode changes. The settings test mixes
light and dark themes with the sun, moon and theme name buttons. The tests
save drawer screenshots under `smoke-artifacts/test-results`. The preview needs the
Vite development server; the unit tests and production build do not. Playwright runs
under Node via `npx`, matching CI. Its `themes` project contains the development
preview tests; the production `test:smoke` script selects only the `smoke` project so
it never requests the development-only gallery.
