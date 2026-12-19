import { Link } from "@tanstack/react-router"
import { ChevronRight } from "lucide-react"
import { HostIcon } from "@/components/host-icon"
import { useHostIcons } from "@/components/host-icon-provider"
import { hostList, hostSummary } from "@/lib/host-icons"
import { useAccessLogFacets } from "@/lib/queries"

export function HostIconEntry() {
  const facets = useAccessLogFacets()
  const { choices: saved, loaded, isError } = useHostIcons()
  const hosts = hostList(saved, facets.data?.hosts)
  return (
    <Link
      to="/settings/appearance/host-icons"
      className="mb-6 flex min-w-0 items-center gap-2 rounded-xl bg-glass-card p-4 text-sm ring-1 ring-border backdrop-blur-[2px] hover:ring-primary/60 focus-visible:outline-2 focus-visible:outline-ring"
    >
      <div className="min-w-0 flex-1">
        <div className="font-semibold">Host icons</div>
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
  )
}
