import { useCallback, useLayoutEffect, useState } from "react"

const MIN_PAGE_SIZE = 20

function useColumnSpace(
  element: HTMLDivElement | null,
  resize: (element: HTMLDivElement, height: number) => void,
) {
  useLayoutEffect(() => {
    const main = element?.closest("main")
    const layout = element?.closest("[data-settings-layout]")
    const column = element?.closest("[data-icon-column]")
    if (!element || !main || !layout || !column) return
    const measure = () => {
      const bottom =
        main.getBoundingClientRect().bottom -
        parseFloat(getComputedStyle(main).paddingBottom) -
        parseFloat(getComputedStyle(layout).paddingBottom)
      // Exclude the rows themselves so adding a row can't shrink the next measurement.
      const otherContent =
        column.getBoundingClientRect().bottom + main.scrollTop - element.offsetHeight
      resize(element, bottom - otherContent)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(main)
    observer.observe(layout)
    observer.observe(column)
    observer.observe(element)
    return () => observer.disconnect()
  }, [element, resize])
}

function fitHosts(list: HTMLDivElement, height: number) {
  list.style.maxHeight = `max(19rem, ${Math.floor(height)}px)`
}

export function useHostListHeight(single: boolean) {
  const [list, setList] = useState<HTMLDivElement | null>(null)
  useColumnSpace(single ? null : list, fitHosts)
  useLayoutEffect(() => {
    if (single && list) list.style.removeProperty("max-height")
  }, [single, list])
  return setList
}

export function useIconGrid(total: number) {
  const [grid, setGrid] = useState<HTMLDivElement | null>(null)
  const [size, setSize] = useState(MIN_PAGE_SIZE)
  const [offset, setOffset] = useState(0)
  const pageCount = Math.max(1, Math.ceil(total / size))
  const page = Math.min(pageCount, Math.floor(offset / size) + 1)
  const start = (page - 1) * size
  const resize = useCallback(
    (element: HTMLDivElement, height: number) => {
      const first = element.firstElementChild
      if (!first) return
      const style = getComputedStyle(element)
      const columns = style.gridTemplateColumns.split(" ").length
      const gap = parseFloat(style.rowGap)
      const tile = parseFloat(getComputedStyle(first).minHeight)
      const rows = Math.floor((height + gap) / (tile + gap))
      if (!(tile > 0) || !Number.isFinite(rows)) return
      const nextSize = Math.max(MIN_PAGE_SIZE, rows * columns)
      if (nextSize === size) return
      // A save error can take a row away. Keep the focused tile on screen.
      const focused = Array.from(element.children).findIndex((tile) =>
        tile.contains(document.activeElement),
      )
      if (focused >= 0) setOffset(start + focused)
      setSize(nextSize)
    },
    [size, start],
  )
  useColumnSpace(grid, resize)

  // A deletion can remove the entire last page.
  if (offset >= total && offset !== start) setOffset(start)
  const onPageChange = (next: number) => setOffset((next - 1) * size)
  return {
    ref: setGrid,
    start,
    end: start + size,
    footer: { page, pageCount, total, onPageChange },
  }
}
