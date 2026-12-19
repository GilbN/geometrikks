import { Link } from "@tanstack/react-router"
import { Maximize } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { CountryFlag } from "@/components/country-flag"
import type { GeoLogEntry } from "@/generated/api/types.gen"
import { usePhoneMapSide } from "@/hooks/use-phone-map"
import { placeName } from "@/lib/ip-locations"
import { flyToSearch } from "@/lib/map-filters"
import { useTimeRange } from "@/lib/time-range-context"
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
}: {
  place: GeoLogEntry
  fullCountry?: boolean
}) {
  const { logWindow } = useTimeRange()
  const side = usePhoneMapSide()
  const { longitude, latitude, locationId } = place
  const name = placeName(place, fullCountry)
  // The SVG spans 360 by 180 degrees. Stretch latitude locally so shapes
  // stay recognizable, and repeat longitude across the date line.
  const scale = (side ? 6 : 10) * (place.city ? 1 : 0.55)
  const vertical = scale / Math.max(0.3, Math.cos((latitude * Math.PI) / 180))
  const label = `Show approximate location on map${name ? ", " + name : ""}`
  return (
    <Link
      to="/map"
      search={{ ...flyToSearch(place.ipAddress, locationId), logWindow }}
      state={{ locationPreview: [longitude, latitude] }}
      className="group relative flex min-h-[110px] w-full shrink-0 items-end p-1.5 pt-[76px] overflow-hidden rounded-lg border border-foreground/15 bg-[#081b2b] text-white outline-offset-2 hover:border-primary focus-visible:outline-2 focus-visible:outline-ring phone-side:order-last phone-side:min-h-16 phone-side:w-[min(40%,10rem)] phone-side:p-0"
      aria-label={label}
      title={label}
      style={{
        backgroundImage: `url(${countries})`,
        backgroundRepeat: "repeat-x",
        backgroundSize: `${360 * scale}px ${180 * vertical}px`,
        backgroundPosition: `calc(50% - ${longitude * scale}px) ${(side ? 31 : 54) + (latitude - 90) * vertical}px`,
      }}
    >
      <span
        aria-hidden
        className="absolute inset-0"
        style={{
          backgroundImage:
            "radial-gradient(circle, #b5d9ec18 .45px, transparent .55px), linear-gradient(#a0cfe311 1px, transparent 1px), linear-gradient(90deg,#a0cfe311 1px,transparent 1px), radial-gradient(transparent, #040d1244)",
          backgroundSize: "6px 6px, 50px 80px, 50px 80px, 100% 100%",
          backgroundPosition: "center",
        }}
      />
      <span
        aria-hidden
        className="absolute left-1/2 top-[54px] -translate-x-1/2 -translate-y-1/2 phone-side:top-1/2 grid size-11 place-items-center rounded-full border border-teal-300/40 bg-teal-400/10 shadow-[0_0_14px_#10fcdc3d]"
      >
        <span className="grid size-7 place-items-center rounded-full border border-teal-300/60 bg-teal-400/25 shadow-[0_0_12px_#10fcdc77]">
          <span className="size-3.5 rounded-full border-[3px] border-teal-400 bg-white shadow-[0_0_9px_#10fcdc]" />
        </span>
      </span>
      <Maximize
        aria-hidden
        className="absolute top-1.5 right-1.5 size-[22px] rounded bg-[#040d16]/90 p-1 group-hover:text-teal-300"
      />
      {!side && name && (
        <span className="relative flex max-w-full items-center gap-1.5 rounded border border-white/10 bg-[#040d16]/90 px-2 py-1 text-xs font-medium">
          <CountryFlag code={place.countryCode} name={place.countryName} />
          <span className="wrap-anywhere">{name}</span>
        </span>
      )}
    </Link>
  )
}
