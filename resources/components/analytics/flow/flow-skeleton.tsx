import { Fragment, useId } from "react"
import { CardTitle } from "@/components/ui/card"
import { Skeleton } from "@/components/ui/skeleton"
import type { FlowState } from "@/lib/analytics-search"
import { icons, labels } from "./controls"
import { diagramGrid, hasGlyph } from "./diagram"

const widths = ["78%", "60%", "88%", "68%", "52%"]

export function FlowSkeleton({
  state,
  compact,
  narrow,
}: {
  state: FlowState
  compact: boolean
  narrow: boolean
}) {
  const gradient = useId()
  const { axes, side, pins } = state
  const visible = narrow ? axes.slice(side, side + 2) : axes
  return (
    <>
      <div className="border-b pb-3 max-[365px]:pb-1">
        <CardTitle>Traffic flow</CardTitle>
        <p role="status" className="mt-1 text-[13px] text-muted-foreground phone:text-xs">
          Counting requests…
        </p>
        <div aria-hidden className="hidden h-10 items-center justify-between max-[365px]:flex">
          <div className="h-4 w-24 rounded bg-muted" />
          <div className="h-4 w-20 rounded bg-muted" />
        </div>
        <Skeleton className="mt-1 h-5 w-full max-w-lg phone:h-8" />
        <div
          aria-hidden
          className="mt-1 hidden h-4 w-3/4 max-w-64 rounded bg-muted motion-reduce:block"
        />
      </div>
      <div aria-hidden className="flex flex-col gap-3 phone:gap-2.5">
        <div
          className={`flex h-9 justify-between ${compact ? "pointer-coarse:h-10" : "pointer-coarse:h-12"}`}
        >
          <div className="w-2/5 max-w-76 rounded-lg bg-muted" />
          <div className="w-2/5 max-w-31 rounded-lg bg-muted" />
        </div>
        {Object.values(pins).some((value) => value !== undefined) && (
          <div className="h-8 w-40 rounded-md bg-muted pointer-coarse:h-10" />
        )}
        <div
          className={`flex items-center justify-between px-3 text-[13px] text-muted-foreground phone:text-xs ${compact && !narrow ? "h-[25px]" : narrow ? "h-9 pointer-coarse:h-12" : "h-9 pointer-coarse:h-10"}`}
        >
          {visible.map((axis) => {
            const Icon = icons[axis]
            return (
              <span key={axis} className="flex items-center gap-2">
                <Icon size={16} />
                {labels[axis]}
              </span>
            )
          })}
        </div>
        <Skeleton
          className="grid grid-rows-1 bg-transparent text-muted-foreground motion-reduce:animate-none"
          style={diagramGrid(narrow, widths.length)}
        >
          {visible.map((axis, index) => (
            <Fragment key={axis}>
              {index > 0 && (
                <svg
                  viewBox="0 0 100 100"
                  preserveAspectRatio="none"
                  className={index === 2 ? "size-full min-w-0 rotate-180" : "size-full min-w-0"}
                  fill="none"
                  stroke={`url(#${gradient}-${index})`}
                >
                  <defs>
                    <linearGradient id={`${gradient}-${index}`}>
                      <stop stopColor="currentColor" />
                      <stop offset="1" stopColor="var(--primary)" />
                    </linearGradient>
                  </defs>
                  <path
                    d="M0 9 C50 9 50 29 100 29 M0 30 C50 30 50 10 100 10 M0 50 C50 50 50 70 100 70 M0 70 C50 70 50 90 100 90 M0 90 C50 90 50 50 100 50"
                    strokeWidth="5"
                    opacity=".28"
                  />
                  <path
                    d="M0 14 C50 14 50 65 100 65 M0 35 C50 35 50 45 100 45 M0 65 C50 65 50 15 100 15 M0 85 C50 85 50 34 100 34"
                    strokeWidth="2"
                    opacity=".17"
                  />
                </svg>
              )}
              <div className="flex flex-col justify-around px-3 phone:px-1.5">
                {widths.map((width) => (
                  <div key={width} className="flex items-center gap-2">
                    {hasGlyph(axis, compact) && (
                      <div className="size-6 rounded-md bg-current/20 phone:size-4" />
                    )}
                    <div className="flex-1 space-y-2">
                      <div className="h-3 rounded-sm bg-current/30" style={{ width }} />
                      <div className="h-2 w-2/5 rounded-sm bg-current/20" />
                    </div>
                  </div>
                ))}
              </div>
            </Fragment>
          ))}
        </Skeleton>
        <div className="h-12 rounded-lg bg-muted" />
        <div className="h-4 w-40 rounded bg-muted" />
        {widths.map((width) => (
          <div key={width} className="flex justify-between border-t py-3">
            <div className="h-3 w-1/4 rounded bg-muted" />
            <div className="h-3 w-1/2 rounded bg-muted" />
          </div>
        ))}
      </div>
    </>
  )
}
