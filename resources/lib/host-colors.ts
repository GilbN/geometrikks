import { useMemo, useSyncExternalStore } from "react"
import { hostKey } from "./host-icons"

// The saved host's position selects its color. Keep this order across releases.
const colors = [
  {
    standard: "bg-cyan-200 text-cyan-900 dark:bg-cyan-900 dark:text-cyan-200",
    colorblind: "bg-cyan-900 text-white",
  },
  {
    standard: "bg-rose-200 text-rose-900 dark:bg-rose-900 dark:text-rose-200",
    colorblind: "bg-orange-400 text-black",
  },
  {
    standard: "bg-violet-200 text-violet-900 dark:bg-violet-900 dark:text-violet-200",
    colorblind: "bg-purple-800 text-white",
  },
  {
    standard: "bg-amber-200 text-amber-900 dark:bg-amber-900 dark:text-amber-200",
    colorblind: "bg-yellow-400 text-black",
  },
  {
    standard: "bg-emerald-200 text-emerald-900 dark:bg-emerald-900 dark:text-emerald-200",
    colorblind: "bg-green-300 text-black",
  },
  {
    standard: "bg-blue-200 text-blue-900 dark:bg-blue-900 dark:text-blue-200",
    colorblind: "bg-indigo-400 text-black",
  },
  {
    standard: "bg-orange-200 text-orange-900 dark:bg-orange-950 dark:text-orange-200",
    colorblind: "bg-yellow-800 text-white",
  },
  {
    standard: "bg-fuchsia-200 text-fuchsia-900 dark:bg-fuchsia-900 dark:text-fuchsia-200",
    colorblind: "bg-violet-200 text-black",
  },
  {
    standard: "bg-lime-100 text-lime-800 dark:bg-lime-900 dark:text-lime-200",
    colorblind: "bg-yellow-950 text-white",
  },
  {
    standard: "bg-indigo-100 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200",
    colorblind: "bg-blue-950 text-white",
  },
  {
    standard: "bg-slate-100 text-slate-800 dark:bg-slate-950 dark:text-slate-200",
    colorblind: "bg-taupe-400 text-black",
  },
  {
    standard: "bg-teal-100 text-teal-800 dark:bg-teal-950 dark:text-teal-200",
    colorblind: "bg-indigo-300 text-black",
  },
]

const storageKey = "geometrikks-host-colors"
const listeners = new Set<() => void>()
let unsaved: string | undefined

function read() {
  if (unsaved !== undefined) return unsaved
  try {
    return localStorage.getItem(storageKey)
  } catch {
    return undefined
  }
}

function parse(raw: string | null | undefined): readonly string[] {
  if (!raw) return []
  try {
    const hosts: unknown = JSON.parse(raw)
    if (
      Array.isArray(hosts) &&
      hosts.length <= colors.length &&
      hosts.every((host) => typeof host === "string" && host && hostKey(host) === host) &&
      new Set(hosts).size === hosts.length
    )
      return hosts
  } catch {
    // Ignore the whole list. Removing one entry would shift every later color.
  }
  return []
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  const onStorage = (event: StorageEvent) => {
    if (event.key === storageKey || event.key === null) listener()
  }
  window.addEventListener("storage", onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener("storage", onStorage)
  }
}

export function useHostColors() {
  const raw = useSyncExternalStore(subscribe, read)
  return useMemo(() => parse(raw), [raw])
}

export function reserveHostColor(host: string, current: readonly string[]) {
  const key = hostKey(host)
  if (!key || current.length >= colors.length || current.includes(key)) return
  // Sibling tiles can mount together before the provider sees the first reservation.
  const raw = read()
  const hosts = parse(raw)
  if (hosts.length === colors.length || hosts.includes(key)) return
  const next = JSON.stringify([...hosts, key])
  try {
    if (raw === undefined || unsaved !== undefined) unsaved = next
    else localStorage.setItem(storageKey, next)
  } catch {
    unsaved = next
  }
  for (const listener of listeners) listener()
}

export function hostColor(key: string, hosts: readonly string[], preview = false) {
  const index = hosts.indexOf(key)
  if (index >= 0) return colors[index]
  if (preview && hosts.length < colors.length) return colors[hosts.length]
  let hash = 0
  for (const char of key) hash = (Math.imul(31, hash) + char.charCodeAt(0)) >>> 0
  return colors[hash % colors.length]
}
