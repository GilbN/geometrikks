import { useSyncExternalStore } from "react"
import revision from "./host-icon-revision.json"

const PREFIX = "geometrikks-host-icon:"
const listeners = new Set<() => void>()
let snapshot: ReadonlyMap<string, string> | undefined

export const hostKey = (host: string) => host.trim().toLowerCase()
export const isLogoId = (id: string) => /^[a-z0-9][a-z0-9-]{0,99}$/.test(id)
export const isChoice = (value: string) =>
  isLogoId(value) ||
  (value.length <= 65536 &&
    /^data:image\/(?:png;base64,iVBORw0KGgo|webp;base64,UklGR)[a-zA-Z0-9+/]+={0,2}$/.test(value))
export const logoUrl = (id: string) =>
  isLogoId(id) ? `/static/host-icons/${id}.webp?v=${revision}` : isChoice(id) ? id : undefined

function choices() {
  if (snapshot) return snapshot
  const saved = new Map<string, string>()
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const key = localStorage.key(index)
      if (!key?.startsWith(PREFIX)) continue
      const value = localStorage.getItem(key)
      const host = hostKey(key.slice(PREFIX.length))
      if (host && key === PREFIX + host && value && isChoice(value)) saved.set(host, value)
    }
  } catch {
    /* Private windows can deny access to storage. */
  }
  snapshot = saved
  return saved
}

function notify() {
  snapshot = undefined
  for (const listener of listeners) listener()
}
function storageChanged(event: StorageEvent) {
  if (event.key === null || event.key.startsWith(PREFIX)) notify()
}
function subscribe(listener: () => void) {
  if (!listeners.size) {
    snapshot = undefined
    window.addEventListener("storage", storageChanged)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (!listeners.size) {
      window.removeEventListener("storage", storageChanged)
      snapshot = undefined
    }
  }
}

export function useHostChoices() {
  return useSyncExternalStore(subscribe, choices)
}

export function useHostChoice(host: string) {
  return useSyncExternalStore(subscribe, () => choices().get(hostKey(host)))
}

export function saveChoice(host: string, value: string | undefined, expected: string | undefined) {
  const key = PREFIX + hostKey(host)
  if (!hostKey(host) || (value !== undefined && !isChoice(value)))
    throw new Error("Invalid host icon")
  const current = localStorage.getItem(key)
  if ((current && isChoice(current) ? current : undefined) !== expected) {
    notify()
    return false
  }
  if (value === undefined) localStorage.removeItem(key)
  else localStorage.setItem(key, value)
  notify()
  return true
}

export function onExternalChoice(host: string, invalidate: () => void) {
  function changed(event: StorageEvent) {
    if (event.key === null || event.key === PREFIX + hostKey(host)) invalidate()
  }
  window.addEventListener("storage", changed)
  return () => window.removeEventListener("storage", changed)
}

export function hostSummary(hosts: string[], saved: ReadonlyMap<string, string>) {
  const logos = hosts.filter((host) => saved.has(host)).length
  const letters = hosts.length - logos
  return `${logos} ${logos === 1 ? "logo" : "logos"} · ${letters} ${letters === 1 ? "initial" : "initials"}`
}

export function hostList(saved: ReadonlyMap<string, string>, hosts: string[] = []) {
  return [...new Set([...saved.keys()].sort().concat(hosts.map(hostKey).filter(Boolean)))]
}
