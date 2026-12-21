import { useCallback, useLayoutEffect, useRef, useState, type Ref } from "react"
import { Check, Copy, ListChecks } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { TableCell, TableHead } from "@/components/ui/table"
import { formatRows, type CopyField, type CopyFormat } from "@/lib/copy-rows"
import { copyWithToast } from "@/lib/copy-with-toast"
import { cn } from "@/lib/utils"
import { emptySelection, retainPage, toggleRow, type RowKey, type Selection } from "./row-selection"
import { rowActivation, stopRowActivation } from "./row-activation"
import type { DataState } from "./types"

export const selectionColumn = { key: "select", width: "2.25rem" }

export function useRowSelection(resetKey: string, narrow: boolean) {
  const [previous, setPrevious] = useState(resetKey)
  const [selection, setSelection] = useState<Selection | null>(null)
  if (previous !== resetKey) {
    setPrevious(resetKey)
    if (selection) setSelection(emptySelection)
  }
  return { selection, setSelection, narrow, paused: !narrow && !!selection?.keys.size }
}

function SelectionBox({
  checked,
  label,
  disabled,
  toggle,
  track,
}: {
  checked: boolean | "indeterminate"
  label: string
  disabled: boolean
  toggle: (shift: boolean) => void
  track: Ref<HTMLButtonElement>
}) {
  return (
    <div className="flex justify-center select-none" {...stopRowActivation}>
      <Checkbox
        ref={track}
        aria-label={label}
        aria-disabled={disabled}
        checked={checked}
        className="after:-inset-x-2"
        onClick={(event) => {
          if (!disabled) toggle(event.shiftKey)
        }}
        onKeyDown={(event) => {
          if (event.key !== " ") return
          event.preventDefault()
          if (!event.repeat && !disabled) toggle(event.shiftKey)
        }}
      />
    </div>
  )
}

export interface SelectionControls {
  keys: ReadonlySet<RowKey>
  toggle: (key: RowKey, shift: boolean) => void
  disabled: boolean
  track: Ref<HTMLButtonElement>
}

export function selectableRow(
  controls: SelectionControls | undefined,
  key: RowKey,
  open: () => void,
) {
  const props = rowActivation<HTMLTableRowElement>(
    open,
    controls ? (shift) => controls.toggle(key, shift) : undefined,
  )
  if (!controls?.keys.has(key)) return props
  return {
    ...props,
    "aria-selected": true,
    className: cn(props.className, "bg-primary/[0.09] hover:bg-primary/[0.13]"),
  }
}

export function SelectionCell({
  controls,
  rowKey,
  label,
}: {
  controls: SelectionControls
  rowKey: RowKey
  label: string
}) {
  return (
    <TableCell className="w-9 px-0">
      <SelectionBox
        track={controls.track}
        checked={controls.keys.has(rowKey)}
        label={label}
        disabled={controls.disabled}
        toggle={(shift) => controls.toggle(rowKey, shift)}
      />
    </TableCell>
  )
}

function useSelectionFocus() {
  const frame = useRef<HTMLElement>(null)
  const button = useRef<HTMLButtonElement | null>(null)
  const header = useRef<HTMLButtonElement | null>(null)
  const restore = useRef(false)
  const track = useCallback((element: HTMLElement | null) => {
    if (!element) return
    return () => {
      if (element.contains(document.activeElement)) restore.current = true
    }
  }, [])
  const trackHeader = useCallback(
    (node: HTMLButtonElement | null) => {
      header.current = node
      return track(node)
    },
    [track],
  )
  const trackButton = useCallback(
    (node: HTMLButtonElement | null) => {
      button.current = node
      return track(node)
    },
    [track],
  )
  useLayoutEffect(() => {
    if (!restore.current) return
    let id = 0
    let tries = 0
    // A new narrow body has no rows until the virtualizer measures its scroller.
    const focus = () => {
      if (document.activeElement !== document.body) {
        restore.current = false
        return
      }
      const target =
        [header.current, button.current].find((node) => node?.isConnected && !node.disabled) ??
        frame.current?.querySelector<HTMLElement>("tbody tr[data-index]")
      if (!target && ++tries < 10) {
        id = requestAnimationFrame(focus)
        return
      }
      restore.current = false
      target?.focus()
    }
    focus()
    return () => cancelAnimationFrame(id)
  })
  return { frame, track, trackHeader, trackButton, header }
}

export function useSelectionControls<Row>(
  { selection, setSelection, narrow }: ReturnType<typeof useRowSelection>,
  {
    rows,
    getRowKey,
    state,
    isSuccess,
    isPlaceholderData,
    autoRefresh,
    fields,
  }: {
    rows: readonly Row[]
    getRowKey: (row: Row) => RowKey
    state: DataState
    isSuccess: boolean
    isPlaceholderData: boolean
    autoRefresh: boolean
    fields: readonly CopyField<Row>[]
  },
) {
  const { frame, track, trackHeader, trackButton, header } = useSelectionFocus()
  useLayoutEffect(() => {
    if (!selection || !isSuccess || isPlaceholderData) return
    const current = retainPage(selection, rows.map(getRowKey))
    if (current !== selection) setSelection(current)
  }, [selection, setSelection, isSuccess, isPlaceholderData, rows, getRowKey])
  const active = selection && !narrow && state === "ready" ? selection : null
  const selected = active ? rows.filter((row) => active.keys.has(getRowKey(row))) : []
  const count = selected.length
  const all = count > 0 && count === rows.length
  const controls: SelectionControls | undefined = active
    ? {
        keys: active.keys,
        track,
        disabled: isPlaceholderData,
        toggle(key, shift) {
          if (!isPlaceholderData) setSelection(toggleRow(active, rows.map(getRowKey), key, shift))
        },
      }
    : undefined
  function copy(format: CopyFormat, source: HTMLElement) {
    void copyWithToast(
      formatRows(fields, selected, format),
      `Copied ${count} ${count === 1 ? "row" : "rows"} as ${format === "raw" ? "plain text" : format}`,
      source,
      // The default bottom-right toast covers the copy buttons.
      { position: "top-center" },
    )
  }
  const Icon = selection ? Check : ListChecks
  return {
    frame,
    controls,
    button: !narrow && (
      <Button
        ref={trackButton}
        variant="outline"
        size="sm"
        className="h-8"
        disabled={!selection && state !== "ready"}
        onClick={() => setSelection(selection ? null : emptySelection)}
      >
        <Icon className="mr-1 size-3.5" />
        {selection ? "Done" : "Select"}
      </Button>
    ),
    header: active && (
      <TableHead className="w-9 px-0">
        <SelectionBox
          track={trackHeader}
          label="Select all rows on this page"
          checked={all || (count ? "indeterminate" : false)}
          disabled={isPlaceholderData}
          toggle={() => {
            if (!isPlaceholderData)
              setSelection(
                all ? emptySelection : { keys: new Set(rows.map(getRowKey)), anchor: null },
              )
          }}
        />
      </TableHead>
    ),
    status: selection && (
      <span role="status" className="sr-only">
        {count} selected
      </span>
    ),
    bar: count ? (
      <div ref={track} className="flex items-center gap-3 px-3 py-2 text-xs">
        <span className="font-medium tabular-nums">{count} selected</span>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => {
            setSelection(emptySelection)
            header.current?.focus()
          }}
        >
          Clear
        </Button>
        {autoRefresh && <span className="text-muted-foreground">Table refresh paused</span>}
        <div className="ml-auto flex gap-2">
          {(["JSON", "Markdown", "raw"] as const).map((format) => (
            <Button
              key={format}
              variant="outline"
              size="sm"
              className="h-8 pointer-coarse:h-10"
              disabled={!fields.length}
              onClick={(event) => copy(format, event.currentTarget)}
            >
              <Copy />
              Copy {format}
            </Button>
          ))}
        </div>
      </div>
    ) : null,
  }
}
