/**
 * The IP of a record sheet: a block at the top of the body with the IP, its
 * decision, location and network, and footer actions that inspect it, show
 * it on the map, or open the IP actions menu for the rest.
 */
import { useNavigate } from "@tanstack/react-router"
import { LocateFixed, ScanSearch } from "lucide-react"
import type { GeoLogEntry } from "@/generated/api/types.gen"
import { usePhoneMapSide } from "@/hooks/use-phone-map"
import { LocationPlaceholder, LocationPreview } from "./location-preview"
import { Button } from "@/components/ui/button"
import { DecisionBadge } from "@/components/crowdsec/decision-badge"
import { DropBadge } from "@/components/drop/drop-badge"
import { AbuseIpdbBlacklistBadge } from "@/components/abuseipdb/abuseipdb-blacklist-badge"
import {
  CopyIpButton,
  IpActionsMenu,
  IpContext,
  type IpAction,
} from "@/components/ip-actions/ip-actions-menu"
import type { CustomTimeRange } from "@/lib/api"
import type { IpRowValues } from "@/lib/ip-filter-targets"
import { useIpInspectorActions } from "@/lib/ip-inspector"
import { flyToSearch } from "@/lib/map-filters"
import { NO_RECORD } from "@/lib/record-search"
import { useAbuseIpdbBlacklisted, useBannedIps, useDropNetwork } from "@/lib/queries"

/** Sits first in a DetailSheet body; the negative margins take it to the
 *  body's edges so its rule meets the sheet's sides. */
export function DetailIpBlock({
  values,
  place,
  recordWindow,
  showAccuracy,
  locating,
  children,
}: {
  values: IpRowValues
  place?: GeoLogEntry
  recordWindow?: CustomTimeRange
  showAccuracy?: boolean
  locating?: boolean
  children?: React.ReactNode
}) {
  const side = usePhoneMapSide()
  const { data: bannedIps } = useBannedIps()
  const dropNetwork = useDropNetwork(values.ip)
  const blacklisted = useAbuseIpdbBlacklisted(values.ip)
  const decision = bannedIps?.get(values.ip) ?? null
  return (
    <div className="-mx-4 -mt-4 mb-2 flex flex-col gap-2.5 phone-side:flex-row phone-side:items-center border-b border-border/50 px-4 py-3">
      {locating ? (
        <LocationPlaceholder />
      ) : (
        place && (
          <LocationPreview
            showAccuracy={showAccuracy}
            place={place}
            fullCountry
            recordWindow={recordWindow}
          />
        )
      )}
      <div className="min-w-0 flex-1">
        <div className="flex items-start gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span className="min-w-0 break-all font-mono text-xl">{values.ip}</span>
            {(decision !== null || dropNetwork || blacklisted) && (
              <span className="flex flex-wrap items-center gap-2">
                {decision !== null && (
                  <DecisionBadge type={decision} hover="tooltip" className="cursor-help" />
                )}
                {dropNetwork && (
                  <DropBadge
                    variant="long"
                    sblId={dropNetwork.sblId}
                    linked
                    hover="tooltip"
                    className="cursor-help"
                  />
                )}
                {blacklisted && <AbuseIpdbBlacklistBadge hover="tooltip" className="cursor-help" />}
              </span>
            )}
          </div>
          <span className="ml-auto flex shrink-0 items-center">
            {children}
            <CopyIpButton ip={values.ip} />
          </span>
        </div>
        <div className="mt-1 flex flex-col gap-0.5 text-sm text-muted-foreground">
          <IpContext
            values={
              (place || locating) && !side ? { ...values, countryCode: null, city: null } : values
            }
            decision={decision}
            wrap
          />
        </div>
      </div>
    </div>
  )
}

/** Footer row for a DetailSheet. `onNavigate` closes the sheet, as the
 *  inspector and the map take over from it, and `onFilter` closes it after a
 *  filter. A sheet whose record lives in the URL passes neither when those
 *  navigations drop the record themselves. */
export function DetailIpActions({
  leading,
  values,
  locationId,
  recordWindow,
  showOnMap = true,
  muteToggle = false,
  onNavigate,
  onFilter = onNavigate,
}: {
  values: IpRowValues
  leading?: readonly IpAction[]
  /** Where the inspector starts and where Show on map lands. */
  locationId?: number
  recordWindow?: CustomTimeRange
  showOnMap?: boolean
  /** Offers Mute IP in the menu. */
  muteToggle?: boolean
  onNavigate?: () => void
  onFilter?: () => void
}) {
  const { open: inspect } = useIpInspectorActions()
  const navigate = useNavigate()
  return (
    <div className="flex gap-2">
      <Button
        variant="outline"
        size="lg"
        className="min-w-0 flex-1"
        onClick={() => {
          inspect(values.ip, locationId)
          onNavigate?.()
        }}
      >
        <ScanSearch data-icon="inline-start" />
        <span className="truncate">Inspect IP</span>
      </Button>
      {showOnMap && (
        <Button
          variant="outline"
          size="lg"
          className="min-w-0 flex-1"
          onClick={() => {
            void navigate({
              to: "/map",
              search: (prev: Record<string, unknown>) => ({
                ...prev,
                ...NO_RECORD,
                ...(recordWindow && { logWindow: recordWindow }),
                ...flyToSearch(values.ip, locationId),
              }),
            })
            onNavigate?.()
          }}
        >
          <LocateFixed data-icon="inline-start" />
          <span className="truncate">Show on map</span>
        </Button>
      )}
      <IpActionsMenu
        leading={leading}
        {...values}
        locationId={locationId}
        footer
        muteToggle={muteToggle}
        onFilter={onFilter}
      />
    </div>
  )
}
