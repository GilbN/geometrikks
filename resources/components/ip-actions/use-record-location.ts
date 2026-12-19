import { useRecordWhileClosing } from "@/components/data/detail-sheet"
import type { AccessLog, ErrorLogLine } from "@/lib/api"
import { requestLocation } from "@/lib/ip-locations"
import { useIpLocations } from "@/lib/queries"

export function useRecordLocation(open: boolean, record: AccessLog | ErrorLogLine | null) {
  const ip = record && ("clientIp" in record ? record.clientIp : record.ipAddress)
  const locations = useIpLocations(open && ip && record?.countryCode ? ip : undefined)
  const place = useRecordWhileClosing(
    requestLocation(record, locations.isError ? undefined : locations.data),
    open,
  )
  return { place, locating: useRecordWhileClosing(locations.isLoading, open) }
}
