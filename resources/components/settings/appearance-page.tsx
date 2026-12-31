import { useId } from "react"
import { Check, Moon, Sun } from "lucide-react"
import { RadioGroup as RadioGroupPrimitive } from "radix-ui"

import { IconTile } from "@/components/host-icon"
import { useTheme } from "@/components/theme-provider"
import { RadioGroup } from "@/components/ui/radio-group"
import { Switch } from "@/components/ui/switch"
import { Label } from "@/components/ui/label"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { useSingleKeyShortcuts } from "@/lib/shortcut-preference"
import { openShortcutsCheatSheet } from "@/components/shortcuts/keyboard-shortcuts"
import { Toggle } from "@/components/ui/toggle"
import { standardThemes } from "@/lib/color-vision"
import {
  COLOR_THEMES,
  VISION_OPTIONS,
  parseColorVision,
  THEMES,
  THEME_CATALOG,
  parseTheme,
  type ColorTheme,
  type ResolvedTheme,
  type Theme,
} from "@/lib/theme"
import { DETAIL_TEXT, PANEL_TITLE } from "@/lib/typography"
import { FontControl } from "./font-control"
import { ColorVisionPreview } from "./color-vision-preview"
import { cn } from "@/lib/utils"

const SAMPLE_HOSTS = ["a", "å", "7"]

const SCHEME_LABELS: Record<Theme, string> = {
  system: "System",
  light: "Light",
  dark: "Dark",
}

// Glass like the settings cards; selection adds the ring and a primary tint
// layered over the glass, never replacing it.
const OPTION =
  "group rounded-xl bg-glass-card text-left ring-1 ring-border backdrop-blur-[2px] transition-colors hover:ring-primary/50 " +
  "data-[state=checked]:ring-primary data-[state=checked]:bg-[linear-gradient(var(--primary-glow),var(--primary-glow))] data-[state=checked]:hover:ring-primary"

const FOCUS_OUTLINE =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"

const sharedThemes = COLOR_THEMES.filter((theme) => !standardThemes[theme])
const VISION_LABELS = { standard: "Standard", colorblind: "Colorblind friendly" }
const hasThemeColors = sharedThemes.length < COLOR_THEMES.length
const sharedNames = new Intl.ListFormat("en").format(
  sharedThemes.map((theme) => THEME_CATALOG[theme].label),
)

const PREVIEW_BAR = "h-1 rounded-full bg-muted-foreground/30"

/** A miniature app in one scheme of one theme. Token classes only: a `dark:`
 * variant matches any `.dark` ancestor, so it would fire inside a light
 * preview on a dark page. */
function SchemePreview({
  scheme,
  colorTheme,
  className,
}: {
  scheme: ResolvedTheme
  colorTheme: ColorTheme
  className?: string
}) {
  return (
    <span
      aria-hidden
      data-theme={colorTheme}
      className={cn(
        scheme,
        "grid h-24 grid-cols-[22%_1fr] overflow-hidden rounded-md border border-border bg-background",
        className,
      )}
    >
      <span className="flex flex-col gap-1.5 border-r border-border bg-sidebar px-1.5 py-2">
        <span className={PREVIEW_BAR} />
        <span className={PREVIEW_BAR} />
        <span className={PREVIEW_BAR} />
      </span>
      <span className="relative flex flex-col gap-1.5 p-2.5">
        <span className={cn(PREVIEW_BAR, "w-[45%]")} />
        <span className={cn(PREVIEW_BAR, "w-[30%]")} />
        <span className="absolute top-2 right-2 flex h-10 w-[34%] flex-col gap-1.5 rounded-md border border-border bg-card p-1.5">
          <span className={PREVIEW_BAR} />
          <span className={PREVIEW_BAR} />
          <span className={cn(PREVIEW_BAR, "w-2/3")} />
        </span>
        <span className="absolute right-2 bottom-2 left-2.5 h-3.5 rounded-full border border-border bg-card">
          <span className="absolute top-1/2 right-0.5 size-2 -translate-y-1/2 rounded-full bg-primary" />
        </span>
      </span>
    </span>
  )
}

function SchemeArt({
  scheme,
  lightTheme,
  darkTheme,
}: {
  scheme: Theme
  lightTheme: ColorTheme
  darkTheme: ColorTheme
}) {
  if (scheme === "light") return <SchemePreview scheme="light" colorTheme={lightTheme} />
  if (scheme === "dark") return <SchemePreview scheme="dark" colorTheme={darkTheme} />
  return (
    <span className="grid [&>*]:[grid-area:1/1]">
      <SchemePreview scheme="light" colorTheme={lightTheme} />
      <SchemePreview
        scheme="dark"
        colorTheme={darkTheme}
        className="[clip-path:inset(0_0_0_50%)]"
      />
    </span>
  )
}

const ORB_BADGES = { light: Sun, dark: Moon } as const

/** The ring sits on an unscoped wrapper so it takes the page's primary; on
 * the orb itself it would take the orb's theme and scheme. */
function ThemeSideToggle({
  scheme,
  colorTheme,
  pressed,
  onPress,
}: {
  scheme: ResolvedTheme
  colorTheme: ColorTheme
  pressed: boolean
  onPress: () => void
}) {
  const Badge = ORB_BADGES[scheme]
  return (
    <Toggle
      pressed={pressed}
      onPressedChange={(next) => {
        if (next) onPress()
      }}
      aria-label={`${THEME_CATALOG[colorTheme].label} ${scheme} theme`}
      className={
        "relative z-10 size-14 min-w-0 rounded-full p-0 hover:bg-transparent aria-pressed:bg-transparent focus-visible:ring-0 " +
        "focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
      }
    >
      <span className="relative block rounded-full ring-offset-2 ring-offset-card group-aria-pressed/toggle:ring-2 group-aria-pressed/toggle:ring-primary">
        <span
          aria-hidden
          data-theme={colorTheme}
          className={cn(scheme, "block size-14 rounded-full ring-1 ring-border ring-inset")}
          style={{
            backgroundImage:
              "radial-gradient(circle at 32% 28%, var(--card) 0 12%, var(--background) 45%, var(--primary) 100%)",
          }}
        />
        <span className="absolute -right-1 -bottom-1 hidden size-5 place-items-center rounded-full bg-card text-foreground ring-1 ring-border group-aria-pressed/toggle:grid">
          <Badge className="size-3" />
        </span>
      </span>
    </Toggle>
  )
}

function ThemeCard({ colorTheme }: { colorTheme: ColorTheme }) {
  const id = useId()
  const { lightTheme, darkTheme, setLightTheme, setDarkTheme, setColorTheme } = useTheme()
  const { label, description } = THEME_CATALOG[colorTheme]
  const both = lightTheme === colorTheme && darkTheme === colorTheme
  return (
    <div
      data-slot="theme-card"
      data-state={both ? "checked" : "unchecked"}
      className={cn(OPTION, "relative px-4 pt-5 pb-4")}
    >
      <div className="mb-4 flex justify-center gap-4">
        <ThemeSideToggle
          scheme="light"
          colorTheme={colorTheme}
          pressed={lightTheme === colorTheme}
          onPress={() => setLightTheme(colorTheme)}
        />
        <ThemeSideToggle
          scheme="dark"
          colorTheme={colorTheme}
          pressed={darkTheme === colorTheme}
          onPress={() => setDarkTheme(colorTheme)}
        />
      </div>
      <button
        type="button"
        aria-pressed={both}
        aria-describedby={`${id}-description`}
        onClick={() => setColorTheme(colorTheme)}
        className={
          "block text-left text-sm font-medium after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none " +
          "focus-visible:after:outline-2 focus-visible:after:outline-offset-2 focus-visible:after:outline-ring"
        }
      >
        {label}
      </button>
      <span id={`${id}-description`} className={cn(DETAIL_TEXT, "block text-muted-foreground")}>
        {description}
      </span>
    </div>
  )
}

/** Phones have no keyboard to speak of, so the section shows on desktop layouts only. */
function ShortcutsSection() {
  const [enabled, setEnabled] = useSingleKeyShortcuts()
  const headingId = useId()
  const switchId = useId()
  const descriptionId = useId()
  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <h2 id={headingId} className={PANEL_TITLE}>
        Keyboard shortcuts
      </h2>
      <div className="flex items-start justify-between gap-4 rounded-xl bg-glass-card p-4 ring-1 ring-border backdrop-blur-[2px]">
        <div className="space-y-1">
          <Label htmlFor={switchId} className="text-sm font-medium">
            Single-key shortcuts
          </Label>
          <p id={descriptionId} className="text-sm leading-normal text-muted-foreground">
            Keys such as G then A, T and / work on every page. Turn them off if they clash with a
            browser extension. Ctrl+B keeps working either way.{" "}
            <button
              type="button"
              onClick={() => openShortcutsCheatSheet()}
              className="text-foreground underline underline-offset-2"
            >
              Show all shortcuts
            </button>
          </p>
        </div>
        <Switch
          id={switchId}
          checked={enabled}
          onCheckedChange={setEnabled}
          aria-describedby={descriptionId}
          className="mt-0.5"
        />
      </div>
    </section>
  )
}

export function AppearancePage() {
  const {
    theme,
    setTheme,
    pageTitleFont,
    setPageTitleFont,
    sidebarFont,
    setSidebarFont,
    hostInitialFont,
    setHostInitialFont,
    lightTheme,
    darkTheme,
    paletteTheme,
    themeColors,
    setThemeColors,
    tintMaps,
    setTintMaps,
    colorVision,
    setColorVision,
    patternStyle,
    patternStyles,
    setShowPatterns,
    resolvedTheme,
  } = useTheme()
  const visionHeadingId = useId()
  const visionDescriptionId = useId()
  const patternsId = useId()
  const patternsHintId = useId()
  const tintMapsId = useId()
  const tintMapsHintId = useId()
  const themeColorsId = useId()
  const themeColorsHintId = useId()
  const schemeHeadingId = useId()
  const themesHeadingId = useId()
  const typographyHeadingId = useId()
  const phone = usePhoneLayout()

  return (
    <div className="space-y-8">
      <section aria-labelledby={schemeHeadingId} className="space-y-3">
        <div className="space-y-1">
          <h2 id={schemeHeadingId} className={PANEL_TITLE}>
            Color scheme
          </h2>
          <p className="text-sm leading-normal text-muted-foreground">
            System follows the device and switches live when it does.
          </p>
        </div>
        <RadioGroup
          aria-label="Color scheme"
          value={theme}
          onValueChange={(value) => setTheme(parseTheme(value, theme))}
          className="grid-cols-3 gap-2"
        >
          {THEMES.map((value) => (
            <RadioGroupPrimitive.Item
              key={value}
              value={value}
              className={cn(OPTION, FOCUS_OUTLINE, "p-2 pb-1.5 sm:p-2.5 sm:pb-2")}
            >
              <SchemeArt scheme={value} lightTheme={lightTheme} darkTheme={darkTheme} />
              <span className="mt-1.5 block text-center text-sm text-muted-foreground group-data-[state=checked]:font-medium group-data-[state=checked]:text-foreground">
                {SCHEME_LABELS[value]}
              </span>
            </RadioGroupPrimitive.Item>
          ))}
        </RadioGroup>
      </section>

      <section aria-labelledby={themesHeadingId} className="@container space-y-3">
        <div className="space-y-1">
          <h2 id={themesHeadingId} className={PANEL_TITLE}>
            Themes
          </h2>
          <p className="text-sm leading-normal text-muted-foreground">
            Pick a theme for both modes, or click a sun or moon to set one mode.
          </p>
        </div>
        <div
          role="group"
          aria-labelledby={themesHeadingId}
          className="grid gap-2 sm:grid-cols-2 @3xl:grid-cols-4"
        >
          {COLOR_THEMES.map((value) => (
            <ThemeCard key={value} colorTheme={value} />
          ))}
        </div>
        <div className="flex items-center justify-between gap-4 rounded-xl bg-glass-card p-4 ring-1 ring-border backdrop-blur-[2px]">
          <div className="space-y-1">
            <Label htmlFor={tintMapsId} className="cursor-pointer text-sm font-medium">
              Tint maps
            </Label>
            <p id={tintMapsHintId} className="text-sm leading-normal text-muted-foreground">
              Match the basemap in Map and Geo Logs to your theme. Traffic colors and satellite
              imagery stay the same.
            </p>
          </div>
          <Switch
            id={tintMapsId}
            checked={tintMaps}
            onCheckedChange={setTintMaps}
            aria-describedby={tintMapsHintId}
          />
        </div>
      </section>

      <section aria-labelledby={visionHeadingId} className="@container space-y-3">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 id={visionHeadingId} className={PANEL_TITLE}>
              Color vision
            </h2>
            <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
              {hasThemeColors && (
                <Label htmlFor={themeColorsId} className="cursor-pointer gap-2 py-1 text-sm">
                  Use theme colors
                  <Switch
                    id={themeColorsId}
                    checked={themeColors}
                    onCheckedChange={setThemeColors}
                    aria-describedby={themeColorsHintId}
                  />
                </Label>
              )}
              <Label htmlFor={patternsId} className="cursor-pointer gap-2 py-1 text-sm">
                Show patterns
                <Switch
                  id={patternsId}
                  checked={patternStyle === "patterned"}
                  onCheckedChange={setShowPatterns}
                  aria-describedby={patternsHintId}
                />
              </Label>
            </div>
          </div>
          <p className="text-sm leading-normal text-muted-foreground">
            <span id={visionDescriptionId}>
              Choose colors for host initials and for statuses in charts, logs and maps.
            </span>{" "}
            <span id={patternsHintId}>
              Set patterns separately for each palette.
              <span className="sr-only"> Editing {VISION_LABELS[colorVision]}.</span>
            </span>{" "}
            {hasThemeColors && (
              <span id={themeColorsHintId}>
                {sharedNames
                  ? `Theme colors apply to Standard in every theme except ${sharedNames}.`
                  : "Theme colors apply only to Standard."}
              </span>
            )}
          </p>
        </div>
        <RadioGroup
          aria-labelledby={visionHeadingId}
          aria-describedby={visionDescriptionId}
          value={colorVision}
          onValueChange={(value) => setColorVision(parseColorVision(value))}
          className="grid-cols-1 gap-3 @xl:grid-cols-2"
        >
          {VISION_OPTIONS.map((vision) => (
            <RadioGroupPrimitive.Item
              key={vision}
              value={vision}
              className={cn(
                OPTION,
                FOCUS_OUTLINE,
                "@container min-w-0 p-2.5 data-[state=checked]:ring-2",
              )}
            >
              <span className="flex items-center justify-between text-sm font-medium">
                {VISION_LABELS[vision]}
                <span
                  aria-hidden
                  className="grid size-5 place-items-center rounded-full border border-muted-foreground group-data-[state=checked]:border-primary group-data-[state=checked]:bg-primary group-data-[state=checked]:text-primary-foreground"
                >
                  {colorVision === vision && <Check size={14} strokeWidth={3} />}
                </span>
              </span>
              <ColorVisionPreview
                vision={vision}
                patternStyle={patternStyles[vision]}
                theme={paletteTheme}
                scheme={resolvedTheme}
              />
            </RadioGroupPrimitive.Item>
          ))}
        </RadioGroup>
      </section>

      <section aria-labelledby={typographyHeadingId} className="space-y-3">
        <div className="flex items-center justify-between pr-4">
          <h2 id={typographyHeadingId} className={PANEL_TITLE}>
            Typography
          </h2>
          <span aria-hidden="true" className={cn(DETAIL_TEXT, "font-medium text-muted-foreground")}>
            Use Runr
          </span>
        </div>
        <div className="divide-y divide-border rounded-xl bg-glass-card ring-1 ring-border backdrop-blur-[2px]">
          <FontControl
            label="Page titles"
            sample="Analytics"
            value={pageTitleFont}
            onChange={setPageTitleFont}
          />
          {!phone && (
            <FontControl
              label="Sidebar labels"
              sample="Overview"
              value={sidebarFont}
              onChange={setSidebarFont}
            />
          )}
          <FontControl
            label="Host initials"
            sample={SAMPLE_HOSTS.map((host) => (
              <IconTile key={host} host={host} colorHosts={SAMPLE_HOSTS} size={28} />
            ))}
            value={hostInitialFont}
            onChange={setHostInitialFont}
          />
        </div>
      </section>

      {!phone && <ShortcutsSection />}
    </div>
  )
}
