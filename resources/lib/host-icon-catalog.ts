import { isLogoId } from "./host-icons"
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
  if (!isLogoId(id)) return names?.get(id) ?? "Custom upload"
  return (
    labels.get(id) ??
    id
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
  return [...new Set([...featured, ...entries.keys()])]
    .filter((id) => isLogoId(id) && entries.has(id))
    .map((id) => ({
      id,
      name: iconName(id),
      terms: [id, ...(entries.get(id) ?? [])].map(normalize),
    }))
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
  return hits.sort((a, b) => Number(b.terms[0] === query) - Number(a.terms[0] === query))
}
