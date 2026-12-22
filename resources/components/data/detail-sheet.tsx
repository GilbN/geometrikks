import {
  useEffect,
  useId,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react"
import { createPortal } from "react-dom"
import { useSearch } from "@tanstack/react-router"
import { ChevronLeft, ChevronRight, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet"
import { Skeleton } from "@/components/ui/skeleton"
import {
  DockToggle,
  InspectorDock,
  OUTSIDE_PAGE,
  useLastPageFocus,
} from "@/components/ip-inspector/inspector-dock"
import {
  inspectedRowVersion,
  setRecordMarkShown,
  subscribeInspectedRow,
  tableRecordStepper,
  type RecordStepper,
} from "@/components/ip-inspector/inspected-row"
import { moveRow } from "@/components/data/table-shortcuts"
import { useShortcutAction } from "@/components/shortcuts/keyboard-shortcuts"
import { isClientError } from "@/lib/crowdsec-errors"
import { useIpInspectorDock, useShownRecord } from "@/lib/ip-inspector"
import { useOverlayEntry } from "@/lib/overlay-history"
import { DETAIL_TEXT } from "@/lib/typography"
import { cn } from "@/lib/utils"

// An IP inspector can replace a record sheet. Keep the original row as a
// fallback when the inspector's immediate opener unmounts with that sheet.
const sheetOpeners = new WeakMap<EventTarget, HTMLElement[]>()

/** Right-side record viewer: full-screen on phones, a bounded panel from
 * `sm` up. The body scrolls; the header and the optional footer stay. A
 * record given `dock` shows in the dock beside the page where it fits. */
export function DetailSheet({
  open,
  onOpenChange,
  topLine,
  title,
  description,
  children,
  footer,
  actions,
  className,
  historyEntry = true,
  returnFocus,
  dock,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** A row above the title. */
  topLine?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  children: React.ReactNode
  footer?: React.ReactNode
  /** Header buttons placed before the close button. */
  actions?: React.ReactNode
  className?: string
  /** Off for a sheet whose opener pushes a history entry of its own. */
  historyEntry?: boolean
  /** Where focus goes on close when every element that opened the sheet is gone. */
  returnFocus?: () => HTMLElement | null
  /** A page's record from the URL, which shares the dock with the inspector.
   *  `label` names it in the inspector's link back. `stepper` moves it to
   *  the next or previous record, by default through the log table's rows. */
  dock?: { label: string; stepper?: RecordStepper }
}) {
  const openerRef = useRef<HTMLElement[]>([])
  const contentRef = useRef<HTMLDivElement>(null)
  const overlayId = useId()
  useOverlayEntry(`detail-sheet-${overlayId}`, historyEntry && open, () => onOpenChange(false))
  // The backdrop fades out faster than the panel slides. Reopened in between,
  // as by Back right after Inspect IP, the new backdrop would mount after the
  // leaving panel and cover it, so each open gets a fresh sheet.
  const [openings, setOpenings] = useState({ open, count: 0 })
  if (open !== openings.open) setOpenings({ open, count: openings.count + (open ? 1 : 0) })
  const shared = useIpInspectorDock()
  // A hand-made link can name an IP and a record; the inspector keeps the dock.
  const inspecting = useSearch({
    strict: false,
    select: (search) => typeof search.inspect === "string" && search.inspect !== "",
  })
  const dockable = dock !== undefined && shared.canDock
  const wantsDock = dockable && shared.docked && !inspecting
  const recordKey = useSearch({
    strict: false,
    select: (search) => `${String(search.record)} ${String(search.at)} ${String(search.decision)}`,
  })
  const [focusDockToggle, setFocusDockToggle] = useState(false)
  useEffect(() => {
    if (open) return
    setFocusDockToggle(false)
    // The overlay hands these to the dock; a closed dock must not keep an
    // earlier overlay's row.
    if (wantsDock) openerRef.current = []
  }, [open, wantsDock])
  useShownRecord(open ? dock?.label : undefined)

  // The shell sets the slot in its first commit. A record opened by a link
  // waits for it rather than flash the overlay.
  if (wantsDock)
    return open && shared.slot
      ? createPortal(
          <DockedRecord
            stepper={dock?.stepper ?? tableRecordStepper}
            contentKey={recordKey}
            topLine={topLine}
            title={title}
            description={description}
            footer={footer}
            actions={
              <>
                {actions}
                <RecordStepButtons stepper={dock?.stepper ?? tableRecordStepper} />
                <DockToggle
                  noun="record"
                  docked
                  onDockedChange={() => {
                    setFocusDockToggle(false)
                    shared.setDocked(false)
                  }}
                />
              </>
            }
            onClose={() => onOpenChange(false)}
            returnFocus={() =>
              openerRef.current.find((element) => element.isConnected) ?? returnFocus?.() ?? null
            }
            focusToggle={focusDockToggle}
          >
            {children}
          </DockedRecord>,
          shared.slot,
        )
      : null

  return (
    <Sheet key={openings.count} open={open} onOpenChange={onOpenChange}>
      <SheetContent
        ref={contentRef}
        side="right"
        size="full-mobile"
        aria-modal="true"
        showCloseButton={false}
        className={cn("gap-0", className)}
        onOpenAutoFocus={(event) => {
          const opener = document.activeElement
          const previousSheet =
            opener?.closest('[data-slot="sheet-content"]') ??
            document.querySelector('[data-slot="sheet-content"][data-state="closed"]')
          const previousOpeners = previousSheet ? (sheetOpeners.get(previousSheet) ?? []) : []
          openerRef.current =
            opener instanceof HTMLElement && opener !== document.body
              ? [opener, ...previousOpeners]
              : previousOpeners
          if (event.target) sheetOpeners.set(event.target, openerRef.current)
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (document.querySelector('[data-slot="sheet-content"][data-state="open"]')) return
          // Something that replaced the sheet, such as the docked inspector, took focus.
          const active = document.activeElement
          if (active && active !== document.body && !contentRef.current?.contains(active)) return
          const target = openerRef.current.find((element) => element.isConnected) ?? returnFocus?.()
          target?.focus({ preventScroll: true })
        }}
      >
        <SheetHeader className="grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 border-b border-border/50">
          {topLine && <div className="col-span-2">{topLine}</div>}
          <SheetTitle>{title}</SheetTitle>
          {/* Spans the description row too, so it centres on the whole header. The negative margins
              stop it from making a title-only header taller. */}
          <div className={cn("flex items-center gap-1", description && "row-span-2")}>
            {actions}
            {dockable && !inspecting && (
              <DockToggle
                noun="record"
                docked={false}
                onDockedChange={() => {
                  setFocusDockToggle(true)
                  shared.setDocked(true)
                }}
              />
            )}
            <SheetClose asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                className="-my-1.5 pointer-coarse:-my-3 pointer-coarse:size-11"
              >
                <XIcon />
                <span className="sr-only">Close</span>
              </Button>
            </SheetClose>
          </div>
          <SheetDescription className={cn(!description && "sr-only")}>
            {description ?? "Record details"}
          </SheetDescription>
        </SheetHeader>
        <div
          data-slot="detail-sheet-content"
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4"
        >
          {children}
        </div>
        {footer && (
          <div
            data-slot="detail-sheet-footer"
            className="shrink-0 border-t border-border/50 px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))]"
          >
            {footer}
          </div>
        )}
      </SheetContent>
    </Sheet>
  )
}

/** A record in the dock. Focus leaving with it goes back to its marked row,
 *  or to whatever on the page had focus last. J and K step it. */
function DockedRecord({
  returnFocus,
  stepper,
  ...props
}: Omit<React.ComponentProps<typeof InspectorDock>, "kind" | "returnFocus"> & {
  returnFocus: () => HTMLElement | null
  stepper: RecordStepper
}) {
  const lastPageFocus = useLastPageFocus()
  useLayoutEffect(() => {
    setRecordMarkShown(true)
    return () => setRecordMarkShown(false)
  }, [])
  // Without a row to step from, J and K move row focus as usual.
  useShortcutAction("row-next", () => stepper.step(1) || moveRow(1))
  useShortcutAction("row-previous", () => stepper.step(-1) || moveRow(-1))
  // Read after the commit: the inspector or the overlay this replaced has
  // handed focus back to the page by then.
  const opener = useRef<HTMLElement | null>(null)
  useLayoutEffect(() => {
    const active = document.activeElement
    if (active instanceof HTMLElement && active !== document.body && !active.closest(OUTSIDE_PAGE))
      opener.current = active
  }, [])
  return (
    <InspectorDock
      {...props}
      kind="record"
      returnFocus={() => {
        // After a few steps the row can be far from the control that opened the record.
        const row = stepper.rowElement()
        const last = lastPageFocus()
        if (row && !(last && row.contains(last))) return row
        return last ?? (opener.current?.isConnected ? opener.current : null) ?? returnFocus()
      }}
    />
  )
}

/** Previous and next record, shown when the record came from a table row. */
function RecordStepButtons({ stepper }: { stepper: RecordStepper }) {
  useSyncExternalStore(subscribeInspectedRow, inspectedRowVersion)
  // A refresh can turn the footer's Next on while the rows stay the same.
  const frame = stepper.frame?.() ?? null
  const [, footerChanged] = useReducer((count: number) => count + 1, 0)
  useEffect(() => {
    if (!frame) return
    const observer = new MutationObserver(footerChanged)
    observer.observe(frame, {
      subtree: true,
      attributes: true,
      attributeFilter: ["disabled", "data-page", "data-pending"],
    })
    const footer = frame.querySelector(":scope > footer")
    if (footer) observer.observe(footer, { childList: true })
    return () => observer.disconnect()
  }, [frame])
  if (!stepper.available()) return null
  // aria-disabled rather than disabled, so a button that reaches the end keeps focus.
  const button = (step: 1 | -1) => {
    const can = stepper.can(step)
    const label = step === 1 ? "Next record" : "Previous record"
    const Icon = step === 1 ? ChevronRight : ChevronLeft
    return (
      <Button
        variant="ghost"
        size="icon-sm"
        className="-my-1.5 aria-disabled:cursor-default aria-disabled:opacity-50 pointer-coarse:-my-3 pointer-coarse:size-11"
        title={label}
        aria-label={label}
        aria-disabled={!can}
        data-row-step=""
        onClick={() => can && stepper.step(step)}
      >
        <Icon />
      </Button>
    )
  }
  return (
    <>
      {button(-1)}
      {button(1)}
    </>
  )
}

/** Label/value row for a detail sheet. Pass `mono` for IPs, URLs and
 * other machine strings. Missing values render as "Not recorded" so the
 * field list is the same for every record. */
export function DetailField({
  label,
  value,
  mono = false,
}: {
  label: string
  value: React.ReactNode
  mono?: boolean
}) {
  const empty = value === null || value === undefined || value === ""
  return (
    <div className="grid grid-cols-[minmax(7rem,1fr)_minmax(0,2fr)] gap-x-3 gap-y-0.5 border-b border-border/40 py-2 text-sm last:border-0">
      <dt className={cn(DETAIL_TEXT, "font-medium text-muted-foreground")}>{label}</dt>
      <dd
        className={cn(
          "min-w-0 break-words",
          mono && [DETAIL_TEXT, "font-mono"],
          empty && "text-muted-foreground",
        )}
      >
        {empty ? "Not recorded" : value}
      </dd>
    </div>
  )
}

/** What a sheet keeps showing while it slides closed, after the URL has
 *  already dropped its record: the record, or its status when it never loaded. */
export function useRecordWhileClosing<T>(value: T, open: boolean): T {
  const [shown, setShown] = useState(value)
  if (open && value !== shown) setShown(value)
  return open ? value : shown
}

export type RecordStatus = "loading" | "missing" | "failed"

/** Where a record from a link stands while the sheet has nothing to show. A
 *  4xx, or a lookup that found no row, means the link is wrong or retention
 *  removed the record. */
export function recordStatus(query: { error: unknown; data?: unknown }): RecordStatus {
  if (query.data === null || (query.error && isClientError(query.error))) return "missing"
  return query.error ? "failed" : "loading"
}

/** The body of a record sheet whose record is still loading or did not load,
 *  as when it opens from a link. */
export function RecordPending({ status, noun }: { status: RecordStatus; noun: string }) {
  if (status === "loading")
    return (
      <div className="space-y-3" aria-busy="true">
        <Skeleton className="h-14 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    )
  return (
    <p className="text-sm text-muted-foreground">
      {status === "missing"
        ? `This ${noun} is no longer stored, or the link is wrong.`
        : `Could not load this ${noun}.`}
    </p>
  )
}
