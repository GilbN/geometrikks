import { Info, Radius } from "lucide-react"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"

export function AccuracyHelp({ distance }: { distance?: string }) {
  return (
    <Popover>
      <PopoverTrigger
        className={
          distance
            ? "flex w-full items-center gap-1.5 phone-side:flex-wrap phone-side:gap-1 py-1.5 text-xs text-muted-foreground hover:text-primary phone:min-h-10"
            : "ml-auto inline-flex items-center gap-1 text-xs hover:text-primary phone:min-h-9"
        }
      >
        {distance && <Radius className="size-3.5 shrink-0 phone-side:hidden" />}Accuracy radius{" "}
        {distance && <strong className="ml-auto text-primary whitespace-nowrap">{distance}</strong>}{" "}
        <Info className="size-3.5 shrink-0" />
      </PopoverTrigger>
      <PopoverContent className="text-xs">
        Each IP has its own estimate. The actual location can fall outside the circle. If the
        estimate changed, the circle shows the largest known radius.
      </PopoverContent>
    </Popover>
  )
}
