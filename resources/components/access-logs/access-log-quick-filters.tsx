import { CircleHelp, ShieldAlert } from "lucide-react"
import { ToggleGroup } from "radix-ui"
import { BadgeHint } from "@/components/badge-hint"
import { Button } from "@/components/ui/button"
import { Toggle } from "@/components/ui/toggle"
import { tabsListVariants, tabsTriggerClassName } from "@/components/ui/tabs"
import { cn } from "@/lib/utils"
import { useAccessLogFilters } from "@/lib/access-log-filters-context"
import { quickStatus } from "@/lib/status-filters"

const LISTED_HELP = "Listed matches client IPs on Spamhaus DROP or the local AbuseIPDB blacklist."

export function AccessLogQuickFilters() {
  const { filters, setFilters } = useAccessLogFilters()
  const status = quickStatus(filters)
  // The shared tab styles read the group, orientation, variant and active attributes.
  return (
    <div
      className="group/tabs flex items-center gap-2 phone:flex-wrap"
      data-orientation="horizontal"
    >
      <ToggleGroup.Root
        data-slot="toggle-group"
        data-variant="default"
        type="single"
        aria-label="HTTP status"
        value={status}
        onValueChange={(value) => {
          if (value === "All" || value === "5xx" || value === "4xx") {
            setFilters((prev) => ({
              ...prev,
              statusCodes: value === "All" ? [] : [value],
              statusCodesExclude: [],
            }))
          }
        }}
        className={cn(tabsListVariants(), "phone:h-auto! phone:flex-1")}
      >
        {["All", "5xx", "4xx"].map((label) => (
          <ToggleGroup.Item
            key={label}
            value={label}
            data-active={status === label}
            className={cn(tabsTriggerClassName, "min-w-11 phone:h-11")}
          >
            {label}
          </ToggleGroup.Item>
        ))}
      </ToggleGroup.Root>
      <BadgeHint hint={LISTED_HELP} hover="tooltip" tappable={false}>
        <Toggle
          variant="outline"
          size="sm"
          pressed={filters.listed}
          aria-description={LISTED_HELP}
          className="cursor-pointer gap-1.5 px-2.5 text-[13px] aria-pressed:border-primary aria-pressed:bg-primary/15 aria-pressed:text-primary phone:h-11 phone:px-4 phone:text-sm"
          onPressedChange={(listed) => setFilters((prev) => ({ ...prev, listed }))}
        >
          <ShieldAlert aria-hidden className="size-3.5" />
          Listed
        </Toggle>
      </BadgeHint>
      <BadgeHint hint={LISTED_HELP} hover="tooltip">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          aria-label="What does Listed mean?"
          className="hidden [@media(hover:none)]:inline-flex pointer-coarse:inline-flex phone:hidden!"
        >
          <CircleHelp aria-hidden />
        </Button>
      </BadgeHint>
      <p className="hidden basis-full text-xs leading-relaxed text-muted-foreground phone:block">
        {LISTED_HELP}
      </p>
    </div>
  )
}
