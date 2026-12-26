import { useId } from "react"

import { ErrorBanner } from "@/components/error-banner"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { PANEL_TITLE } from "@/lib/typography"
import { cn } from "@/lib/utils"
import { FRAME_SURFACE } from "./frame"
import { RefreshFailedBanner } from "./refresh-failed-banner"
import type { DataState } from "./types"

/**
 * One card around a chart: title, help text and actions in the header, the
 * chart (or its loading/error/empty stand-in) in the body, an optional
 * legend in the footer. `readout` is a line under the title row that spans
 * the header, for a legend that carries the numbers. `bodyClassName` sets
 * the chart area's height so the card keeps the same height in every state.
 */
export function SignalPanel({
  title,
  description,
  state,
  refreshFailed = false,
  actions,
  legend,
  readout,
  error = "The chart data could not be loaded.",
  empty = "No data for this range.",
  onRetry,
  bodyClassName = "min-h-64",
  children,
  className,
  ...props
}: Omit<React.ComponentProps<"section">, "title" | "aria-labelledby"> & {
  title: string
  description?: string
  state: DataState
  /** The latest refresh failed and the chart shows an earlier result. */
  refreshFailed?: boolean
  actions?: React.ReactNode
  legend?: React.ReactNode
  readout?: React.ReactNode
  error?: string
  empty?: string
  onRetry?: () => void
  bodyClassName?: string
}) {
  const titleId = useId()
  return (
    <section
      data-slot="signal-panel"
      data-state={state}
      aria-labelledby={titleId}
      aria-busy={state === "loading"}
      className={cn(FRAME_SURFACE, className)}
      {...props}
    >
      {/* Phones keep the title and the controls on one line. The actions box
          dissolves into the header so a SignalPanelNote can drop to a line
          of its own instead of pushing the controls under the title. */}
      <header
        className={cn(
          "flex min-w-0 gap-2 border-b border-border/50 px-4 py-3",
          readout
            ? // Below 1280px a readout header gives its notes a line of their own, as phones do.
              "flex-wrap items-center gap-y-0.5 pb-[11px] max-xl:[&_[data-slot=signal-panel-note]]:order-last max-xl:[&_[data-slot=signal-panel-note]]:basis-full"
            : "max-md:flex-wrap max-md:items-center md:items-start md:justify-between",
        )}
      >
        <div
          className={cn(
            "min-w-0 max-md:flex-1 max-md:[overflow-wrap:anywhere]",
            // A wide readout header keeps its title on one line and truncates the notes beside it.
            readout && "max-xl:flex-1 xl:shrink-0 xl:whitespace-nowrap",
          )}
        >
          <h2 id={titleId} className={PANEL_TITLE}>
            {title}
          </h2>
          {description && (
            <p className="mt-0.5 text-sm leading-normal text-muted-foreground max-md:sr-only">
              {description}
            </p>
          )}
        </div>
        {actions && (
          <div
            className={cn(
              "flex items-center gap-2 text-xs text-muted-foreground max-md:contents",
              readout
                ? "max-xl:contents xl:min-w-0 xl:flex-1 xl:justify-end"
                : "shrink-0 flex-wrap",
            )}
          >
            {actions}
          </div>
        )}
        {readout && <div className="min-w-0 basis-full max-xl:order-last">{readout}</div>}
      </header>

      {refreshFailed && state === "ready" && (
        <div className="px-4 pt-3">
          <RefreshFailedBanner />
        </div>
      )}
      <div className={cn("min-w-0 p-4", bodyClassName)}>
        {state === "loading" && <Skeleton className="h-full min-h-[inherit] w-full" aria-hidden />}
        {state === "error" && (
          <div className="space-y-3">
            <ErrorBanner title={error} />
            {onRetry && (
              <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                Try again
              </Button>
            )}
          </div>
        )}
        {state === "empty" && (
          <div className="flex h-full min-h-[inherit] items-center justify-center text-center text-sm text-muted-foreground">
            {empty}
          </div>
        )}
        {state === "ready" && children}
      </div>

      {legend && (
        <footer className="border-t border-border/50 px-4 py-2.5 text-xs text-muted-foreground">
          {legend}
        </footer>
      )}
    </section>
  )
}

/** A line of header text among a SignalPanel's actions. Phones show it on its
 *  own line under the title row. */
export function SignalPanelNote({ children }: { children: React.ReactNode }) {
  return (
    <span
      data-slot="signal-panel-note"
      className="max-md:order-last max-md:basis-full xl:min-w-0 xl:truncate"
    >
      {children}
    </span>
  )
}
