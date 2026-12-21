import { Link, useRouterState } from "@tanstack/react-router"
import { Fragment, useEffect, useId, type ReactNode } from "react"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  SidebarSeparator,
  useSidebar,
} from "@/components/ui/sidebar"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { AlertCircle } from "lucide-react"
import { NAV_ITEMS, SETTINGS_ITEM, type NavId, type NavItem as NavItemData } from "@/lib/phone-nav"
import { cn } from "@/lib/utils"
import { BrandMark } from "@/components/brand/brand-mark"
import { RunrLabel } from "@/components/brand/runr-label"
import { useTheme } from "@/components/theme-provider"
import { Wordmark } from "@/components/brand/wordmark"
import { useServiceStatus } from "@/hooks/use-service-status"
import { useErrorLogsStatus } from "@/hooks/use-error-logs-status"
import { useCrowdsecStats, useCrowdsecStatus, useSecurityNavStatus } from "@/lib/queries"
import {
  formatNavCount,
  formatRateValue,
  formatRequestRate,
  ingestionInFooter,
  liveTrafficDescription,
  navCountText,
  newProblemsCount,
  type NavCount,
  type TrafficSeries,
} from "@/lib/sidebar-status"
import { Sparkline } from "@/components/sparkline"
import { InstallNoticeCard } from "@/components/install-notice"
import { ReloadNoticeCard, ReloadNoticeCollapsedButton } from "@/components/reload-notice"
import { SidebarUserMenu } from "@/components/sidebar-user-menu"

function GeoLogo({ collapsed }: { collapsed: boolean }) {
  return (
    <div
      className={cn(
        "flex items-center py-1",
        collapsed ? "justify-center px-0 gap-0" : "justify-start px-2 gap-3",
      )}
    >
      <BrandMark size={40} className="text-sidebar-foreground" decorative />
      <div
        className={cn(
          "flex flex-col overflow-hidden",
          collapsed ? "w-0 opacity-0" : "w-auto opacity-100",
        )}
      >
        <Wordmark sub className="text-[25px] text-sidebar-foreground" />
      </div>
    </div>
  )
}

function NavItem({
  item,
  isActive,
  warning,
  count,
}: {
  item: NavItemData
  isActive: boolean
  warning?: string
  count?: NavCount
}) {
  const Icon = item.icon
  const { sidebarFont } = useTheme()
  const runr = sidebarFont === "runr"

  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        asChild
        isActive={isActive}
        tooltip={{
          children: (
            <span className="flex flex-col gap-0.5">
              <span className="flex items-center gap-2">
                <span className="font-medium">{item.title}</span>
                <span className="text-muted-foreground text-xs">{item.description}</span>
              </span>
              {warning && (
                <span className="text-amber-700 dark:text-amber-400 text-xs">{warning}</span>
              )}
              {count && <span className="text-xs">{navCountText(count)}</span>}
            </span>
          ),
        }}
        className={cn(
          "relative group/nav-item transition-colors duration-200",
          isActive && [
            "data-active:bg-[var(--nav-active-bg)]",
            "before:opacity-[var(--nav-indicator-opacity)]",
            "before:absolute before:left-0 before:top-1/2 before:-translate-y-1/2",
            "before:w-[3px] before:h-5 before:rounded-r-full",
            "before:bg-primary before:shadow-[0_0_8px_var(--primary)]",
          ],
        )}
      >
        <Link to={item.url}>
          <div className="relative">
            <Icon
              className={cn(
                "w-4 h-4 transition-colors duration-200",
                isActive
                  ? "text-primary"
                  : "text-[color:var(--nav-inactive-icon)] group-hover/nav-item:text-sidebar-foreground",
              )}
            />
            {isActive && <div className="absolute inset-0 blur-sm bg-primary/30 rounded-full" />}
            {warning && (
              <span
                className="absolute -top-0.5 -right-0.5 h-1.5 w-1.5 rounded-full bg-amber-400"
                aria-hidden="true"
              />
            )}
          </div>
          <span
            aria-hidden={runr || undefined}
            className={cn(
              "transition-colors duration-200",
              isActive
                ? "text-sidebar-foreground font-medium"
                : "text-[color:var(--nav-inactive-text)] group-hover/nav-item:text-sidebar-foreground",
              runr && "truncate font-runr text-lg leading-5 font-normal tracking-wider uppercase",
              runr && count && "mr-10",
            )}
          >
            {runr ? <RunrLabel label={item.title} /> : item.title}
          </span>
          {runr && <span className="sr-only">{item.title}</span>}
          {count && <span className="sr-only">, {navCountText(count)}</span>}
        </Link>
      </SidebarMenuButton>
      {count && (
        <SidebarMenuBadge
          aria-hidden="true"
          className="right-2 rounded-full px-[7px] text-[11px] font-semibold bg-red-500/15 text-red-700! dark:text-red-400!"
        >
          {formatNavCount(count.value)}
        </SidebarMenuBadge>
      )}
    </SidebarMenuItem>
  )
}

function StatusDot({ color, pulse }: { color: string; pulse: boolean }) {
  return (
    <span className="relative flex size-2 shrink-0 items-center justify-center">
      {pulse && <span className={cn("absolute -inset-[3px] rounded-full opacity-20", color)} />}
      {pulse && (
        <span
          className={cn(
            "absolute inline-flex h-full w-full motion-safe:animate-ping rounded-full opacity-75",
            color,
          )}
        />
      )}
      <span className={cn("relative inline-flex size-2 rounded-full", color)} />
    </span>
  )
}

const LIVE_TRAFFIC_TOOLTIP =
  "Requests per minute over the last 5 minutes, from every server that reports in."

/** The smoke test finds the status by this link name, so every placement keeps it. */
function StatusLink({
  className,
  tooltip,
  description,
  children,
}: {
  className: string
  tooltip: string
  description: string
  children: ReactNode
}) {
  const { tooltipsSuppressed, resetTooltipSuppression } = useSidebar()
  const { statusRoute } = useServiceStatus()
  const descriptionId = useId()

  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to={statusRoute}
          aria-label="Service status"
          aria-describedby={descriptionId}
          className={cn(
            "outline-hidden focus-visible:ring-2 focus-visible:ring-sidebar-ring rounded-md",
            className,
          )}
          onPointerLeave={resetTooltipSuppression}
        >
          {children}
          <span id={descriptionId} className="sr-only">
            {description}
          </span>
        </Link>
      </TooltipTrigger>
      {!tooltipsSuppressed && (
        <TooltipContent side="right">
          <span>{tooltip}</span>
        </TooltipContent>
      )}
    </Tooltip>
  )
}

function useProblemText() {
  const { tooltip, requestsPerMinute } = useServiceStatus()
  const rate = requestsPerMinute === null ? null : formatRequestRate(requestsPerMinute)
  return { tooltip, description: [tooltip, rate].filter(Boolean).join(", ") }
}

function CollapsedStatus() {
  const { color, footer, traffic } = useServiceStatus()
  const problem = useProblemText()
  if (footer === "card" && traffic.rate !== null) {
    return (
      <StatusLink
        className="mx-2 flex items-center justify-center py-2"
        tooltip={`Live traffic: ${formatRequestRate(traffic.rate)}`}
        description={liveTrafficDescription(traffic)}
      >
        <StatusDot color="bg-primary" pulse />
      </StatusLink>
    )
  }
  return (
    <StatusLink
      className="mx-2 flex items-center justify-center py-2"
      tooltip={problem.tooltip}
      description={problem.description}
    >
      <StatusDot color={color} pulse={false} />
    </StatusLink>
  )
}

function StatusProblem() {
  const { variant, color, label, requestsPerMinute } = useServiceStatus()
  const problem = useProblemText()
  const offline = variant === "offline"

  return (
    <StatusLink
      tooltip={problem.tooltip}
      description={problem.description}
      className={cn(
        "mx-2 flex items-center gap-2 rounded-md border px-3 py-2 transition-colors",
        offline
          ? "border-sidebar-border bg-sidebar-accent/50 hover:bg-sidebar-accent"
          : "border-amber-400/40 bg-amber-400/10 hover:bg-amber-400/15",
      )}
    >
      <StatusDot color={color} pulse={false} />
      <span
        className={cn(
          "min-w-0 truncate text-xs font-medium",
          offline ? "text-sidebar-foreground/70" : "text-amber-700 dark:text-amber-300",
        )}
      >
        {label}
      </span>
      {requestsPerMinute !== null && (
        <span
          aria-hidden="true"
          className="ml-auto whitespace-nowrap text-xs tabular-nums text-sidebar-foreground/70"
        >
          {formatRequestRate(requestsPerMinute)}
        </span>
      )}
      <AlertCircle
        className={cn(
          "size-3 shrink-0",
          requestsPerMinute === null && "ml-auto",
          offline ? "text-gray-400" : "text-amber-500",
        )}
      />
    </StatusLink>
  )
}

function LiveTrafficCard({ rate, series }: { rate: number; series: TrafficSeries | null }) {
  return (
    <StatusLink
      tooltip={LIVE_TRAFFIC_TOOLTIP}
      description={liveTrafficDescription({ rate, series })}
      className="flex flex-col gap-1.5 rounded-lg border border-sidebar-border bg-sidebar-accent/40 px-2.5 py-2 transition-colors hover:bg-sidebar-accent/70"
    >
      <span aria-hidden="true" className="flex items-center gap-2">
        <StatusDot color="bg-primary" pulse />
        <span className="text-[10.5px] font-medium uppercase tracking-wider text-sidebar-foreground/70">
          Live traffic
        </span>
        <span className="ml-auto whitespace-nowrap tabular-nums">
          <span className="text-sm font-semibold text-sidebar-foreground">
            {formatRateValue(rate)}
          </span>{" "}
          <span className="text-[11px] text-sidebar-foreground/70">req/min</span>
        </span>
      </span>
      {series && (
        <span aria-hidden="true" className="flex flex-col gap-0.5">
          <Sparkline
            values={series.values}
            smooth={false}
            baseline="low"
            className="block h-[30px] w-full"
          />
          <span className="flex justify-between text-[10px] text-sidebar-foreground/70">
            <span>{series.minutes} min ago</span>
            <span>now</span>
          </span>
        </span>
      )}
    </StatusLink>
  )
}

const GROUP_STARTS: ReadonlySet<NavId> = new Set(["access-logs", "security", "settings"])

function groupNavItems(items: NavItemData[]): NavItemData[][] {
  const groups: NavItemData[][] = []
  for (const item of items) {
    if (groups.length === 0 || GROUP_STARTS.has(item.id)) groups.push([])
    groups[groups.length - 1].push(item)
  }
  return groups
}

export function AppSidebar() {
  const { state, isMobile, setOpenMobile } = useSidebar()
  // On mobile, always show expanded content regardless of desktop collapsed state
  const collapsed = isMobile ? false : state === "collapsed"
  const routerState = useRouterState()
  const currentPath = routerState.location.pathname
  const { status: securityStatus } = useSecurityNavStatus()
  const errorLogs = useErrorLogsStatus()
  const visibleNavigationItems = NAV_ITEMS.filter(
    (item) =>
      (!item.requiresSecurityFeature || securityStatus?.enabled === true) &&
      (!item.requiresErrorLogs || errorLogs.visible),
  )
  const newProblems = newProblemsCount(errorLogs.newCount)

  const { variant, crowdsecDown, healthKnown, footer, traffic } = useServiceStatus()
  const statusInFooter = ingestionInFooter(variant)
  const { data: crowdsecStatus } = useCrowdsecStatus()
  const { data: crowdsecStats, isError: crowdsecStatsError } = useCrowdsecStats()
  const activeDecisions =
    crowdsecStatus?.enabled === true &&
    crowdsecStatus.lapiReachable &&
    variant !== "offline" &&
    !crowdsecDown &&
    !crowdsecStatsError &&
    crowdsecStats &&
    crowdsecStats.total > 0
      ? {
          value: crowdsecStats.total,
          label: crowdsecStats.total === 1 ? "active decision" : "active decisions",
        }
      : undefined

  // The mobile sidebar is a full-height sheet; leaving it open after a nav
  // tap would cover the page the user just navigated to.
  useEffect(() => {
    setOpenMobile(false)
  }, [currentPath, setOpenMobile])

  return (
    // Browsers stretch the page on a sideways drag but leave fixed elements in
    // place, so the sidebar sits above the header and the sticky table heads.
    <Sidebar collapsible="icon" className="z-30 border-r-0">
      <SidebarHeader>
        <GeoLogo collapsed={collapsed} />
      </SidebarHeader>

      <SidebarSeparator className="opacity-50" />

      <SidebarContent>
        {healthKnown && (!statusInFooter || (collapsed && footer === "card")) && (
          <div className="mt-2">{collapsed ? <CollapsedStatus /> : <StatusProblem />}</div>
        )}

        <SidebarGroup className="mt-0.5">
          <SidebarGroupContent>
            {groupNavItems([...visibleNavigationItems, SETTINGS_ITEM]).map((group, index) => (
              <Fragment key={group[0].id}>
                {index > 0 && <SidebarSeparator className="my-2.5" />}
                <SidebarMenu>
                  {group.map((item) => (
                    <NavItem
                      key={item.id}
                      item={item}
                      isActive={
                        item.url === "/" ? currentPath === "/" : currentPath.startsWith(item.url)
                      }
                      warning={
                        item.id === "security" && crowdsecDown
                          ? "CrowdSec LAPI unreachable"
                          : undefined
                      }
                      count={
                        item.id === "security"
                          ? activeDecisions
                          : item.id === "error-logs"
                            ? newProblems
                            : undefined
                      }
                    />
                  ))}
                </SidebarMenu>
              </Fragment>
            ))}
          </SidebarGroupContent>
        </SidebarGroup>
      </SidebarContent>

      <SidebarFooter className="gap-1.5">
        {collapsed ? <ReloadNoticeCollapsedButton /> : <ReloadNoticeCard />}
        {!collapsed && <InstallNoticeCard />}
        {!collapsed && footer === "card" && traffic.rate !== null && (
          <LiveTrafficCard rate={traffic.rate} series={traffic.series} />
        )}
        <SidebarUserMenu />
      </SidebarFooter>

      <SidebarRail />
    </Sidebar>
  )
}
