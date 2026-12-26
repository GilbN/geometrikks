import { useId, useLayoutEffect, useState } from "react"
import { createPortal } from "react-dom"

import { ErrorBanner } from "@/components/error-banner"
import { Skeleton } from "@/components/ui/skeleton"
import { PANEL_TITLE } from "@/lib/typography"
import { cn } from "@/lib/utils"
import { useFilterBarToolsSlot } from "./filter-bar-slot"
import { FRAME_SURFACE } from "./frame"
import { RefreshFailedBanner } from "./refresh-failed-banner"
import type { DataState } from "./types"

function TableSkeleton() {
  return (
    <div data-slot="data-table-frame-loading" aria-hidden className="min-h-64 space-y-3 p-4">
      <Skeleton className="h-9 w-full" />
      {Array.from({ length: 5 }, (_, i) => (
        <div key={i} className="grid grid-cols-[minmax(8rem,2fr)_repeat(2,minmax(5rem,1fr))] gap-3">
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
          <Skeleton className="h-8 w-full" />
        </div>
      ))}
    </div>
  )
}

/**
 * One card around a table: title, help text, result count and tools in the
 * header, the table (or its loading/error/empty stand-in) in the body, and
 * pagination in the footer. The header and footer stay put across states.
 * A sticky header is one compact row that stays at the top of the scrolling
 * <main>, below anything that sets --sticky-top there, and only screen
 * readers get its description. While mounted it publishes its height as
 * --table-header-height on <main>, so focus and scroll resets keep the rows
 * clear of both.
 *
 * Under a page's filter bar the card drops its header. Its tools go to the
 * bar, and the title stays for screen readers. `fill` lets the card shrink to
 * the height its parent gives it, with the rows scrolling inside, so the
 * footer stays on screen.
 */
export function DataTableFrame({
  title,
  description,
  count,
  tools,
  state,
  refreshFailed = false,
  error = "The data could not be loaded.",
  empty = "No data to display.",
  footer,
  beforeBody,
  stickyHeader = false,
  fill = false,
  children,
  className,
  ...props
}: Omit<React.ComponentProps<"section">, "title" | "aria-labelledby"> & {
  title: string
  description?: string
  count?: number
  tools?: React.ReactNode
  state: DataState
  /** The latest refresh failed and the rows are from an earlier one. */
  refreshFailed?: boolean
  error?: string
  empty?: React.ReactNode
  footer?: React.ReactNode
  /** Between the header (or the filter bar) and the rows, whatever their state. */
  beforeBody?: React.ReactNode
  stickyHeader?: boolean
  fill?: boolean
}) {
  const titleId = useId()
  const toolsSlot = useFilterBarToolsSlot()
  const [header, setHeader] = useState<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const main = stickyHeader ? header?.closest("main") : null
    if (!header || !main) return
    const publish = () =>
      main.style.setProperty("--table-header-height", `${header.getBoundingClientRect().height}px`)
    publish()
    const observer = new ResizeObserver(publish)
    observer.observe(header)
    return () => {
      observer.disconnect()
      main.style.removeProperty("--table-header-height")
    }
  }, [stickyHeader, header])
  // overflow-hidden would make the section a scroll container and pin the
  // sticky header to it instead of the page. The scroll margin lets focus
  // bring a row's controls out from under the header. Scroll padding on
  // <main> would also cover the sticky bars, and tapping one would scroll.
  const surface = cn(
    FRAME_SURFACE,
    stickyHeader &&
      "overflow-clip [&_tbody_*]:scroll-mt-[calc(var(--sticky-top,0px)+var(--table-header-height,0px))]",
    fill && "flex min-h-0 flex-col",
    className,
  )
  return (
    <section
      data-slot="data-table-frame"
      data-state={state}
      aria-labelledby={titleId}
      aria-busy={state === "loading"}
      className={surface}
      {...props}
    >
      {toolsSlot ? (
        <>
          <h2 id={titleId} className="sr-only">
            {title}
          </h2>
          {description && <p className="sr-only">{description}</p>}
          {tools && createPortal(tools, toolsSlot)}
        </>
      ) : (
        <header
          ref={setHeader}
          className={cn(
            "flex min-w-0 border-b border-border/50 px-4",
            stickyHeader
              ? "sticky top-[var(--sticky-top,0px)] z-20 flex-row items-center justify-between gap-2 bg-card py-2.5"
              : "flex-wrap items-center justify-between gap-3 py-3 sm:flex-nowrap",
          )}
        >
          <div className="min-w-0">
            <div className="flex flex-wrap items-baseline gap-2">
              <h2 id={titleId} className={PANEL_TITLE}>
                {title}
              </h2>
              {count !== undefined && (
                <span className="text-xs tabular-nums text-muted-foreground">
                  {count.toLocaleString()}
                </span>
              )}
            </div>
            {description && (
              <p
                className={
                  stickyHeader
                    ? "sr-only"
                    : "mt-0.5 text-sm leading-normal text-muted-foreground max-md:sr-only"
                }
              >
                {description}
              </p>
            )}
          </div>
          {tools && (
            <div
              className={cn(
                "flex min-w-0 flex-wrap items-center gap-2",
                stickyHeader && "shrink-0",
              )}
            >
              {tools}
            </div>
          )}
        </header>
      )}

      {refreshFailed && state === "ready" && (
        <div className="px-4 pt-3">
          <RefreshFailedBanner />
        </div>
      )}
      {beforeBody}
      {state === "loading" && <TableSkeleton />}
      {state === "error" && (
        <div data-slot="data-table-frame-error" className="p-4">
          <ErrorBanner title={error} />
        </div>
      )}
      {state === "empty" && (
        <div
          data-slot="data-table-frame-empty"
          className="flex min-h-40 items-center justify-center px-6 py-12 text-center text-sm text-muted-foreground"
        >
          {empty}
        </div>
      )}
      {state === "ready" && (
        <div className={cn("min-w-0 overflow-x-auto", fill && "flex min-h-0 flex-col")}>
          {children}
        </div>
      )}

      {footer && <footer className="border-t border-border/50 px-4 py-3">{footer}</footer>}
    </section>
  )
}
