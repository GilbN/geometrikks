import revision from "./host-icon-revision.json"

export const hostKey = (host: string) => host.trim().toLowerCase()
export const isLogoId = (id: string) => /^[a-z0-9][a-z0-9-]{0,99}$/.test(id)
export const isUpload = (value: string) =>
  value.length <= 87406 && /^data:image\/png;base64,iVBORw0KGgo[a-zA-Z0-9+/]+={0,2}$/.test(value)
export const logoUrl = (id: string) => {
  if (isLogoId(id)) return `/static/host-icons/${id}.webp?v=${revision}`
  if (/^upload:[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id))
    return `/api/v1/host-icons/uploads/${id.slice(7)}`
  return undefined
}

export function hostSummary(hosts: string[], saved: ReadonlyMap<string, string>) {
  const logos = hosts.filter((host) => saved.has(host)).length
  const letters = hosts.length - logos
  return `${logos} ${logos === 1 ? "logo" : "logos"} · ${letters} ${letters === 1 ? "initial" : "initials"}`
}

export function hostList(saved: ReadonlyMap<string, string>, hosts: string[] = []) {
  return [...new Set([...saved.keys()].sort().concat(hosts.map(hostKey).filter(Boolean)))]
}
