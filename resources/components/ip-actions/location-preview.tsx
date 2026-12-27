import { Link } from "@tanstack/react-router"
import { radiusLabel } from "@/lib/geo-accuracy"
import { Maximize } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { CountryFlag } from "@/components/country-flag"
import type { GeoLogEntry } from "@/generated/api/types.gen"
import { usePhoneMapSide } from "@/hooks/use-phone-map"
import type { CustomTimeRange } from "@/lib/api"
import { placeName } from "@/lib/ip-locations"
import { flyToSearch } from "@/lib/map-filters"
import { useTimeRange } from "@/lib/time-range-context"
import { AccuracyHelp } from "./accuracy-help"
import countries from "./countries.svg"

export function LocationPlaceholder() {
  return (
    <Skeleton
      aria-hidden
      className="h-[110px] w-full shrink-0 phone-side:order-last phone-side:h-16 phone-side:w-[min(40%,10rem)]"
    />
  )
}

export function LocationPreview({
  place,
  fullCountry = false,
  showAccuracy = false,
  recordWindow,
}: {
  place: GeoLogEntry
  fullCountry?: boolean
  showAccuracy?: boolean
  recordWindow?: CustomTimeRange
}) {
  const { logWindow } = useTimeRange()
  const side = usePhoneMapSide()
  const { longitude, latitude, locationId } = place
  const name = placeName(place, fullCountry)
  // The SVG spans 360 by 180 degrees. Stretch latitude locally so shapes
  // stay recognizable, and repeat longitude across the date line.
  const { ipAddress, minAccuracyRadiusKm, maxAccuracyRadiusKm } = place
  const distance = showAccuracy && radiusLabel(place)
  const cos = Math.max(0.3, Math.cos((latitude * Math.PI) / 180))
  const radius = distance && maxAccuracyRadiusKm ? maxAccuracyRadiusKm : 0
  // Keep country borders recognizable when a small radius would zoom past the SVG's detail.
  const scale = radius
    ? Math.min(60, ((side ? 25 : 48) * 111.2 * cos) / radius)
    : (side ? 6 : 10) * (place.city ? 1 : 0.55)
  const vertical = scale / cos
  const diameter = (2 * radius * vertical) / 111.2
  const label = `Show approximate location on map${name ? ", " + name : ""}${distance ? ", accuracy radius " + distance : ""}`
  return (
    <div className="w-full shrink-0 phone-side:order-last phone-side:w-[min(40%,10rem)]">
      <Link
        to="/map"
        search={{
          ...flyToSearch(place.ipAddress, locationId),
          logWindow: recordWindow ?? logWindow,
        }}
        state={{
          locationPreview: [longitude, latitude],
          locationAccuracy: showAccuracy
            ? { ipAddress, minAccuracyRadiusKm, maxAccuracyRadiusKm }
            : undefined,
        }}
        className="group relative flex min-h-[110px] w-full shrink-0 items-end p-1.5 pt-[76px] overflow-hidden rounded-lg border border-foreground/15 text-foreground outline-offset-2 hover:border-primary focus-visible:outline-2 focus-visible:outline-ring phone-side:min-h-16 phone-side:p-0"
        aria-label={label}
        title={label}
        style={{ backgroundColor: "color-mix(in srgb, var(--primary) 7%, var(--background))" }}
      >
        {/* The SVG uses different opacities for land and borders. A mask lets both
          follow the page palette without a separate file for each theme. */}
        <span
          aria-hidden
          className="absolute inset-0 opacity-40"
          style={{
            backgroundColor: "color-mix(in srgb, var(--primary) 35%, var(--foreground))",
            maskImage: `url(${countries})`,
            maskRepeat: "repeat-x",
            maskSize: `${360 * scale}px ${180 * vertical}px`,
            maskPosition: `calc(50% - ${longitude * scale}px) ${(side ? 31 : 54) + (latitude - 90) * vertical}px`,
          }}
        />
        <span
          aria-hidden
          className="absolute inset-0 text-foreground/7"
          style={{
            backgroundImage:
              "radial-gradient(circle, currentColor .45px, transparent .55px), linear-gradient(currentColor 1px, transparent 1px), linear-gradient(90deg,currentColor 1px,transparent 1px)",
            backgroundSize: "6px 6px, 50px 80px, 50px 80px",
            backgroundPosition: "center",
          }}
        />
        <span
          aria-hidden
          className="absolute left-1/2 top-[54px] -translate-x-1/2 -translate-y-1/2 phone-side:top-1/2 grid place-items-center"
        >
          {radius > 0 ? (
            <span
              className="absolute rounded-full border border-primary bg-primary/15"
              style={{ width: diameter, height: diameter }}
            />
          ) : (
            <span className="absolute grid size-11 place-items-center rounded-full border border-primary/50 bg-primary/10 shadow-[0_0_14px] shadow-primary/25">
              <span className="size-7 rounded-full border border-primary/75 bg-primary/25 shadow-[0_0_12px] shadow-primary/50" />
            </span>
          )}
          <span className="relative size-3.5 rounded-full border-[3px] border-primary bg-primary-foreground shadow-[0_0_9px] shadow-primary" />
        </span>
        <Maximize
          aria-hidden
          className="absolute top-1.5 right-1.5 size-[22px] rounded bg-background/95 p-1 group-hover:text-primary"
        />
        {!side && name && (
          <span className="relative flex max-w-full items-center gap-1.5 rounded border border-foreground/10 bg-background/95 px-2 py-1 text-xs font-medium">
            <CountryFlag code={place.countryCode} name={place.countryName} />
            <span className="wrap-anywhere">{name}</span>
          </span>
        )}
      </Link>
      {distance && <AccuracyHelp distance={distance} />}
    </div>
  )
}
