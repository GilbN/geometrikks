import { Map } from "lucide-react"
import { useCallback, useState } from "react"
import type { TrafficOriginsResponse } from "@/generated/api/types.gen"
import { Link } from "@tanstack/react-router"
import { CountryFlag } from "@/components/country-flag"
import { Skeleton } from "@/components/ui/skeleton"
import { formatNumber, type TopCountryDTO } from "@/lib/api"
import { useServerLocations, useTrafficOrigins } from "@/lib/queries"
import { serverBeacons } from "@/lib/server-locations"
import { SnapshotTime, ReadError, useReadingState, useSavedReading } from "./availability"
import { Panel, Jump, share } from "./panels"
import { worldGrid } from "./world-grid"

const terrain = worldGrid
  .map((row, y) =>
    Array.from(row, (bit, x) =>
      bit === "1" ? "M" + (x * 4 + 9) + " " + (y * 4 + 11) + "h.1" : "",
    ).join(""),
  )
  .join("")
function project([lon, lat]: number[]) {
  return { x: ((lon + 168) * 4) / 2.15 + 9, y: ((83 - lat) * 4) / 2.15 + 11 }
}

function World({ points = [] }: { points?: [number, number][] }) {
  const servers = useServerLocations(points.length > 0)
  const beacons = serverBeacons(servers.data)
  const target =
    servers.isSuccess && beacons.length === 1 && beacons[0].coordinate.every(Number.isFinite)
      ? project(beacons[0].coordinate)
      : null
  return (
    <svg viewBox="-15 -6 688 314" className="w-full text-primary" aria-hidden>
      <path
        d={terrain}
        stroke="var(--muted-foreground)"
        opacity=".5"
        strokeWidth="2.5"
        strokeLinecap="round"
      />
      {points.map((coordinates, index) => {
        const { x, y } = project(coordinates)
        const radius = index < 4 ? 5 : 3
        return (
          <g key={index} fill="currentColor">
            {target && (
              <path
                d={
                  "M" +
                  x +
                  " " +
                  y +
                  " Q" +
                  (x + target.x) / 2 +
                  " " +
                  Math.max(-20, Math.min(y, target.y) - Math.abs(x - target.x) / 3.8) +
                  " " +
                  target.x +
                  " " +
                  target.y
                }
                fill="none"
                stroke="currentColor"
                opacity={index < 6 ? 0.55 : 0.24}
                strokeWidth="1.2"
              />
            )}
            <circle cx={x} cy={y} r={radius * 2.4} opacity=".18" />
            <circle cx={x} cy={y} r={radius} />
          </g>
        )
      })}
      {!!points.length && target && (
        <circle
          cx={target.x}
          cy={target.y}
          r="7"
          stroke="currentColor"
          strokeWidth="3"
          fill="var(--card)"
        />
      )}
    </svg>
  )
}

function Countries({
  rows,
  total,
  stale,
}: {
  rows: TopCountryDTO[]
  total: number
  stale: boolean
}) {
  if (!total) return <p className="text-sm text-muted-foreground">No geo events in this range.</p>
  if (!rows.length)
    return <p className="text-sm text-muted-foreground">No country data available.</p>
  return (
    <div>
      {rows.map(({ countryCode, countryName, eventCount }) => (
        <Link
          key={countryCode}
          disabled={stale}
          to="/geo-logs"
          search={{ country: [countryCode] }}
          className="flex min-h-11 flex-col justify-center gap-1 rounded px-1 text-[13px] hover:underline aria-disabled:no-underline underline-offset-2"
        >
          <span className="flex items-center gap-2">
            <CountryFlag code={countryCode} />
            <span className="flex-1 wrap-anywhere">{countryName || countryCode}</span>
            <span>{share(eventCount, total)}</span>
          </span>
          <span className="h-1 rounded bg-muted">
            <span
              className="block h-full rounded bg-primary"
              style={{ width: (100 * eventCount) / (rows[0].eventCount || 1) + "%" }}
            />
          </span>
        </Link>
      ))}
    </div>
  )
}

// Summary stays mounted across tab changes. The map only starts a read near the viewport.
export function useOriginsPanel(scope: string, metrics: boolean) {
  const [visibleScope, setVisibleScope] = useState<string>()
  const visible = !metrics && visibleScope === scope
  if (visibleScope && !visible) setVisibleScope(undefined)
  const origins = useTrafficOrigins(visible)
  const { data, stale, at } = useSavedReading(
    scope,
    origins,
    useReadingState<TrafficOriginsResponse>(scope),
  )
  const panel = useCallback(
    (element: HTMLDivElement | null) => {
      if (!element || metrics) return
      if (typeof IntersectionObserver === "undefined") {
        setVisibleScope(scope)
        return
      }
      const observer = new IntersectionObserver(
        (entries) => {
          if (!entries.some((entry) => entry.isIntersecting)) return
          observer.disconnect()
          setVisibleScope(scope)
        },
        { root: element.closest("main"), rootMargin: "200px 0px" },
      )
      observer.observe(element)
      return () => observer.disconnect()
    },
    [scope, metrics],
  )
  return (
    <Panel title="Traffic origins" icon={Map} action={<Jump to="/map">Open map</Jump>}>
      <div
        ref={panel}
        className="my-auto grid items-center gap-4 @min-[820px]:grid-cols-[1.65fr_1fr]"
      >
        <div>
          {stale && !data ? (
            <div className="mx-auto max-w-80 opacity-65">
              <World />
            </div>
          ) : (
            <Link className="block" to="/map" aria-label="Explore traffic origins on the map">
              <World points={data?.points} />
            </Link>
          )}
          {data && (
            <>
              <div className="flex flex-wrap justify-between gap-1 text-xs text-muted-foreground">
                <span>
                  {formatNumber(data.countries)} {data.countries === 1 ? "country" : "countries"}
                </span>
                <span>
                  {formatNumber(data.events)} {data.events === 1 ? "geo event" : "geo events"}
                </span>
              </div>
              {stale ? (
                <SnapshotTime label="Last available snapshot at" at={at} />
              ) : (
                <p className="mt-1 text-xs text-muted-foreground">
                  Snapshot at {new Date(at).toLocaleTimeString()}
                </p>
              )}
              {!data.points.length && data.events > 0 && (
                <p className="text-sm text-muted-foreground">No coordinates available.</p>
              )}
            </>
          )}
        </div>
        <div className="space-y-2">
          {visible && stale && (
            <ReadError source="origins" saved={!!data} quiet retry={origins.refetch} />
          )}
          {data ? (
            <Countries rows={data.topCountries} total={data.events} stale={stale} />
          ) : stale ? (
            <p className="text-[13px] text-muted-foreground">
              Map points and country totals couldn’t load.
            </p>
          ) : (
            <Skeleton className="h-44" />
          )}
        </div>
      </div>
    </Panel>
  )
}
