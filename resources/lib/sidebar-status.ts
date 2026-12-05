import type { SidebarIngestionVariant } from "@/components/settings/status-logic"
import { formatNumber } from "@/lib/format-number"

type InstanceRateInput = {
  checkingIn: boolean
  payload: { written5M?: number | null } | null
}

/** Records written per minute, from the 5-minute counts in each live instance's
 *  heartbeat. Null until an instance has run for 5 minutes. */
export function requestsPerMinute(instances: readonly InstanceRateInput[] | undefined) {
  let written: number | null = null
  for (const instance of instances ?? []) {
    const count = instance.payload?.written5M
    if (!instance.checkingIn || count == null) continue
    written = (written ?? 0) + count
  }
  return written === null ? null : written / 5
}

const compact = new Intl.NumberFormat("en", { notation: "compact", maximumFractionDigits: 1 })

export function formatRequestRate(perMinute: number): string {
  if (perMinute > 0 && perMinute < 1) return "<1 req/min"
  return `${compact.format(Math.round(perMinute))} req/min`
}

export function formatNavCount(count: number): string {
  return compact.format(count)
}

export interface NavCount {
  value: number
  label: string
}

/** The badge count is compact; this is the full number for screen readers
 *  and the tooltip. */
export function navCountText(count: NavCount): string {
  return `${formatNumber(count.value)} ${count.label}`
}

export function newProblemsCount(newCount: number | null): NavCount | undefined {
  if (newCount === null || newCount <= 0) return undefined
  return { value: newCount, label: newCount === 1 ? "new problem" : "new problems" }
}

export function ingestionInFooter(variant: SidebarIngestionVariant): boolean {
  return variant !== "degraded" && variant !== "attention" && variant !== "offline"
}
