import { expect, it, vi } from "vite-plus/test"

const mocks = vi.hoisted(() => ({
  options: [] as Array<{
    queryKey: unknown[]
    placeholderData?: (previous: unknown, previousQuery?: { queryKey: unknown[] }) => unknown
  }>,
}))
vi.mock("@tanstack/react-query", () => ({
  useQuery: (options: (typeof mocks.options)[number]) => {
    mocks.options.push(options)
    return { data: undefined }
  },
  useMutation: vi.fn(),
  useQueryClient: vi.fn(),
  keepPreviousData: (previous: unknown) => previous,
}))
const timeRange = vi.hoisted(() => ({
  range: "24h",
  customRange: null,
  refetchInterval: 30_000,
  lastRefresh: 1,
}))
vi.mock("./time-range-context", () => ({
  useTimeRange: () => timeRange,
}))
import { DEFAULT_MUTED_SCOPE } from "./muted-ips"
import { errorLogFilterFields, useErrorLogFacets, useErrorProblems } from "./queries"
import { EMPTY_ERROR_LOG_FILTERS } from "./error-logs-search"

it("keeps a picker's problems apart from a table page that asks for the same rows", () => {
  const request = {
    filters: errorLogFilterFields(EMPTY_ERROR_LOG_FILTERS),
    currentPage: 1,
    pageSize: 100,
    orderBy: "lines" as const,
    muted: DEFAULT_MUTED_SCOPE,
  }
  useErrorProblems(request)
  const table = mocks.options.at(-1)!.queryKey
  useErrorProblems({ ...request, holdWhenFailed: true })
  const picker = mocks.options.at(-1)!.queryKey
  expect(picker).not.toEqual(table)
})

it("asks for fresh filter values after Refresh", () => {
  useErrorLogFacets()
  const before = mocks.options.at(-1)!.queryKey
  timeRange.lastRefresh = 2
  useErrorLogFacets()
  const after = mocks.options.at(-1)!.queryKey
  timeRange.lastRefresh = 1
  expect(after).not.toEqual(before)
})

it("keeps the filter values on screen through a Refresh, not through a range change", () => {
  useErrorLogFacets()
  const before = mocks.options.at(-1)!.queryKey
  const shown = { levels: ["error"], hosts: [], servers: [], upstreams: [] }
  timeRange.lastRefresh = 2
  useErrorLogFacets()
  const afterRefresh = mocks.options.at(-1)!
  timeRange.range = "7d"
  useErrorLogFacets()
  const afterRangeChange = mocks.options.at(-1)!
  timeRange.lastRefresh = 1
  timeRange.range = "24h"
  expect(afterRefresh.placeholderData?.(shown, { queryKey: before })).toBe(shown)
  expect(afterRangeChange.placeholderData?.(shown, { queryKey: before })).toBeUndefined()
})
