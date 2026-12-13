import type { HttpClass } from "./color-vision"
import { statusClass } from "./live-traffic/classify"

// An opaque tint keeps the same contrast on selected rows and glass map panels.
const tint = "bg-[color-mix(in_srgb,var(--chip-tint)_15%,var(--card))]"
export const statusChips = {
  "2xx": `${tint} [--chip-tint:var(--status-2xx-tint)] text-(color:--status-2xx-text)`,
  "3xx": `${tint} [--chip-tint:var(--status-3xx-tint)] text-(color:--status-3xx-text)`,
  "4xx": `${tint} [--chip-tint:var(--status-4xx-tint)] text-(color:--status-4xx-text)`,
  "5xx": `${tint} [--chip-tint:var(--status-5xx-tint)] text-(color:--status-5xx-text)`,
} satisfies Record<HttpClass, string>

export const severityChips = {
  warning: statusChips["4xx"],
  error: statusChips["5xx"],
}

export function statusBadgeClass(code: number | null | undefined): string {
  const status = statusClass(code)
  return status === "unknown" ? "bg-(--status-neutral)/15 text-foreground" : statusChips[status]
}
