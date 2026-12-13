import { expect, it, vi } from "vite-plus/test"

const mocks = vi.hoisted(() => ({
  options: [] as Array<{
    queryKey: unknown[]
    enabled?: boolean
    staleTime?: number
    refetchInterval?: unknown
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
import {
  errorLogFilterFields,
  useErrorLogFacets,
  useErrorProblemLabels,
  useErrorProblemOptions,
  useErrorProblems,
} from "./queries"
import { EMPTY_ERROR_LOG_FILTERS } from "./error-logs-search"

it("uses separate query keys for the Problems table and the Problem picker options", () => {
  const filters = errorLogFilterFields(EMPTY_ERROR_LOG_FILTERS)
  useErrorProblems({
    filters,
    currentPage: 1,
    pageSize: 100,
    orderBy: "lines",
    muted: DEFAULT_MUTED_SCOPE,
  })
  const table = mocks.options.at(-1)!.queryKey
  useErrorProblemOptions({
    filters,
    q: "",
    muted: DEFAULT_MUTED_SCOPE,
  })
  const picker = mocks.options.at(-1)!.queryKey
  expect(picker[1]).toBe("problem-options")
  expect(table[1]).toBe("problems")
  expect(picker).not.toEqual(table)
})

it("keeps problem options on screen across q changes and Refresh, not across scope changes", () => {
  const filters = errorLogFilterFields(EMPTY_ERROR_LOG_FILTERS)
  const shown = { items: [{ key: "a".repeat(32), signature: "boom", lines: 3 }], total: 1, q: "" }
  useErrorProblemOptions({ filters, q: "", muted: DEFAULT_MUTED_SCOPE })
  const baseKey = mocks.options.at(-1)!.queryKey

  useErrorProblemOptions({ filters, q: "boom", muted: DEFAULT_MUTED_SCOPE })
  const afterSearch = mocks.options.at(-1)!
  expect(afterSearch.placeholderData?.(shown, { queryKey: baseKey })).toBe(shown)

  timeRange.lastRefresh = 2
  useErrorProblemOptions({ filters, q: "", muted: DEFAULT_MUTED_SCOPE })
  const afterRefresh = mocks.options.at(-1)!
  expect(afterRefresh.placeholderData?.(shown, { queryKey: baseKey })).toBe(shown)

  timeRange.range = "7d"
  useErrorProblemOptions({ filters, q: "", muted: DEFAULT_MUTED_SCOPE })
  const afterRangeChange = mocks.options.at(-1)!
  expect(afterRangeChange.placeholderData?.(shown, { queryKey: baseKey })).toBeUndefined()

  timeRange.lastRefresh = 1
  timeRange.range = "24h"
})

it("sorts, deduplicates and filters problem label keys with infinite stale time", () => {
  const keyA = "a".repeat(32)
  const keyB = "b".repeat(32)
  useErrorProblemLabels([keyB, "bad-key", keyA, keyB])
  const call = mocks.options.at(-1)!
  expect(call.queryKey).toEqual(["error-logs", "problem-labels", [keyA, keyB]])
  expect(call.enabled).toBe(true)
  expect(call.staleTime).toBe(Infinity)

  useErrorProblemLabels(["not-hex"])
  expect(mocks.options.at(-1)!.enabled).toBe(false)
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
  const shown = {
    levels: ["error"],
    hosts: [],
    serverNames: [],
    servers: [],
    upstreams: [],
    logFormats: ["nginx"],
    contexts: [],
    countries: [],
    cities: [],
    asns: [],
  }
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

it("maps every error log exclude to its NotIn field", () => {
  const fields = errorLogFilterFields({
    ...EMPTY_ERROR_LOG_FILTERS,
    problemsExclude: ["k"],
    methodsExclude: ["GET"],
    httpVersionsExclude: ["HTTP/1.1"],
    connectionsExclude: [7],
    countryCodesExclude: ["NO"],
    citiesExclude: ["Oslo"],
  })
  expect(fields).toMatchObject({
    problemKeyNotIn: ["k"],
    methodNotIn: ["GET"],
    httpVersionNotIn: ["HTTP/1.1"],
    connectionNotIn: [7],
    countryCodeNotIn: ["NO"],
    cityNotIn: ["Oslo"],
  })
})

it("keys the problem labels query on both problem lists", () => {
  useErrorProblemLabels(["b".repeat(32)], ["a".repeat(32)])
  const queryKey = JSON.stringify(mocks.options.at(-1)!.queryKey)
  expect(queryKey).toContain("a".repeat(32))
  expect(queryKey).toContain("b".repeat(32))
})
