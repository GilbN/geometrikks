import { Badge } from "@/components/ui/badge"
import { severityChips } from "@/lib/status-badge"
import { cn } from "@/lib/utils"

const SEVERE = new Set(["emerg", "alert", "crit", "error"])

/** Tailwind classes for an error level chip, in the HTTP status chips' tones. */
export function levelBadgeClass(level: string): string {
  if (SEVERE.has(level)) return severityChips.error
  if (level === "warn") return severityChips.warning
  return "bg-muted text-muted-foreground"
}

/** Border and fill for a card about one error line, in its level's tone. */
export function levelCardClass(level: string): string {
  if (SEVERE.has(level)) return "border-(--data-error)/60 bg-(--data-error)/5"
  if (level === "warn") return "border-(--data-warning)/60 bg-(--data-warning)/5"
  return ""
}

export function LevelBadge({ level, className }: { level: string; className?: string }) {
  return (
    <Badge className={cn("min-w-13 border-transparent px-1.5", levelBadgeClass(level), className)}>
      {level}
    </Badge>
  )
}

/** The tag on a problem first seen in the last 24 hours. */
export function NewBadge({ className }: { className?: string }) {
  return (
    <Badge className={cn("border-transparent bg-primary/15 text-primary", className)}>new</Badge>
  )
}
