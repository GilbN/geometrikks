/** A page to show, or the side of the current page where some are left out. */
export type PageNumber = number | "gap-start" | "gap-end"

const run = (from: number, length: number) => Array.from({ length }, (_, i) => from + i)

/**
 * The page numbers a pager shows: the first, the last, and the current page with
 * `siblings` neighbours on each side. Every page of a long list gives the same
 * number of entries, and a gap always stands for two pages or more.
 */
export function pageNumbers(page: number, pageCount: number, siblings: 0 | 1): PageNumber[] {
  const edge = 3 + 2 * siblings
  if (pageCount <= edge + 2) return run(1, pageCount)
  if (page <= 3 + siblings) return [...run(1, edge), "gap-end", pageCount]
  if (page >= pageCount - 2 - siblings) {
    return [1, "gap-start", ...run(pageCount - edge + 1, edge)]
  }
  return [1, "gap-start", ...run(page - siblings, 1 + 2 * siblings), "gap-end", pageCount]
}
