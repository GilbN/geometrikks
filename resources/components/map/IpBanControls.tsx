/**
 * Decision badge + ban/unban dropdown for one IP. Renders nothing unless the IP is
 * already under a decision or CrowdSec write access is enabled. Shared by MapPopup's
 * top-IPs rows, the banned popup's IP row and the live popup footer - the call sites differ
 * only in layout (an inline icon-only button in a list row vs a bordered
 * footer row with a text label) and in whether a known decision type is
 * available before the banned-IP query resolves.
 *
 * Inline styles keep it visually matched to the popup content. Tailwind does
 * work inside the popups, as the shadcn InspectIpButton next to it shows.
 */
import { useState } from "react"
import { Loader2, ShieldBan, ShieldOff } from "lucide-react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { BanIpDialog } from "@/components/security/ban-ip-dialog"
import { useBannedIps, useCrowdsecStatus } from "@/lib/queries"
import { decisionNotice } from "./map-decision"
import { BAN_DURATIONS, resolveMapDecision, type DecisionLookup } from "@/lib/crowdsec"
import { undoIpAction, useIpActions, usePendingIpAction } from "@/lib/pending-ip-actions"
import { DecisionBadge } from "@/components/crowdsec/decision-badge"

export function IpBanControls({
  ip,
  initialDecision = null,
  lookup,
  variant = "inline",
  showBadge = true,
  children,
}: {
  ip: string
  /** Rendered between the decision pill and the shield (the inspect button). */
  children?: React.ReactNode
  /** Known decision type before the banned-IP query has loaded; the live
   *  popup has it from its own event data, the banned popup from its lookup. */
  initialDecision?: string | null
  lookup?: DecisionLookup
  /** "inline": icon-only button for a list row (MapPopup's top-IPs).
   *  "footer": bordered footer row with an icon + Ban/Unban label (LiveRequestPopup). */
  variant?: "inline" | "footer"
  /** Drop the decision pill where the surrounding UI already says so, as the
   *  banned-IPs popup does in its header. */
  showBadge?: boolean
}) {
  const { data: status } = useCrowdsecStatus()
  const snapshot = useBannedIps()
  const { ban, unban } = useIpActions()
  const [dialogOpen, setDialogOpen] = useState(false)
  const state = resolveMapDecision(snapshot, ip, initialDecision, lookup)
  const notice = decisionNotice(state)
  const decision = state.type
  const banned = decision !== null
  const pending = usePendingIpAction(ip)
  const isPending = pending !== null
  // Waiting, not sent yet: the menu offers Undo instead of ban and unban.
  const waiting = pending !== null && !pending.sending
  const sending = isPending && !waiting

  if (notice && !pending)
    return (
      <>
        {children}
        {status?.writeEnabled && (
          <span role="status" className="text-xs text-muted-foreground">
            {notice}
          </span>
        )}
      </>
    )
  if (!banned && !status?.writeEnabled) return <>{children}</>

  const isFooter = variant === "footer"
  const Wrapper = isFooter ? "div" : "span"

  return (
    <Wrapper
      style={
        isFooter
          ? {
              display: "flex",
              alignItems: "center",
              gap: "8px",
              marginTop: "8px",
              paddingTop: "8px",
              borderTop: "1px solid var(--popup-border)",
            }
          : { display: "inline-flex", alignItems: "center", gap: "4px" }
      }
    >
      {decision !== null && showBadge && <DecisionBadge type={decision} variant="popup" />}
      {children}
      {status?.writeEnabled && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              disabled={sending}
              title={isFooter ? undefined : banned ? `Unban ${ip}` : `Ban ${ip}`}
              aria-label={waiting ? "Undo pending action" : banned ? `Unban ${ip}` : `Ban ${ip}`}
              style={
                isFooter
                  ? {
                      marginLeft: "auto",
                      display: "inline-flex",
                      alignItems: "center",
                      gap: "4px",
                      background: "transparent",
                      border: "1px solid var(--popup-border)",
                      borderRadius: "4px",
                      padding: "2px 8px",
                      fontSize: "10px",
                      cursor: sending ? "wait" : "pointer",
                      color: "var(--popup-muted)",
                    }
                  : {
                      display: "inline-flex",
                      alignItems: "center",
                      background: "transparent",
                      border: "none",
                      padding: "2px",
                      cursor: sending ? "wait" : "pointer",
                      color: isPending ? "var(--primary)" : "var(--popup-muted)",
                    }
              }
            >
              {sending ? (
                <Loader2 style={{ width: 12, height: 12, animation: "spin 1s linear infinite" }} />
              ) : banned ? (
                <ShieldOff style={{ width: 12, height: 12 }} />
              ) : (
                <ShieldBan style={{ width: 12, height: 12 }} />
              )}
              {isFooter && (waiting ? "Undo" : banned ? "Unban" : "Ban")}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {waiting ? (
              <DropdownMenuItem onClick={() => undoIpAction(ip)}>
                {pending.action.kind === "ban" ? "Undo ban" : "Undo unban"}
              </DropdownMenuItem>
            ) : banned ? (
              <DropdownMenuItem disabled={isPending} onClick={() => unban(ip)}>
                Unban {ip}
              </DropdownMenuItem>
            ) : (
              <>
                <DropdownMenuLabel>Ban {ip}</DropdownMenuLabel>
                {BAN_DURATIONS.map((d) => (
                  <DropdownMenuItem
                    key={d.value}
                    disabled={isPending}
                    onClick={() => ban(ip, d.value, d.label)}
                  >
                    {d.label}
                  </DropdownMenuItem>
                ))}
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={isPending} onSelect={() => setDialogOpen(true)}>
                  More options…
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
      {status?.writeEnabled && (
        <BanIpDialog open={dialogOpen} onOpenChange={setDialogOpen} initialIp={ip} />
      )}
    </Wrapper>
  )
}
