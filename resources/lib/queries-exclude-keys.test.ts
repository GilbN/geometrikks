import { beforeEach, expect, it, vi } from "vite-plus/test"

const mocks = vi.hoisted(() => ({
  options: [] as Array<{ queryKey: unknown[]; queryFn: () => unknown }>,
  fetchAccessLogs: vi.fn().mockResolvedValue({}),
  fetchAccessLogDebug: vi.fn().mockResolvedValue({}),
}))
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: (typeof mocks.options)[number]) => {
    mocks.options.push(options)
    return { data: undefined, isPlaceholderData: false }
  },
  useMutation: vi.fn(),
  useQueryClient: vi.fn(),
  keepPreviousData: (previous: unknown) => previous,
}))
vi.mock("./time-range-context", () => ({
  useTimeRange: () => ({
    range: "24h",
    customRange: null,
    granularity: "hourly",
    refetchInterval: false,
    lastRefresh: 1,
  }),
}))
vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  fetchAccessLogs: mocks.fetchAccessLogs,
  fetchAccessLogDebug: mocks.fetchAccessLogDebug,
}))
import {
  useAccessLogDebug,
  useAccessLogs,
  type UseAccessLogDebugOptions,
  type UseAccessLogsOptions,
} from "./queries"

beforeEach(() => {
  mocks.options = []
  mocks.fetchAccessLogs.mockClear()
  mocks.fetchAccessLogDebug.mockClear()
})

const accessLogExcludes: Array<[keyof UseAccessLogsOptions, unknown, unknown]> = [
  ["methodNotIn", "GET", "POST"],
  ["statusNotIn", 101, 0],
  ["logFormatNotIn", "nginx", "traefik-json"],
  ["countryCodeNotIn", "NO", "SE"],
  ["cityNotIn", "Oslo", "Bergen"],
]

it.each(accessLogExcludes)("useAccessLogs keys and sends %s", async (option, first, second) => {
  useAccessLogs({ [option]: [first] })
  const firstOptions = mocks.options.at(-1)!
  useAccessLogs({ [option]: [second] })
  const secondOptions = mocks.options.at(-1)!
  expect(JSON.stringify(firstOptions.queryKey)).not.toEqual(JSON.stringify(secondOptions.queryKey))
  await firstOptions.queryFn()
  expect(mocks.fetchAccessLogs).toHaveBeenCalledWith(expect.objectContaining({ [option]: [first] }))
})

const debugExcludes: Array<[keyof UseAccessLogDebugOptions, string, string]> = [
  ["countryCodeNotIn", "NO", "SE"],
  ["cityNotIn", "Oslo", "Bergen"],
]

it.each(debugExcludes)("useAccessLogDebug keys and sends %s", async (option, first, second) => {
  useAccessLogDebug({ [option]: [first] })
  const firstOptions = mocks.options.at(-1)!
  useAccessLogDebug({ [option]: [second] })
  const secondOptions = mocks.options.at(-1)!
  expect(JSON.stringify(firstOptions.queryKey)).not.toEqual(JSON.stringify(secondOptions.queryKey))
  await firstOptions.queryFn()
  expect(mocks.fetchAccessLogDebug).toHaveBeenCalledWith(
    expect.objectContaining({ [option]: [first] }),
  )
})
