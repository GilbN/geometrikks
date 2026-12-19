import { useNavigate } from "@tanstack/react-router"
import { LocateFixed } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { CountryFlag } from "@/components/country-flag"
import { formatNumber } from "@/lib/api"
import { flyToSearch } from "@/lib/map-filters"
import { useInspectOnNavigate } from "@/lib/ip-inspector"
import type { GeoLogEntry } from "@/generated/api/types.gen"
import { placeName } from "@/lib/ip-locations"
import { useTimeRange } from "@/lib/time-range-context"
import { SECTION_LABEL } from "@/lib/typography"

export function IpLocationsBlock({
  ip,
  rows,
  isLoading,
  isError,
}: {
  ip: string
  rows: GeoLogEntry[]
  isLoading: boolean
  isError: boolean
}) {
  const { logWindow } = useTimeRange()
  const navigate = useNavigate()
  const inspect = useInspectOnNavigate(ip)
  if (!isLoading && !isError && rows.length === 0) return null
  return (
    <section className="space-y-1">
      <h3 className={SECTION_LABEL}>Also seen from</h3>
      {isLoading && <Skeleton className="h-10 w-full" />}
      {isError && <p className="text-xs text-destructive">Could not load other locations.</p>}
      {!isError && (
        <ul className="space-y-0.5">
          {rows.map((r) => (
            <li key={r.locationId} className="flex items-center justify-between gap-2 text-xs">
              <span className="min-w-0 truncate">
                <CountryFlag
                  code={r.countryCode}
                  name={r.countryName}
                  className="mr-1.5 inline-block align-[-1px]"
                />
                {placeName(r)}
              </span>
              <span className="flex shrink-0 items-center gap-1 tabular-nums text-muted-foreground">
                {formatNumber(r.eventCount)}
                <Button
                  variant="ghost"
                  size="icon-xs"
                  title="Fly to on the map"
                  aria-label={`Fly to ${r.city ?? r.countryName}`}
                  className="pointer-coarse:min-h-8 pointer-coarse:min-w-8"
                  onClick={() =>
                    void navigate({
                      to: "/map",
                      search: { inspect, logWindow, ...flyToSearch(ip, r.locationId) },
                    })
                  }
                >
                  <LocateFixed />
                </Button>
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
