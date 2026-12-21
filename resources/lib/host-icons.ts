import revision from "./host-icon-revision.json"
import pairs from "./host-icon-pairs.json"
import type { ResolvedTheme } from "./theme"

const variants = new Map<string, { id: string; light: string; dark: string; label: string }>()
for (const [id, light, dark, label = id] of pairs) {
  const pair = { id, light, dark, label }
  for (const slug of [id, light, dark]) variants.set(slug, pair)
}

export const logoPair = (id: string) => variants.get(id)
export function sameIcon(a?: string, b?: string) {
  return a === b || (!!a && !!b && (variants.get(a)?.id ?? a) === (variants.get(b)?.id ?? b))
}

export const hostKey = (host: string) => host.trim().toLowerCase()
export const INITIAL_CHARACTERS = Array.from("ABCDEFGHIJKLMNOPQRSTUVWXYZÆØÅ0123456789")
export function customInitial(choice?: string) {
  if (!choice?.startsWith("initial:")) return
  const character = choice.slice("initial:".length)
  return INITIAL_CHARACTERS.includes(character) ? character : undefined
}
export function generatedInitial(host: string) {
  return (
    host
      .match(/[\p{L}\p{N}]/u)?.[0]
      .toUpperCase()
      .slice(0, 2) ?? "?"
  )
}
export const isLogoId = (id: string) => /^[a-z0-9][a-z0-9-]{0,99}$/.test(id)
export const isUpload = (value: string) =>
  value.length <= 87406 && /^data:image\/png;base64,iVBORw0KGgo[a-zA-Z0-9+/]+={0,2}$/.test(value)
export const logoUrl = (id: string, theme: ResolvedTheme) => {
  if (isLogoId(id)) {
    const slug = variants.get(id)?.[theme] ?? id
    return `/static/host-icons/${slug}.webp?v=${revision}`
  }
  if (/^upload:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id))
    return `/api/v1/host-icons/uploads/${id.slice(7)}`
  return undefined
}

export function hostSummary(hosts: string[], saved: ReadonlyMap<string, string>) {
  const logos = hosts.filter((host) => {
    const choice = saved.get(host)
    return choice && !customInitial(choice)
  }).length
  const letters = hosts.length - logos
  return `${logos} ${logos === 1 ? "logo" : "logos"} · ${letters} ${letters === 1 ? "initial" : "initials"}`
}

export function hostList(saved: ReadonlyMap<string, string>, hosts: string[] = []) {
  return [...new Set([...saved.keys()].sort().concat(hosts.map(hostKey).filter(Boolean)))]
}
