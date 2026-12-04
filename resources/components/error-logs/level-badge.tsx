import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

const SEVERE = new Set(["emerg", "alert", "crit", "error"])

/** Tailwind classes for an nginx level chip, in the HTTP status chips' tones. */
export function levelBadgeClass(level: string): string {
  if (SEVERE.has(level)) return "bg-red-500/15 text-red-600 dark:text-red-400"
  if (level === "warn") return "bg-amber-500/15 text-amber-600 dark:text-amber-400"
  return "bg-muted text-muted-foreground"
}

/** Border and fill for a card about one error line, in its level's tone. */
export function levelCardClass(level: string): string {
  if (SEVERE.has(level)) return "border-red-500/30 bg-red-500/5"
  if (level === "warn") return "border-amber-500/30 bg-amber-500/5"
  return ""
}

export function LevelBadge({ level, className }: { level: string; className?: string }) {
  return (
    <Badge className={cn("w-13 border-transparent px-1.5", levelBadgeClass(level), className)}>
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
