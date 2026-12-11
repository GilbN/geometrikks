import { describe, expect, it } from "vite-plus/test"
import {
  isProblemSearchPending,
  MAX_PROBLEM_LABEL_KEYS,
  normalizeProblemLabelKeys,
  normalizeProblemSearch,
  PROBLEM_SEARCH_MAX,
  problemOptionFilters,
  problemOptionsFooterNote,
  resolveProblemLabel,
} from "./error-problem-options"
import { EMPTY_ERROR_LOG_FILTERS } from "./error-logs-search"

describe("normalizeProblemSearch", () => {
  it("trims whitespace and caps length by Unicode code points without splitting surrogate pairs", () => {
    expect(normalizeProblemSearch("  upstream timed out  ")).toBe("upstream timed out")
    expect(normalizeProblemSearch("   ")).toBe("")

    // 511 ASCII chars + 1 emoji (2 UTF-16 code units) fits within 512 code points.
    const atLimit = `${"a".repeat(PROBLEM_SEARCH_MAX - 1)}😀`
    expect(normalizeProblemSearch(atLimit)).toBe(atLimit)

    // 511 ASCII chars + 2 emojis slices cleanly after the first emoji (no lone surrogate).
    const overLimit = `${"a".repeat(PROBLEM_SEARCH_MAX - 1)}😀😁`
    const clamped = normalizeProblemSearch(overLimit)
    expect(Array.from(clamped)).toHaveLength(PROBLEM_SEARCH_MAX)
    expect(() => encodeURIComponent(clamped)).not.toThrow()

    // Spaces straddling the 512-code-point boundary are trimmed so client and server queries match.
    const spaced = `${"a".repeat(PROBLEM_SEARCH_MAX - 2)}    tail`
    expect(normalizeProblemSearch(spaced)).toBe("a".repeat(PROBLEM_SEARCH_MAX - 2))
  })
})

describe("normalizeProblemLabelKeys", () => {
  const keyA = "a".repeat(32)
  const keyB = "b".repeat(32)

  it("drops invalid keys, deduplicates, sorts and caps at 100", () => {
    expect(
      normalizeProblemLabelKeys([keyB, "", "short", "A".repeat(32), "a\x00", keyA, keyB]),
    ).toEqual([keyA, keyB])
    const many = Array.from({ length: 120 }, (_, i) => i.toString(16).padStart(32, "0"))
    expect(normalizeProblemLabelKeys(many)).toHaveLength(MAX_PROBLEM_LABEL_KEYS)
  })

  const includeKeys = (count: number) =>
    Array.from({ length: count }, (_, i) => "1" + i.toString(16).padStart(31, "0"))

  it("puts includes first when the union is over the cap", () => {
    // The excluded key sorts before every included key, so sorting the union before the cut
    // would keep it.
    const exclude = ["0".repeat(32)]
    const keys = normalizeProblemLabelKeys(includeKeys(100), exclude)
    expect(keys).toHaveLength(MAX_PROBLEM_LABEL_KEYS)
    expect(keys).not.toContain(exclude[0])
  })

  it("keeps the same keys from an over-cap include list whatever their order", () => {
    const include = includeKeys(101)
    expect(normalizeProblemLabelKeys([...include].reverse())).toEqual(include.slice(0, 100))
  })

  it("gives a key in both lists one slot", () => {
    const include = includeKeys(99)
    // "f..." sorts after every include key, so cutting the exclude list before dropping the
    // overlap would lose it.
    const keys = normalizeProblemLabelKeys(include, [include[0], "f".repeat(32)])
    expect(keys).toEqual([...include, "f".repeat(32)])
  })

  it("covers both lists under the cap", () => {
    expect(normalizeProblemLabelKeys([keyB], [keyA])).toEqual([keyA, keyB])
  })
})

describe("problemOptionFilters", () => {
  it("ignores both problem lists and keeps every other filter", () => {
    const filters = {
      ...EMPTY_ERROR_LOG_FILTERS,
      problems: ["a".repeat(32)],
      problemsExclude: ["b".repeat(32)],
      methodsExclude: ["GET"],
    }
    expect(problemOptionFilters(filters)).toEqual({
      ...filters,
      problems: [],
      problemsExclude: [],
    })
  })
})

describe("isProblemSearchPending", () => {
  it("tracks debounce gaps, placeholder fetches, clears and terminal errors", () => {
    // Settled base list
    expect(
      isProblemSearchPending({
        liveQuery: "",
        dataQuery: "",
        isError: false,
        isFetching: false,
        isPlaceholderData: false,
      }),
    ).toBe(false)

    // Empty base list on Refresh should not read as searching
    expect(
      isProblemSearchPending({
        liveQuery: "",
        dataQuery: "",
        isError: false,
        isFetching: true,
        isPlaceholderData: true,
      }),
    ).toBe(false)

    // Debounce gap after typing before debounce fires
    expect(
      isProblemSearchPending({
        liveQuery: "timeout",
        dataQuery: "",
        isError: false,
        isFetching: false,
        isPlaceholderData: false,
      }),
    ).toBe(true)

    // Placeholder rows while remote query is in flight
    expect(
      isProblemSearchPending({
        liveQuery: "timeout",
        dataQuery: "",
        isError: false,
        isFetching: true,
        isPlaceholderData: true,
      }),
    ).toBe(true)

    // Clearing back to empty while previous search result is still placeholder
    expect(
      isProblemSearchPending({
        liveQuery: "",
        dataQuery: "timeout",
        isError: false,
        isFetching: true,
        isPlaceholderData: true,
      }),
    ).toBe(true)

    // Failed search stops pending once fetching ends
    expect(
      isProblemSearchPending({
        liveQuery: "timeout",
        dataQuery: undefined,
        isError: true,
        isFetching: false,
        isPlaceholderData: false,
      }),
    ).toBe(false)
  })
})

describe("problemOptionsFooterNote", () => {
  it("shows a note only when ready, settled and truncated, matching empty vs active search", () => {
    expect(
      problemOptionsFooterNote({
        shown: 100,
        total: 243,
        query: "",
        pending: false,
        state: "ready",
      }),
    ).toBe("Showing 100 of 243. Type to search.")
    expect(
      problemOptionsFooterNote({
        shown: 100,
        total: 150,
        query: "timeout",
        pending: false,
        state: "ready",
      }),
    ).toBe("Showing 100 of 150. Type to narrow.")
    expect(
      problemOptionsFooterNote({ shown: 40, total: 40, query: "", pending: false, state: "ready" }),
    ).toBeUndefined()
    expect(
      problemOptionsFooterNote({
        shown: 100,
        total: 243,
        query: "",
        pending: true,
        state: "ready",
      }),
    ).toBeUndefined()
    expect(
      problemOptionsFooterNote({
        shown: 100,
        total: 243,
        query: "",
        pending: false,
        state: "failed",
      }),
    ).toBeUndefined()
  })
})

describe("resolveProblemLabel", () => {
  it("prefers label lookup, then current options, then sticky seen map, then raw key", () => {
    const labels = new Map([["k1", "from labels"]])
    const options = new Map([
      ["k1", "from options"],
      ["k2", "from options"],
    ])
    const seen = new Map([
      ["k2", "from seen"],
      ["k3", "from seen"],
    ])
    expect(resolveProblemLabel("k1", { labels, options, seen })).toBe("from labels")
    expect(resolveProblemLabel("k2", { labels, options, seen })).toBe("from options")
    expect(resolveProblemLabel("k3", { labels, options, seen })).toBe("from seen")
    expect(resolveProblemLabel("k4", { labels, options, seen })).toBe("k4")
  })
})
