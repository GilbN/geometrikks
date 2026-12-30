export function geoipLabel(provider?: string, source?: string | null): string {
  const name = provider === "ip2location" ? "IP2Location" : "MaxMind"
  const label =
    source === "releases"
      ? "GitHub Releases"
      : source === "direct"
        ? "Direct download"
        : source === "local"
          ? "Local files"
          : "Unknown source"
  return `${name} · ${label}`
}
