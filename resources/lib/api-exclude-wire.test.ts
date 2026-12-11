import { beforeEach, expect, it, vi } from "vite-plus/test"
import { api, fetchAccessLogs } from "./api"

const window = { fromTimestamp: "2026-01-01T00:00:00Z", toTimestamp: "2026-01-02T00:00:00Z" }

beforeEach(() => {
  vi.restoreAllMocks()
})

it("fetchAccessLogs sends every access log exclude", async () => {
  const get = vi.spyOn(api, "get").mockResolvedValue({ data: {} })
  await fetchAccessLogs({
    ...window,
    methodNotIn: ["GET"],
    statusNotIn: [101, 0],
    logFormatNotIn: ["nginx"],
    countryCodeNotIn: ["NO"],
    cityNotIn: ["Oslo"],
  })
  const { params } = get.mock.calls[0][1] as { params: Record<string, unknown> }
  expect(params).toMatchObject({
    methodNotIn: ["GET"],
    statusNotIn: [101, 0],
    logFormatNotIn: ["nginx"],
    countryCodeNotIn: ["NO"],
    cityNotIn: ["Oslo"],
  })
})
