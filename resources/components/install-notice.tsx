import { useEffect } from "react"
import type { ReactNode } from "react"
import {
  ChevronDown,
  MonitorDown,
  Share,
  Smartphone,
  SquarePlus,
  TextAlignStart,
} from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { Popover, PopoverAnchor, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { usePhoneDrawer } from "@/hooks/use-phone-drawer"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { usePhoneChrome } from "@/lib/phone-chrome"
import {
  armStepsAfterMore,
  claimInstallToast,
  closeInstallSteps,
  dismissInstallNotice,
  install,
  noticeEligible,
  openInstallSteps,
  phoneNoticePath,
  takeStepsReturnFocus,
  toastShouldClose,
  useInstallNotice,
} from "@/lib/install-notice"
import { useReloadNotice } from "@/lib/reload-notice"
import { cn } from "@/lib/utils"

export const INSTALL_TOAST_ID = "install-notice"

export function MacInstallSteps() {
  return (
    <div className="flex flex-col gap-2 text-[13px]">
      <p className="text-sm font-semibold">Add GeoMetrikks to the Dock</p>
      <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
        <li>
          In Safari's menu bar, choose{" "}
          <b className="font-medium text-foreground">File › Add to Dock</b>.
        </li>
        <li>
          Keep the name and click <b className="font-medium text-foreground">Add</b>.
        </li>
      </ol>
      <p className="text-xs text-muted-foreground">
        Afterwards it opens from the Dock in its own window.
      </p>
    </div>
  )
}

function KeyChip({ icon, children }: { icon: ReactNode; children?: ReactNode }) {
  return (
    <span className="mx-0.5 inline-flex h-6 items-center gap-1 rounded-[7px] bg-muted px-1.5 align-middle text-[12.5px] font-medium whitespace-nowrap ring-1 ring-border [&_svg]:size-3.5">
      {icon}
      {children}
    </span>
  )
}

function Step({ n, children }: { n: number; children: ReactNode }) {
  return (
    <li className="flex items-start gap-3 border-t py-3">
      <span className="grid size-[26px] shrink-0 place-items-center rounded-full bg-primary/16 text-[12.5px] font-semibold text-primary">
        {n}
      </span>
      <div className="min-w-0 flex-1 text-[14.5px] leading-snug font-medium">{children}</div>
    </li>
  )
}

function IosInstallSteps() {
  return (
    <ol className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-[18px]">
      <Step n={1}>
        Tap{" "}
        <KeyChip icon={<TextAlignStart />}>
          <span className="sr-only">the page menu</span>
        </KeyChip>{" "}
        at the left end of the address bar, then <KeyChip icon={<Share />}>Share</KeyChip>
      </Step>
      <Step n={2}>
        Tap <KeyChip icon={<ChevronDown />}>View More</KeyChip> at the end of the round buttons
      </Step>
      <Step n={3}>
        Tap <KeyChip icon={<SquarePlus />}>Add to Home Screen</KeyChip>
      </Step>
      <Step n={4}>
        Leave Open as Web App on, then tap Add at the top right
        <span
          aria-hidden="true"
          className="mt-2 flex items-center gap-2.5 rounded-xl bg-muted/70 px-3 py-2.5 text-[13px] font-normal"
        >
          Open as Web App
          <span className="relative ml-auto h-[26px] w-[42px] shrink-0 rounded-full bg-[#34c759] after:absolute after:top-0.5 after:right-0.5 after:size-[22px] after:rounded-full after:bg-white" />
        </span>
        <span className="mt-1.5 block text-[12.5px] font-normal text-muted-foreground">
          If it asks, sign in again.
        </span>
      </Step>
    </ol>
  )
}

function returnStepsFocus(event: Event) {
  const element = takeStepsReturnFocus()
  if (!element?.isConnected) return
  event.preventDefault()
  element.focus({ preventScroll: true })
}

function IosInstallSheet({ open }: { open: boolean }) {
  const drawer = usePhoneDrawer("install-steps", open, closeInstallSteps)
  const heading = (
    <div className="px-[18px] pt-3 pb-3">
      <DrawerTitle className="text-[17px] font-semibold">Add to your home screen</DrawerTitle>
      <p className="mt-1 text-[13.5px] leading-snug text-muted-foreground">
        iPhone has no install button for web pages, so Safari does this part.
      </p>
    </div>
  )
  const buttons = (
    <div className="flex shrink-0 gap-2.5 px-[18px] pt-3 pb-4">
      <Button
        variant="outline"
        className="h-11 flex-1 rounded-[9px] text-sm"
        onClick={() => {
          dismissInstallNotice()
          closeInstallSteps()
        }}
      >
        Don't show again
      </Button>
      <Button
        className="h-11 flex-1 rounded-[9px] text-sm dark:border-transparent dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/80"
        onClick={closeInstallSteps}
      >
        Done
      </Button>
    </div>
  )

  return (
    <Drawer
      key={drawer.key}
      direction={drawer.direction}
      open={drawer.open}
      onOpenChange={(next) => {
        if (!next) closeInstallSteps()
      }}
      onClosed={drawer.onClosed}
    >
      <DrawerContent
        aria-describedby={undefined}
        className={drawer.contentClassName}
        onCloseAutoFocus={returnStepsFocus}
      >
        {heading}
        <IosInstallSteps />
        {buttons}
      </DrawerContent>
    </Drawer>
  )
}

/** The steps the menu entry, the palette, the toast and the More card open. Mounted once. */
export function InstallStepsHost() {
  const { steps } = useInstallNotice()
  return (
    <>
      <IosInstallSheet open={steps === "ios"} />
      <Dialog
        open={steps === "mac"}
        onOpenChange={(next) => {
          if (!next) closeInstallSteps()
        }}
      >
        <DialogContent
          aria-describedby={undefined}
          className="max-w-sm"
          onCloseAutoFocus={returnStepsFocus}
        >
          <DialogTitle className="sr-only">Add GeoMetrikks to the Dock</DialogTitle>
          <MacInstallSteps />
        </DialogContent>
      </Dialog>
    </>
  )
}

export function InstallNoticeCard() {
  const notice = useInstallNotice()
  const reload = useReloadNotice()
  const phone = usePhoneLayout()
  if (phone || !noticeEligible(notice, reload.pending)) return null
  if (notice.path !== "chromium" && notice.path !== "mac-safari") return null
  const safari = notice.path === "mac-safari"

  const solid =
    "dark:border-transparent dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/80"

  const card = (
    <Card
      size="sm"
      className="bg-primary/5 text-sidebar-foreground shadow-none ring-primary/30 data-[size=sm]:gap-2 data-[size=sm]:py-2.5"
    >
      <CardContent className="flex flex-col gap-2 group-data-[size=sm]/card:px-3">
        <div className="flex items-center gap-2 text-xs font-medium">
          <MonitorDown aria-hidden="true" className="size-3.5 shrink-0 text-primary" />
          <span className="truncate">Install GeoMetrikks as an app</span>
        </div>
        <p className="-mt-1 text-[11.5px] leading-snug text-muted-foreground">
          {safari
            ? "Its own window in the Dock, apart from your Safari tabs."
            : "Its own window, started from the dock or taskbar."}
        </p>
        <div className="flex items-center gap-1">
          {safari ? (
            <PopoverTrigger asChild>
              <Button size="xs" className={solid}>
                Show me how
              </Button>
            </PopoverTrigger>
          ) : (
            <Button size="xs" className={solid} onClick={() => void install()}>
              Install
            </Button>
          )}
          <Button
            size="xs"
            variant="ghost"
            className="text-muted-foreground"
            onClick={dismissInstallNotice}
          >
            Not now
          </Button>
        </div>
      </CardContent>
    </Card>
  )
  if (!safari) return card

  return (
    <Popover>
      <PopoverAnchor asChild>{card}</PopoverAnchor>
      <PopoverContent side="right" align="end" sideOffset={12} className="w-[300px]">
        <MacInstallSteps />
      </PopoverContent>
    </Popover>
  )
}

function InstallToast() {
  const notice = useInstallNotice()
  const reload = useReloadNotice()
  const phone = usePhoneLayout()
  const { moreTriggerRef } = usePhoneChrome()
  // Sonner keeps a dismissed toast mounted while it animates out. The update toast must not share the screen with it.
  if (toastShouldClose(notice, reload.pending, phone)) return null
  const ios = notice.path === "ios-safari"
  const close = () => toast.dismiss(INSTALL_TOAST_ID)

  return (
    <Card size="sm" className="toast-surface w-full">
      <CardContent className="flex flex-wrap items-center gap-3 text-[13px]">
        <span className="grid size-9 shrink-0 place-items-center rounded-[9px] bg-primary/14 text-primary">
          <Smartphone aria-hidden="true" className="size-[18px]" />
        </span>
        {/* On a toast too narrow for the title, the buttons drop below the text instead of breaking it mid-word. */}
        <div className="min-w-[8.25rem] flex-1">
          <p className="font-medium">Install GeoMetrikks</p>
          <p className="text-muted-foreground">
            {ios ? "Add it to your home screen." : "Opens full screen."}
          </p>
        </div>
        <div className="ml-auto flex items-center gap-1.5">
          <Button size="sm" variant="ghost" onClick={close}>
            Later
          </Button>
          <Button
            size="sm"
            className="dark:border-transparent dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/80"
            onClick={() => {
              // The toast is gone once the steps close, so focus goes to More, where the install card lives.
              if (ios) openInstallSteps("ios", moreTriggerRef.current)
              else void install()
              close()
            }}
          >
            {ios ? "Show me" : "Install"}
          </Button>
        </div>
      </CardContent>
    </Card>
  )
}

/** Shows the phone toast once per browser and takes it away when it stops applying. */
export function InstallNotice(): null {
  const notice = useInstallNotice()
  const reload = useReloadNotice()
  const phone = usePhoneLayout()
  const canOpen = phone && noticeEligible(notice, reload.pending) && phoneNoticePath(notice.path)
  const shouldClose = toastShouldClose(notice, reload.pending, phone)

  useEffect(() => {
    if (!canOpen || !claimInstallToast()) return
    toast.custom(() => <InstallToast />, { id: INSTALL_TOAST_ID, duration: Infinity })
  }, [canOpen])

  useEffect(() => {
    if (shouldClose) toast.dismiss(INSTALL_TOAST_ID)
  }, [shouldClose])

  return null
}

/** The card at the top of the phone More menu. `stacked` puts the buttons under the text. */
export function InstallNoticeMenuCard({
  stacked,
  onShowSteps,
}: {
  stacked: boolean
  /** Closes More; the steps open once it has gone. */
  onShowSteps: () => void
}) {
  const notice = useInstallNotice()
  const reload = useReloadNotice()
  if (!noticeEligible(notice, reload.pending) || !phoneNoticePath(notice.path)) return null
  const ios = notice.path === "ios-safari"

  return (
    <div
      className={cn(
        "mx-3.5 mt-1.5 mb-0.5 flex items-center gap-2.5 rounded-[10px] border border-primary/35 bg-primary/8 px-3 py-2.5 text-[13px]",
        stacked && "mb-2 flex-wrap justify-end",
      )}
    >
      <div className={cn("min-w-0 flex-1", stacked && "basis-full")}>
        <p className="text-sm font-semibold">Add to your home screen</p>
        <p className="text-xs text-muted-foreground">Opens full screen, like an app</p>
      </div>
      <Button
        variant="ghost"
        className="h-11 rounded-[9px] px-3.5 text-sm"
        onClick={dismissInstallNotice}
      >
        Later
      </Button>
      <Button
        className="h-11 rounded-[9px] px-3.5 text-sm dark:border-transparent dark:bg-primary dark:text-primary-foreground dark:hover:bg-primary/80"
        onClick={() => {
          if (ios) {
            armStepsAfterMore()
            onShowSteps()
          } else {
            void install()
          }
        }}
      >
        {ios ? "Show me" : "Install"}
      </Button>
    </div>
  )
}
