import * as React from "react"
import { cn } from "@/lib/utils"
import { measureContentBox, observeSettledResize } from "@/lib/layout-transition"
import * as RechartsPrimitive from "recharts"
import type { TooltipValueType } from "recharts"

// Format: { THEME_NAME: CSS_SELECTOR }
const THEMES = { light: "", dark: ".dark" } as const

const INITIAL_DIMENSION = { width: 320, height: 200 } as const
type TooltipNameType = number | string

export type ChartConfig = Record<
  string,
  {
    label?: React.ReactNode
    icon?: React.ComponentType
  } & (
    | { color?: string; theme?: never }
    | { color?: never; theme: Record<keyof typeof THEMES, string> }
  )
>

type ChartContextProps = {
  config: ChartConfig
}

const ChartContext = React.createContext<ChartContextProps | null>(null)

function useChart() {
  const context = React.useContext(ChartContext)

  if (!context) {
    throw new Error("useChart must be used within a <ChartContainer />")
  }

  return context
}

/** Recharts interpolates every vertex in JS per frame; skip the sweep on dense hourly series. */
const MAX_ANIMATED_SERIES_POINTS = 400

/**
 * Keeps Recharts animations active on mount and whenever `data` or `view`
 * changes, while disabling them on container resizes and dense series so
 * toggling the sidebar, resizing the window, or loading multi-month hourly
 * data redraws in one pass instead of running a multi-frame JS sweep.
 */
function useChartResizeAnimation(
  data: unknown,
  view?: unknown,
): {
  isAnimationActive: boolean | "auto"
  onResize: () => void
} {
  const [suppressed, setSuppressed] = React.useState(false)
  const [prev, setPrev] = React.useState({ data, view })
  if (prev.data !== data || prev.view !== view) {
    setPrev({ data, view })
    if (suppressed) setSuppressed(false)
  }
  const onResize = React.useCallback(() => setSuppressed(true), [])
  const dense = Array.isArray(data) && data.length > MAX_ANIMATED_SERIES_POINTS
  return { isAnimationActive: suppressed || dense ? false : "auto", onResize }
}

function ChartContainer({
  id,
  className,
  children,
  config,
  initialDimension = INITIAL_DIMENSION,
  onResize,
  ref,
  ...props
}: React.ComponentProps<"div"> & {
  config: ChartConfig
  children: React.ComponentProps<typeof RechartsPrimitive.ResponsiveContainer>["children"]
  initialDimension?: {
    width: number
    height: number
  }
  /** Called right before a container resize commits new chart dimensions. */
  onResize?: () => void
}) {
  const uniqueId = React.useId()
  const chartId = `chart-${id ?? uniqueId.replace(/:/g, "")}`
  const containerRef = React.useRef<HTMLDivElement | null>(null)
  const scalerRef = React.useRef<HTMLDivElement | null>(null)
  const [size, setSize] = React.useState<{ width: number; height: number } | null>(() =>
    typeof ResizeObserver === "undefined" ? initialDimension : null,
  )
  const sizeRef = React.useRef(size)
  sizeRef.current = size
  const hasMeasuredRef = React.useRef(false)
  const onResizeRef = React.useRef(onResize)
  onResizeRef.current = onResize

  const setRefs = React.useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node
      if (typeof ref === "function") {
        const cleanup = ref(node)
        if (typeof cleanup === "function") {
          return () => {
            containerRef.current = null
            cleanup()
          }
        }
        return undefined
      }
      if (ref) ref.current = node
      return undefined
    },
    [ref],
  )

  React.useLayoutEffect(() => {
    const node = containerRef.current
    if (!node || typeof ResizeObserver === "undefined") return

    const clearScale = () => {
      const scaler = scalerRef.current
      if (scaler) scaler.style.transform = ""
      node.style.overflowX = ""
    }

    const applySize = (next: { width: number; height: number }, isResize: boolean) => {
      if (next.width <= 0 || next.height <= 0) return
      const current = sizeRef.current
      if (current && current.width === next.width && current.height === next.height) {
        clearScale()
        return
      }
      if (isResize) onResizeRef.current?.()
      sizeRef.current = next
      setSize(next)
    }

    const initial = measureContentBox(node)
    if (initial.width > 0 && initial.height > 0) {
      hasMeasuredRef.current = true
      applySize(initial, false)
    }

    const disconnect = observeSettledResize(node, {
      onTransitionResize: (next) => {
        if (next.width <= 0 || next.height <= 0) return
        if (!hasMeasuredRef.current) {
          hasMeasuredRef.current = true
          applySize(next, false)
          return
        }
        const current = sizeRef.current
        if (!current) return
        if (next.width === current.width && next.height === current.height) {
          clearScale()
          return
        }
        const scaler = scalerRef.current
        if (scaler && current.width > 0 && current.height > 0) {
          const sx = next.width / current.width
          const sy = next.height / current.height
          scaler.style.transform = sy === 1 ? `scaleX(${sx})` : `scale(${sx}, ${sy})`
          node.style.overflowX = "clip"
        }
      },
      onResize: (next) => {
        if (!hasMeasuredRef.current) {
          if (next.width > 0 && next.height > 0) {
            hasMeasuredRef.current = true
            applySize(next, false)
          }
          return
        }
        applySize(next, true)
      },
    })

    return () => {
      disconnect()
      clearScale()
    }
  }, [])

  const measuredWidth = size?.width ?? 0
  const measuredHeight = size?.height ?? 0
  React.useLayoutEffect(() => {
    const scaler = scalerRef.current
    if (scaler) scaler.style.transform = ""
    if (containerRef.current) containerRef.current.style.overflowX = ""
  }, [measuredWidth, measuredHeight])

  return (
    <ChartContext.Provider value={{ config }}>
      <div
        ref={setRefs}
        data-slot="chart"
        data-chart={chartId}
        className={cn(
          "flex aspect-video justify-center text-xs [&_.recharts-cartesian-axis-tick_text]:fill-muted-foreground [&_.recharts-cartesian-grid_line[stroke='#ccc']]:stroke-border/50 [&_.recharts-curve.recharts-tooltip-cursor]:stroke-border [&_.recharts-dot[stroke='#fff']]:stroke-transparent [&_.recharts-layer]:outline-hidden [&_.recharts-polar-grid_[stroke='#ccc']]:stroke-border [&_.recharts-radial-bar-background-sector]:fill-muted [&_.recharts-rectangle.recharts-tooltip-cursor]:fill-muted [&_.recharts-reference-line_[stroke='#ccc']]:stroke-border [&_.recharts-sector]:outline-hidden [&_.recharts-sector[stroke='#fff']]:stroke-transparent [&_.recharts-surface]:outline-hidden",
          className,
        )}
        {...props}
      >
        <ChartStyle id={chartId} config={config} />
        <div ref={scalerRef} className="size-full min-w-0 origin-top-left">
          {size && (
            <RechartsPrimitive.ResponsiveContainer width={size.width} height={size.height}>
              {children}
            </RechartsPrimitive.ResponsiveContainer>
          )}
        </div>
      </div>
    </ChartContext.Provider>
  )
}

const ChartStyle = ({ id, config }: { id: string; config: ChartConfig }) => {
  const colorConfig = Object.entries(config).filter(([, config]) => config.theme ?? config.color)

  if (!colorConfig.length) {
    return null
  }

  return (
    <style
      dangerouslySetInnerHTML={{
        __html: Object.entries(THEMES)
          .map(
            ([theme, prefix]) => `
${prefix} [data-chart=${id}] {
${colorConfig
  .map(([key, itemConfig]) => {
    const color = itemConfig.theme?.[theme as keyof typeof itemConfig.theme] ?? itemConfig.color
    return color ? `  --color-${key}: ${color};` : null
  })
  .join("\n")}
}
`,
          )
          .join("\n"),
      }}
    />
  )
}

const ChartTooltip = RechartsPrimitive.Tooltip

function ChartTooltipContent({
  active,
  payload,
  className,
  indicator = "dot",
  hideLabel = false,
  hideIndicator = false,
  label,
  labelFormatter,
  labelClassName,
  formatter,
  color,
  nameKey,
  labelKey,
}: React.ComponentProps<typeof RechartsPrimitive.Tooltip> &
  React.ComponentProps<"div"> & {
    hideLabel?: boolean
    hideIndicator?: boolean
    indicator?: "line" | "dot" | "dashed"
    nameKey?: string
    labelKey?: string
  } & Omit<
    RechartsPrimitive.DefaultTooltipContentProps<TooltipValueType, TooltipNameType>,
    "accessibilityLayer"
  >) {
  const { config } = useChart()

  const tooltipLabel = React.useMemo(() => {
    if (hideLabel || !payload?.length) {
      return null
    }

    const [item] = payload
    const key = `${labelKey ?? item?.dataKey ?? item?.name ?? "value"}`
    const itemConfig = getPayloadConfigFromPayload(config, item, key)
    const value =
      !labelKey && typeof label === "string" ? (config[label]?.label ?? label) : itemConfig?.label

    if (labelFormatter) {
      return (
        <div className={cn("font-medium", labelClassName)}>{labelFormatter(value, payload)}</div>
      )
    }

    if (!value) {
      return null
    }

    return <div className={cn("font-medium", labelClassName)}>{value}</div>
  }, [label, labelFormatter, payload, hideLabel, labelClassName, config, labelKey])

  if (!active || !payload?.length) {
    return null
  }

  const nestLabel = payload.length === 1 && indicator !== "dot"

  return (
    <div
      className={cn(
        "grid min-w-32 items-start gap-1.5 rounded-lg border border-border/50 bg-background px-2.5 py-1.5 text-xs shadow-xl",
        className,
      )}
    >
      {!nestLabel ? tooltipLabel : null}
      <div className="grid gap-1.5">
        {payload
          .filter((item) => item.type !== "none")
          .map((item, index) => {
            const key = `${nameKey ?? item.name ?? item.dataKey ?? "value"}`
            const itemConfig = getPayloadConfigFromPayload(config, item, key)
            const indicatorColor = color ?? item.payload?.fill ?? item.color

            return (
              <div
                key={index}
                className={cn(
                  "flex w-full flex-wrap items-stretch gap-2 [&>svg]:h-2.5 [&>svg]:w-2.5 [&>svg]:text-muted-foreground",
                  indicator === "dot" && "items-center",
                )}
              >
                {formatter && item?.value !== undefined && item.name ? (
                  formatter(item.value, item.name, item, index, item.payload)
                ) : (
                  <>
                    {itemConfig?.icon ? (
                      <itemConfig.icon />
                    ) : (
                      !hideIndicator && (
                        <div
                          className={cn(
                            "shrink-0 rounded-[2px] border-(--color-border) bg-(--color-bg)",
                            {
                              "h-2.5 w-2.5": indicator === "dot",
                              "w-1": indicator === "line",
                              "w-0 border-[1.5px] border-dashed bg-transparent":
                                indicator === "dashed",
                              "my-0.5": nestLabel && indicator === "dashed",
                            },
                          )}
                          style={
                            {
                              "--color-bg": indicatorColor,
                              "--color-border": indicatorColor,
                            } as React.CSSProperties
                          }
                        />
                      )
                    )}
                    <div
                      className={cn(
                        "flex flex-1 justify-between leading-none",
                        nestLabel ? "items-end" : "items-center",
                      )}
                    >
                      <div className="grid gap-1.5">
                        {nestLabel ? tooltipLabel : null}
                        <span className="text-muted-foreground">
                          {itemConfig?.label ?? item.name}
                        </span>
                      </div>
                      {item.value != null && (
                        <span className="font-mono font-medium text-foreground tabular-nums">
                          {typeof item.value === "number"
                            ? item.value.toLocaleString()
                            : String(item.value)}
                        </span>
                      )}
                    </div>
                  </>
                )}
              </div>
            )
          })}
      </div>
    </div>
  )
}

const ChartLegend = RechartsPrimitive.Legend

function ChartLegendContent({
  className,
  hideIcon = false,
  payload,
  verticalAlign = "bottom",
  nameKey,
}: React.ComponentProps<"div"> & {
  hideIcon?: boolean
  nameKey?: string
} & RechartsPrimitive.DefaultLegendContentProps) {
  const { config } = useChart()

  if (!payload?.length) {
    return null
  }

  return (
    <div
      className={cn(
        "flex items-center justify-center gap-4",
        verticalAlign === "top" ? "pb-3" : "pt-3",
        className,
      )}
    >
      {payload
        .filter((item) => item.type !== "none")
        .map((item, index) => {
          const key = `${nameKey ?? item.dataKey ?? "value"}`
          const itemConfig = getPayloadConfigFromPayload(config, item, key)

          return (
            <div
              key={index}
              className={cn(
                "flex items-center gap-1.5 [&>svg]:h-3 [&>svg]:w-3 [&>svg]:text-muted-foreground",
              )}
            >
              {itemConfig?.icon && !hideIcon ? (
                <itemConfig.icon />
              ) : (
                <div
                  className="h-2 w-2 shrink-0 rounded-[2px]"
                  style={{
                    backgroundColor: item.color,
                  }}
                />
              )}
              {itemConfig?.label}
            </div>
          )
        })}
    </div>
  )
}

function getPayloadConfigFromPayload(config: ChartConfig, payload: unknown, key: string) {
  if (typeof payload !== "object" || payload === null) {
    return undefined
  }

  const payloadPayload =
    "payload" in payload && typeof payload.payload === "object" && payload.payload !== null
      ? payload.payload
      : undefined

  let configLabelKey: string = key

  if (key in payload && typeof payload[key as keyof typeof payload] === "string") {
    configLabelKey = payload[key as keyof typeof payload] as string
  } else if (
    payloadPayload &&
    key in payloadPayload &&
    typeof payloadPayload[key as keyof typeof payloadPayload] === "string"
  ) {
    configLabelKey = payloadPayload[key as keyof typeof payloadPayload] as string
  }

  return configLabelKey in config ? config[configLabelKey] : config[key]
}

export {
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
  ChartLegend,
  ChartLegendContent,
  ChartStyle,
  useChartResizeAnimation,
}
