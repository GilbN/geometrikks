import type { KeyboardEvent, MouseEvent } from "react"

/**
 * Props that make a table row open a detail view: click, Enter or Space
 * on the row itself. Events from controls inside the row (ban menus, links)
 * never reach the row because those stop propagation; the key guard makes
 * sure a key pressed while a nested control has focus does not count either.
 * The row ignores clicks from a menu, drawer or dialog that a row control
 * opened. React bubbles them here through its tree, from outside the row's DOM.
 */
export function rowActivation<T extends HTMLElement>(
  open: () => void,
  toggle?: (shift: boolean) => void,
) {
  return {
    tabIndex: 0,
    role: "button" as const,
    className:
      "cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-ring",
    onMouseDown: toggle
      ? (event: MouseEvent<T>) => {
          if (!event.shiftKey) return
          const target = event.target as Element
          if (!event.currentTarget.contains(target)) return
          const control = target.closest(
            'button,a,input,[role="checkbox"],[role="button"],[data-badge-hint]',
          )
          if (!control || control === event.currentTarget) event.preventDefault()
        }
      : undefined,
    onClick: (event: MouseEvent<T>) => {
      if (!event.currentTarget.contains(event.target as Node)) return
      if ((event.target as Element).closest("[data-badge-hint]")) return
      if (toggle && event.shiftKey) return toggle(true)
      // A drag that selected text in the row is a copy, not a click.
      const selection = window.getSelection()
      if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode))
        return
      if (toggle) toggle(false)
      else open()
    },
    onKeyDown: (event: KeyboardEvent<T>) => {
      if (event.target !== event.currentTarget) return
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault()
        if (toggle) {
          if (!event.repeat) toggle(event.shiftKey)
        } else open()
      }
    },
  }
}

/** Wrap nested interactive content so it does not activate the row. Clicks
 *  from portaled content keep bubbling. On touch, Radix and vaul only notice
 *  a tap outside a menu or drawer when the click reaches the document, so
 *  stopping it would leave them open. The row ignores those clicks itself.
 *  Only the activation keys stop, so the app's keyboard shortcuts still hear
 *  the rest. */
export const stopRowActivation = {
  onClick: (event: MouseEvent) => {
    if (event.currentTarget.contains(event.target as Node)) event.stopPropagation()
  },
  onKeyDown: (event: KeyboardEvent) => {
    if (event.key === "Enter" || event.key === " ") event.stopPropagation()
  },
}
