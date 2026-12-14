import { useId } from "react"
import { Eye, EyeOff } from "lucide-react"
import { Button } from "@/components/ui/button"
import type { MutedScope } from "@/lib/muted-ips"
import { cn } from "@/lib/utils"

const HIDING =
  "border-primary/45 bg-primary/10 text-primary hover:bg-primary/15 hover:text-primary dark:border-primary/45 dark:bg-primary/10"

/** The Muted IPs switch at the right of the bar, while the list has entries. */
export function MutedIpsButton({ scope, onToggle }: { scope: MutedScope; onToggle: () => void }) {
  const hintId = useId()
  if (scope.chip === "none") return null
  const hiding = scope.chip === "hiding"
  const greyed = scope.chip === "greyed"
  const title = greyed
    ? "Muted IPs: off while filtering by IP"
    : hiding
      ? "Muted IPs hidden"
      : "Muted IPs shown"
  // aria-disabled, not disabled, so the button keeps focus and its reason reaches a keyboard.
  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        aria-label="Hide muted IPs"
        aria-pressed={greyed ? undefined : hiding}
        aria-disabled={greyed || undefined}
        aria-describedby={greyed ? hintId : undefined}
        title={title}
        onClick={greyed ? undefined : onToggle}
        className={cn(
          "h-8 phone:h-10 gap-1.5 px-2.5 text-[13px] tabular-nums",
          hiding && HIDING,
          greyed && "cursor-not-allowed opacity-50 hover:bg-transparent",
        )}
      >
        {scope.chip === "shown" ? <Eye className="size-3.5" /> : <EyeOff className="size-3.5" />}
        {scope.count}
      </Button>
      {greyed && (
        <span id={hintId} className="sr-only">
          Off while filtering by IP
        </span>
      )}
    </>
  )
}
