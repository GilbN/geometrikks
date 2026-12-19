import { createContext, useContext, useMemo, useEffect, useRef, type ReactNode } from "react"
import { useRouterState } from "@tanstack/react-router"
import { useHostColors } from "@/lib/host-colors"
import { useHostIconsQuery } from "@/lib/queries"

function useAssignments() {
  const { data, isError, refetch } = useHostIconsQuery()
  const colorHosts = useHostColors()
  const path = useRouterState({ select: (state) => state.location.pathname })
  const previous = useRef(path)
  useEffect(() => {
    if (previous.current !== path) {
      previous.current = path
      void refetch()
    }
  }, [path, refetch])
  return useMemo(() => {
    const choices = new Map<string, string>()
    const revisions = new Map<string, string>()
    for (const { host, slug, revision, uploadId } of data ?? []) {
      revisions.set(host, revision)
      if (slug) choices.set(host, slug)
      if (uploadId) choices.set(host, `upload:${uploadId}`)
    }
    return { choices, colorHosts, revisions, loaded: !!data, isError, refetch }
  }, [colorHosts, data, isError, refetch])
}

const HostIcons = createContext<ReturnType<typeof useAssignments> | null>(null)

export function HostIconProvider({ children }: { children: ReactNode }) {
  const assignments = useAssignments()
  return <HostIcons value={assignments}>{children}</HostIcons>
}

export function useHostIcons() {
  const icons = useContext(HostIcons)
  if (!icons) throw new Error("Missing HostIconProvider")
  return icons
}
