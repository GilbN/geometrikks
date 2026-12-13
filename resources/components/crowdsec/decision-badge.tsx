// The extension keeps the Badge colors below. The app styles table and popup
// labels together through data-decision in main.css.
import { DecisionIcon } from "@/components/status-marks"
import type { ReactNode } from "react"
import { BadgeHint } from "@/components/badge-hint"
import { Badge } from "@/components/ui/badge"
import { decisionLabel } from "@/lib/crowdsec"
import { cn } from "@/lib/utils"

export function DecisionBadge({
  type,
  variant = "table",
  className,
  title,
  insideButton = false,
  hover,
  children,
}: {
  type: string
  variant?: "table" | "popup"
  className?: string
  /** Replaces the default "Active CrowdSec … decision" title. */
  title?: string
  insideButton?: boolean
  hover?: "title" | "tooltip"
  /** Replaces the label; the inspector header appends scenario and expiry. */
  children?: ReactNode
}) {
  const badgeTitle = title ?? `Active CrowdSec ${type} decision`
  const decision = type === "ban" || type === "captcha" ? type : "custom"
  if (variant === "popup") {
    return (
      <BadgeHint hint={badgeTitle} tappable={!insideButton}>
        <span
          data-decision={decision}
          style={{
            fontSize: "9px",
            fontWeight: 600,
            textTransform: "uppercase",
            display: "inline-flex",
            alignItems: "center",
            gap: 3,
            background:
              decision === "custom"
                ? "color-mix(in oklab, var(--popup-muted) 15%, transparent)"
                : undefined,
            padding: "1px 5px",
            borderRadius: "9999px",
            flexShrink: 0,
          }}
        >
          <DecisionIcon type={type} className="size-3" />
          {children ?? decisionLabel(type)}
        </span>
      </BadgeHint>
    )
  }
  return (
    <BadgeHint hint={badgeTitle} tappable={!insideButton} hover={hover}>
      <Badge
        data-decision={decision}
        variant={type === "ban" ? "destructive" : "secondary"}
        className={cn(
          type === "captcha" && "bg-amber-500/10 text-amber-500 dark:bg-amber-500/20",
          className,
        )}
      >
        <DecisionIcon type={type} className="app-decision-icon" />
        {children ?? decisionLabel(type)}
      </Badge>
    </BadgeHint>
  )
}
