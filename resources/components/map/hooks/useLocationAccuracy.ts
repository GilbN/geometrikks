import { useRef, useState } from "react"
import { type AccuracyEstimate, radiusLabel, sameEstimate } from "@/lib/geo-accuracy"
import { useLocationTopIPs } from "@/lib/queries"
import { useTimeRange } from "@/lib/time-range-context"
import type { PopupInfo } from "../MapPopup"

export type AccuracyTarget = Pick<PopupInfo, "longitude" | "latitude"> & {
  properties?: PopupInfo["properties"]
  previewAccuracy?: AccuracyEstimate | null
}

type Selection = {
  target: AccuracyTarget | null
  rangeKey: string
  // Undefined waits for the first response. Null keeps a cleared circle hidden.
  choice?: string | AccuracyEstimate | null
}

export function useLocationAccuracy(target: AccuracyTarget | null) {
  const camera = useRef<{ selection: Selection; userMoved: boolean; lastFit: string } | null>(null)
  const keyboardIp = useRef<string | null>(null)
  const query = useLocationTopIPs(target?.properties?.id ?? null)
  const { range, customRange } = useTimeRange()
  const rangeKey = JSON.stringify([range, customRange])
  const [selection, setSelection] = useState<Selection>({
    target,
    rangeKey,
    choice: target?.previewAccuracy,
  })
  const { choice } = selection
  const rows = query.data?.topIps ?? []
  if (target !== selection.target) {
    setSelection({ target, rangeKey, choice: target?.previewAccuracy })
  } else if (rangeKey !== selection.rangeKey) {
    setSelection({ target, rangeKey, choice: null })
  } else if (choice === undefined && query.data) {
    const only = query.data.uniqueIps === 1 ? rows[0] : undefined
    setSelection({ target, rangeKey, choice: only && radiusLabel(only) ? only.ipAddress : null })
  }

  const row = typeof choice === "string" ? rows.find((ip) => ip.ipAddress === choice) : choice
  const selected = row && radiusLabel(row) ? row : null
  if (target === selection.target && typeof choice === "string" && query.data && !selected) {
    setSelection({ target, rangeKey, choice: null })
  }
  function clear() {
    setSelection({ target, rangeKey, choice: null })
  }
  function active(ip: AccuracyEstimate) {
    return typeof choice === "string" ? choice === ip.ipAddress : sameEstimate(selected, ip)
  }
  function toggle(ip: AccuracyEstimate) {
    setSelection({ target, rangeKey, choice: active(ip) ? null : ip.ipAddress })
  }
  return { query, selected, toggle, active, clear, selection, keyboardIp, camera }
}

export type LocationAccuracy = ReturnType<typeof useLocationAccuracy>
