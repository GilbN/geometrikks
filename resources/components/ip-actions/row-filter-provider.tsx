import { Fragment, useCallback, useRef, useState, type ReactNode } from "react"
import { RowFilterContext, type OpenRowMenu, type RowMenuHost } from "./row-filter-context"

interface Session extends Omit<RowMenuHost, "returnFocusTo" | "release"> {
  id: number
  render: (host: RowMenuHost) => ReactNode
}

// A filter can remove the source row or close its detail sheet. Keep the active
// menu here through dismissal, since it can open a dialog after it closes.
export function RowFilterProvider({
  filters,
  children,
  view,
}: {
  filters: object
  children: ReactNode
  view?: string | boolean
}) {
  const [session, setSession] = useState<Session | null>(null)
  const nextId = useRef(0)
  const [previousView, setPreviousView] = useState(view)
  if (view !== previousView) {
    setPreviousView(view)
    setSession(null)
  }
  const open = useCallback<OpenRowMenu>((trigger, targets, render) => {
    setSession({
      id: ++nextId.current,
      trigger,
      targets,
      render,
      rect: trigger.getBoundingClientRect(),
    })
  }, [])
  return (
    <RowFilterContext.Provider value={open}>
      {children}
      {session && (
        <Fragment key={session.id}>
          {session.render({
            release: () => setSession((current) => (current === session ? null : current)),
            trigger: session.trigger,
            rect: session.rect,
            targets: session.targets.map((target) => ({
              ...target,
              state: target.stateFor ? target.stateFor(filters) : target.state,
            })),
            returnFocusTo: {
              get current() {
                return session.trigger.isConnected
                  ? session.trigger
                  : document.querySelector<HTMLElement>("main [data-page-filters]")
              },
            },
          })}
        </Fragment>
      )}
    </RowFilterContext.Provider>
  )
}
