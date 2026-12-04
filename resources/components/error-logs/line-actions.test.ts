import { describe, expect, it } from "vite-plus/test"

import { lineMenuItems } from "./line-actions"

const line = {
  message: "upstream timed out while reading response header from upstream",
  rawLine: "2026/12/03 21:42:18 [error] 2741#2741: *89133 upstream timed out",
  clientIp: "192.0.2.10",
}

describe("lineMenuItems", () => {
  it("offers both copies, then the map and the IP actions for a line with a client", () => {
    expect(lineMenuItems(line)).toEqual([
      { kind: "copyRawLine", label: "Copy raw line", text: line.rawLine },
      { kind: "copyMessage", label: "Copy message", text: line.message },
      { kind: "separator" },
      { kind: "showOnMap", label: "Show on map", ip: "192.0.2.10" },
      { kind: "ipActions", ip: "192.0.2.10" },
    ])
  })

  it("offers only the copies for a line without a client", () => {
    expect(lineMenuItems({ ...line, clientIp: null })).toEqual([
      { kind: "copyRawLine", label: "Copy raw line", text: line.rawLine },
      { kind: "copyMessage", label: "Copy message", text: line.message },
    ])
  })
})
