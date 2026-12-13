import { describe, expect, it } from "vite-plus/test"
import {
  HTTP_CLASSES,
  dataColors,
  decisionColor,
  decisionColors,
  httpMarks,
  visionPalettes,
} from "./color-vision"
import { parseColorVision, parsePatternStyle, VISION_OPTIONS } from "./theme"

describe("Color vision", () => {
  it("keeps the four status hues in response order", () => {
    expect(
      VISION_OPTIONS.flatMap((vision) =>
        (["light", "dark"] as const).map((scheme) =>
          HTTP_CLASSES.map((status) => dataColors[vision][scheme][status]),
        ),
      ),
    ).toEqual([
      ["#009966", "#0084D1", "#E17100", "#E7000B"],
      ["#00D492", "#00BCFF", "#FFB900", "#FF6467"],
      ["#005BAB", "#2E0C61", "#9A6B00", "#85182A"],
      ["#58D9FF", "#9776F2", "#FFF183", "#FF8957"],
    ])
    expect(HTTP_CLASSES.map((key) => httpMarks.solid.byStatus[key].shape)).toEqual([
      "circle",
      "diamond",
      "triangle",
      "square",
    ])
  })
  it("defaults to patterns only for Colorblind friendly when the preference is missing or invalid", () => {
    for (const value of [null, "invalid"]) {
      expect(parsePatternStyle("standard", value)).toBe("solid")
      expect(parsePatternStyle("colorblind", value)).toBe("patterned")
    }
  })
  it("pairs HTTP fills with matching line styles", () => {
    for (const key of HTTP_CLASSES) {
      expect(httpMarks.solid.byStatus[key].pattern).toBe("solid")
      expect(httpMarks.solid.bySeries[`status${key}`].dash).toBeUndefined()
    }
    expect(HTTP_CLASSES.map((key) => httpMarks.patterned.byStatus[key].pattern)).toEqual([
      "solid",
      "rising",
      "dots",
      "vertical",
    ])
  })
  it("distinguishes CrowdSec decisions from HTTP errors in both palettes", () => {
    for (const vision of VISION_OPTIONS)
      for (const scheme of ["light", "dark"] as const) {
        const vars = visionPalettes[vision][scheme].variables
        for (const [type, code] of [
          ["ban", "5xx"],
          ["captcha", "4xx"],
        ] as const) {
          expect(decisionColor(type)).toBe(`var(--decision-${type})`)
          expect(vars[`--decision-${type}`]).toBe(decisionColors[vision][scheme][type])
          expect(vars[`--decision-${type}`]).not.toBe(vars[`--status-${code}-text`])
        }
      }
    expect(decisionColor("custom")).toBe("var(--status-neutral)")
  })
  it("uses HTTP colors for success, warning and error data", () => {
    for (const vision of VISION_OPTIONS)
      for (const { variables: vars } of Object.values(visionPalettes[vision])) {
        expect(vars["--data-success"]).toBe(vars["--status-2xx"])
        expect(vars["--data-warning"]).toBe(vars["--status-4xx"])
        expect(vars["--data-error"]).toBe(vars["--status-5xx"])
      }
  })
  it("falls back to Standard for unrecognized settings", () => {
    for (const value of [null, "", "constructor", "Colorblind", "unknown"])
      expect(parseColorVision(value)).toBe("standard")
    expect(parseColorVision("colorblind")).toBe("colorblind")
  })
})
