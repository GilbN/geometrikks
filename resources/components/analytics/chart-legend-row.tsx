import type { ReactNode } from "react"
import type { Mark } from "@/lib/color-vision"
import { MarkKey } from "@/components/status-marks"

export function ChartLegendRow({
  label,
  stamp,
  announce,
  entries,
  line,
}: {
  label: string
  stamp?: string
  announce: boolean
  entries: { key: string; label: ReactNode; color: string; mark: Mark; value?: string }[]
  line: boolean
}) {
  return (
    <div
      aria-live={announce ? "polite" : "off"}
      aria-atomic="true"
      className="flex flex-wrap items-center gap-x-4 gap-y-1"
      aria-label={label}
    >
      {stamp && <span>{stamp}</span>}
      {entries.map(({ key, label, color, mark, value }) => (
        <span key={key} className="inline-flex items-center gap-1">
          <MarkKey color={color} mark={mark} line={line} />
          {label} {value != null && <b>{value}</b>}
        </span>
      ))}
    </div>
  )
}
