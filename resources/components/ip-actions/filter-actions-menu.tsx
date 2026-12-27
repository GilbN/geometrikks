import { memo, useContext, useEffect, useLayoutEffect, useRef, useState } from "react"
import { EllipsisVertical } from "lucide-react"
import { Separator } from "@/components/ui/separator"
import { Button } from "@/components/ui/button"
import {
  Drawer,
  DrawerClose,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer"
import {
  DropdownMenu,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import type { IpAction } from "./ip-actions-menu"
import {
  filterActions,
  FilterMenuItems,
  FilterDrawerItems,
  RowDrawerContent,
  RowMenuContent,
  RowFilterStatus,
} from "./row-filters"
import { SideDrawerClose } from "@/components/map/SideDrawer"
import { RowFilterContext, useRowMenuAnchor, type RowMenuHost } from "./row-filter-context"
import { usePhoneDrawer } from "@/hooks/use-phone-drawer"
import type { FilterTarget } from "@/lib/ip-filter-targets"
import { usePollingHold } from "@/lib/time-range-context"

type FilterActionsMenuProps = {
  title: string
  subtitle?: string | null
  drawerFallbackSubtitle?: string
  triggerTitle: string
  drawerKey: string
  footer?: boolean
} & (
  | { target: FilterTarget; rowActions?: never }
  | { rowActions: () => { actions: IpAction[]; targets: FilterTarget[] }; target?: never }
)

function triggerProps(title: string, footer = false) {
  return {
    variant: footer ? "outline" : "ghost",
    size: footer ? "icon-lg" : "icon-xs",
    className: footer
      ? undefined
      : "shrink-0 align-middle text-muted-foreground pointer-coarse:min-h-8 pointer-coarse:min-w-8",
    "aria-label": footer ? "More actions" : `Actions for ${title}`,
  } as const
}

export const FilterActionsMenu = memo(function FilterActionsMenu(props: FilterActionsMenuProps) {
  const [activation, setActivation] = useState<{ fromKeyboard: boolean } | null>(null)
  const open = useContext(RowFilterContext)
  const activate = (trigger: HTMLElement, fromKeyboard: boolean) => {
    const row = props.rowActions?.()
    if (open && row?.targets.some((target) => target.more)) {
      open(trigger, row.targets, (host) => (
        <FilterActionsMenuActive
          {...props}
          host={host}
          rowActions={() => ({ actions: row.actions, targets: host.targets })}
          target={undefined}
          initialOpen
          initialFocusFirst={fromKeyboard}
        />
      ))
    } else setActivation({ fromKeyboard })
  }
  if (activation) {
    return (
      <FilterActionsMenuActive {...props} initialOpen initialFocusFirst={activation.fromKeyboard} />
    )
  }
  return (
    <Button
      type="button"
      {...triggerProps(props.title, props.footer)}
      title={props.triggerTitle}
      onClick={(event) => activate(event.currentTarget, event.detail === 0)}
      onKeyDown={(event) => {
        if (event.key === "ArrowDown") {
          event.preventDefault()
          activate(event.currentTarget, true)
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
  rowActions,
  footer,
  triggerTitle,
  drawerKey,
  host,
  initialOpen = false,
  initialFocusFirst = false,
}: FilterActionsMenuProps & {
  host?: RowMenuHost
  initialOpen?: boolean
  initialFocusFirst?: boolean
}) {
  const [menuOpen, setMenuOpen] = useState(false)
  usePollingHold(menuOpen && !host)
  const drawer = usePhoneDrawer(drawerKey, menuOpen, () => setMenuOpen(false))
  const triggerRef = useRef<HTMLButtonElement>(null)
  const anchor = useRowMenuAnchor(host, menuOpen)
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

  const { actions, targets } = target
    ? { actions: filterActions(title, target), targets: [] }
    : rowActions()
  const trigger = anchor ? (
    <button type="button" ref={triggerRef} {...anchor.props} />
  ) : (
    <Button ref={triggerRef} {...triggerProps(title, footer)} title={triggerTitle}>
      <EllipsisVertical />
    </Button>
  )

  if (drawer.phone) {
    const drawerSubtitle = subtitle ?? drawerFallbackSubtitle
    const heading = (
      <>
        <DrawerTitle className="font-mono tracking-normal">
          {title} {host && <RowFilterStatus targets={targets} />}
        </DrawerTitle>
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
        <RowDrawerContent
          heading={title}
          targets={targets}
          className={drawer.contentClassName}
          onCloseAutoFocus={anchor?.onCloseAutoFocus}
        >
          {drawer.side ? (
            <DrawerHeader className="flex-row items-start gap-2">
              <div className="min-w-0 flex-1 space-y-1">{heading}</div>
              <SideDrawerClose />
            </DrawerHeader>
          ) : (
            <DrawerHeader>{heading}</DrawerHeader>
          )}
          <div className="flex flex-col overflow-y-auto overscroll-contain px-2 pb-6">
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
            {targets.length > 0 && (
              <div className="flex flex-col gap-3">
                {actions.length > 0 && (
                  <div className="mx-2 mt-2">
                    <Separator />
                  </div>
                )}
                <FilterDrawerItems heading={title} targets={targets} />
              </div>
            )}
          </div>
        </RowDrawerContent>
      </Drawer>
    )
  }

  return (
    <DropdownMenu open={drawer.open} onOpenChange={setMenuOpen}>
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      <RowMenuContent
        heading={title}
        targets={targets}
        anchor={host?.rect}
        ref={menuContentRef}
        onCloseAutoFocus={anchor?.onCloseAutoFocus}
        align="end"
        collisionPadding={8}
        side={footer ? "top" : "bottom"}
        className="w-auto min-w-48"
      >
        <DropdownMenuLabel className="flex flex-col items-start gap-0.5">
          <span className="max-w-80 font-mono [overflow-wrap:anywhere]">
            {title} {host && <RowFilterStatus targets={targets} />}
          </span>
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
        {actions.length > 0 && targets.length > 0 && <DropdownMenuSeparator />}
        <FilterMenuItems heading={title} targets={targets} />
      </RowMenuContent>
    </DropdownMenu>
  )
}
