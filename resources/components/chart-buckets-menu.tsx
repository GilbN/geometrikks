/**
 * Chart buckets: Auto, Hourly or Daily for every chart on the page. On a
 * phone the range drawer holds this choice, so this menu is for wider
 * layouts only.
 */
import { ChevronDown } from "lucide-react"

import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { CHART_GRANULARITY_OPTIONS, type ChartGranularity } from "@/lib/api"
import { useTimeRange } from "@/lib/time-range-context"

/** "Buckets: Auto", on the Overview and Analytics section lines and the Geo Logs bar. */
export function ChartBucketsMenu() {
  const { granularity, setGranularity } = useTimeRange()
  const phone = usePhoneLayout()
  if (phone) return null
  const label =
    CHART_GRANULARITY_OPTIONS.find((option) => option.value === granularity)?.label ?? "Auto"
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="sm" className="h-8 gap-1.5 px-2.5 text-[13px]">
          <span className="text-muted-foreground">Buckets</span> {label}
          <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-36">
        <DropdownMenuLabel className="text-xs text-muted-foreground">
          Chart buckets
        </DropdownMenuLabel>
        <DropdownMenuRadioGroup
          value={granularity}
          onValueChange={(value) => setGranularity(value as ChartGranularity)}
        >
          {CHART_GRANULARITY_OPTIONS.map((option) => (
            <DropdownMenuRadioItem key={option.value} value={option.value} className="text-[13px]">
              {option.label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
