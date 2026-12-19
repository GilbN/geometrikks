import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { useState, useRef } from "react"
import { Activity, Check, ChevronDown, Earth, Globe, Network, Server, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Popover, PopoverTrigger, PopoverContent, PopoverClose } from "@/components/ui/popover"
import { flowDimensions, type FlowState } from "@/lib/analytics-search"
import { changeAxis, layouts } from "./model"

export const labels = {
  country: "Country",
  asn: "ASN",
  server: "Server",
  host: "Host",
  status: "Status",
}
export const icons = { country: Earth, asn: Network, server: Server, host: Globe, status: Activity }
const descriptions = {
  country: "Where the client IP is located",
  asn: "The network the client IP belongs to",
  server: "The machine that logged the request",
  host: "The HTTP host the client requested",
  status: "The HTTP response class",
}
export type Controls = { state: FlowState; change: (state: FlowState) => void }
type Layout = (typeof layouts)[number]

function preset(state: FlowState, layout: Layout): FlowState {
  return {
    ...state,
    axes: layout.axes,
    side: layout.group === "server" && state.pins.status ? 1 : 0,
  }
}

const choice =
  "flex min-h-12 w-full items-center gap-3 rounded-md px-3 py-2 text-left hover:bg-muted aria-pressed:bg-primary/10 aria-pressed:text-primary"
export function Picker({
  state,
  change,
  index,
  layout,
}: Controls & { index?: number; layout?: Layout }) {
  const close = useRef<HTMLButtonElement>(null)
  const [column, setColumn] = useState(index)
  const [open, setOpen] = useState(false)
  const { axes } = state
  const axis =
    index === undefined
      ? layout?.group === "asn"
        ? "asn"
        : layout?.group === "server"
          ? "server"
          : axes[0]
      : axes[index]
  const Icon = icons[axis]
  const choose = (next: FlowState) => {
    change(next)
    setOpen(false)
  }
  return (
    <Popover
      open={open}
      onOpenChange={(value) => {
        setOpen(value)
        if (value) setColumn(index)
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          className="min-w-28 justify-between text-[13px] data-[state=open]:border-primary"
        >
          <Icon aria-hidden />
          {index === undefined ? (layout?.name ?? "Custom") : labels[axis]}
          <ChevronDown aria-hidden />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        collisionPadding={10}
        className="max-h-[var(--radix-popover-content-available-height)] w-[min(20rem,calc(100vw-24px))] gap-1 overflow-y-auto p-1.5"
      >
        <div className="flex items-center justify-between pl-3 text-xs text-muted-foreground">
          {column === undefined ? "Choose a layout" : "Group by"}
          <PopoverClose asChild>
            <Button ref={close} size="icon-sm" variant="ghost" aria-label="Close">
              <X />
            </Button>
          </PopoverClose>
        </div>
        {column === undefined ? (
          <>
            {layouts.map((option) => {
              const Mark = icons[option.group === "host" ? "country" : option.group]
              return (
                <button
                  key={option.name}
                  className={choice}
                  aria-pressed={layout === option}
                  onClick={() => choose(preset(state, option))}
                >
                  <Mark size={16} />
                  <span className="flex-1 font-medium">
                    {option.name}
                    <span className="block text-xs font-normal text-muted-foreground">
                      {option.axes.map((key) => labels[key]).join(" → ")}
                    </span>
                  </span>
                  {layout === option && <Check size={16} />}
                </button>
              )
            })}
            <div className="border-t p-1 text-xs text-muted-foreground">Edit columns</div>
            <div className="grid grid-cols-3 gap-1">
              {axes.map((key, position) => (
                <Button
                  key={key}
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    close.current?.focus()
                    setColumn(position)
                  }}
                >
                  {labels[key]}
                  <ChevronDown />
                </Button>
              ))}
            </div>
          </>
        ) : (
          flowDimensions.map((key) => {
            const Mark = icons[key]
            return (
              <button
                key={key}
                className={choice}
                aria-pressed={key === axes[column]}
                onClick={() => choose({ ...state, axes: changeAxis(axes, column, key) })}
              >
                <Mark size={16} />
                <span className="flex-1 font-medium">
                  {labels[key]}
                  <span className="block text-xs font-normal text-muted-foreground">
                    {descriptions[key]}
                  </span>
                </span>
                {key === axes[column] ? (
                  <Check size={16} />
                ) : (
                  axes.includes(key) && <span className="text-xs text-muted-foreground">Swap</span>
                )}
              </button>
            )
          })
        )}
      </PopoverContent>
    </Popover>
  )
}

export function Presets({
  state,
  change,
  layout,
  panelId,
}: Controls & { layout?: Layout; panelId: string }) {
  return (
    <Tabs
      activationMode="manual"
      value={layout?.name ?? ""}
      onValueChange={(value) => {
        const selected = layouts.find((option) => option.name === value)
        if (selected) change(preset(state, selected))
      }}
    >
      <TabsList aria-label="Flow layouts">
        {layouts.map((option) => {
          const Icon = icons[option.group === "host" ? "country" : option.group]
          return (
            <TabsTrigger aria-controls={panelId} key={option.name} value={option.name}>
              <Icon />
              {option.name}
            </TabsTrigger>
          )
        })}
      </TabsList>
    </Tabs>
  )
}
