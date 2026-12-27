import { useRef, type ComponentProps, type ReactNode } from "react"
import {
  ChevronRight,
  Eye,
  EyeOff,
  Filter,
  FilterX,
  ListFilter,
  SlidersHorizontal,
} from "lucide-react"
import { ToggleGroup } from "radix-ui"
import { tabsListVariants, tabsTriggerClassName } from "@/components/ui/tabs"
import { Button, buttonVariants } from "@/components/ui/button"
import { DrawerClose, DrawerContent, DrawerHeader } from "@/components/ui/drawer"
import {
  FilterPageBack,
  FilterPagesProvider,
  useFilterPages,
  useFilterPageState,
} from "@/components/ui/filters-drawer"
import {
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuPortal,
} from "@/components/ui/dropdown-menu"
import { cn } from "@/lib/utils"
import type { FilterTarget } from "@/lib/ip-filter-targets"
import { IpFilterToggles } from "./ip-filter-toggles"
import type { IpAction } from "./ip-actions-menu"

export function filterActions(heading: string, target: FilterTarget): IpAction[] {
  const key = `${target.noun}:${target.value}`
  const detail = target.value === heading ? undefined : target.value
  if (target.state === "include") {
    return [
      {
        key: `${key}:remove`,
        icon: <FilterX />,
        label: `Stop filtering by ${target.noun}`,
        detail,
        run: target.remove,
      },
    ]
  }
  if (target.state === "exclude") {
    return [
      {
        key: `${key}:remove`,
        icon: <Eye />,
        label: `Stop excluding ${target.noun}`,
        detail,
        run: target.remove,
      },
    ]
  }
  const actions: IpAction[] = []
  if (target.include) {
    actions.push({
      key: `${key}:include`,
      icon: <Filter />,
      label: `Filter by ${target.noun}`,
      detail,
      run: target.include,
    })
  }
  if (target.exclude) {
    actions.push({
      key: `${key}:exclude`,
      icon: <EyeOff />,
      label: `Exclude ${target.noun}`,
      detail,
      run: target.exclude,
    })
  }
  return actions
}

export function ActionDetail({ value }: { value?: string }) {
  if (value === undefined) return null
  return (
    <span
      className="ml-auto max-w-48 truncate pl-4 font-mono text-xs text-muted-foreground"
      title={value}
    >
      {value}
    </span>
  )
}

interface RowFiltersProps {
  heading: string
  targets: FilterTarget[]
  onFilter?: () => void
}

export function RowFilterStatus({ targets }: { targets: FilterTarget[] }) {
  if (targets.some((target) => target.more?.aggregate)) return null
  // Geo Logs groups servers. A row can still match on a different server.
  const excluded = targets.some(
    (t) =>
      t.state === "exclude" &&
      !targets.some((other) => other.noun === t.noun && other.state !== "exclude"),
  )
  return excluded ? (
    <span className="font-sans text-xs font-normal text-muted-foreground">Filtered out</span>
  ) : null
}

function sections(targets: FilterTarget[]) {
  const groups: { heading?: string; targets: FilterTarget[] }[] = []
  for (const target of targets) {
    const heading = target.more?.section
    let group = groups.at(-1)
    if (!group || group.heading !== heading) {
      group = { heading, targets: [] }
      groups.push(group)
    }
    group.targets.push(target)
  }
  return groups
}

function SectionLabel({ label }: { label?: string }) {
  return label ? (
    <div className="mx-2 my-1.5 flex items-center gap-2 text-[10px] font-semibold tracking-widest text-muted-foreground uppercase after:h-px after:flex-1 after:bg-border">
      {label}
    </div>
  ) : null
}

function RowFilterChoice({
  target,
  phone = false,
  heading,
  onFilter,
}: {
  target: FilterTarget
  phone?: boolean
  heading?: string
  onFilter?: () => void
}) {
  const field = target.noun.charAt(0).toUpperCase() + target.noun.slice(1)
  const choices = (["include", "exclude"] as const).map((mode) => {
    const apply = target[mode]
    if (!apply) return null
    const include = mode === "include"
    const label = include ? "Is" : "Is not"
    const name = `${field} ${label.toLowerCase()} ${target.value}`
    const selected = target.state === mode
    const props = {
      "aria-label": name,
      "data-active": selected || undefined,
      className: cn(
        tabsTriggerClassName,
        "flex-none px-1 text-[13px] focus-visible:ring-inset",
        include ? "w-11" : "w-16",
        phone ? "h-11" : "h-[29px] pointer-coarse:h-11 [&>span]:hidden",
        !selected && "focus:bg-transparent focus:text-foreground",
        include ? "data-active:text-primary!" : "data-active:text-destructive!",
        "data-active:focus:bg-background dark:data-active:focus:bg-input/30",
      ),
    }
    if (phone) {
      const button = (
        <ToggleGroup.Item key={mode} value={mode} {...props}>
          {label}
        </ToggleGroup.Item>
      )
      return target.more ? (
        button
      ) : (
        <DrawerClose key={mode} asChild>
          {button}
        </DrawerClose>
      )
    }
    return (
      <DropdownMenuCheckboxItem
        key={mode}
        {...props}
        textValue={name}
        checked={selected}
        onSelect={(event) => event.preventDefault()}
        onCheckedChange={(checked) => (checked ? apply() : target.remove())}
      >
        {label}
      </DropdownMenuCheckboxItem>
    )
  })
  const row = (
    <>
      <div className="min-w-0 flex-1 leading-4">
        <div className="font-medium">{field}</div>
        <div
          title={target.value}
          className={cn(
            "font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]",
            target.state && "text-foreground",
          )}
        >
          {target.value === heading ? `this ${target.noun}` : target.value}
        </div>
      </div>
      {phone ? (
        <ToggleGroup.Root
          type="single"
          aria-label={`${field} ${target.value}`}
          data-variant="default"
          className={tabsListVariants()}
          value={target.state ?? ""}
          onValueChange={(value) => {
            if (value === "include") target.include?.()
            else if (value === "exclude") target.exclude?.()
            else target.remove()
            onFilter?.()
          }}
        >
          {choices}
        </ToggleGroup.Root>
      ) : (
        <div data-variant="default" className={tabsListVariants()}>
          {choices}
        </div>
      )}
    </>
  )
  const className =
    "flex items-center gap-2 rounded-sm py-0.5 pr-1 pl-2 text-[13px] phone:pl-3 phone:text-sm hover:bg-muted/40 focus-within:bg-muted/40"
  return phone ? (
    <div className={className}>{row}</div>
  ) : (
    <DropdownMenuGroup aria-label={field} className={className}>
      {row}
    </DropdownMenuGroup>
  )
}

const PANEL_WIDTH = 336
const MENU_PADDING = 8
const SUBMENU_OFFSET = 8

export function RowMenuContent({
  heading,
  targets,
  anchor,
  className,
  ...props
}: ComponentProps<typeof DropdownMenuContent> & {
  heading: string
  targets: FilterTarget[]
  anchor?: DOMRect
}) {
  if (!targets.some((t) => t.more)) return <DropdownMenuContent {...props} className={className} />
  // Leave room on the right for the submenu, even for a trigger at the edge.
  const right = MENU_PADDING + PANEL_WIDTH + SUBMENU_OFFSET
  return (
    <DropdownMenuContent
      {...props}
      aria-labelledby={undefined}
      aria-label={`Actions for ${heading}`}
      align="start"
      side={
        anchor ? (anchor.top > window.innerHeight - anchor.bottom ? "top" : "bottom") : props.side
      }
      sticky="always"
      collisionPadding={{ top: MENU_PADDING, bottom: MENU_PADDING, left: MENU_PADDING, right }}
      className={cn(className, "max-w-[min(25rem,48vw)]")}
    />
  )
}

function MoreFiltersSubmenu({ targets }: { targets: FilterTarget[] }) {
  const panel = useRef<HTMLDivElement>(null)
  const group = targets[0].more!
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger className="[&>svg:last-child]:ml-0">
        <MoreLabel targets={targets} />
      </DropdownMenuSubTrigger>
      <DropdownMenuPortal>
        <DropdownMenuSubContent
          ref={panel}
          sideOffset={SUBMENU_OFFSET}
          collisionPadding={MENU_PADDING}
          style={{ width: PANEL_WIDTH }}
          className="flex max-h-(--radix-dropdown-menu-content-available-height) flex-col p-0"
        >
          <div className="flex shrink-0 items-center gap-2 border-b py-1.5 pr-2 pl-3 text-[13px] font-semibold">
            <ListFilter className="size-4 text-muted-foreground" />
            {group.title}
            <DropdownMenuItem
              disabled={!targets.some((t) => t.state)}
              onSelect={(event) => {
                event.preventDefault()
                panel.current?.querySelector<HTMLElement>('[role="menuitemcheckbox"]')?.focus()
                group.clear()
              }}
              className={buttonVariants({
                variant: "outline",
                size: "sm",
                className: "ml-auto focus:bg-muted focus:text-foreground dark:focus:bg-input/50",
              })}
            >
              <FilterX className="mr-1 size-3.5" />
              Clear
            </DropdownMenuItem>
          </div>
          <div className="min-h-0 overflow-y-auto overscroll-contain p-1">
            {sections(targets).map((section) => (
              <div key={section.heading ?? "fields"}>
                <SectionLabel label={section.heading} />
                {section.targets.map((target) => (
                  <RowFilterChoice key={target.noun + ":" + target.value} target={target} />
                ))}
              </div>
            ))}
          </div>
        </DropdownMenuSubContent>
      </DropdownMenuPortal>
    </DropdownMenuSub>
  )
}

function MoreLabel({ targets }: { targets: FilterTarget[] }) {
  const count = targets.filter((t) => t.more && t.state).length
  return (
    <>
      <SlidersHorizontal />
      <span>More filters</span>
      <span aria-hidden className="ml-auto min-w-4 text-right text-xs text-primary tabular-nums">
        {count || null}
      </span>
    </>
  )
}

export function FilterMenuItems({ heading, targets, onFilter }: RowFiltersProps) {
  const more = targets.filter((t) => t.more)
  return (
    <>
      {targets
        .filter((t) => !t.more)
        .flatMap((target) =>
          filterActions(heading, target).map((action) => (
            <DropdownMenuItem
              key={action.key}
              onSelect={(event) => {
                action.run(event.target as HTMLElement)
                onFilter?.()
              }}
            >
              {action.icon}
              {action.label}
              <ActionDetail value={action.detail} />
            </DropdownMenuItem>
          )),
        )}
      {more.length > 0 && <MoreFiltersSubmenu targets={more} />}
    </>
  )
}

export function RowDrawerContent({
  targets,
  heading,
  children,
  ...props
}: ComponentProps<typeof DrawerContent> & RowFiltersProps) {
  return (
    <DrawerContent {...props}>
      {targets.some((t) => t.more) ? (
        <DrawerPages targets={targets} heading={heading}>
          {children}
        </DrawerPages>
      ) : (
        children
      )}
    </DrawerContent>
  )
}

function DrawerPages({ targets, heading, children }: RowFiltersProps & { children: ReactNode }) {
  const state = useFilterPageState()
  const more = targets.filter((t) => t.more)
  return (
    <FilterPagesProvider value={state.pages}>
      <div className={state.page ? "hidden" : "contents"}>{children}</div>
      {state.page && (
        <>
          <DrawerHeader className="flex-row items-center justify-between gap-2 px-3 py-1">
            <FilterPageBack state={state} label="Actions" />
            <h3 className="min-w-0 font-mono text-sm font-semibold [overflow-wrap:anywhere]">
              {heading}
            </h3>
            <DrawerClose asChild>
              <Button variant="ghost" className="h-11">
                Done
              </Button>
            </DrawerClose>
          </DrawerHeader>
          <div className="min-h-0 overflow-y-auto overscroll-contain px-2 pb-5">
            {sections(more).map((group) => (
              <div key={group.heading ?? "fields"}>
                <SectionLabel label={group.heading} />
                {group.targets.map((target) => (
                  <RowFilterChoice key={target.noun + ":" + target.value} target={target} phone />
                ))}
              </div>
            ))}
          </div>
        </>
      )}
    </FilterPagesProvider>
  )
}

export function FilterDrawerItems({ heading, targets, onFilter }: RowFiltersProps) {
  const pages = useFilterPages()
  const direct = targets.filter((t) => !t.more)
  const ip = direct.length === 1 && direct[0].noun === "IP" ? direct[0] : null
  return (
    <>
      {ip?.include && ip.exclude ? (
        <RowFilterChoice target={ip} phone heading={heading} onFilter={onFilter} />
      ) : direct.length > 0 ? (
        <IpFilterToggles heading={heading} targets={direct} onFilter={onFilter} />
      ) : null}
      {targets.some((t) => t.more) && (
        <div className="px-2">
          <Button
            variant="outline"
            className="h-11 w-full justify-start gap-2 px-3 [&_svg:not([class*='size-'])]:size-5"
            onClick={() => pages?.open("more", "More filters")}
          >
            <MoreLabel targets={targets} />
            <ChevronRight />
          </Button>
        </div>
      )}
    </>
  )
}
