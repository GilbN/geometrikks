import { useLayoutEffect, useRef, useState } from "react"
import { ChevronRight } from "lucide-react"
import { useNarrowLayout } from "@/components/data/narrow-layout"
import { ErrorBanner } from "@/components/error-banner"
import { HostIcon } from "@/components/host-icon"
import { Button } from "@/components/ui/button"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { iconName } from "@/lib/host-icon-catalog"
import { hostList, hostSummary } from "@/lib/host-icons"
import { useHostIcons } from "@/components/host-icon-provider"
import type { HostIconChange, SetHostIconPayload } from "@/generated/api/types.gen"
import { useOverlayEntry } from "@/lib/overlay-history"
import { useAccessLogFacets, useSetHostIcon } from "@/lib/queries"
import { PANEL_TITLE } from "@/lib/typography"
import { cn } from "@/lib/utils"
import { HostIconPicker, SearchBox } from "./host-icon-picker"

function Preview({ host }: { host: string }) {
  return (
    <div className="mt-4 overflow-hidden rounded-xl border bg-card py-4">
      <p className="px-4 text-[13px] text-muted-foreground">Traffic flow preview</p>
      <div className="mt-3 flex items-center gap-2" aria-hidden>
        {[false, true].map((right) => (
          <svg
            key={String(right)}
            viewBox="0 0 100 64"
            preserveAspectRatio="none"
            className={cn("h-16 w-[28%] shrink-0 text-primary", right && "order-last rotate-180")}
          >
            {[9, 23, 32, 43, 54].map((start, index) => (
              <path
                key={start}
                d={`M0 ${start} C45 ${start} 55 ${17 + index * 8} 100 ${17 + index * 8}`}
                stroke={right ? "currentColor" : `var(--chart-${index + 1},currentColor)`}
                strokeWidth={index === 0 ? 13 : 6}
                fill="none"
                opacity={0.75 - index * 0.08}
              />
            ))}
            <rect x="96" y="8" width="4" height="50" rx="2" fill="currentColor" />
          </svg>
        ))}
        <HostIcon host={host} />
        <span className="min-w-0 flex-1 truncate text-xs font-medium">{host}</span>
      </div>
    </div>
  )
}
export function HostIconsPage() {
  const { loaded, isError, refetch } = useHostIcons()
  return (
    <>
      {isError && (
        <>
          <ErrorBanner title="Could not refresh shared icons." />
          <Button onClick={() => void refetch()}>Retry</Button>
        </>
      )}
      {loaded ? <HostIconEditor /> : !isError && <p>Loading icons…</p>}
    </>
  )
}

function HostIconEditor() {
  const facets = useAccessLogFacets()
  const { choices: saved, revisions } = useHostIcons()
  const write = useSetHostIcon()
  // Keep the row on its page when a pick would move it ahead of unassigned hosts.
  const [initial] = useState(saved)
  const [query, setQuery] = useState("")
  const [limit, setLimit] = useState(50)
  const hosts = hostList(initial, [...(facets.data?.hosts ?? []), ...saved.keys()])
  // A facets refresh can reorder or drop hosts while the file chooser is open.
  const [host, setSelected] = useState<string | undefined>(hosts[0])
  if (!host && hosts.length) setSelected(hosts[0])
  if (host && !hosts.includes(host)) hosts.push(host)
  const matches = hosts.filter((name) => name.includes(query.trim().toLowerCase()))
  const visible = matches.slice(0, limit)
  if (host && matches.includes(host) && !visible.includes(host)) visible.unshift(host)
  const [detail, setDetail] = useState(false)
  const [ref, narrow] = useNarrowLayout<HTMLDivElement>(740)
  const phone = usePhoneLayout()
  const single = phone || narrow
  const picker = single && detail && !!host
  const [undo, setUndo] = useState<HostIconChange>()
  const [error, setError] = useState("")
  const panel = useRef<HTMLDivElement>(null)
  const returnFocus = useRef(false)
  function goBack() {
    returnFocus.current = true
    setDetail(false)
  }
  useLayoutEffect(() => {
    if (!detail && returnFocus.current) {
      returnFocus.current = false
      panel.current?.querySelector<HTMLButtonElement>('[aria-current="true"]')?.focus()
    }
  }, [detail])
  useOverlayEntry("host-icon-picker", picker, goBack)
  function commit(payload: SetHostIconPayload, restore = false) {
    if (write.isPending) return
    setError("")
    write.mutate(payload, {
      onSuccess(change) {
        setUndo(restore ? undefined : change)
        if (picker) goBack()
      },
      onError(reason) {
        const conflict =
          reason &&
          typeof reason === "object" &&
          "status_code" in reason &&
          reason.status_code === 409
        setError(
          conflict
            ? "Someone changed this icon. Check the latest choice and try again."
            : "Could not save the icon. Check your connection and try again.",
        )
      },
    })
  }
  return (
    <div ref={ref} aria-busy={write.isPending}>
      {!picker && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-1 text-sm text-muted-foreground">
          <p>Hosts use their first letter until you choose a logo.</p>
          {undo && revisions.get(undo.current.host) === undo.current.revision && (
            <div role="status" className="flex min-w-0 items-center gap-2 text-xs">
              <span className="truncate">
                {undo.current.host} · {iconName(saved.get(undo.current.host))}
              </span>
              <Button
                size="sm"
                variant="link"
                onClick={() =>
                  commit(
                    {
                      host: undo.current.host,
                      expectedRevision: undo.current.revision,
                      choice: undo.previous,
                    },
                    true,
                  )
                }
              >
                Undo
              </Button>
            </div>
          )}
        </div>
      )}
      {error && <ErrorBanner title={error} className="mb-3" />}
      <div
        className={cn(
          "grid items-start gap-4",
          single ? "grid-cols-1" : "grid-cols-[34%_minmax(0,1fr)]",
        )}
        ref={panel}
      >
        {!picker && (
          <div className="min-w-0">
            <section className="space-y-3 rounded-xl border bg-card p-4 phone:p-3">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className={PANEL_TITLE}>Hosts</h2>
                {facets.data && (
                  <>
                    <span className="rounded-md bg-muted px-1.5 text-xs">{matches.length}</span>
                    <span className="ml-auto text-xs text-muted-foreground">
                      {hostSummary(matches, saved)}
                    </span>
                  </>
                )}
              </div>
              <SearchBox
                label="Search hosts"
                value={query}
                onChange={(value) => {
                  setQuery(value)
                  setLimit(50)
                }}
              />
              {facets.isError && (
                <>
                  <ErrorBanner title="Could not load hosts from Access Logs." />
                  <Button onClick={() => void facets.refetch()}>Retry</Button>
                </>
              )}
              {!facets.isError && !matches.length && (
                <p className="text-sm text-muted-foreground">
                  {query
                    ? "No hosts match."
                    : facets.isPending
                      ? "Loading hosts…"
                      : "No hosts in Access Logs yet."}
                </p>
              )}
              <div className="-mx-2 max-h-[24rem] space-y-1 overflow-y-auto p-0.5">
                {visible.map((name) => (
                  <button
                    type="button"
                    key={name}
                    aria-current={name === host}
                    className={cn(
                      "flex min-h-16 w-full items-center gap-3 rounded-lg border border-transparent border-t-border/50 px-2 text-left text-sm hover:bg-muted/60 focus-visible:outline-2 focus-visible:outline-ring",
                      !single && name === host && "border-primary/70 bg-primary/10",
                    )}
                    onClick={() => {
                      if (write.isPending) return
                      setSelected(name)
                      setError("")
                      if (single) {
                        setDetail(true)
                        requestAnimationFrame(() =>
                          panel.current?.querySelector<HTMLButtonElement>("button")?.focus(),
                        )
                      }
                    }}
                  >
                    <HostIcon host={name} size={35} />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-semibold">{name}</span>
                      <span className="block truncate text-xs text-muted-foreground">
                        {iconName(saved.get(name))}
                      </span>
                    </span>
                    <ChevronRight className="size-4 shrink-0 text-muted-foreground" />
                  </button>
                ))}
                {matches.length > visible.length && (
                  <Button variant="ghost" onClick={() => setLimit(limit + 50)}>
                    Show more hosts
                  </Button>
                )}
              </div>
            </section>
            {!single && host && <Preview host={host} />}
          </div>
        )}
        {host && (!single || picker) && (
          <HostIconPicker
            key={host}
            host={host}
            choice={saved.get(host)}
            back={single ? goBack : undefined}
            revision={revisions.get(host)}
            onPick={(value, expectedRevision) => {
              const previous = saved.get(host)
              if (previous !== value)
                commit({
                  host,
                  choice: value ?? null,
                  expectedRevision: expectedRevision ?? null,
                })
              else if (picker) goBack()
            }}
          />
        )}
      </div>
    </div>
  )
}
