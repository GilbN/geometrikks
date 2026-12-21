/**
 * Shared table pagination footer: row count, optional rows-per-page select,
 * and page numbers between Prev and Next. A narrow card gets fewer numbers,
 * on a row of their own.
 */
import { ChevronLeft, ChevronRight } from "lucide-react"
import { useNarrowLayout } from "@/components/data/narrow-layout"
import { Button } from "@/components/ui/button"
import { Pagination, PaginationContent, PaginationItem } from "@/components/ui/pagination"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { pageNumbers } from "@/lib/page-numbers"
import { cn } from "@/lib/utils"

/** The width the full row of buttons needs on the last pages, where five numbers have every digit. */
const fullRowWidth = (pageCount: number) => 382 + 45 * String(pageCount).length

interface PaginationFooterProps {
  page: number
  pageCount: number
  total: number
  onPageChange: (page: number) => void
  /** Disable the page buttons (e.g. while placeholder data is showing). */
  disabled?: boolean
  /** Provide all three to render the rows-per-page select. */
  pageSize?: number
  pageSizes?: readonly number[]
  onPageSizeChange?: (size: number) => void
  /** Replaces the row count, as on a table whose rows are groups. */
  summary?: React.ReactNode
  /** Replaces the controls while keeping the space the pager needs at this width. */
  replacement?: React.ReactNode
  /** Names the page buttons for screen readers, on a page with several tables. */
  label?: string
  className?: string
}

export function PaginationFooter({
  page,
  pageCount,
  total,
  onPageChange,
  disabled = false,
  pageSize,
  pageSizes,
  onPageSizeChange,
  summary,
  replacement,
  label = "Table pages",
  className,
}: PaginationFooterProps) {
  const [footerRef, narrow] = useNarrowLayout<HTMLDivElement>(fullRowWidth(pageCount))
  // On a narrow footer the buttons give up width before the row overflows.
  const itemClass = narrow ? "flex min-w-fit flex-[0_1_2.5rem]" : undefined
  const stepClass = cn("pointer-coarse:h-10", narrow && "min-w-8 flex-1 px-0")
  const pager = (
    <div
      ref={footerRef}
      data-pagination={replacement ? undefined : ""}
      inert={!!replacement}
      data-page={page}
      data-pending={disabled ? "" : undefined}
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-3 gap-y-2 px-3 py-2 text-xs text-muted-foreground",
        narrow && "px-0",
        className,
        replacement && "invisible col-start-1 row-start-1",
      )}
    >
      <span className="whitespace-nowrap">
        {summary ?? `${total.toLocaleString()} ${total === 1 ? "row" : "rows"}`}
      </span>
      {pageSize !== undefined && pageSizes && onPageSizeChange && (
        <div className="flex items-center gap-1.5">
          {/* The select's aria-label carries the name when the visible
              label is hidden on narrow screens to fit one control row. */}
          <span className="hidden whitespace-nowrap sm:inline">Rows per page</span>
          <Select value={String(pageSize)} onValueChange={(v) => onPageSizeChange(Number(v))}>
            <SelectTrigger
              size="sm"
              aria-label="Rows per page"
              className="h-8 w-20 text-xs pointer-coarse:h-10"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {pageSizes.map((size) => (
                <SelectItem key={size} value={String(size)}>
                  {size}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}
      {/* Pages with longer numbers would otherwise push the buttons to a new row. */}
      <Pagination
        aria-label={label}
        className={cn("mx-0", !narrow && "ml-auto w-auto justify-end")}
        style={!narrow && pageCount > 7 ? { minWidth: fullRowWidth(pageCount) - 24 } : undefined}
      >
        <PaginationContent className={cn(narrow && "w-full justify-between gap-0")}>
          <PaginationItem className={itemClass}>
            <Button
              variant="outline"
              size="sm"
              className={stepClass}
              aria-label="Previous page"
              disabled={page <= 1 || disabled}
              data-page-step="previous"
              onClick={() => onPageChange(Math.max(1, page - 1))}
            >
              <ChevronLeft className="h-4 w-4" />
              {!narrow && "Prev"}
            </Button>
          </PaginationItem>
          {pageNumbers(page, pageCount, narrow ? 0 : 1).map((entry) =>
            typeof entry === "number" ? (
              <PaginationItem key={entry} className={itemClass}>
                <Button
                  variant={entry === page ? "outline" : "ghost"}
                  size="sm"
                  className={cn(
                    "min-w-8 tabular-nums pointer-coarse:h-10",
                    narrow && "min-w-7 flex-1 px-0 text-xs",
                  )}
                  aria-label={`Page ${entry}`}
                  aria-current={entry === page ? "page" : undefined}
                  disabled={disabled}
                  onClick={() => {
                    if (entry !== page) onPageChange(entry)
                  }}
                >
                  {entry}
                </Button>
              </PaginationItem>
            ) : (
              <PaginationItem key={entry} aria-hidden className={narrow ? undefined : "px-1.5"}>
                …
              </PaginationItem>
            ),
          )}
          <PaginationItem className={itemClass}>
            <Button
              variant="outline"
              size="sm"
              className={stepClass}
              aria-label="Next page"
              disabled={page >= pageCount || disabled}
              data-page-step="next"
              onClick={() => onPageChange(page + 1)}
            >
              {!narrow && "Next"}
              <ChevronRight className="h-4 w-4" />
            </Button>
          </PaginationItem>
        </PaginationContent>
      </Pagination>
    </div>
  )
  if (!replacement) return pager
  // A second line of controls can appear or disappear as the card resizes.
  return (
    <div className="grid">
      {pager}
      <div className="col-start-1 row-start-1 self-center">{replacement}</div>
    </div>
  )
}
