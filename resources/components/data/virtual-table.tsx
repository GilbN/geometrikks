import {
  cloneElement,
  createContext,
  Fragment,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ComponentProps,
  type ReactElement,
} from "react"
import { defaultRangeExtractor, useVirtualizer } from "@tanstack/react-virtual"
import { cn } from "@/lib/utils"
import { Table, TableBody } from "@/components/ui/table"
import type { RowDensity } from "@/lib/table-view"
import type { IpRowValues } from "@/lib/ip-filter-targets"
import { useIpFilterTargetsFor } from "@/components/ip-actions/ip-actions-menu"
import { registerShortcutBody, type RowShortcutData } from "@/components/data/table-shortcuts"
import {
  focusSteppedRow,
  markedKeyFor,
  notifyRowsChanged,
  registerRowList,
  setRecordRow,
  subscribeInspectedRow,
  type RowList,
} from "@/components/ip-inspector/inspected-row"

const HEADER_HEIGHT = 40
const ScrollContext = createContext<{
  scrollElement: HTMLDivElement | null
  resetKey: string
  narrow: boolean
  density: RowDensity
} | null>(null)

/** A compact row is 31 px with a badge or a 24 px IP control in it, a comfortable one 41 px. */
const ROW_ESTIMATE: Record<RowDensity, number> = { comfortable: 48, compact: 32 }

/**
 * Short fields take their natural width; text columns share the remaining space.
 * A narrow table has one cell per row and no header, and scrolls with the page
 * instead of in a box of its own. Density applies to the wide layout only.
 * Narrow rows are for touch and keep their height.
 */
export function VirtualTable({
  columns,
  rowCount,
  resetKey,
  narrow = false,
  density = "comfortable",
  fill = false,
  onScrollElement,
  children,
  ...props
}: ComponentProps<"table"> & {
  columns: readonly { key: string; grow?: boolean; width?: string }[]
  rowCount: number
  resetKey: string
  narrow?: boolean
  density?: RowDensity
  /** Scroll in whatever height the card gives, instead of a fixed share of the screen. */
  fill?: boolean
  /** The box the table scrolls in, whose width leaves out a classic scrollbar. */
  onScrollElement?: (element: HTMLDivElement | null) => void
}) {
  const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
  // A narrow table reserves its rows' height in the commit that mounts it, and
  // Chrome would anchor <main>'s scroll on the content below and push a
  // scrolled page down. Set here, not in an effect: the ref attaches before
  // anything in that commit forces a layout.
  const attachScrollElement = useCallback(
    (element: HTMLDivElement | null) => {
      setScrollElement(element)
      onScrollElement?.(element)
      const main = narrow ? element?.closest("main") : null
      if (!main) return
      const previousAnchor = main.style.overflowAnchor
      main.style.overflowAnchor = "none"
      return () => {
        main.style.overflowAnchor = previousAnchor
        setScrollElement(null)
        onScrollElement?.(null)
      }
    },
    [narrow, onScrollElement],
  )
  const context = useMemo(
    () => ({ scrollElement, resetKey, narrow, density }),
    [scrollElement, resetKey, narrow, density],
  )
  return (
    <ScrollContext.Provider value={context}>
      <Table
        {...props}
        containerRef={attachScrollElement}
        containerClassName={
          narrow
            ? "overflow-visible"
            : cn("overflow-auto overscroll-x-contain", fill ? "min-h-0" : "max-h-[65dvh]")
        }
        className={cn(
          // The row the docked inspector shows.
          "[&_tbody_tr[data-inspected]]:bg-primary/10 [&_tbody_tr[data-inspected]>td:first-child]:shadow-[inset_2px_0_0_var(--color-primary)]",
          narrow
            ? "table-fixed"
            : cn(
                "table-auto [&_thead]:sticky [&_thead]:top-0 [&_thead]:z-10 [&_thead]:bg-card",
                density === "compact" && "[&_tbody_td]:py-[3px]",
                // Rows that J and K scroll to stay clear of the sticky header.
                "[&_tbody_tr]:scroll-mt-10",
              ),
        )}
        data-density={narrow ? undefined : density}
        data-shortcut-table=""
        aria-rowcount={narrow ? rowCount : rowCount + 1}
      >
        {narrow ? (
          <colgroup>
            <col />
          </colgroup>
        ) : (
          <colgroup>
            {/* In auto layout, 1% keeps short fields at their content width.
                Unconstrained text columns get the remaining space. */}
            {columns.map((column) => (
              <col
                key={column.key}
                style={{ width: column.width ?? (column.grow ? undefined : "1%") }}
              />
            ))}
          </colgroup>
        )}
        {children}
      </Table>
    </ScrollContext.Provider>
  )
}

const VirtualRow = memo(function VirtualRow({
  row,
  index,
  ariaRowIndex,
  inspected,
  measureElement,
  renderRow,
}: {
  row: unknown
  index: number
  ariaRowIndex: number
  inspected: boolean
  measureElement: (node: HTMLElement | null) => void
  renderRow: (row: never) => ReactElement<ComponentProps<"tr">>
}) {
  return cloneElement(renderRow(row as never), {
    ref: measureElement,
    "data-index": index,
    "aria-rowindex": ariaRowIndex,
    role: "row",
    ...(inspected ? { "data-inspected": "", "aria-current": "true" } : {}),
  } as ComponentProps<"tr">)
})

/**
 * Measure rows because IP controls and touch targets can change their height.
 * Give it a key that changes with the table's `narrow` prop, because the
 * virtualizer carries its scroll offset across a change of scroll element.
 */
export function VirtualTableBody<T>({
  rows,
  columnCount,
  getRowKey,
  onAwayFromTopChange,
  shortcutValues,
  openedKey,
  onOpen,
  children,
}: {
  rows: readonly T[]
  columnCount: number
  getRowKey: (row: T) => string | number
  /** The key of the row whose record is open, for the docked record's mark. */
  openedKey?: string | number | null
  /** Opens a row's record, for the docked record's steps. Returns false when
   *  it can't yet, as while a table shows the previous query's rows. */
  onOpen?: (row: T) => boolean | void
  /** Called when the scroll moves more than a row past the top of the list,
   *  and back. A list that grows at the top can hold new rows meanwhile. */
  onAwayFromTopChange?: (away: boolean) => void
  /** The row's IP and the values its cells filter on, for the I, C and F shortcuts. */
  shortcutValues?: (row: T) => IpRowValues | null
  children: (row: T) => ReactElement<ComponentProps<"tr">>
}) {
  const context = useContext(ScrollContext)
  if (!context) throw new Error("VirtualTableBody requires VirtualTable")
  const { scrollElement, resetKey, narrow, density } = context
  const targetsFor = useIpFilterTargetsFor()
  const headerHeight = narrow ? 0 : HEADER_HEIGHT
  const rowEstimate = narrow ? 76 : ROW_ESTIMATE[density]
  // A narrow table scrolls with the page, so the virtualizer follows <main>
  // and needs the table's offset inside it.
  const pageScroller = useMemo(
    () => (narrow ? (scrollElement?.closest<HTMLElement>("main") ?? null) : null),
    [narrow, scrollElement],
  )
  const [scrollMargin, setScrollMargin] = useState(0)
  const scrollMarginRef = useRef(0)
  const pageScrollerRef = useRef(pageScroller)
  pageScrollerRef.current = pageScroller
  useLayoutEffect(() => {
    if (!pageScroller || !scrollElement) return
    const measure = () => {
      const offset =
        scrollElement.getBoundingClientRect().top -
        pageScroller.getBoundingClientRect().top +
        pageScroller.scrollTop
      scrollMarginRef.current = Math.round(offset)
      setScrollMargin(scrollMarginRef.current)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(pageScroller.firstElementChild ?? pageScroller)
    return () => observer.disconnect()
  }, [pageScroller, scrollElement])
  const margin = pageScroller ? scrollMargin : 0
  // By key, not index: rows that arrive at the top move the focused row down.
  const [focusedKey, setFocusedKey] = useState<string | number | null>(null)
  const focusedIndex = useMemo(() => {
    if (focusedKey === null) return null
    const index = rows.findIndex((row) => getRowKey(row) === focusedKey)
    return index === -1 ? null : index
  }, [focusedKey, rows, getRowKey])
  const getItemKey = useCallback((index: number) => getRowKey(rows[index]), [getRowKey, rows])
  // Null until the first report, so a fresh body says where it is even when
  // that is the top; the one it replaced may have last said "away".
  const awayFromTopRef = useRef<boolean | null>(null)
  const onAwayFromTopChangeRef = useRef(onAwayFromTopChange)
  onAwayFromTopChangeRef.current = onAwayFromTopChange
  useEffect(
    () => () => {
      if (awayFromTopRef.current) onAwayFromTopChangeRef.current?.(false)
    },
    [],
  )
  const virtualizer = useVirtualizer({
    count: rows.length,
    getScrollElement: () => pageScroller ?? scrollElement,
    // Wait for the scroller, then start from where it already is. A virtualizer
    // that renders first caches offset 0 and writes it into <main> on attach,
    // which jumps a scrolled page to the top when rows arrive.
    enabled: (pageScroller ?? scrollElement) !== null,
    initialOffset: () => (pageScroller ?? scrollElement)?.scrollTop ?? 0,
    getItemKey,
    estimateSize: () => rowEstimate,
    overscan: 15,
    // Keep desktop wheel scroll events off React's synchronous flushSync path
    // so rapid wheel events batch into one commit per animation frame. Narrow
    // mobile tables scroll <main> under sticky headers and rely on synchronous
    // spacer updates when ResizeObserver adjusts scrollTop for rows above the fold.
    useFlushSync: narrow,
    scrollMargin: margin,
    onChange: (instance) => {
      if (!onAwayFromTopChangeRef.current) return
      const away = (instance.scrollOffset ?? 0) - scrollMarginRef.current > rowEstimate
      if (away !== awayFromTopRef.current) {
        awayFromTopRef.current = away
        onAwayFromTopChangeRef.current(away)
      }
    },
    paddingStart: headerHeight,
    scrollPaddingStart: headerHeight,
    // Keep the focused row and its neighbours mounted so Tab can cross the
    // rendered window, and a sheet can return focus to its original row.
    rangeExtractor: useCallback(
      (range) => {
        const indexes = defaultRangeExtractor(range)
        if (focusedIndex === null) return indexes
        for (let index = focusedIndex - 1; index <= focusedIndex + 1; index++) {
          if (index >= 0 && index < range.count) indexes.push(index)
        }
        return [...new Set(indexes)].sort((a, b) => a - b)
      },
      [focusedIndex],
    ),
  })

  // Rows measured at the other density would keep their old height until they
  // scroll into view again. Narrow rows ignore density.
  const measuredDensity = useRef(density)
  useLayoutEffect(() => {
    if (measuredDensity.current === density) return
    measuredDensity.current = density
    if (!narrow) virtualizer.measure()
  }, [density, narrow, virtualizer])

  useLayoutEffect(() => {
    setFocusedKey(null)
    // A scroll queued before the virtualizer has its element would land as 0
    // on whatever it attaches to.
    if (!virtualizer.scrollElement) return
    const pageScrollerNow = pageScrollerRef.current
    if (!pageScrollerNow) {
      virtualizer.scrollToOffset(0)
    } else {
      // Back to the first row, but leave a page that hasn't reached the table where it is.
      // The bars stuck to <main>'s top publish their heights there in px.
      const style = getComputedStyle(pageScrollerNow)
      const stuckAbove = ["--sticky-top", "--table-header-height"].reduce(
        (total, name) => total + (parseFloat(style.getPropertyValue(name)) || 0),
        0,
      )
      const firstRowTop = scrollMarginRef.current - stuckAbove
      if (pageScrollerNow.scrollTop > firstRowTop) pageScrollerNow.scrollTo({ top: firstRowTop })
    }
  }, [resetKey, virtualizer])

  // One lookup per body, read when a shortcut fires, so rows keep a stable ref.
  const shortcutLookup = useRef<(index: number) => RowShortcutData | undefined>(() => undefined)
  useLayoutEffect(() => {
    shortcutLookup.current = (index) => {
      const values =
        shortcutValues && rows[index] !== undefined ? shortcutValues(rows[index]) : null
      return values ? { values, targetsFor } : undefined
    }
  }, [shortcutValues, rows, targetsFor])
  // The rows the docked inspector marks and steps through.
  const rowList = useRef<RowList | null>(null)
  const [body, setBody] = useState<HTMLTableSectionElement | null>(null)
  // The state above lags a commit behind. With the ref, a remounted body
  // takes over the mark in the commit it mounts, so the arrows stay put.
  const bodyRef = useRef<HTMLTableSectionElement | null>(null)
  // One reveal at a time: a later step must not be undone by an earlier one.
  const revealFrame = useRef(0)
  const latestRows = useRef(rows)
  latestRows.current = rows
  const onOpenRef = useRef(onOpen)
  onOpenRef.current = onOpen
  useEffect(() => () => cancelAnimationFrame(revealFrame.current), [])
  useLayoutEffect(() => {
    if (!shortcutValues) return
    rowList.current = {
      count: () => rows.length,
      ipAt: (index) => (rows[index] === undefined ? undefined : shortcutValues(rows[index])?.ip),
      keyAt: (index) => (rows[index] === undefined ? undefined : getRowKey(rows[index])),
      indexOfKey: (key) => rows.findIndex((row) => getRowKey(row) === key),
      reveal: (key, focus) => {
        cancelAnimationFrame(revealFrame.current)
        const indexOf = () => latestRows.current.findIndex((row) => getRowKey(row) === key)
        if (indexOf() === -1) return
        virtualizer.scrollToIndex(indexOf(), { align: "auto" })
        let frames = 0
        const settle = () => {
          const index = indexOf()
          if (index === -1) return
          const row = bodyRef.current?.querySelector<HTMLElement>(`tr[data-index="${index}"]`)
          if (!row) {
            if (++frames < 10) revealFrame.current = requestAnimationFrame(settle)
            return
          }
          if (focus) focusSteppedRow(row)
          // The page around the table may need to scroll too.
          row.scrollIntoView({ block: "nearest" })
        }
        // A row already rendered takes focus now, so a held J cannot cancel it.
        settle()
      },
      open: (index) => {
        const row = latestRows.current[index]
        const onOpenRow = onOpenRef.current
        return row !== undefined && !!onOpenRow && onOpenRow(row) !== false
      },
    }
    notifyRowsChanged(bodyRef.current ?? undefined)
  }, [shortcutValues, rows, getRowKey, virtualizer])
  // A table that goes away, such as History when Live tail opens, takes its
  // arrows with it. After the commit, so the store can see it is gone.
  useLayoutEffect(() => () => queueMicrotask(() => notifyRowsChanged()), [])
  const markedKey = useSyncExternalStore(subscribeInspectedRow, () => markedKeyFor(body))
  useLayoutEffect(() => {
    if (!body || openedKey === undefined) return
    const inTable = openedKey !== null && rows.some((row) => getRowKey(row) === openedKey)
    setRecordRow(body, inTable ? openedKey : null)
  }, [body, openedKey, rows, getRowKey])

  const registerBody = useCallback((element: HTMLTableSectionElement | null) => {
    bodyRef.current = element
    setBody(element)
    if (!element) return
    registerShortcutBody(element, (index) => shortcutLookup.current(index))
    registerRowList(element, {
      count: () => rowList.current?.count() ?? 0,
      ipAt: (index) => rowList.current?.ipAt(index),
      keyAt: (index) => rowList.current?.keyAt(index),
      indexOfKey: (key) => rowList.current?.indexOfKey(key) ?? -1,
      reveal: (key, focus) => rowList.current?.reveal(key, focus),
      open: (index) => rowList.current?.open?.(index) ?? false,
    })
  }, [])

  const items = virtualizer.getVirtualItems()
  // Until the virtualizer has its scroller there are no items. Reserve the
  // estimated height so the page doesn't shrink and drop its scroll position.
  const totalSize =
    items.length > 0 ? virtualizer.getTotalSize() : headerHeight + rows.length * rowEstimate
  const spacer = (height: number, key: string) =>
    height > 0 ? (
      <tr key={key} aria-hidden="true" role="presentation">
        <td colSpan={columnCount} style={{ height, padding: 0, border: 0 }} />
      </tr>
    ) : null

  return (
    <TableBody
      ref={registerBody}
      onFocusCapture={(event) => {
        const row = (event.target as HTMLElement).closest<HTMLTableRowElement>("tr[data-index]")
        if (row) setFocusedKey(getRowKey(rows[Number(row.dataset.index)]))
      }}
    >
      {items.map((item, index) => (
        <Fragment key={item.key}>
          {spacer(
            item.start - (items[index - 1]?.end ?? margin + headerHeight),
            `before-${item.key}`,
          )}
          <VirtualRow
            row={rows[item.index]}
            index={item.index}
            ariaRowIndex={item.index + (narrow ? 1 : 2)}
            inspected={markedKey !== null && getRowKey(rows[item.index]) === markedKey}
            measureElement={virtualizer.measureElement}
            renderRow={children as (row: never) => ReactElement<ComponentProps<"tr">>}
          />
        </Fragment>
      ))}
      {spacer(totalSize + margin - (items.at(-1)?.end ?? margin + headerHeight), "after")}
    </TableBody>
  )
}
