import { memo } from "react"
import { Copy } from "lucide-react"
import { recordCopies } from "@/components/data/record-copy-menu"
import { FilterActionsMenu } from "@/components/ip-actions/filter-actions-menu"
import { IpActionsMenu, type IpAction } from "@/components/ip-actions/ip-actions-menu"
import type { ErrorLogLine } from "@/lib/api"
import { copyWithToast } from "@/lib/copy-with-toast"
import { useErrorLogFilters } from "@/lib/error-log-filters-context"
import { errorLogFilterTargets } from "@/lib/ip-filter-targets"
import { upstreamLabel } from "./columns"
import { recordFields } from "./copy-fields"
import { lineMenuItems, type LineMenuItem } from "./line-actions"

type CopyItem = Extract<LineMenuItem, { text: string }>

function lineCopies(line: ErrorLogLine, items: LineMenuItem[]): IpAction[] {
  const copies = items.filter((action): action is CopyItem => "text" in action)
  return [
    ...recordCopies(recordFields, line),
    ...copies.map((action) => ({
      key: action.kind,
      icon: <Copy />,
      label: action.label,
      run: (source: HTMLElement) =>
        void copyWithToast(
          action.text,
          action.kind === "copyRawLine" ? "Copied the raw line" : "Copied the message",
          source,
        ),
    })),
  ]
}

export const LineMenu = memo(function LineMenu({
  line,
  footer = false,
  locationId,
  signature,
}: {
  line: ErrorLogLine
  footer?: boolean
  locationId?: number
  signature?: string
}) {
  const { filters, setFilters } = useErrorLogFilters()
  const targets = () =>
    errorLogFilterTargets(filters, setFilters)(
      line,
      signature,
      line.upstream ? upstreamLabel(line.upstream) : undefined,
    )
  // Only the detail panel shows the warning about the client IP before a ban or report.
  const items = footer ? lineMenuItems(line) : null
  if (line.clientIp && items?.some((action) => action.kind === "ipActions")) {
    return (
      <IpActionsMenu
        footer
        muteToggle
        showOnMap={items.some((action) => action.kind === "showOnMap")}
        leading={lineCopies(line, items)}
        filterTargets={targets()}
        label="More actions"
        ip={line.clientIp}
        locationId={locationId}
        countryCode={line.countryCode}
        countryName={line.countryName}
        city={line.city}
        asn={line.autonomousSystemNumber}
        asOrganization={line.autonomousSystemOrganization}
      />
    )
  }
  return (
    <FilterActionsMenu
      title={`Error line #${line.id}`}
      triggerTitle={footer ? "More actions" : "Error line actions"}
      footer={footer}
      drawerKey="error-line-actions"
      rowActions={() => ({
        actions: lineCopies(line, items ?? lineMenuItems(line)),
        targets: targets(),
      })}
    />
  )
})
