import { afterEach, describe, expect, it, vi } from "vite-plus/test"
import { createMemoryHistory } from "@tanstack/react-router"
import { createRecordReturns, recordReturnFrom } from "./record-return"

function setUp() {
  const history = createMemoryHistory({ initialEntries: ["/access-logs"] })
  const returns = createRecordReturns(history)
  const stop = returns.start()
  const fromRecord = () => returns.resolve(history.location.state.fromRecord)
  // A record, then the inspector opened from it.
  history.push("/access-logs?record=3&at=t3")
  history.push("/access-logs?inspect=1.2.3.4", {
    fromRecord: recordReturnFrom(history.location, "Request #3"),
  })
  return { history, returns, fromRecord, stop }
}

describe("the inspector's link back to a record", () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it("names the record below the inspector", () => {
    const { fromRecord } = setUp()
    expect(fromRecord()?.label).toBe("Request #3")
  })

  it("survives a replace without state, such as sorting the table", () => {
    const { history, fromRecord } = setUp()
    history.replace("/access-logs?inspect=1.2.3.4&sort=bytes")
    expect(history.location.state.fromRecord?.label).toBe("Request #3")
    expect(fromRecord()?.label).toBe("Request #3")
  })

  it("is dropped by a push, whose entry below is the inspector", () => {
    const { history, fromRecord } = setUp()
    history.push("/analytics?inspect=1.2.3.4")
    expect(fromRecord()).toBeUndefined()
  })

  it("goes away once another record takes the record's entry", async () => {
    const { history, fromRecord } = setUp()
    history.back()
    await new Promise((resolve) => setTimeout(resolve))
    history.replace("/access-logs?record=4&at=t4")
    history.forward()
    await new Promise((resolve) => setTimeout(resolve))
    expect(history.location.search).toContain("inspect=")
    expect(fromRecord()).toBeUndefined()
  })

  it("stays when the record's entry is replaced with the same record", async () => {
    const { history, fromRecord } = setUp()
    history.back()
    await new Promise((resolve) => setTimeout(resolve))
    history.replace("/access-logs?record=3&at=t3&sort=bytes")
    history.forward()
    await new Promise((resolve) => setTimeout(resolve))
    expect(fromRecord()?.label).toBe("Request #3")
  })

  it("comes back once the record's entry shows that record again", async () => {
    const { history, fromRecord } = setUp()
    history.back()
    await new Promise((resolve) => setTimeout(resolve))
    history.replace("/access-logs?record=4&at=t4")
    history.replace("/access-logs?record=3&at=t3")
    history.forward()
    await new Promise((resolve) => setTimeout(resolve))
    expect(fromRecord()?.label).toBe("Request #3")
  })

  it("stays gone however many replaces follow", async () => {
    const { history, fromRecord } = setUp()
    history.back()
    await new Promise((resolve) => setTimeout(resolve))
    history.replace("/access-logs?record=1&at=t1")
    for (let page = 2; page < 300; page++)
      history.replace(`/access-logs?record=1&at=t1&page=${page}`)
    history.forward()
    await new Promise((resolve) => setTimeout(resolve))
    expect(fromRecord()).toBeUndefined()
  })

  it("drops a stale link from its entry, so a reload does not bring it back", async () => {
    const { history } = setUp()
    history.back()
    await new Promise((resolve) => setTimeout(resolve))
    history.replace("/access-logs?record=4&at=t4")
    history.forward()
    await new Promise((resolve) => setTimeout(resolve))
    expect(history.location.search).toContain("inspect=")
    expect(history.location.state.fromRecord).toBeUndefined()
  })

  it("remembers a changed record entry across a reload", async () => {
    const stored = new Map<string, string>()
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    })
    const { history, stop } = setUp()
    history.back()
    await new Promise((resolve) => setTimeout(resolve))
    history.replace("/access-logs?record=4&at=t4")
    // A reload starts a new provider on the same history.
    stop()
    const reloaded = createRecordReturns(history)
    history.forward()
    await new Promise((resolve) => setTimeout(resolve))
    expect(reloaded.resolve(history.location.state.fromRecord)).toBeUndefined()
  })
})
