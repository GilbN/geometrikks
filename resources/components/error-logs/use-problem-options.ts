/**
 * Remote-searched options and chip labels for the Error Logs Problem filter picker.
 * Options load on demand from /problems/options; selected chip labels resolve
 * independently from /problems/labels so deep links never scan the hypertable.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useErrorLogFilters } from "@/lib/error-log-filters-context"
import {
  isProblemSearchPending,
  normalizeProblemSearch,
  PROBLEM_OPTIONS_LIMIT,
  problemOptionFilters,
  problemOptionsFooterNote,
  resolveProblemLabel,
} from "@/lib/error-problem-options"
import { optionsState, type PickerStatus } from "@/lib/options-state"
import { errorLogFilterFields, useErrorProblemLabels, useErrorProblemOptions } from "@/lib/queries"

const OPTIONS_FAILED = "Could not load the options."
const SEARCH_DEBOUNCE_MS = 200

/** Matching problems for the Problem filter picker, busiest first, with signature labels. */
export function useProblemOptions(enabled: boolean) {
  const { filters, muted } = useErrorLogFilters()
  const [rawSearch, setRawSearch] = useState("")
  const [debouncedQuery, setDebouncedQuery] = useState("")
  const liveQuery = normalizeProblemSearch(rawSearch)

  // Clear immediately without waiting out the debounce timer, so clearing and
  // retyping within the delay cannot briefly send the previous query again.
  useEffect(() => {
    if (liveQuery === "") {
      setDebouncedQuery("")
      return
    }
    const timer = setTimeout(() => setDebouncedQuery(liveQuery), SEARCH_DEBOUNCE_MS)
    return () => clearTimeout(timer)
  }, [liveQuery])

  const filterFields = useMemo(() => errorLogFilterFields(problemOptionFilters(filters)), [filters])
  const optionsQuery = useErrorProblemOptions({
    filters: filterFields,
    q: debouncedQuery,
    limit: PROBLEM_OPTIONS_LIMIT,
    muted,
    enabled,
  })
  const labelsQuery = useErrorProblemLabels(filters.problems, filters.problemsExclude)

  // Remember seen key -> signature pairs so picking a searched quiet problem
  // keeps its signature on the chip when Base UI clears the search input.
  const seenRef = useRef(new Map<string, string>())
  useEffect(() => {
    for (const item of optionsQuery.data?.items ?? []) {
      seenRef.current.set(item.key, item.signature)
    }
    for (const item of labelsQuery.data ?? []) {
      seenRef.current.set(item.key, item.signature)
    }
  }, [optionsQuery.data, labelsQuery.data])

  const {
    data,
    isError,
    isFetching,
    isPaused,
    isStale,
    isPlaceholderData,
    errorUpdatedAt,
    refetch,
  } = optionsQuery
  const labelsData = labelsQuery.data
  const setSearch = useCallback((value: string) => setRawSearch(value), [])

  return useMemo(() => {
    const optionsMap = new Map(data?.items.map((problem) => [problem.key, problem.signature]))
    const labelsMap = new Map(labelsData?.map((problem) => [problem.key, problem.signature]))
    const pending = isProblemSearchPending({
      liveQuery,
      dataQuery: data?.q,
      isError,
      isFetching,
      isPlaceholderData,
    })
    // A failed search for a different q must report failed instead of ready over older rows.
    const hasData = Boolean(data) && (!isError || data?.q === liveQuery)
    const state = optionsState({
      hasData,
      isError,
      isFetching,
      isPaused,
      errorUpdatedAt,
    })
    const status: PickerStatus = {
      state,
      errorText: OPTIONS_FAILED,
      searching: pending,
    }
    const footerNote = problemOptionsFooterNote({
      shown: data?.items.length ?? 0,
      total: data?.total ?? 0,
      query: data?.q ?? "",
      pending,
      state,
    })
    return {
      keys: data?.items.map((problem) => problem.key) ?? [],
      label: (key: string) =>
        resolveProblemLabel(key, { labels: labelsMap, options: optionsMap, seen: seenRef.current }),
      status,
      footerNote,
      emptyText: liveQuery ? "No matches" : "No problems",
      setSearch,
      isBaseQuery: debouncedQuery === "",
      isError,
      isStale,
      isFetching,
      retry: () => void refetch({ cancelRefetch: false }),
    }
  }, [
    data,
    labelsData,
    liveQuery,
    debouncedQuery,
    isError,
    isFetching,
    isPaused,
    isStale,
    isPlaceholderData,
    errorUpdatedAt,
    refetch,
    setSearch,
  ])
}
