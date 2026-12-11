/**
 * Pure helpers for the Error Logs Problem filter picker: query clamping,
 * label key validation, pending-search state, truncation notes and label lookup.
 * DOM-free so vitest tests run directly against it.
 */
import type { ErrorLogFilterState } from "@/lib/error-logs-search"
import type { OptionsState } from "@/lib/options-state"

export const PROBLEM_OPTIONS_LIMIT = 100
export const PROBLEM_SEARCH_MAX = 512
export const MAX_PROBLEM_LABEL_KEYS = 100

const PROBLEM_KEY_RE = /^[0-9a-f]{32}$/
const countFormat = new Intl.NumberFormat()

/** Trims search text and caps it by code points so slicing never splits a surrogate pair. */
export function normalizeProblemSearch(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.length <= PROBLEM_SEARCH_MAX) return trimmed
  return Array.from(trimmed).slice(0, PROBLEM_SEARCH_MAX).join("").trimEnd()
}

function validSortedKeys(keys: readonly string[]): string[] {
  const valid = new Set<string>()
  for (const key of keys) {
    if (PROBLEM_KEY_RE.test(key)) valid.add(key)
  }
  return Array.from(valid).sort()
}

/** Valid, unique, sorted problem keys from both chip lists, capped to the labels endpoint limit.
 *  Include keys fill the cap first, so excluded chips can never push an included one out. */
export function normalizeProblemLabelKeys(
  include: readonly string[],
  exclude: readonly string[] = [],
): string[] {
  const kept = validSortedKeys(include).slice(0, MAX_PROBLEM_LABEL_KEYS)
  const taken = new Set(kept)
  const spare = validSortedKeys(exclude).filter((key) => !taken.has(key))
  return [...kept, ...spare.slice(0, MAX_PROBLEM_LABEL_KEYS - kept.length)].sort()
}

/** The filters the Problem picker loads its options under. Both problem lists are left out:
 *  under `problemsExclude` an excluded problem would drop out of the picker, with no way to
 *  untick it there. */
export function problemOptionFilters(filters: ErrorLogFilterState): ErrorLogFilterState {
  return { ...filters, problems: [], problemsExclude: [] }
}

/**
 * True while the live search text does not yet have a settled answer from the server.
 * An empty base list being refreshed stays false so a Refresh never reads "Searching…".
 */
export function isProblemSearchPending({
  liveQuery,
  dataQuery,
  isError,
  isFetching,
  isPlaceholderData,
}: {
  liveQuery: string
  dataQuery: string | undefined
  isError: boolean
  isFetching: boolean
  isPlaceholderData: boolean
}): boolean {
  if (isError && !isFetching) return false
  if (dataQuery === undefined) return isFetching
  return dataQuery !== liveQuery || (isPlaceholderData && liveQuery !== "")
}

/** Footer note when more problems match on the server than the picker lists. */
export function problemOptionsFooterNote({
  shown,
  total,
  query,
  pending,
  state,
}: {
  shown: number
  total: number
  query: string
  pending: boolean
  state: OptionsState
}): string | undefined {
  if (state !== "ready" || pending || total <= shown) return undefined
  const range = `Showing ${countFormat.format(shown)} of ${countFormat.format(total)}.`
  return query === "" ? `${range} Type to search.` : `${range} Type to narrow.`
}

/** Resolves a problem key to its signature across the label lookup, current options and seen map. */
export function resolveProblemLabel(
  key: string,
  sources: {
    labels: ReadonlyMap<string, string>
    options: ReadonlyMap<string, string>
    seen: ReadonlyMap<string, string>
  },
): string {
  return sources.labels.get(key) ?? sources.options.get(key) ?? sources.seen.get(key) ?? key
}
