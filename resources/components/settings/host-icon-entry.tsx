import { useId } from "react"
import { Link } from "@tanstack/react-router"
import { ChevronRight } from "lucide-react"
import { HostIcon } from "@/components/host-icon"
import { useHostIcons } from "@/components/host-icon-provider"
import {
  customInitial,
  generatedInitial,
  hostList,
  hostSummary,
  INITIAL_CHARACTERS,
} from "@/lib/host-icons"
import { useAccessLogFacets } from "@/lib/queries"
import { PANEL_TITLE } from "@/lib/typography"

export function HostIconEntry() {
  const headingId = useId()
  const facets = useAccessLogFacets()
  const { choices: saved, loaded, isError } = useHostIcons()
  const hosts = hostList(saved, facets.data?.hosts)
  // Narrow phones hide the fourth tile. Keep a font preview in the first three.
  const initial = hosts.findIndex((host) => {
    const choice = saved.get(host)
    return choice ? customInitial(choice) : INITIAL_CHARACTERS.includes(generatedInitial(host))
  })
  if (initial >= 3) hosts.unshift(...hosts.splice(initial, 1))
  return (
    <section aria-labelledby={headingId} className="space-y-3">
      <div className="space-y-1">
        <h2 id={headingId} className={PANEL_TITLE}>
          Host icons
        </h2>
        <p className="text-sm leading-normal text-muted-foreground">
          Theme and font preferences apply to this browser only. Everyone using this instance sees
          the same host icons.
        </p>
      </div>
      <Link
        to="/settings/appearance/host-icons"
        className="flex min-w-0 items-center gap-2 rounded-xl bg-glass-card p-4 text-sm ring-1 ring-border backdrop-blur-[2px] hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      >
        <div className="min-w-0 flex-1">
          <div className="font-medium">Manage icons</div>
          <div className="mt-1 text-[13px] text-muted-foreground">
            {!loaded
              ? isError
                ? "Icons unavailable"
                : "Loading icons…"
              : facets.data
                ? hosts.length
                  ? hostSummary(hosts, saved)
                  : "No hosts yet"
                : facets.isPending
                  ? "Loading hosts…"
                  : "Host list unavailable"}
          </div>
        </div>
        <div className="flex gap-1.5">
          {loaded &&
            hosts
              .slice(0, 4)
              .map((host, index) => (
                <HostIcon
                  key={host}
                  host={host}
                  size={28}
                  className={index === 3 ? "max-[22rem]:hidden" : undefined}
                />
              ))}
        </div>
        <ChevronRight aria-hidden className="size-4 text-muted-foreground" />
      </Link>
    </section>
  )
}
