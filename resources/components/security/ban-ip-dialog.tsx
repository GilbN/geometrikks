/**
 * Form for a manual decision on any IP or CIDR range, with ban or captcha,
 * a preset or custom duration, and a reason. It validates before sending,
 * and the server validates again and normalizes the range and duration.
 */
import { useEffect, useRef, useState, type RefObject } from "react"
import { Loader2, ShieldBan } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerFooter,
  DrawerHeader,
  DrawerTitle,
} from "@/components/ui/drawer"
import { Input } from "@/components/ui/input"
import { Label } from "@/components/ui/label"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { SideDrawerClose } from "@/components/map/SideDrawer"
import { focusDrawerTitle } from "@/components/settings/api-keys-phone"
import { usePhoneDrawer } from "@/hooks/use-phone-drawer"
import { flushIpActions } from "@/lib/pending-ip-actions"
import { useBanIp } from "@/lib/queries"
import {
  BAN_DURATIONS,
  DECISION_TYPES,
  isValidBanDuration,
  isValidBanTarget,
  rangeSizeLabel,
  type BanDecisionType,
} from "@/lib/crowdsec"
import { crowdsecErrorMessage } from "@/lib/crowdsec-errors"

const CUSTOM_DURATION = "custom"

function BanIpForm({
  initialIp,
  initialReason,
  open,
  inDrawer,
  onEdit,
  onDone,
}: {
  initialIp: string
  initialReason: string
  open: boolean
  inDrawer: boolean
  /** Runs on every change and on submit. */
  onEdit: () => void
  onDone: () => void
}) {
  const [ip, setIp] = useState(initialIp)
  const [type, setType] = useState<BanDecisionType>("ban")
  const [preset, setPreset] = useState<string>("4h")
  const [customDuration, setCustomDuration] = useState("")
  const [reason, setReason] = useState(initialReason)
  const [error, setError] = useState<string | null>(null)
  const ban = useBanIp()
  const rangeSize = rangeSizeLabel(ip.trim())

  const [flushing, setFlushing] = useState(false)
  // Enter reaches submit even while the button is disabled, and a closed
  // dialog unmounts this form mid-flush; neither may send the ban.
  const submitting = useRef(false)
  // Radix keeps the form mounted through the close animation, so a closed
  // dialog shows up as open=false before it unmounts.
  const live = useRef(open)
  live.current = open
  useEffect(() => {
    live.current = open
    return () => {
      live.current = false
    }
  }, [open])
  const submit = async () => {
    if (submitting.current || ban.isPending) return
    onEdit()
    const target = ip.trim()
    if (!isValidBanTarget(target)) {
      setError("Enter a full IPv4 or IPv6 address, or a range such as 203.0.113.0/24.")
      return
    }
    const duration = preset === CUSTOM_DURATION ? customDuration.trim() : preset
    if (!isValidBanDuration(duration)) {
      setError("Enter a duration such as 90m, 12h, 3d or 1d12h.")
      return
    }
    setError(null)
    // A ban or unban still in its undo window would land after this one and
    // could undo it, even under another spelling of the same address or
    // range. Sending those first keeps the form, the newer intent, last.
    submitting.current = true
    setFlushing(true)
    try {
      await flushIpActions()
    } finally {
      submitting.current = false
      if (live.current) setFlushing(false)
    }
    if (!live.current) return
    ban.mutate(
      { ip: target, duration, reason: reason.trim() || undefined, type },
      {
        onSuccess: onDone,
        onError: (err) => {
          setError(crowdsecErrorMessage(err, "Ban failed; the LAPI may be unreachable."))
        },
      },
    )
  }

  const submitOnEnter = (event: React.KeyboardEvent) => event.key === "Enter" && void submit()

  const cancelButton = (
    <Button variant="outline" className={inDrawer ? "h-11" : undefined} onClick={onDone}>
      Cancel
    </Button>
  )
  const submitButton = (
    <Button
      variant="destructive"
      className={inDrawer ? "h-11" : undefined}
      onClick={submit}
      disabled={flushing || ban.isPending || !ip.trim()}
    >
      {ban.isPending && <Loader2 data-icon="inline-start" className="animate-spin" />}
      {type === "ban" ? "Ban" : "Require captcha"}
    </Button>
  )

  return (
    <>
      <div
        className={
          inDrawer ? "space-y-3 overflow-y-auto overscroll-contain px-4 py-1" : "space-y-3"
        }
      >
        <div className="space-y-1.5">
          <Label htmlFor="ban-ip">IP address or range</Label>
          <Input
            id="ban-ip"
            value={ip}
            onChange={(event) => {
              setIp(event.target.value)
              onEdit()
            }}
            onKeyDown={submitOnEnter}
            placeholder="203.0.113.7 or 203.0.113.0/24"
            className="font-mono"
          />
          {rangeSize && <p className="text-xs text-muted-foreground">Covers {rangeSize}.</p>}
        </div>
        <div className="space-y-1.5">
          <Label>Decision</Label>
          <ToggleGroup
            type="single"
            variant="outline"
            value={type}
            onValueChange={(value) => {
              if (!value) return
              setType(value as BanDecisionType)
              onEdit()
            }}
          >
            {DECISION_TYPES.map((d) => (
              <ToggleGroupItem key={d.value} value={d.value}>
                {d.label}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
          {type === "captcha" && (
            <p className="text-xs text-muted-foreground">
              Only bouncers with captcha configured can serve one.
            </p>
          )}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ban-duration">Duration</Label>
          <Select
            value={preset}
            onValueChange={(value) => {
              setPreset(value)
              onEdit()
            }}
          >
            <SelectTrigger id="ban-duration" className="w-full">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {BAN_DURATIONS.map((d) => (
                <SelectItem key={d.value} value={d.value}>
                  {d.label}
                </SelectItem>
              ))}
              <SelectItem value={CUSTOM_DURATION}>Custom…</SelectItem>
            </SelectContent>
          </Select>
          {preset === CUSTOM_DURATION && (
            <Input
              aria-label="Custom duration"
              value={customDuration}
              onChange={(event) => {
                setCustomDuration(event.target.value)
                onEdit()
              }}
              onKeyDown={submitOnEnter}
              placeholder="90m, 12h, 3d, 1d12h"
              className="font-mono"
              autoFocus
            />
          )}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="ban-reason">Reason (optional)</Label>
          <Input
            id="ban-reason"
            value={reason}
            onChange={(event) => {
              setReason(event.target.value)
              onEdit()
            }}
            onKeyDown={submitOnEnter}
            placeholder={`manual ${type} from GeoMetrikks`}
            maxLength={200}
          />
        </div>
        {error && <p className="text-sm text-red-500">{error}</p>}
      </div>
      {inDrawer ? (
        <DrawerFooter>
          {submitButton}
          {cancelButton}
        </DrawerFooter>
      ) : (
        <DialogFooter>
          {cancelButton}
          {submitButton}
        </DialogFooter>
      )}
    </>
  )
}

/** Controlled so the row and popup ban menus can open it prefilled. */
export function BanIpDialog({
  open,
  onOpenChange,
  initialIp = "",
  initialReason = "",
  returnFocusTo,
  onClosed,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** An IP or a CIDR range. */
  initialIp?: string
  initialReason?: string
  /** Gets focus back on close. Without a trigger of its own the dialog
   *  would otherwise drop focus on the body. */
  returnFocusTo?: RefObject<HTMLElement | null>
  onClosed?: () => void
}) {
  // Once edited or sent, the form holds its layout through a turn rather than close and lose it.
  const [edited, setEdited] = useState(false)
  if (!open && edited) setEdited(false)
  const markEdited = () => setEdited(true)
  const drawer = usePhoneDrawer("ban-ip", open, () => onOpenChange(false), {
    keepWhileOpen: edited,
  })
  const restoreFocus = (event: Event) => {
    onClosed?.()
    if (!returnFocusTo?.current) return
    event.preventDefault()
    returnFocusTo.current.focus({ preventScroll: true })
  }
  const title = "Ban an IP or range"
  const description =
    "Creates a manual CrowdSec decision with origin geometrikks. Your bouncer enforces it."

  if (drawer.phone) {
    const heading = (
      <>
        <DrawerTitle tabIndex={-1} className="outline-none">
          {title}
        </DrawerTitle>
        <DrawerDescription>{description}</DrawerDescription>
      </>
    )
    return (
      <Drawer
        key={drawer.key}
        direction={drawer.direction}
        open={drawer.open}
        onOpenChange={onOpenChange}
        onClosed={drawer.onClosed}
        autoFocus
      >
        <DrawerContent
          className={drawer.contentClassName}
          onOpenAutoFocus={focusDrawerTitle}
          onCloseAutoFocus={restoreFocus}
        >
          {drawer.side ? (
            <DrawerHeader className="flex-row items-start gap-2">
              <div className="min-w-0 flex-1 space-y-1">{heading}</div>
              <SideDrawerClose />
            </DrawerHeader>
          ) : (
            <DrawerHeader>{heading}</DrawerHeader>
          )}
          <BanIpForm
            initialIp={initialIp}
            initialReason={initialReason}
            open={open}
            inDrawer
            onEdit={markEdited}
            onDone={() => onOpenChange(false)}
          />
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <Dialog open={drawer.open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm" onCloseAutoFocus={restoreFocus}>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        <BanIpForm
          initialIp={initialIp}
          initialReason={initialReason}
          open={open}
          inDrawer={false}
          onEdit={markEdited}
          onDone={() => onOpenChange(false)}
        />
      </DialogContent>
    </Dialog>
  )
}

export function BanIpButton({ className }: { className?: string }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <Button variant="outline" size="sm" className={className} onClick={() => setOpen(true)}>
        <ShieldBan data-icon="inline-start" />
        Ban IP
      </Button>
      <BanIpDialog open={open} onOpenChange={setOpen} />
    </>
  )
}
