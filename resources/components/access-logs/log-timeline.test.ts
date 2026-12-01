import { describe, expect, it } from "vite-plus/test"
import { zoomEnd } from "./log-timeline"

const at = (time: string) => Date.parse(`2026-11-30T${time}Z`)

describe("zoomEnd", () => {
  const bars = new Set([at("11:00:00"), at("12:00:00"), at("13:00:00")])

  it("stops the moment before the next bar", () => {
    expect(zoomEnd(at("12:00:00"), at("13:00:00"), at("23:59:59.999"), bars)).toBe(
      at("12:59:59.999"),
    )
  })

  it("keeps a range end that cuts the last bar short", () => {
    expect(zoomEnd(at("13:00:00"), at("13:30:00"), at("13:30:00"), bars)).toBe(at("13:30:00"))
  })

  it("keeps a range end that a bar starts on, so lines at that instant stay", () => {
    expect(zoomEnd(at("12:00:00"), at("13:00:00"), at("13:00:00"), bars)).toBe(at("13:00:00"))
  })

  it("never runs past the range's end", () => {
    expect(zoomEnd(at("12:00:00"), at("14:00:00"), at("13:59:59.999"), bars)).toBe(
      at("13:59:59.999"),
    )
  })

  it("gives a zoom to the range's last instant a millisecond", () => {
    expect(zoomEnd(at("13:00:00"), at("13:00:00"), at("13:00:00"), bars)).toBe(at("13:00:00.001"))
  })

  it("has no end for a selection that would end before it starts", () => {
    expect(zoomEnd(at("13:00:00"), at("13:00:00"), at("12:59:59"), bars)).toBeNull()
  })
})
