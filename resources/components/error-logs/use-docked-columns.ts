/**
 * The Error Logs tables' columns on screen: phone rows below the narrow width, and beside a
 * docked record or inspector, the secondary columns dropped when the table lacks the room
 * for the user's columns.
 */
import { useMemo } from "react"
import { useSearch } from "@tanstack/react-router"
import { NARROW_TABLE_WIDTH, useNarrowLayout } from "@/components/data/narrow-layout"
import { tableMinRem, type DockedColumnInput } from "@/components/error-logs/columns"
import { useIpInspectorDock } from "@/lib/ip-inspector"

function remPx(): number {
  return parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
}

export function useDockedColumns<C extends { minRem: number }>(
  columnsFor: (layout: DockedColumnInput) => readonly C[],
  visible: ReadonlySet<string>,
  recordOpen: boolean,
) {
  // The room is the scroll box's (`roomRef` goes to `onScrollElement`), which a classic
  // vertical scrollbar narrows.
  const fullWidthPx = useMemo(
    () => tableMinRem(columnsFor({ visible, docked: false, cramped: false })) * remPx(),
    [columnsFor, visible],
  )
  const [layoutRef, narrow] = useNarrowLayout<HTMLDivElement>(NARROW_TABLE_WIDTH)
  const [roomRef, cramped] = useNarrowLayout<HTMLDivElement>(fullWidthPx)
  const dock = useIpInspectorDock()
  const inspecting = useSearch({
    strict: false,
    select: (search) => typeof search.inspect === "string" && search.inspect !== "",
  })
  const docked = dock.docked && (recordOpen || inspecting)
  const columns = useMemo(
    () => columnsFor({ visible, docked, cramped }),
    [columnsFor, visible, docked, cramped],
  )
  return { layoutRef, roomRef, narrow, columns }
}
