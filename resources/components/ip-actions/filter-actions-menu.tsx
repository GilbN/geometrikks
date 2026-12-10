/**
 * The menu in a top list row, which filters the page by the row's value or
 * excludes it. Desktop gets a dropdown menu and phones a drawer, like the IP
 * actions menu.
 */
import { memo, useEffect, useLayoutEffect, useRef, useState } from "react"
import { EllipsisVertical } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerClose,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { filterActions } from "@/components/ip-actions/ip-actions-menu"
import { SideDrawerClose } from "@/components/map/SideDrawer"
import { usePhoneDrawer } from "@/hooks/use-phone-drawer"
import type { FilterTarget } from "@/lib/ip-filter-targets"
import { usePollingHold } from "@/lib/time-range-context"

interface FilterActionsMenuProps {
  title: string
  subtitle?: string | null
  drawerFallbackSubtitle?: string
  target: FilterTarget
  triggerTitle: string
  drawerKey: string
}

export const FilterActionsMenu = memo(function FilterActionsMenu(props: FilterActionsMenuProps) {
  const [activation, setActivation] = useState<{ fromKeyboard: boolean } | null>(null)
  if (activation) {
    return (
      <FilterActionsMenuActive {...props} initialOpen initialFocusFirst={activation.fromKeyboard} />
    )
  }
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-xs"
      className="shrink-0 align-middle text-muted-foreground pointer-coarse:min-h-8 pointer-coarse:min-w-8"
      title={props.triggerTitle}
      aria-label={`Actions for ${props.title}`}
      aria-expanded={false}
      onClick={(event) => setActivation({ fromKeyboard: event.detail === 0 })}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault()
          setActivation({ fromKeyboard: true })
        }
      }}
    >
      <EllipsisVertical />
    </Button>
  )
})

function FilterActionsMenuActive({
  title,
  subtitle,
  drawerFallbackSubtitle,
  target,
  triggerTitle,
  drawerKey,
  initialOpen = false,
  initialFocusFirst = false,
}: FilterActionsMenuProps & { initialOpen?: boolean; initialFocusFirst?: boolean }) {
  // Auto refresh waits while the menu is open, so a reordered list can't
  // move the row out from under it.
  const [menuOpen, setMenuOpen] = useState(false)
  usePollingHold(menuOpen)
  const drawer = usePhoneDrawer(drawerKey, menuOpen, () => setMenuOpen(false))
  const triggerRef = useRef<HTMLButtonElement>(null)
  const menuContentRef = useRef<HTMLDivElement>(null)
  const focusFirstOnOpen = useRef(initialFocusFirst)
  const openedOnMount = useRef(false)
  useLayoutEffect(() => {
    if (!initialOpen || openedOnMount.current) return
    openedOnMount.current = true
    if (drawer.phone) {
      triggerRef.current?.click()
    } else {
      setMenuOpen(true)
    }
  }, [initialOpen, drawer.phone])
  useEffect(() => {
    if (!menuOpen || drawer.phone || !focusFirstOnOpen.current) return
    focusFirstOnOpen.current = false
    const frame = requestAnimationFrame(() => {
      menuContentRef.current
        ?.querySelector<HTMLElement>('[role="menuitem"]:not([data-disabled])')
        ?.focus()
    })
    return () => cancelAnimationFrame(frame)
  }, [menuOpen, drawer.phone])

  const actions = filterActions(title, target)
  const trigger = (
    <Button
      ref={triggerRef}
      variant="ghost"
      size="icon-xs"
      className="shrink-0 align-middle text-muted-foreground pointer-coarse:min-h-8 pointer-coarse:min-w-8"
      title={triggerTitle}
      aria-label={`Actions for ${title}`}
    >
      <EllipsisVertical />
    </Button>
  )

  if (drawer.phone) {
    const drawerSubtitle = subtitle ?? drawerFallbackSubtitle
    const heading = (
      <>
        <DrawerTitle className="font-mono [overflow-wrap:anywhere]">{title}</DrawerTitle>
        {drawerSubtitle && (
          <DrawerDescription className="[overflow-wrap:anywhere]">
            {drawerSubtitle}
          </DrawerDescription>
        )}
      </>
    )
    return (
      <Drawer
        key={drawer.key}
        direction={drawer.direction}
        open={drawer.open}
        onOpenChange={setMenuOpen}
        onClosed={drawer.onClosed}
      >
        <DrawerTrigger asChild>{trigger}</DrawerTrigger>
        <DrawerContent className={drawer.contentClassName}>
          {drawer.side ? (
            <DrawerHeader className="flex-row items-start gap-2">
              <div className="min-w-0 flex-1 space-y-1">{heading}</div>
              <SideDrawerClose />
            </DrawerHeader>
          ) : (
            <DrawerHeader>{heading}</DrawerHeader>
          )}
          <div className="flex flex-col px-2 pb-6">
            {actions.map((action) => (
              <DrawerClose key={action.key} asChild>
                <Button
                  variant="ghost"
                  className="h-11 justify-start gap-3 px-3 font-normal"
                  onClick={(event) => action.run(event.currentTarget)}
                >
                  {action.icon}
                  {action.label}
                </Button>
              </DrawerClose>
            ))}
          </div>
        </DrawerContent>
      </Drawer>
    )
  }

  return (
    <DropdownMenu open={drawer.open} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <DropdownMenuContent ref={menuContentRef} align="end" className="w-auto min-w-48">
        <DropdownMenuLabel className="flex flex-col items-start gap-0.5">
          <span className="max-w-80 font-mono [overflow-wrap:anywhere]">{title}</span>
          {subtitle && (
            <span className="max-w-80 truncate font-normal text-muted-foreground" title={subtitle}>
              {subtitle}
            </span>
          )}
        </DropdownMenuLabel>
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.key}
            onSelect={(event) => action.run(event.target as HTMLElement)}
          >
            {action.icon}
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
