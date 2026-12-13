import { standardOverrides, type StandardColors } from "../themes/standard.ts"
import type { ColorTheme, ColorVision, ResolvedTheme } from "./theme"
import type { StatusClass } from "./live-traffic/types"

export const HTTP_CLASSES = ["2xx", "3xx", "4xx", "5xx"] as const
export type HttpClass = (typeof HTTP_CLASSES)[number]
export type MarkPattern =
  | "solid"
  | "rising"
  | "dots"
  | "vertical"
  | "cross"
  | "falling"
  | "horizontal"
  | "hollow"
export type MarkShape = "circle" | "diamond" | "triangle" | "square" | "ring"
export type Mark = { pattern: MarkPattern; shape?: MarkShape; dash?: number[] }

export const strokes = { solid: undefined, dashed: [5, 3], dotted: [1, 3], dashDot: [5, 2, 1, 2] }

function responseMarks(patterned: boolean) {
  const byStatus: Record<StatusClass | "other", Mark> = {
    "2xx": { shape: "circle", pattern: "solid" },
    "3xx": {
      shape: "diamond",
      pattern: patterned ? "rising" : "solid",
      dash: patterned ? strokes.dashed : undefined,
    },
    "4xx": {
      shape: "triangle",
      pattern: patterned ? "dots" : "solid",
      dash: patterned ? strokes.dotted : undefined,
    },
    "5xx": {
      shape: "square",
      pattern: patterned ? "vertical" : "solid",
      dash: patterned ? strokes.dashDot : undefined,
    },
    other: { pattern: "cross", dash: [9, 3] },
    unknown: { shape: "ring", pattern: "hollow" },
  }
  const bySeries: Record<string, Mark> = {
    status2xx: byStatus["2xx"],
    status3xx: byStatus["3xx"],
    status4xx: byStatus["4xx"],
    status5xx: byStatus["5xx"],
    statusOther: byStatus.other,
  }
  return { byStatus, bySeries }
}

export const httpMarks = {
  standard: responseMarks(false),
  colorblind: responseMarks(true),
}

// MapLibre needs sRGB values for the same emerald, sky, amber and red shades as the badges.
export const dataColors = {
  standard: {
    light: {
      "2xx": "#009966",
      "3xx": "#0084D1",
      "4xx": "#E17100",
      "5xx": "#E7000B",
      unknown: "#515C69",
    },
    dark: {
      "2xx": "#00D492",
      "3xx": "#00BCFF",
      "4xx": "#FFB900",
      "5xx": "#FF6467",
      unknown: "#CDD5E0",
    },
  },
  colorblind: {
    light: {
      "2xx": "#005BAB",
      "3xx": "#2E0C61",
      "4xx": "#9A6B00",
      "5xx": "#85182A",
      unknown: "#515C69",
    },
    dark: {
      "2xx": "#58D9FF",
      "3xx": "#9776F2",
      "4xx": "#FFF183",
      "5xx": "#FF8957",
      unknown: "#CDD5E0",
    },
  },
} satisfies Record<ColorVision, Record<ResolvedTheme, Record<StatusClass, string>>>

export const decisionColors = {
  standard: {
    light: {
      ban: "#BF161A",
      captcha: "#924800",
      weight: "10%",
      banTint: "#E7000B",
      captchaTint: "#FE9A00",
    },
    dark: {
      ban: "#FF5255",
      captcha: "#FE9A00",
      weight: "20%",
      banTint: "#F94144",
      captchaTint: "#FE9A00",
    },
  },
  colorblind: {
    light: {
      ban: "#A13700",
      captcha: "#635600",
      weight: "16%",
      banTint: "#FF6400",
      captchaTint: "#FCE300",
    },
    dark: {
      ban: "#FFAC65",
      captcha: "#EDFF62",
      weight: "22%",
      banTint: "#FF6700",
      captchaTint: "#E4F800",
    },
  },
}

const standardTint = { "2xx": "#00BC7D", "3xx": "#00A6F4", "4xx": "#FE9A00", "5xx": "#FB2C36" }
const standardLightText = { "2xx": "#007A55", "3xx": "#0069A8", "4xx": "#973C00", "5xx": "#C10007" }

function variables(vision: ColorVision, scheme: ResolvedTheme, custom?: StandardColors) {
  const colors = dataColors[vision][scheme]
  const decisions = decisionColors[vision][scheme]
  const mark = (status: HttpClass) => custom?.[status]?.color ?? colors[status]
  function chipTint(status: HttpClass) {
    const ink = custom?.[status]
    return (
      ink?.tint ?? ink?.color ?? (vision === "standard" ? standardTint[status] : "currentColor")
    )
  }
  // Small text needs more contrast against its own tint than a chart mark needs against a card.
  function chipText(status: HttpClass) {
    const ink = custom?.[status]
    if (ink) return ink.text ?? ink.color
    const color = colors[status]
    if (vision === "standard") return scheme === "light" ? standardLightText[status] : color
    if (scheme === "light") return `color-mix(in srgb, ${color} 88%, black)`
    if (status === "3xx") return `color-mix(in srgb, ${color} 82%, white)`
    return color
  }
  return {
    "--status-2xx": mark("2xx"),
    "--status-3xx": mark("3xx"),
    "--status-4xx": mark("4xx"),
    "--status-5xx": mark("5xx"),
    "--status-neutral": custom?.neutral ?? colors.unknown,
    "--status-2xx-text": chipText("2xx"),
    "--status-3xx-text": chipText("3xx"),
    "--status-4xx-text": chipText("4xx"),
    "--status-5xx-text": chipText("5xx"),
    "--status-2xx-tint": chipTint("2xx"),
    "--status-3xx-tint": chipTint("3xx"),
    "--status-4xx-tint": chipTint("4xx"),
    "--status-5xx-tint": chipTint("5xx"),
    "--decision-ban": custom?.ban?.color ?? decisions.ban,
    "--decision-captcha": custom?.captcha?.color ?? decisions.captcha,
    "--decision-ban-tint": custom?.ban?.tint ?? custom?.ban?.color ?? decisions.banTint,
    "--decision-captcha-tint":
      custom?.captcha?.tint ?? custom?.captcha?.color ?? decisions.captchaTint,
    "--decision-weight": decisions.weight,
    "--data-success": mark("2xx"),
    "--data-warning": mark("4xx"),
    "--data-error": mark("5xx"),
    "--mark-contrast": scheme === "dark" ? "#000" : "#fff",
    "--severity-end": scheme === "dark" ? "#fff" : "#000",
  }
}

function palette(vision: ColorVision, theme?: ColorTheme) {
  const custom = vision === "standard" && theme ? standardOverrides[theme] : undefined
  const light = variables(vision, "light", custom?.light)
  const dark = variables(vision, "dark", custom?.dark)
  function side(scheme: ResolvedTheme) {
    return {
      customTheme: custom ? theme : undefined,
      id: custom ? `${vision}-${theme}-${scheme}` : `${vision}-${scheme}`,
      scheme,
      variables: scheme === "dark" ? dark : light,
      // The shield carries a white number even on a dark basemap.
      shield: light["--decision-ban"],
    }
  }
  return { light: side("light"), dark: side("dark") }
}

export type VisionPalette = ReturnType<typeof palette>["light"]

export const visionPalettes = {
  standard: palette("standard"),
  colorblind: palette("colorblind"),
}
export const standardThemes: Partial<Record<ColorTheme, ReturnType<typeof palette>>> =
  Object.fromEntries(
    (Object.keys(standardOverrides) as ColorTheme[]).map((theme) => [
      theme,
      palette("standard", theme),
    ]),
  )

export function visionPalette(
  vision: ColorVision,
  theme: ColorTheme | undefined,
  scheme: ResolvedTheme,
) {
  const overrides = vision === "standard" && theme ? standardThemes[theme] : undefined
  return (overrides ?? visionPalettes[vision])[scheme]
}

export function statusColor(status: StatusClass | "other") {
  return status === "unknown" || status === "other"
    ? "var(--status-neutral)"
    : `var(--status-${status})`
}

export const latencyMarks: Record<string, Mark> = {
  avgRequestTime: { pattern: "solid" },
  p50RequestTime: { pattern: "solid", dash: strokes.dashed },
  p95RequestTime: { pattern: "solid", dash: strokes.dotted },
  p99RequestTime: { pattern: "solid", dash: strokes.dashDot },
}
export const geoMarks: Record<string, Mark> = {
  totalEvents: { pattern: "solid" },
  uniqueIps: { pattern: "rising", dash: strokes.dashed },
}

export function decisionMark(type: string) {
  if (type === "ban" || type === "captcha") return type
  return "other"
}

export function decisionColor(type: string) {
  const mark = decisionMark(type)
  return mark === "other" ? "var(--status-neutral)" : `var(--decision-${mark})`
}
