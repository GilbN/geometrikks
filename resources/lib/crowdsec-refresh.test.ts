import { QueryClient, QueryObserver } from "@tanstack/react-query"
import { describe, expect, it } from "vite-plus/test"
import { refreshCrowdsecAfterWrite } from "./crowdsec-refresh"

describe("refreshCrowdsecAfterWrite", () => {
  it("waits for the stats but not for alerts per day", async () => {
    const queryClient = new QueryClient()
    let statsFetches = 0
    const observers = [
      new QueryObserver(queryClient, {
        queryKey: ["crowdsec", "stats"],
        queryFn: () => ++statsFetches,
      }),
      new QueryObserver(queryClient, {
        queryKey: ["crowdsec", "alerts-per-day", 7],
        queryFn: () => new Promise<number>(() => {}),
      }),
    ]
    const unsubscribers = observers.map((observer) => observer.subscribe(() => {}))
    await queryClient.refetchQueries({ queryKey: ["crowdsec", "stats"] })

    await refreshCrowdsecAfterWrite(queryClient)

    expect(statsFetches).toBe(2)
    expect(queryClient.isFetching({ queryKey: ["crowdsec", "alerts-per-day"] })).toBe(1)
    unsubscribers.forEach((unsubscribe) => unsubscribe())
    queryClient.clear()
  })

  it("refreshes a whole day of alerts, its cut-off check and its scenario counts without waiting", async () => {
    const queryClient = new QueryClient()
    const window = { fromTimestamp: "2026-11-26T23:00:00.000Z" }
    const slowNames = ["alerts", "alerts-probe", "alert-scenarios"]
    const fetches = new Map<string, number>()
    // The first fetch answers, so the cache is fresh; any later one never does.
    const slow = (name: string) => () => {
      const count = (fetches.get(name) ?? 0) + 1
      fetches.set(name, count)
      return count === 1 ? Promise.resolve(count) : new Promise<number>(() => {})
    }
    const observers = [
      new QueryObserver(queryClient, { queryKey: ["crowdsec", "stats"], queryFn: () => 1 }),
      ...slowNames.map(
        (name) =>
          new QueryObserver(queryClient, {
            queryKey: ["crowdsec", name, window],
            queryFn: slow(name),
          }),
      ),
    ]
    const unsubscribers = observers.map((observer) => observer.subscribe(() => {}))
    await queryClient.refetchQueries({ queryKey: ["crowdsec"] })
    const before = new Map(fetches)

    await refreshCrowdsecAfterWrite(queryClient)

    for (const name of slowNames) {
      expect(fetches.get(name)).toBe((before.get(name) ?? 0) + 1)
      expect(queryClient.isFetching({ queryKey: ["crowdsec", name] })).toBe(1)
    }
    unsubscribers.forEach((unsubscribe) => unsubscribe())
    queryClient.clear()
  })
})
