import {
  createContext,
  useEffect,
  useState,
  useLayoutEffect,
  type ReactNode,
  type RefObject,
} from "react"
import type { FilterTarget } from "@/lib/ip-filter-targets"

export interface RowMenuHost {
  release: () => void
  rect: DOMRect
  trigger: HTMLElement
  returnFocusTo: RefObject<HTMLElement | null>
  targets: FilterTarget[]
}

export type OpenRowMenu = (
  trigger: HTMLElement,
  targets: FilterTarget[],
  render: (host: RowMenuHost) => ReactNode,
) => void

export const RowFilterContext = createContext<OpenRowMenu | null>(null)

export function useRowMenuAnchor(
  host: RowMenuHost | undefined,
  open: boolean,
  hasFollowUp?: () => boolean,
) {
  const [dismissed, setDismissed] = useState(false)
  useEffect(() => {
    if (!dismissed || open) return
    // Let each follow-up finish its exit animation before releasing the menu.
    if (hasFollowUp?.()) setDismissed(false)
    else host?.release()
  }, [host, dismissed, open, hasFollowUp])
  const trigger = host?.trigger
  useLayoutEffect(() => {
    if (!trigger || !open) return
    trigger.setAttribute("aria-expanded", "true")
    return () => trigger.setAttribute("aria-expanded", "false")
  }, [trigger, open])
  if (!host) return undefined
  const { left, top, width, height } = host.rect
  return {
    onClosed: () => setDismissed(true),
    props: {
      "aria-hidden": true,
      tabIndex: -1,
      className: "pointer-events-none fixed invisible",
      style: { left, top, width, height },
    },
    onCloseAutoFocus: (event: Event) => {
      event.preventDefault()
      setDismissed(true)
      const active = document.activeElement
      if (active && active !== document.body && !(event.target as HTMLElement).contains(active))
        return
      const target = host.returnFocusTo.current
      target?.focus({ preventScroll: target === trigger })
    },
  }
}
