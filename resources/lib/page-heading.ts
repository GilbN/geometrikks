import { useLayoutEffect, useSyncExternalStore } from "react"

// The page knows which tab is visible even when the URL omits it.
export interface PageHeading {
  subtitle?: string
  tabGuide?: { label: string; url: string }
}

const empty: PageHeading = {}
let heading = empty
const listeners = new Set<() => void>()

function set(next: PageHeading): void {
  heading = next
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function usePublishPageHeading({ subtitle, tabGuide }: PageHeading): void {
  useLayoutEffect(() => {
    const current = { subtitle, tabGuide }
    set(current)
    return () => {
      if (heading === current) set(empty)
    }
  }, [subtitle, tabGuide])
}

export function usePageHeading(): PageHeading {
  return useSyncExternalStore(subscribe, () => heading)
}
