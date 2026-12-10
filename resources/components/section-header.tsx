import { cn } from "@/lib/utils"

/** Section divider: uppercase tracked label + hairline rule, with optional
 *  controls at its end. */
export function SectionHeader({
  children,
  actions,
  className,
}: {
  children: React.ReactNode
  actions?: React.ReactNode
  className?: string
}) {
  return (
    <div className={cn("flex flex-wrap items-center gap-x-3 gap-y-2", className)}>
      <h2 className="text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground">
        {children}
      </h2>
      <div className="h-px min-w-4 flex-1 bg-border/50" />
      {actions && (
        <div className="ml-auto flex max-w-full shrink-0 flex-wrap items-center justify-end gap-3 empty:hidden">
          {actions}
        </div>
      )}
    </div>
  )
}
