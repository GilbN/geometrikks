/**
 * Whether this browser can install GeoMetrikks as an app, how, and what the
 * install notices should show. Chromium tells us through
 * `beforeinstallprompt`; Safari on iPhone and Mac never does, so those are
 * recognised from the user agent and get written steps instead.
 */
import { useSyncExternalStore } from "react"

export type InstallPath = "chromium" | "ios-safari" | "mac-safari" | "none"
export type InstallSteps = "ios" | "mac" | null

export interface InstallNoticeState {
  path: InstallPath
  installed: boolean
  dismissed: boolean
  steps: InstallSteps
}

export interface InstallEnv {
  userAgent: string
  maxTouchPoints: number
  secure: boolean
  standalone: boolean
  storage: Pick<Storage, "getItem" | "setItem"> | null
  target: EventTarget
  nativeInstall: (() => Promise<unknown>) | null
}

interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<unknown>
  userChoice: Promise<{ outcome: "accepted" | "dismissed" }>
}

declare global {
  interface Navigator {
    install?: () => Promise<unknown>
    standalone?: boolean
  }
}

const DISMISSED_KEY = "geometrikks-install-dismissed"
const TOAST_SEEN_KEY = "geometrikks-install-toast-seen"
// iOS 26 Safari freezes the OS token at 18_6, so Safari's own Version/ is the one to read.
const SAFARI_MIN_VERSION = 26

const INITIAL_STATE: InstallNoticeState = {
  path: "none",
  installed: false,
  dismissed: false,
  steps: null,
}

let state: InstallNoticeState = INITIAL_STATE
const listeners = new Set<() => void>()
let env: InstallEnv | null = null
let eligible = false
let safariPath: "ios-safari" | "mac-safari" | null = null
let savedEvent: BeforeInstallPromptEvent | null = null
let nativeFailed = false
let toastSeenAtInit = false
let toastClaimed = false
let stepsAfterMore = false
let stepsReturnFocus: HTMLElement | null = null
let detach: (() => void) | null = null

function setState(nextState: InstallNoticeState): void {
  state = nextState
  for (const listener of listeners) listener()
}

function currentPath(): InstallPath {
  if (!eligible) return "none"
  if (safariPath) return safariPath
  return savedEvent ? "chromium" : "none"
}

function refreshPath(): void {
  const path = currentPath()
  if (path !== state.path) setState({ ...state, path })
}

function safariVersion(userAgent: string): number {
  const match = /Version\/(\d+)/.exec(userAgent)
  return match ? Number(match[1]) : 0
}

export function detectSafariPath(
  userAgent: string,
  maxTouchPoints: number,
): "ios-safari" | "mac-safari" | null {
  if (!userAgent.includes("Safari/")) return null
  if (safariVersion(userAgent) < SAFARI_MIN_VERSION) return null
  if (/iPhone|iPod/.test(userAgent)) {
    return /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(userAgent) ? null : "ios-safari"
  }
  if (userAgent.includes("Macintosh")) {
    if (/Chrome|Chromium|Edg|Firefox|OPR/.test(userAgent)) return null
    // iPadOS Safari sends a Mac user agent; iPad has no verified steps.
    return maxTouchPoints > 1 ? null : "mac-safari"
  }
  return null
}

function readFlag(key: string): boolean {
  try {
    return env?.storage?.getItem(key) === "1"
  } catch {
    return false
  }
}

function writeFlag(key: string): void {
  try {
    env?.storage?.setItem(key, "1")
  } catch {
    // Blocked storage: the in-memory state still holds for this page.
  }
}

function browserEnv(): InstallEnv {
  let storage: InstallEnv["storage"] = null
  try {
    storage = window.localStorage
  } catch {
    storage = null
  }
  const install = navigator.install
  return {
    userAgent: navigator.userAgent,
    maxTouchPoints: navigator.maxTouchPoints ?? 0,
    secure: window.isSecureContext,
    standalone:
      window.matchMedia("(display-mode: standalone)").matches || navigator.standalone === true,
    storage,
    target: window,
    nativeInstall: typeof install === "function" ? () => install.call(navigator) : null,
  }
}

export function initInstallNotice(nextEnv: InstallEnv = browserEnv()): void {
  detach?.()
  env = nextEnv
  eligible = nextEnv.secure && !nextEnv.standalone
  safariPath = detectSafariPath(nextEnv.userAgent, nextEnv.maxTouchPoints)
  toastSeenAtInit = readFlag(TOAST_SEEN_KEY)

  const onPrompt = (event: Event) => {
    event.preventDefault()
    savedEvent = event as BeforeInstallPromptEvent
    refreshPath()
  }
  const onInstalled = () => markInstalled()
  nextEnv.target.addEventListener("beforeinstallprompt", onPrompt)
  nextEnv.target.addEventListener("appinstalled", onInstalled)
  detach = () => {
    nextEnv.target.removeEventListener("beforeinstallprompt", onPrompt)
    nextEnv.target.removeEventListener("appinstalled", onInstalled)
  }

  setState({ ...state, dismissed: readFlag(DISMISSED_KEY), path: currentPath() })
}

function markInstalled(): void {
  if (!state.installed) setState({ ...state, installed: true })
}

export function getInstallNoticeState(): InstallNoticeState {
  return state
}

export function subscribeInstallNotice(listener: () => void): () => void {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

export function useInstallNotice(): InstallNoticeState {
  return useSyncExternalStore(subscribeInstallNotice, getInstallNoticeState)
}

/**
 * Starts the install. Call it straight from a click: the browser needs the
 * click's user activation, and any await before the call loses it.
 * Resolves once the browser call settles; never rejects.
 */
export function install(): Promise<void> {
  if (state.path === "ios-safari") {
    openInstallSteps("ios")
    return Promise.resolve()
  }
  if (state.path === "mac-safari") {
    openInstallSteps("mac")
    return Promise.resolve()
  }
  if (state.path !== "chromium") return Promise.resolve()

  const nativeInstall = env?.nativeInstall
  if (nativeInstall && !nativeFailed) {
    return nativeInstall().then(markInstalled, (error: unknown) => {
      if (error instanceof DOMException && error.name === "AbortError") return
      // The click's activation is spent, so prompt() waits for the next click.
      nativeFailed = true
      console.warn("navigator.install() failed; the next click uses the saved prompt", error)
    })
  }

  const event = savedEvent
  if (!event) return Promise.resolve()
  savedEvent = null
  let prompted: Promise<unknown>
  try {
    prompted = event.prompt()
  } catch (error) {
    prompted = Promise.reject(error)
  }
  refreshPath()
  return prompted.then(
    () =>
      event.userChoice.then(({ outcome }) => {
        if (outcome === "accepted") markInstalled()
      }),
    () => {
      if (savedEvent === null) savedEvent = event
      refreshPath()
    },
  )
}

export function dismissInstallNotice(): void {
  writeFlag(DISMISSED_KEY)
  if (!state.dismissed) setState({ ...state, dismissed: true })
}

/** `returnFocus` gets the focus back when the steps close, for an opener that has gone by then. */
export function openInstallSteps(
  kind: "ios" | "mac",
  returnFocus: HTMLElement | null = null,
): void {
  stepsReturnFocus = returnFocus
  if (state.steps !== kind) setState({ ...state, steps: kind })
}

/** The element to focus as the steps close, taken once. */
export function takeStepsReturnFocus(): HTMLElement | null {
  const element = stepsReturnFocus
  stepsReturnFocus = null
  return element
}

export function closeInstallSteps(): void {
  if (state.steps !== null) setState({ ...state, steps: null })
}

/** True once per page life, and never after the toast showed on an earlier visit. */
export function claimInstallToast(): boolean {
  if (toastClaimed || toastSeenAtInit) return false
  toastClaimed = true
  // Storage only: the toast's close condition must not see this.
  writeFlag(TOAST_SEEN_KEY)
  return true
}

/** Whether the sidebar card, the phone toast or the More card may show. */
export function noticeEligible(current: InstallNoticeState, reloadPending: boolean): boolean {
  return current.path !== "none" && !current.installed && !current.dismissed && !reloadPending
}

/** The paths whose copy fits a phone: a home screen install. */
export function phoneNoticePath(path: InstallPath): boolean {
  return path === "chromium" || path === "ios-safari"
}

export function toastShouldClose(
  current: InstallNoticeState,
  reloadPending: boolean,
  phone: boolean,
): boolean {
  return !phone || !noticeEligible(current, reloadPending) || !phoneNoticePath(current.path)
}

/** Whether the user menu entry and the palette action show. */
export function installEntryShown(current: InstallNoticeState): boolean {
  return current.path !== "none" && !current.installed
}

export function armStepsAfterMore(): void {
  stepsAfterMore = true
}

export function takeStepsAfterMore(): boolean {
  const armed = stepsAfterMore
  stepsAfterMore = false
  return armed
}

export function resetInstallNoticeForTests(): void {
  detach?.()
  detach = null
  state = INITIAL_STATE
  listeners.clear()
  env = null
  eligible = false
  safariPath = null
  savedEvent = null
  nativeFailed = false
  toastSeenAtInit = false
  toastClaimed = false
  stepsAfterMore = false
  stepsReturnFocus = null
}
