import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vite-plus/test"

import { ClientIpHint } from "./line-dock"

describe("ClientIpHint", () => {
  it("tells where a line's client IP comes from before a ban or report", () => {
    const html = renderToStaticMarkup(createElement(ClientIpHint, { clientIp: "198.51.100.23" }))
    expect(html).toContain(
      "This IP comes from the error line. Check it against the matched access request before you ban or report it.",
    )
  })

  it("shows nothing for a line without a client", () => {
    expect(renderToStaticMarkup(createElement(ClientIpHint, { clientIp: null }))).toBe("")
  })
})
