import { useLayoutEffect, useRef } from "react"
import { isPhoneLayout } from "./use-phone-map"
import { useNavigate, useRouter, useSearch } from "@tanstack/react-router"
import type { OverviewPoint, OverviewPreview, RequestSelection } from "@/lib/request-investigation"

declare module "@tanstack/history" {
  interface HistoryState {
    openedPreview?: boolean
  }
}

export function useTrafficPoint() {
  const navigate = useNavigate()
  const point = useSearch({ strict: false, select: (s) => s.point })
  const reveal = useRef(false)
  useLayoutEffect(() => {
    if (!reveal.current) return
    reveal.current = false
    document
      .querySelector<HTMLElement>("[data-show-requests]")
      ?.scrollIntoView({ block: "nearest" })
  }, [point])
  function select(next?: OverviewPoint) {
    reveal.current = !!next && isPhoneLayout() && point?.chart !== next.chart
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, point: next }),
      replace: true,
      resetScroll: false,
    })
  }
  return { point, select }
}

export function useRequestPreview() {
  const { history } = useRouter()
  const navigate = useNavigate()
  const preview = useSearch({ strict: false, select: (s) => s.preview })
  function open(selection: OverviewPreview) {
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, preview: selection }),
      state: { openedPreview: true },
      resetScroll: false,
    })
  }
  function replace(selection?: RequestSelection) {
    void navigate({
      to: ".",
      search: (prev) => ({ ...prev, preview: selection }),
      state: (prev) => ({ ...prev, openedPreview: selection && prev.openedPreview }),
      replace: true,
      resetScroll: false,
    })
  }
  function close() {
    if (history.location.state.openedPreview) history.back()
    else replace()
  }
  return { preview, open, replace, close }
}

// The opener unmounts on a route change. Keep only the last action at each step.
function actionFocus() {
  let last: { key: string; target: string } | undefined
  return {
    remember(target: string) {
      const key = window.history.state?.__TSR_key
      if (key) last = { key, target }
    },
    restore: (element: HTMLElement | null) => {
      if (
        !element ||
        !last ||
        last.target !== element.dataset.returnAction ||
        last.key !== window.history.state?.__TSR_key
      )
        return
      const action = last
      // The sheet's focus trap mounts after its buttons.
      const frame = requestAnimationFrame(() => {
        if (
          last !== action ||
          !element.isConnected ||
          action.key !== window.history.state?.__TSR_key
        )
          return
        last = undefined
        element.focus({ preventScroll: action.target === "analytics" })
      })
      return () => cancelAnimationFrame(frame)
    },
  }
}
export const previewFocus = actionFocus()
export const analyticsFocus = actionFocus()
