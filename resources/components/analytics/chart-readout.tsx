/**
 * The legend with values in a traffic chart's header. It shows totals for the
 * range at rest and the cursor's bucket while one is marked. On a phone the
 * first entry shares a line with the bucket's time and the rest sit in two
 * columns under it. Between phone and 1280px the time ends the first line and
 * the readout keeps room for two lines, so hovering does not move the chart.
 */
import { MarkKey } from "@/components/status-marks"
import type { Mark } from "@/lib/color-vision"
import { useMemo } from "react"
import { formatTs } from "@/lib/datetime"
import { useCursorBucket, useCursorDrag, type ChartCursor } from "./chart-cursor"

export type ReadoutItem = {
  key: string
  label: string
  /** Label on a phone, such as "2xx" for "2xx Success". */
  short?: string
  mark?: Mark
  line?: boolean
  spanFull?: boolean
  color: string
  /** Leave out to show the label alone. */
  value?: string | null
}

/** The row under the cursor, or null at rest. */
export function useCursorRow<T extends { timestamp: string }>(
  cursor: ChartCursor,
  rows: readonly T[],
): T | null {
  const byTime = useMemo(() => new Map(rows.map((row) => [Date.parse(row.timestamp), row])), [rows])
  const bucket = useCursorBucket(cursor)
  return bucket == null ? null : (byTime.get(bucket) ?? null)
}

/** A readout as one sentence for a screen reader: "Nov 23, 04:00 AM: 378 requests, 2xx Success 132". */
export function spokenReadout(time: string, items: readonly ReadoutItem[], lead?: string): string {
  const parts = items.map((item) =>
    item.value == null ? item.label : `${item.label} ${item.value}`,
  )
  return `${time}: ${[lead, ...parts].filter(Boolean).join(", ")}`
}

/** The rows a drag across a chart covers, or null when no drag runs. */
export function useDraggedRows<T extends { timestamp: string }>(
  cursor: ChartCursor,
  rows: readonly T[],
): T[] | null {
  const drag = useCursorDrag(cursor)
  return useMemo(() => {
    if (!drag) return null
    return rows.filter((row) => {
      const ms = Date.parse(row.timestamp)
      return ms >= drag.from && ms <= drag.to
    })
  }, [drag, rows])
}

function Item({ item }: { item: ReadoutItem }) {
  return (
    <span
      className={`inline-flex min-w-0 items-center gap-[7px] ${item.spanFull ? "col-span-2 flex-wrap" : "whitespace-nowrap"}`}
    >
      <MarkKey color={item.color} mark={item.mark} line={item.line} />
      {item.short ? (
        <>
          <span className="max-md:hidden">{item.label}</span>
          <span className="md:hidden">{item.short}</span>
        </>
      ) : (
        item.label
      )}
      {item.value != null && <b className="font-semibold text-foreground">{item.value}</b>}
    </span>
  )
}

/** The cursor bucket's time, for the header's first line on wide screens. */
export function CursorStamp({
  cursor,
  rows,
  granularity,
}: {
  cursor: ChartCursor
  rows: readonly { timestamp: string }[]
  granularity?: string
}) {
  const row = useCursorRow(cursor, rows)
  if (!row) return null
  return (
    <span className="shrink-0 text-xs font-medium whitespace-nowrap text-foreground tabular-nums max-xl:hidden">
      {formatTs(row.timestamp, granularity)}
    </span>
  )
}

export function ChartReadout({
  lead,
  items,
  stamp,
  note,
}: {
  /** Text before the legend, such as "39,144 requests". */
  lead?: React.ReactNode
  items: readonly ReadoutItem[]
  /** The cursor bucket's time; below 1280px it ends the readout's first line. */
  stamp?: string | null
  /** Muted text after the first entry, such as "since Sep 28". */
  note?: string | null
}) {
  const [first, ...rest] = lead == null ? items : [null, ...items]
  return (
    <div className="flex min-w-0 flex-wrap content-start items-center gap-x-[18px] gap-y-1 text-[13px] text-muted-foreground tabular-nums max-md:gap-x-3.5 md:max-xl:min-h-[calc(2lh+0.25rem)]">
      {lead != null ? (
        <span className="whitespace-nowrap">{lead}</span>
      ) : (
        first && <Item item={first} />
      )}
      {note && <span className="whitespace-nowrap">{note}</span>}
      {stamp && (
        <span className="ml-auto text-xs font-medium whitespace-nowrap text-foreground xl:hidden">
          {stamp}
        </span>
      )}
      {rest.length > 0 && (
        <div className="max-md:grid max-md:grid-cols-2 max-md:gap-x-3.5 max-md:gap-y-1 max-xl:basis-full md:max-xl:flex md:max-xl:flex-wrap md:max-xl:items-center md:max-xl:gap-x-[18px] md:max-xl:gap-y-1 xl:contents">
          {rest.map((item) => item && <Item key={item.key} item={item} />)}
        </div>
      )}
    </div>
  )
}
