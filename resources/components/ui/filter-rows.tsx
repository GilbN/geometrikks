/**
 * The phone Filters drawer's list rows. A short list opens the system's
 * multi-select; a long one opens a search page inside the drawer.
 */
import { createPortal } from "react-dom"
import { useId, type ReactNode } from "react"
import { Check, ChevronRight, ChevronsUpDown, X } from "lucide-react"
import { UNTRUSTED_PROXY_HINT } from "@/components/data/exclude-my-ip"
import { TagInput } from "@/components/data/tag-input"
import { FilterComboboxBody } from "@/components/ui/filter-combobox"
import { useFilterPages } from "@/components/ui/filters-drawer"
import { Switch } from "@/components/ui/switch"
import type { MutedScope } from "@/lib/muted-ips"
import type { MyIpExclusion } from "@/lib/my-ip-exclusion"
import {
  isLoadingState,
  nativeListDisabled,
  pickerStatusText,
  type PickerStatus,
} from "@/lib/options-state"
import { cn } from "@/lib/utils"

const ROW =
  "flex h-11 items-center justify-between gap-3 px-3 text-[15px] not-first:border-t not-first:border-border/60"

export function FilterSection({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <div role="group" aria-label={label} className="mt-1">
      {label && (
        <div className="mb-1.5 px-0.5 text-xs uppercase tracking-[0.08em] text-muted-foreground">
          {label}
        </div>
      )}
      <div className="overflow-hidden rounded-xl border border-border bg-control">{children}</div>
    </div>
  )
}

function RowValue({
  text,
  tone,
  icon,
}: {
  text: string
  tone?: "include" | "exclude"
  icon: ReactNode
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
      <span
        className={cn(
          "max-w-[190px] truncate",
          tone === "include" && "text-primary",
          tone === "exclude" && "text-destructive",
        )}
      >
        {text}
      </span>
      {icon}
    </span>
  )
}

let multiSelectIsOneLine: boolean | undefined

/**
 * Phones draw a multi-select as one line that opens the system's list. Desktop
 * engines draw an inline list box, and this row's invisible select would then
 * pick whichever option is under the finger. Device emulation reports a coarse
 * pointer and still draws the list box, so measure the control.
 */
function opensSystemList() {
  if (multiSelectIsOneLine === undefined) {
    const probe = document.createElement("div")
    probe.style.cssText = "position: absolute; visibility: hidden"
    probe.innerHTML =
      "<select multiple><option></option></select><select><option></option></select>"
    document.body.append(probe)
    const [multiple, single] = probe.querySelectorAll("select")
    multiSelectIsOneLine = multiple.offsetHeight <= single.offsetHeight
    probe.remove()
  }
  return multiSelectIsOneLine
}

interface FilterListRowProps<T extends string | number> {
  label: string
  options: T[]
  selected: T[]
  onChange: (values: T[]) => void
  /** Text in the list; defaults to String(value). */
  labelFor?: (value: T) => string
  /** Text in the row, where the list's longer label would not fit. */
  valueFor?: (value: T) => string
  iconFor?: (value: T) => ReactNode
  /** Open a search page instead of the system's list, which has no search box. */
  search?: boolean
  /** Mute everything after a label's first word on the search page. */
  splitLabel?: boolean
  exclude?: boolean
  loading?: boolean
  disabled?: boolean
  emptyText?: string
  /** Set when the field reports failed options; see FilterComboboxBody. */
  status?: PickerStatus
  /** Fired as the search page's input changes, for remote search. */
  onSearchChange?: (query: string) => void
  /** Normalizes the search input for local filtering so it matches the query sent remotely. */
  normalizeSearch?: (query: string) => string
  /** Passive note rendered below the status line, outside the live region. */
  footerNote?: string
  maxSelected?: number
  /** Runs when the row opens its picker. A system list calls it on pointer down and on focus, so a
   *  keyboard or switch control reaches it too; it may run twice for one tap. */
  onOpen?: () => void
}

export function FilterListRow<T extends string | number>({
  label,
  options,
  selected,
  onChange,
  labelFor = String,
  valueFor = labelFor,
  iconFor,
  search = false,
  splitLabel = false,
  exclude = false,
  loading = false,
  disabled = false,
  emptyText,
  status,
  onSearchChange,
  normalizeSearch,
  footerNote,
  maxSelected,
  onOpen,
}: FilterListRowProps<T>) {
  const id = useId()
  const pages = useFilterPages()
  const name = exclude ? `Exclude ${label}` : label
  const busy = status ? isLoadingState(status.state) : loading
  const empty = busy ? "Loading…" : exclude ? "None" : "Any"
  const text =
    selected.length === 0
      ? empty
      : `${valueFor(selected[0])}${selected.length > 1 ? ` +${selected.length - 1}` : ""}`
  const tone = selected.length === 0 ? undefined : exclude ? "exclude" : "include"
  const iconClass = "size-3.5 shrink-0"
  // A value set from elsewhere, such as an IP's menu, may not be in this range's facets.
  const all = [...options, ...selected.filter((value) => !options.includes(value))]

  if (!search && !onSearchChange && opensSystemList()) {
    const atMax = maxSelected !== undefined && selected.length >= maxSelected
    const listStatus = status && pickerStatusText(status, { empty: false })
    return (
      <label className={cn(ROW, "relative")}>
        <span>{label}</span>
        <RowValue
          text={text}
          tone={tone}
          icon={<ChevronsUpDown aria-hidden className={iconClass} />}
        />
        <select
          multiple
          aria-label={name}
          disabled={nativeListDisabled({ disabled, loading, status, listed: all.length })}
          onPointerDown={() => onOpen?.()}
          onFocus={() => onOpen?.()}
          value={selected.map(String)}
          onChange={(event) => {
            const chosen = new Set(
              Array.from(event.target.selectedOptions, (option) => option.value),
            )
            onChange(all.filter((value) => chosen.has(String(value))))
          }}
          className="absolute inset-0 size-full opacity-0"
        >
          {listStatus && (
            <option disabled value="">
              {listStatus}
            </option>
          )}
          {all.map((value) => (
            <option key={value} value={String(value)} disabled={atMax && !selected.includes(value)}>
              {labelFor(value)}
            </option>
          ))}
        </select>
      </label>
    )
  }

  return (
    <>
      <button
        type="button"
        disabled={disabled}
        aria-label={`${name}: ${text}`}
        onClick={() => {
          onOpen?.()
          pages?.open(id, name)
        }}
        className={cn(ROW, "w-full text-left disabled:opacity-50")}
      >
        <span>{label}</span>
        <RowValue
          text={text}
          tone={tone}
          icon={<ChevronRight aria-hidden className={iconClass} />}
        />
      </button>
      {pages?.activeId === id &&
        pages.host &&
        createPortal(
          <FilterComboboxBody
            fill
            splitLabel={splitLabel}
            label={label}
            options={all}
            selected={selected}
            onChange={onChange}
            labelFor={labelFor}
            iconFor={iconFor}
            loading={loading}
            emptyText={emptyText}
            status={status}
            onSearchChange={onSearchChange}
            normalizeSearch={normalizeSearch}
            footerNote={footerNote}
            maxSelected={maxSelected}
          />,
          pages.host,
        )}
    </>
  )
}

/** A row whose control opens below it, such as the alert history's day calendar. */
export function FilterExpandRow({
  label,
  value,
  tone,
  open,
  onOpenChange,
  children,
}: {
  label: string
  value: string
  tone?: "include"
  open: boolean
  onOpenChange: (open: boolean) => void
  children: ReactNode
}) {
  return (
    <>
      <button
        type="button"
        aria-label={`${label}: ${value}`}
        aria-expanded={open}
        onClick={() => onOpenChange(!open)}
        className={cn(ROW, "w-full text-left")}
      >
        <span>{label}</span>
        <RowValue
          text={value}
          tone={tone}
          icon={
            <ChevronRight aria-hidden className={cn("size-3.5 shrink-0", open && "rotate-90")} />
          }
        />
      </button>
      {open && <div className="flex justify-center border-t border-border p-2">{children}</div>}
    </>
  )
}

/** One choice from a short list; the first option is the unfiltered one. */
export function FilterChoiceRow<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: { value: T; label: string }[]
  value: T
  onChange: (value: T) => void
}) {
  const text = options.find((option) => option.value === value)?.label ?? value
  return (
    <label className={cn(ROW, "relative")}>
      <span>{label}</span>
      <RowValue
        text={text}
        tone={value === options[0]?.value ? undefined : "include"}
        icon={<ChevronsUpDown aria-hidden className="size-3.5 shrink-0" />}
      />
      <select
        aria-label={label}
        value={value}
        onChange={(event) => onChange(event.target.value as T)}
        className="absolute inset-0 size-full opacity-0"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  )
}

export function FilterMyIpRow({ exclusion }: { exclusion: MyIpExclusion }) {
  if (exclusion.behindUntrustedProxy) {
    return (
      <div className={ROW}>
        <span>Your IP</span>
        <span className="truncate text-xs text-muted-foreground">{UNTRUSTED_PROXY_HINT}</span>
      </div>
    )
  }
  if (exclusion.ip === null) return null
  return (
    <div className={ROW}>
      <span className="shrink-0">Your IP</span>
      <span className="flex min-w-0 items-center gap-2">
        <span className="truncate font-mono text-xs text-muted-foreground">{exclusion.ip}</span>
        <button
          type="button"
          aria-label="Exclude your IP"
          aria-pressed={exclusion.excluded}
          onClick={exclusion.toggle}
          className={cn(
            "grid h-8 shrink-0 place-items-center rounded-md text-xs font-medium",
            exclusion.excluded
              ? "-mr-3 size-11 text-primary"
              : "border border-destructive/50 px-2 text-destructive",
          )}
        >
          {exclusion.excluded ? <Check aria-hidden className="size-4" /> : "Exclude"}
        </button>
      </span>
    </div>
  )
}

export function FilterMutedIpsRow({
  scope,
  onToggle,
}: {
  scope: MutedScope
  onToggle: () => void
}) {
  const detailId = useId()
  if (scope.chip === "none") return null
  const greyed = scope.chip === "greyed"
  const detail = greyed
    ? "Off while filtering by IP"
    : scope.chip === "shown"
      ? "Shown"
      : scope.count !== null
        ? `${scope.count} hidden`
        : "Hidden"
  return (
    <div className={ROW}>
      <span className="shrink-0">Muted IPs</span>
      <span className="flex min-w-0 items-center gap-3">
        <span id={detailId} className="truncate text-xs text-muted-foreground">
          {detail}
        </span>
        <Switch
          aria-label="Hide muted IPs"
          checked={scope.chip !== "shown"}
          disabled={greyed}
          aria-describedby={greyed ? detailId : undefined}
          onCheckedChange={onToggle}
        />
      </span>
    </div>
  )
}

/** Excluded values are typed, because a value such as an address may not be in any list. */
export function FilterExcludedIpRows({
  values,
  onAdd,
  onRemove,
  validate,
  hint,
  label = "IP",
  formatValue = (value) => value,
  placeholder,
}: {
  values: string[]
  onAdd: (value: string) => void
  onRemove: (value: string) => void
  validate: (value: string) => boolean
  hint?: (value: string) => string | null
  label?: string
  formatValue?: (value: string) => string
  placeholder?: string
}) {
  return (
    <>
      {values.map((value) => (
        <div key={value} className={ROW}>
          <span>{label}</span>
          <span className="flex min-w-0 items-center gap-1.5 font-mono text-sm text-destructive">
            <span className="truncate">{formatValue(value)}</span>
            <button
              type="button"
              aria-label={`Remove exclusion ${formatValue(value)}`}
              onClick={() => onRemove(value)}
              className="-mr-3 grid size-11 shrink-0 place-items-center text-muted-foreground"
            >
              <X aria-hidden className="size-3.5" />
            </button>
          </span>
        </div>
      ))}
      <div className={cn(ROW, "h-auto min-h-11 items-start py-0.5")}>
        <span className="leading-10">{label}</span>
        <TagInput
          onAdd={onAdd}
          validate={validate}
          hint={hint}
          placeholder={values.length > 0 ? "Add" : (placeholder ?? "None")}
          aria-label={`Exclude ${label}`}
          className="min-w-0 flex-1"
          inputClassName="h-10 border-0 bg-transparent pl-0 pr-5 text-right shadow-none focus-visible:ring-0 dark:bg-transparent"
        />
      </div>
    </>
  )
}
