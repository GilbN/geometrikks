import { describe, expect, it } from "vite-plus/test"

import { problemMenuItems } from "./problem-actions"

const problem = {
  signature: "upstream timed out",
  latestRawLine: "2026/12/03 21:42:18 [error] upstream timed out",
  hosts: [{ value: "app.example.com", lines: 4 }],
  upstreams: [{ value: "http://192.0.2.10:8080", lines: 4 }],
}

describe("problemMenuItems", () => {
  it("offers both copies and both filters for a problem with a host and an upstream", () => {
    expect(problemMenuItems(problem)).toEqual([
      { kind: "copySignature", label: "Copy signature", text: "upstream timed out" },
      {
        kind: "copyLatestLine",
        label: "Copy latest line",
        text: "2026/12/03 21:42:18 [error] upstream timed out",
      },
      { kind: "filterHost", label: "Filter Lines to this host", value: "app.example.com" },
      {
        kind: "filterUpstream",
        label: "Filter Lines to this upstream",
        value: "http://192.0.2.10:8080",
      },
    ])
  })

  it("leaves out the host and upstream filters for a problem without them", () => {
    expect(
      problemMenuItems({ ...problem, hosts: [], upstreams: [] }).map((item) => item.kind),
    ).toEqual(["copySignature", "copyLatestLine"])
  })

  it("leaves out the latest line copy when the range has no line", () => {
    expect(problemMenuItems({ ...problem, latestRawLine: null }).map((item) => item.kind)).toEqual([
      "copySignature",
      "filterHost",
      "filterUpstream",
    ])
  })
})
