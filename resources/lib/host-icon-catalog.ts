import { customInitial, isLogoId, logoPair } from "./host-icons"
const featured = [
  "immich",
  "jellyfin",
  "nextcloud",
  "authelia",
  "plex",
  "authentik",
  "bitwarden",
  "syncthing",
  "gitea",
  "grafana",
  "docker",
  "adguard-home",
  "home-assistant",
  "paperless-ngx",
  "pi-hole",
  "portainer",
  "proxmox",
  "radarr",
  "sonarr",
  "vaultwarden",
]
const labels = new Map([
  ["pi-hole", "Pi-hole"],
  ["adguard-home", "AdGuard Home"],
  ["paperless-ngx", "Paperless-ngx"],
])
export function iconName(id?: string, names?: ReadonlyMap<string, string>) {
  if (!id) return "Generated initial"
  const initial = customInitial(id)
  if (initial) return "Custom initial · " + initial
  if (!isLogoId(id)) return names?.get(id) ?? "Custom upload"
  const label = logoPair(id)?.label ?? id
  return (
    labels.get(label) ??
    label
      .split("-")
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(" ")
  )
}
const normalize = (term: string) =>
  term
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\s_-]/g, "")
export const matchesUpload = (filename: string, search: string) =>
  normalize(filename).includes(normalize(search))

export function buildCatalog(rows: [string, string[]][]) {
  const entries = new Map(rows)
  const groups = new Map<string, string[]>()
  for (const slug of new Set([...featured, ...entries.keys()])) {
    if (!isLogoId(slug) || !entries.has(slug)) continue
    const choice = logoPair(slug)?.id ?? slug
    const group = groups.get(choice)
    if (group) group.push(slug)
    else groups.set(choice, [slug])
  }
  return [...groups].map(([choice, slugs]) => {
    const id = entries.has(choice) ? choice : slugs[0]
    const name = iconName(id)
    const ids = slugs.map(normalize)
    const terms = [
      normalize(name),
      ...ids,
      ...slugs.flatMap((slug) => entries.get(slug)!.map(normalize)),
    ]
    return { id, name, ids, terms }
  })
}
export async function fetchCatalog() {
  const response = await fetch("/static/host-icons/index.json", { cache: "no-cache" })
  if (!response.ok) throw new Error("Could not load app logos.")
  return buildCatalog(await response.json())
}
export function findLogos(catalog: ReturnType<typeof buildCatalog>, search: string) {
  const query = normalize(search)
  if (!query) return catalog
  const hits = catalog.filter((logo) => logo.terms.some((term) => term.includes(query)))
  return hits.sort((a, b) => Number(b.ids.includes(query)) - Number(a.ids.includes(query)))
}
