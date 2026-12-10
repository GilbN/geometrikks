import { beforeEach, expect, it, vi } from "vite-plus/test"
import type { MutedScope } from "./muted-ips"

const mocks = vi.hoisted(() => ({
  options: [] as Array<{ queryKey: unknown[]; queryFn: () => Promise<unknown> }>,
  errorLogFilters: undefined as unknown,
  fetchErrorProblem: vi.fn().mockResolvedValue({ key: "k1", lines: 1 }),
  fetchErrorLogRecord: vi.fn().mockResolvedValue({}),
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
vi.mock("./error-log-filters-context", () => ({
  useErrorLogFilters: () => mocks.errorLogFilters,
}))
vi.mock("./api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./api")>()),
  fetchErrorProblem: mocks.fetchErrorProblem,
  fetchErrorLogRecord: mocks.fetchErrorLogRecord,
}))
import { EMPTY_ERROR_LOG_FILTERS } from "./error-logs-search"
import { useDockedErrorProblem, useErrorLogRecord } from "./queries"

const flagged: MutedScope = { flag: true, version: "abc12345", count: 2, chip: "hiding" }

beforeEach(() => {
  mocks.options = []
  mocks.fetchErrorProblem.mockClear()
  mocks.fetchErrorLogRecord.mockClear()
  mocks.errorLogFilters = {
    filters: { ...EMPTY_ERROR_LOG_FILTERS, ips: ["192.0.2.10"], levels: ["error"] },
    muted: flagged,
  }
})

it("asks the line dock's problem count under the Problems dock's key and the Lines filters", async () => {
  // The line dock, then the Problems dock its link opens: one key, so one count and one fetch.
  useDockedErrorProblem("k1")
  useDockedErrorProblem("k1")
  const [lineDock, problemDock] = mocks.options
  expect(lineDock.queryKey).toEqual(problemDock.queryKey)

  const detail = await lineDock.queryFn()
  expect(mocks.fetchErrorProblem).toHaveBeenCalledWith(
    "k1",
    expect.objectContaining({
      clientIpIn: ["192.0.2.10"],
      levelIn: ["error"],
      excludeMutedIps: true,
    }),
  )
  expect(detail).toMatchObject({ lines: 1, countedRange: "24h" })
})

it("asks for an error line by id and time alone", async () => {
  const key = { id: 7, at: "2026-12-01T10:00:00Z" }
  useErrorLogRecord(key)
  const record = mocks.options.at(-1)!
  expect(JSON.stringify(record.queryKey)).not.toContain("24h")
  expect(JSON.stringify(record.queryKey)).not.toContain("excludeMutedIps")
  await record.queryFn()
  expect(mocks.fetchErrorLogRecord).toHaveBeenCalledWith(key)
})
