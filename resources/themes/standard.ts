import type { ColorTheme, ResolvedTheme } from "../lib/theme"
import type { StatusClass } from "../lib/live-traffic/types"

type Hex = `#${string}`
type Ink = { color: Hex; tint?: Hex }
export type StandardColors = Partial<
  Record<Exclude<StatusClass, "unknown">, Ink & { text?: Hex }>
> & {
  ban?: Ink
  captcha?: Ink
  neutral?: Hex
}

// Check badge and shield contrast in both schemes as described in README.md.
export const standardOverrides: Partial<
  Record<ColorTheme, Partial<Record<ResolvedTheme, StandardColors>>>
> = {
  moss: {
    light: {
      "2xx": { color: "#168434", text: "#0A6226" },
      "3xx": { color: "#007EAD", text: "#005C80" },
      "4xx": { color: "#BD7900", text: "#784800" },
      "5xx": { color: "#D43228", text: "#AA201B" },
      ban: { color: "#A5171A", tint: "#F82817" },
      captcha: { color: "#825900", tint: "#FBB400" },
    },
    dark: {
      "2xx": { color: "#50DE79" },
      "3xx": { color: "#41C9F7" },
      "4xx": { color: "#FFCA35" },
      "5xx": { color: "#FF785F" },
      ban: { color: "#FF554C", tint: "#FF301D" },
      captcha: { color: "#FFE466", tint: "#FFBE00" },
    },
  },
  forge: {
    light: {
      "2xx": { color: "#36872B", text: "#25651C" },
      "3xx": { color: "#237CC7", text: "#155B96" },
      "4xx": { color: "#D46B00", text: "#913F00" },
      "5xx": { color: "#D9261D", text: "#A42010" },
      ban: { color: "#A51016", tint: "#F93421" },
      captcha: { color: "#855500", tint: "#FFB000" },
    },
    dark: {
      "2xx": { color: "#70D860" },
      "3xx": { color: "#55B9FF" },
      "4xx": { color: "#FFAC37" },
      "5xx": { color: "#FF7358" },
      ban: { color: "#FF514A", tint: "#FF321B" },
      captcha: { color: "#FFDA56", tint: "#FFB000" },
    },
  },
  night: {
    light: {
      "2xx": { color: "#008D47", text: "#006633" },
      "3xx": { color: "#006AF8", text: "#0349B3" },
      "4xx": { color: "#CE6500", text: "#923700" },
      "5xx": { color: "#EC0022", text: "#B30017" },
      ban: { color: "#B60000", tint: "#FF0014" },
      captcha: { color: "#865900", tint: "#FFC000" },
    },
    dark: {
      "2xx": { color: "#21F47A" },
      "3xx": { color: "#279AFF" },
      "4xx": { color: "#FFE000" },
      "5xx": { color: "#FF465F" },
      ban: { color: "#FF6767", tint: "#FF0015" },
      captcha: { color: "#FFA423", tint: "#FF7D00" },
    },
  },
  glacier: {
    light: {
      "2xx": { color: "#008C76", text: "#006455" },
      "3xx": { color: "#196FDF", text: "#1254B0" },
      "4xx": { color: "#AE7C00", text: "#735000" },
      "5xx": { color: "#D32256", text: "#AB1644" },
      ban: { color: "#B30932", tint: "#E91643" },
      captcha: { color: "#954200", tint: "#FF8B21" },
    },
    dark: {
      "2xx": { color: "#2DDEB5" },
      "3xx": { color: "#66C9FF" },
      "4xx": { color: "#FFDA57" },
      "5xx": { color: "#FF7CA3" },
      ban: { color: "#FF5B76", tint: "#FA1748" },
      captcha: { color: "#FFA353", tint: "#FF8218" },
    },
  },
  dusk: {
    light: {
      "2xx": { color: "#008D80", text: "#006259" },
      "3xx": { color: "#584EDE", text: "#4339AE" },
      "4xx": { color: "#D05E13", text: "#923908" },
      "5xx": { color: "#D31C49", text: "#A41139" },
      ban: { color: "#B00C31", tint: "#FA1040" },
      captcha: { color: "#8C5300", tint: "#FFA200" },
    },
    dark: {
      "2xx": { color: "#46DAC9" },
      "3xx": { color: "#9787FF" },
      "4xx": { color: "#FFA962" },
      "5xx": { color: "#FF6689" },
      ban: { color: "#FF506B", tint: "#FE1041" },
      captcha: { color: "#FFD651", tint: "#FFAD00" },
    },
  },
  lyng: {
    light: {
      "2xx": { color: "#008B5C", text: "#006142" },
      "3xx": { color: "#445FD7", text: "#3046A6" },
      "4xx": { color: "#D45D27", text: "#913708" },
      "5xx": { color: "#CB1462", text: "#9F104F" },
      ban: { color: "#A90935", tint: "#F20A4E" },
      captcha: { color: "#904D00", tint: "#FF971A" },
    },
    dark: {
      "2xx": { color: "#61DBA0" },
      "3xx": { color: "#859FFF" },
      "4xx": { color: "#FFAB80" },
      "5xx": { color: "#FF6EAD" },
      ban: { color: "#FF537B", tint: "#F90047" },
      captcha: { color: "#FFCE55", tint: "#FFA723" },
    },
  },
  storm: {
    light: {
      "2xx": { color: "#138563", text: "#0B6045" },
      "3xx": { color: "#2476B8", text: "#15578A" },
      "4xx": { color: "#B97809", text: "#774905" },
      "5xx": { color: "#D43941", text: "#A21E29" },
      ban: { color: "#AF1A22", tint: "#EF1D2C" },
      captcha: { color: "#875100", tint: "#FBA31C" },
    },
    dark: {
      "2xx": { color: "#41CF9E" },
      "3xx": { color: "#6DBBFF" },
      "4xx": { color: "#F7C154" },
      "5xx": { color: "#FF8179" },
      ban: { color: "#FF5965", tint: "#F52135" },
      captcha: { color: "#FF9F48", tint: "#FF7E21" },
    },
  },
}
