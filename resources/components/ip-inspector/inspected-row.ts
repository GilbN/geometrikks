/**
 * The log table row whose IP the inspector shows. The docked inspector marks
 * that row and steps from it to the next row with another IP, across pages.
 * A docked record marks its own row the same way and steps to the next row.
 * Rows are held by key, so the mark stays on its row when a refresh adds rows
 * above it.
 */
import { focusedRow, targetRow } from "@/components/data/table-shortcuts"
import { shortcutKey } from "@/lib/shortcuts"
import { OUTSIDE_PAGE } from "./inspector-dock"

type RowKey = string | number

/** What a virtual table body tells the inspector about its rows. */
export interface RowList {
  count: () => number
  ipAt: (index: number) => string | undefined
  keyAt: (index: number) => RowKey | undefined
  indexOfKey: (key: RowKey) => number
  /** Scrolls the row into view, and focuses it when asked, once it renders.
   *  Takes the key, since a refresh can add rows above it before it renders. */
  reveal: (key: RowKey, focus: boolean) => void
  /** Opens the row's record, for a table whose rows have one. Returns false
   *  when the table can't open it yet. */
  open?: (index: number) => boolean
}

export interface InspectedRow {
  body: Element
  /** The table's frame, to find the body again when the table remounts it. */
  frame: Element | null
  key: RowKey
  ip: string
}

const FRAME = '[data-slot="data-table-frame"]'

/** The first row from `start` on, going `step`, whose IP is `ip`, or -1. */
function findIp(list: RowList, start: number, step: 1 | -1, ip: string): number {
  for (let index = start; index >= 0 && index < list.count(); index += step) {
    if (list.ipAt(index) === ip) return index
  }
  return -1
}
// A step gives up on finding another IP after this many pages, so one IP
// filling the whole result does not turn every page.
const MAX_PAGES_PER_STEP = 5

const lists = new WeakMap<Element, RowList>()

export function registerRowList(body: Element, list: RowList): void {
  lists.set(body, list)
}

let inspected: InspectedRow | null = null
let markShown = false
let stepping = false
let version = 0
const listeners = new Set<() => void>()

function emit(): void {
  version++
  for (const listener of listeners) listener()
}

export function subscribeInspectedRow(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** Changes whenever the row, the mark or a table's rows change. */
export function inspectedRowVersion(): number {
  return version
}

export function setInspectedRow(next: InspectedRow | null): void {
  if (next === inspected) return
  inspected = next
  emit()
}

/** The mark shows only while the inspector is docked beside the table. */
export function setInspectedRowMarkShown(shown: boolean): void {
  if (shown === markShown) return
  markShown = shown
  emit()
}

/**
 * A table body calls this when its rows change or it goes away, so the arrows
 * re-check what is left. A table that swaps its body, as it does when it turns
 * narrow, hands the mark to the new body.
 */
export function notifyRowsChanged(body?: Element): void {
  // The table left the page, such as for Live tail or another page.
  if (inspected?.frame && !inspected.frame.isConnected && !inspected.body.isConnected) {
    inspected = null
  } else if (
    body &&
    inspected &&
    !inspected.body.isConnected &&
    inspected.frame !== null &&
    body.closest(FRAME) === inspected.frame &&
    (lists.get(body)?.indexOfKey(inspected.key) ?? -1) !== -1
  ) {
    inspected = { ...inspected, body }
  }
  // The same for the docked record's row.
  if (record?.frame && !record.frame.isConnected && !record.body.isConnected) {
    record = null
  } else if (
    body &&
    record &&
    !record.body.isConnected &&
    record.frame !== null &&
    body.closest(FRAME) === record.frame &&
    (lists.get(body)?.indexOfKey(record.key) ?? -1) !== -1
  ) {
    record = { ...record, body }
  }
  emit()
}

/** The frame of the table the inspected row is in. */
export function inspectedRowFrame(): Element | null {
  return inspected?.frame ?? null
}

/** The marked row's element, while it is rendered. */
export function inspectedRowElement(): HTMLElement | null {
  const list = liveList(inspected)
  const index = inspected && list ? list.indexOfKey(inspected.key) : -1
  return index === -1
    ? null
    : (inspected?.body.querySelector<HTMLElement>(`tr[data-index="${index}"]`) ?? null)
}

/** The key of the row a body should mark, if any. */
export function markedKeyFor(body: Element | null): RowKey | null {
  if (!body) return null
  if (markShown && inspected?.body === body) return inspected.key
  return recordMarkShown && record?.body === body ? record.key : null
}

let lastRow: HTMLTableRowElement | null = null
// The last click or focus was in the docked record, such as on its Inspect IP.
let lastInRecordDock = false
// The IP a step is opening, so its own navigation does not claim a row.
let steppedTo: string | null = null
// The IP the last step opened. Its URL can commit after a newer step's.
let landedIp: string | null = null
// Counts what the user does anywhere but the step arrows, so a step that
// waits for a page can tell they moved on meanwhile, such as to the dock's
// range picker.
let pageInteractions = 0
// When I was last pressed. Only I acts on the row under the mouse, so an
// open by any other means must not claim a row just because it is hovered.
let lastIKeyAt = Number.NEGATIVE_INFINITY
let movingFocus = false
// The body whose landed row still waits to take focus, so a step pressed
// before it does still moves focus along.
let pendingFocusBody: Element | null = null
let stepStartedAt = Number.NEGATIVE_INFINITY

/** Focuses a row a step landed on. That focus is the step's, not the user's. */
export function focusSteppedRow(row: HTMLElement): void {
  movingFocus = true
  try {
    row.focus({ preventScroll: true })
  } finally {
    movingFocus = false
    pendingFocusBody = null
  }
}

// A focused checkbox would move focus to the header on unmount and cancel the step.
function focusBeforePageTurn(body: Element): void {
  const row = document.activeElement?.closest<HTMLElement>("tr[data-index]")
  if (row?.closest("tbody") === body) focusSteppedRow(row)
}

/**
 * Remembers the table row the user last clicked or focused on the page. Row
 * menus and the record sheet sit in portals, so a pick there leaves the row
 * it came from in place.
 */
export function trackRowInteraction(): () => void {
  const note = (event: Event) => {
    const target = event.target
    if (!(target instanceof Element)) return
    if (!movingFocus && !target.closest("[data-row-step]")) {
      pageInteractions++
      pendingFocusBody = null
    }
    lastInRecordDock = !!target.closest('[data-slot="record-dock"]')
    if (target.closest(OUTSIDE_PAGE)) return
    lastRow = target.closest<HTMLTableRowElement>("[data-shortcut-table] tr[data-index]")
  }
  // Keys count too, such as F filtering Debug Logs, whose filters are not in
  // the URL. J, K and keys on the arrows are the step itself.
  const noteKey = (event: KeyboardEvent) => {
    // Read the key the way the shortcuts do, on any layout.
    const key = shortcutKey(event)
    if (key === "i") lastIKeyAt = event.timeStamp
    const pressesArrow =
      (event.key === "Enter" || event.key === " ") &&
      event.target instanceof Element &&
      event.target.closest("[data-row-step]")
    if (!pressesArrow && key !== "j" && key !== "k") pageInteractions++
  }
  // Scrolling the page away from the table means the user moved on too. A
  // trackpad keeps scrolling for a moment after the user lets go, so wheel
  // events right after the step started do not count.
  const noteScroll = (event: WheelEvent) => {
    const inDock = event.target instanceof Element && event.target.closest(OUTSIDE_PAGE)
    if (!inDock && event.timeStamp - stepStartedAt > 500) pageInteractions++
  }
  document.addEventListener("pointerdown", note, true)
  document.addEventListener("focusin", note, true)
  document.addEventListener("keydown", noteKey, true)
  document.addEventListener("wheel", noteScroll, { capture: true, passive: true })
  // Back and Forward are never a step.
  const notePop = () => {
    landedIp = null
  }
  window.addEventListener("popstate", notePop)
  return () => {
    window.removeEventListener("popstate", notePop)
    document.removeEventListener("wheel", noteScroll, { capture: true })
    document.removeEventListener("pointerdown", note, true)
    document.removeEventListener("focusin", note, true)
    document.removeEventListener("keydown", noteKey, true)
    lastRow = null
  }
}

/**
 * Called on every open. Takes the row the IP was opened from: the row the I
 * key acted on, else the last row used on the page. A record sheet keeps
 * that row, since it sits outside the page. Without one, the inspector has
 * no row. A step's own open keeps the row the step chose.
 */
export function claimInspectedRow(ip: string): void {
  const stepped = steppedTo === ip
  steppedTo = null
  if (stepped) return
  landedIp = null
  const fromIKey = performance.now() - lastIKeyAt < 500
  // From the docked record itself, the IP is the record's, so its row is the
  // one, rendered or scrolled away. A row's own menu still claims that row.
  const recordRow = !fromIKey && recordMarkShown && lastInRecordDock ? recordList() : null
  if (recordRow && recordRow.list.ipAt(recordRow.index) === ip) {
    const { body, frame, key } = recordRow.row
    if (inspected?.body !== body || inspected.key !== key) setInspectedRow({ body, frame, key, ip })
    return
  }
  const candidates = fromIKey ? [targetRow(), lastRow] : [focusedRow(), lastRow]
  for (const row of candidates) {
    const body = row?.isConnected ? row.closest("tbody") : null
    const list = body ? lists.get(body) : undefined
    if (!row || !body || !list) continue
    const index = Number(row.dataset.index)
    const key = list.keyAt(index)
    if (key === undefined || list.ipAt(index) !== ip) continue
    if (inspected?.body !== body || inspected.key !== key)
      setInspectedRow({ body, frame: body.closest(FRAME), key, ip })
    return
  }
  setInspectedRow(null)
}

/** Back, Forward or a closed inspector: the row stays only while its IP shows. */
export function keepInspectedRowFor(ip: string | undefined): void {
  // The stepped IP has reached the URL, or the inspector closed.
  if (ip === undefined || ip === landedIp) landedIp = null
  if (inspected && inspected.ip !== ip && inspected.ip !== landedIp) setInspectedRow(null)
}

function liveList(row: InspectedRow | null): RowList | undefined {
  return row?.body.isConnected ? lists.get(row.body) : undefined
}

/** The next row from `start` on with an IP other than `ip`, or -1. */
function findOtherIp(list: RowList, start: number, step: 1 | -1, ip: string): number {
  for (let index = start; index >= 0 && index < list.count(); index += step) {
    const other = list.ipAt(index)
    if (other !== undefined && other !== ip) return index
  }
  return -1
}

function pageButton(body: Element, step: 1 | -1): HTMLButtonElement | null {
  const button = body
    .closest(FRAME)
    ?.querySelector<HTMLButtonElement>(
      `[data-pagination] [data-page-step="${step === 1 ? "next" : "previous"}"]`,
    )
  return button && !button.disabled ? button : null
}

/** The inspected row is on screen in a table, so the arrows apply. They stay
 *  while a step loads another page, so a focused arrow keeps focus. */
export function inspectedRowInTable(): boolean {
  if (stepping) return true
  const list = liveList(inspected)
  return !!inspected && !!list && list.indexOfKey(inspected.key) !== -1
}

/** A step this way finds another IP on this page, or there is a page to load. */
export function canStepInspectedRow(step: 1 | -1): boolean {
  if (stepping) return false
  const list = liveList(inspected)
  if (!inspected || !list) return false
  const index = list.indexOfKey(inspected.key)
  if (index === -1) return false
  return (
    findOtherIp(list, index + step, step, inspected.ip) !== -1 || !!pageButton(inspected.body, step)
  )
}

function land(
  body: Element,
  list: RowList,
  index: number,
  focus: boolean,
  inspect: (ip: string) => void,
) {
  const ip = list.ipAt(index)
  const key = list.keyAt(index)
  if (ip === undefined || key === undefined) return
  // Set first, so the inspector sees its new IP came from this row.
  setInspectedRow({ body, frame: body.closest(FRAME), key, ip })
  pendingFocusBody = focus ? body : null
  list.reveal(key, focus)
  steppedTo = ip
  landedIp = ip
  inspect(ip)
}

/** The URL's filters, without the page number and the inspected IP. */
function searchWithoutPage(): string {
  const params = new URLSearchParams(window.location.search)
  params.delete("page")
  params.delete("inspect")
  params.sort()
  return params.toString()
}

/** The URL's filters, without the page number, the inspected IP and the record. */
function filtersInUrl(): string {
  const params = new URLSearchParams(window.location.search)
  for (const name of ["page", "inspect", "record", "at"]) params.delete(name)
  params.sort()
  return params.toString()
}

/** Polls until `check` returns true (done) or false (give up). */
function poll(check: () => boolean | null, timeoutMs: number): Promise<boolean> {
  const startedAt = Date.now()
  return new Promise((resolve) => {
    const tick = () => {
      const result = check()
      if (result !== null) resolve(result)
      else if (Date.now() - startedAt > timeoutMs) resolve(false)
      else window.setTimeout(tick, 50)
    }
    window.setTimeout(tick, 50)
  })
}

/**
 * Moves the inspector to the next row with another IP, loading the next or
 * previous page when this one has none. Focus follows to the row only when
 * it was on a row. Returns false when the inspector has no row to step from.
 */
export function stepInspectedRow(step: 1 | -1, inspect: (ip: string) => void): boolean {
  // A held key repeats while a page loads, and the row it left is gone by then.
  if (stepping) return true
  const from = inspected
  const list = liveList(from)
  if (!from || !list) return false
  const start = list.indexOfKey(from.key)
  if (start === -1) return false
  const focus =
    pendingFocusBody === from.body ||
    document.activeElement?.closest("tr[data-index]")?.closest("tbody") === from.body

  const index = findOtherIp(list, start + step, step, from.ip)
  if (index !== -1) {
    land(from.body, list, index, focus, inspect)
    return true
  }

  const frame = from.body.closest(FRAME)
  if (!frame || !pageButton(from.body, step)) return true
  focusBeforePageTurn(from.body)
  stepping = true
  emit()
  void stepAcrossPages(from, frame, step, focus, inspect).finally(() => {
    stepping = false
    emit()
  })
  return true
}

/** Turns pages until one has another IP, as long as the user does nothing else. */
async function stepAcrossPages(
  from: InspectedRow,
  frame: Element,
  step: 1 | -1,
  focus: boolean,
  inspect: (ip: string) => void,
): Promise<void> {
  stepStartedAt = performance.now()
  const interactions = pageInteractions
  const query = searchWithoutPage()
  let reached: { body: Element; list: RowList } | null = null
  for (let turns = 0; ; turns++) {
    const footer = frame.querySelector<HTMLElement>("[data-pagination]")
    const button = footer?.querySelector<HTMLButtonElement>(
      `[data-page-step="${step === 1 ? "next" : "previous"}"]`,
    )
    if (!footer || !button || button.disabled || turns === MAX_PAGES_PER_STEP) {
      // The pages turned hold only the IP shown. Mark the last row reached, so
      // the arrows stay and lead on or back.
      if (reached) {
        // Only a row with the IP shown can carry the mark. A Debug Logs page
        // of lines without an IP has none, and the arrows go with the row.
        const edge = step === 1 ? reached.list.count() - 1 : 0
        const index = findIp(reached.list, edge, step === 1 ? -1 : 1, from.ip)
        const key = index === -1 ? undefined : reached.list.keyAt(index)
        if (key === undefined) return
        stepping = false
        setInspectedRow({ body: reached.body, frame, key, ip: from.ip })
        pendingFocusBody = focus ? reached.body : null
        reached.list.reveal(key, focus)
      }
      return
    }
    const before = footer.dataset.page
    const page = String(Number(before) + step)
    // A clamp can turn the page and back between two polls, so watch it turn.
    let turned = false
    const observer = new MutationObserver((records) => {
      if (records.some((record) => record.oldValue === page)) turned = true
    })
    observer.observe(frame, {
      subtree: true,
      attributes: true,
      attributeFilter: ["data-page"],
      attributeOldValue: true,
    })
    button.click()
    // Only the user or the table ends the wait. A slow query does not.
    const loaded = await poll(() => {
      // Closed, undocked, moved to another IP, or the user went on with the page meanwhile.
      const current = frame.querySelector<HTMLElement>("[data-pagination]")
      if (!markShown || inspected?.key !== from.key || inspected.ip !== from.ip) return false
      if (!frame.isConnected || pageInteractions !== interactions || !current) return false
      // A filter set from the keyboard also turns the page.
      if (searchWithoutPage() !== query) return false
      if (current.dataset.page !== page && current.dataset.page !== before) return false
      // Back where it started after turning: the page was clamped or reset.
      if (current.dataset.page === page) turned = true
      else if (turned) return false
      return current.dataset.page === page && current.dataset.pending === undefined ? true : null
    }, 60_000)
    observer.disconnect()
    if (!loaded) return
    const body = frame.querySelector("[data-shortcut-table] tbody")
    const list = body ? lists.get(body) : undefined
    if (!body || !list) return
    reached = { body, list }
    const index = findOtherIp(list, step === 1 ? 0 : list.count() - 1, step, from.ip)
    if (index !== -1) {
      // Clear the flag first, or the arrows re-read it as still loading.
      stepping = false
      land(body, list, index, focus, inspect)
      return
    }
  }
}

// The row of the record in the dock. Only one of this and the inspected row
// shows a mark, since the dock holds one or the other.
let recordStepping = false
let record: { body: Element; frame: Element | null; key: RowKey } | null = null
let recordMarkShown = false
// The row a step just opened. The URL names it a moment later, and until then
// the table still reports the row the step left.
let landing: { key: RowKey; until: number } | null = null
let landingTimer = 0
// What the table last reported, applied when a landing window runs out
// without the URL naming the step's row.
let reported: { body: Element; key: RowKey | null } | null = null

/** A table body with the open record's row says so, and drops it when the
 *  row leaves. A step across pages keeps it while the next page loads. */
export function setRecordRow(body: Element, key: RowKey | null): void {
  reported = { body, key }
  if (landing) {
    if (key === landing.key) {
      landing = null
      window.clearTimeout(landingTimer)
    } else if (performance.now() < landing.until) return
    else landing = null
  }
  applyRecordRow(body, key)
}

function applyRecordRow(body: Element, key: RowKey | null): void {
  if (key === null) {
    if (record?.body !== body || recordStepping) return
    record = null
  } else {
    if (record?.body === body && record.key === key) return
    record = { body, frame: body.closest(FRAME), key }
  }
  emit()
}

/** The record's row is marked only while the record is docked. */
export function setRecordMarkShown(shown: boolean): void {
  if (shown === recordMarkShown) return
  recordMarkShown = shown
  emit()
}

function recordList() {
  const list = record?.body.isConnected ? lists.get(record.body) : undefined
  const index = record && list ? list.indexOfKey(record.key) : -1
  return record && list?.open && index !== -1 ? { row: record, list, index } : null
}

/** The docked record's row element, while it is rendered. */
export function recordRowElement(): HTMLElement | null {
  const found = recordList()
  return found
    ? (found.row.body.querySelector<HTMLElement>(`tr[data-index="${found.index}"]`) ?? null)
    : null
}

/** The record came from a row in this table, so its arrows apply. */
export function recordRowInTable(): boolean {
  return recordStepping || recordList() !== null
}

/** There is a row this way, on this page or the next. */
export function canStepRecordRow(step: 1 | -1): boolean {
  if (recordStepping) return false
  const found = recordList()
  if (!found) return false
  const next = found.index + step
  return (next >= 0 && next < found.list.count()) || !!pageButton(found.row.body, step)
}

function landRecord(body: Element, list: RowList, index: number, focus: boolean): void {
  const key = list.keyAt(index)
  if (key === undefined || !list.open?.(index)) return
  record = { body, frame: body.closest(FRAME), key }
  landing = { key, until: performance.now() + 1000 }
  window.clearTimeout(landingTimer)
  landingTimer = window.setTimeout(() => {
    if (!landing) return
    landing = null
    if (reported?.body.isConnected) applyRecordRow(reported.body, reported.key)
  }, 1000)
  emit()
  pendingFocusBody = focus ? body : null
  list.reveal(key, focus)
}

/**
 * Opens the next or previous row's record, every row in turn, loading the
 * next or previous page at the ends. Focus follows only when it was on a row.
 * Returns false when the record has no row to step from.
 */
export function stepRecordRow(step: 1 | -1): boolean {
  if (recordStepping) return true
  const found = recordList()
  if (!found) return false
  const { row, list, index } = found
  const focus =
    pendingFocusBody === row.body ||
    document.activeElement?.closest("tr[data-index]")?.closest("tbody") === row.body
  const next = index + step
  if (next >= 0 && next < list.count()) {
    landRecord(row.body, list, next, focus)
    return true
  }
  const frame = row.body.closest(FRAME)
  if (!frame || !pageButton(row.body, step)) return true
  focusBeforePageTurn(row.body)
  recordStepping = true
  emit()
  void stepRecordAcrossPage(row.key, frame, step, focus).finally(() => {
    recordStepping = false
    // A step that ended without landing leaves the row the table reports.
    if (!landing && reported?.body.isConnected) applyRecordRow(reported.body, reported.key)
    emit()
  })
  return true
}

/** Turns one page and opens the record at its near end, as long as the user
 *  does nothing else meanwhile. */
async function stepRecordAcrossPage(
  key: RowKey,
  frame: Element,
  step: 1 | -1,
  focus: boolean,
): Promise<void> {
  stepStartedAt = performance.now()
  const interactions = pageInteractions
  const query = filtersInUrl()
  const footer = frame.querySelector<HTMLElement>("[data-pagination]")
  const button = footer?.querySelector<HTMLButtonElement>(
    `[data-page-step="${step === 1 ? "next" : "previous"}"]`,
  )
  if (!footer || !button || button.disabled) return
  const before = footer.dataset.page
  const page = String(Number(before) + step)
  // A clamp can turn the page and back between two polls, so watch it turn.
  let turned = false
  const observer = new MutationObserver((records) => {
    if (records.some((change) => change.oldValue === page)) turned = true
  })
  observer.observe(frame, {
    subtree: true,
    attributes: true,
    attributeFilter: ["data-page"],
    attributeOldValue: true,
  })
  button.click()
  const loaded = await poll(() => {
    const current = frame.querySelector<HTMLElement>("[data-pagination]")
    // Closed, undocked, another record opened, or the user went on with the page.
    if (!recordMarkShown || record?.key !== key) return false
    if (!frame.isConnected || pageInteractions !== interactions || !current) return false
    if (filtersInUrl() !== query) return false
    if (current.dataset.page !== page && current.dataset.page !== before) return false
    // Back where it started after turning: the page was clamped or reset.
    if (current.dataset.page === page) turned = true
    else if (turned) return false
    return current.dataset.page === page && current.dataset.pending === undefined ? true : null
  }, 60_000)
  observer.disconnect()
  if (!loaded) return
  const body = frame.querySelector("[data-shortcut-table] tbody")
  const list = body ? lists.get(body) : undefined
  if (!body || !list || list.count() === 0) return
  recordStepping = false
  // New rows can push the record's own row onto the next page; land past it.
  const left = list.indexOfKey(key)
  const target = left === -1 ? (step === 1 ? 0 : list.count() - 1) : left + step
  if (target >= 0 && target < list.count()) landRecord(body, list, target, focus)
}

/** Whether a docked record marks its row, for a table that marks its own. */
export function recordMarkIsShown(): boolean {
  return recordMarkShown
}

/** Steps a docked record through the rows of the table it came from. */
export interface RecordStepper {
  /** The record's row is in the table, so the arrows apply. */
  available: () => boolean
  can: (step: 1 | -1) => boolean
  /** Returns false when there is no row to step from. */
  step: (step: 1 | -1) => boolean
  /** The record's row, for focus when the record closes. */
  rowElement: () => HTMLElement | null
  /** The table's frame, whose footer can enable a step without new rows. */
  frame?: () => Element | null
}

export const tableRecordStepper: RecordStepper = {
  available: recordRowInTable,
  can: canStepRecordRow,
  step: stepRecordRow,
  rowElement: recordRowElement,
  frame: () => record?.frame ?? null,
}
