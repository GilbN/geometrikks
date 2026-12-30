import { useState, useEffect, type ComponentProps } from "react"
import { createRootRoute, Outlet, useRouterState, Link } from "@tanstack/react-router"
import type { ErrorComponentProps } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { fetchHealth } from "@/lib/api"
import { GEOLITE2_DOCS_URL } from "@/lib/docs-links"
import { HostIconProvider } from "@/components/host-icon-provider"
import { ThemeProvider, useTheme } from "@/components/theme-provider"
import { isPhoneSideViewport, usePhoneLayout, usePhoneMapSide } from "@/hooks/use-phone-map"
import { mapTopInset, rangeChipBottom, safeAreaInsets } from "@/components/map/phone-map-actions"
import { phoneToastPlacement, toastTopEdge } from "@/lib/phone-toasts"
import { DEFAULT_MODE } from "@/lib/theme"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "@/components/ui/tooltip"
import { Toaster } from "@/components/ui/sonner"
import { SidebarProvider, SidebarInset, SidebarTrigger } from "@/components/ui/sidebar"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbSeparator,
} from "@/components/ui/breadcrumb"
import { Separator } from "@/components/ui/separator"
import { BadgeHint } from "@/components/badge-hint"
import { routeLabels, usePageGuide, useRouteHeader } from "@/lib/route-header"
import { usePageHeading } from "@/lib/page-heading"
import { AppSidebar } from "@/components/app-sidebar"
import { TimeRangeProvider } from "@/lib/time-range-context"
import { LiveFeedProvider } from "@/lib/live-feed-context"
import { TimeRangeToolbar } from "@/components/time-range-toolbar"
import { RunrLabel } from "@/components/brand/runr-label"
import { BrandScreen } from "@/components/brand/brand-screen"
import { ErrorBanner } from "@/components/error-banner"
import { Button } from "@/components/ui/button"
import { ArrowUpRight, BookOpen, ChevronLeft, RefreshCw, Home } from "lucide-react"
import { inspectSearchSchema } from "@/lib/ip-inspector-search"
import { IpInspectorProvider, useIpInspectorDock } from "@/lib/ip-inspector"
import { RecordOverlayEntry } from "@/hooks/use-record-link"
import { OverlayHistoryProvider } from "@/lib/overlay-history"
import { IpInspectorSheet } from "@/components/ip-inspector/ip-inspector-sheet"
import { KeyboardShortcuts } from "@/components/shortcuts/keyboard-shortcuts"
import { AbuseIpdbReportHost } from "@/components/abuseipdb/abuseipdb-report-host"
import { InstallNotice, InstallStepsHost } from "@/components/install-notice"
import {
  CommandPalette,
  CommandPaletteField,
  PhoneSearchButton,
} from "@/components/command-palette/command-palette"
import { isChromelessRoute } from "@/lib/auth-redirect"
import { loadSidebarOpenPreference } from "@/lib/sidebar-preference"
import {
  RELOAD_NOTICE_MENU_DESCRIPTION_ID,
  ReloadNotice,
  ReloadNoticeMenuDot,
} from "@/components/reload-notice"
import { TabBar } from "@/components/phone-nav/tab-bar"
import { PhoneChromeProvider, usePhoneChrome } from "@/lib/phone-chrome"
import { usePageScroll } from "@/hooks/use-page-scroll"
import { cn } from "@/lib/utils"

export const Route = createRootRoute({
  validateSearch: (search: Record<string, unknown>) => inspectSearchSchema.parse(search),
  component: RootLayout,
  errorComponent: RootErrorComponent,
  notFoundComponent: NotFoundComponent,
})

/** The page name as the document's h1, with the page's subtitle as a hint
 *  on hover, focus or tap. Settings pages put "Settings" before it. */
const PAGE_SUBTITLE_ID = "page-subtitle"

function AppBreadcrumb() {
  const { pageTitleFont } = useTheme()
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  const currentLabel = routeLabels[pathname] || "Page"
  const title = pageTitleFont === "runr" ? <RunrLabel label={currentLabel} /> : currentLabel
  const hostIcons = pathname === "/settings/appearance/host-icons"
  const isSettingsChild = pathname.startsWith("/settings/")
  const { subtitle } = usePageHeading()

  return (
    <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2.5">
      {isSettingsChild && (
        <Breadcrumb className="shrink-0">
          <BreadcrumbList className="flex-nowrap">
            <BreadcrumbItem className="hidden md:block phone:hidden">
              <BreadcrumbLink asChild>
                <Link to="/settings" activeOptions={{ exact: true }}>
                  Settings
                </Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbItem className="hidden phone-side:block">Settings</BreadcrumbItem>
            <BreadcrumbSeparator className="hidden md:block phone:hidden phone-side:block" />
            {hostIcons && (
              <>
                <BreadcrumbItem className="hidden md:block phone:hidden">
                  <BreadcrumbLink asChild>
                    <Link to="/settings/appearance">Appearance</Link>
                  </BreadcrumbLink>
                </BreadcrumbItem>
                <BreadcrumbSeparator className="hidden md:block phone:hidden" />
              </>
            )}
            {/* Portrait phones have no settings nav on the page; this goes back to the list. */}
            <BreadcrumbItem className="md:hidden phone-side:hidden">
              <BreadcrumbLink asChild>
                <Link
                  to={hostIcons ? "/settings/appearance" : "/settings"}
                  activeOptions={{ exact: true }}
                  className="-ml-1 flex min-h-10 items-center gap-0.5 pr-1"
                >
                  <ChevronLeft aria-hidden className="size-4" />
                  {hostIcons ? "Appearance" : "Settings"}
                </Link>
              </BreadcrumbLink>
            </BreadcrumbItem>
            <BreadcrumbSeparator className="md:hidden phone-side:hidden" />
          </BreadcrumbList>
        </Breadcrumb>
      )}
      <h1
        aria-describedby={subtitle ? PAGE_SUBTITLE_ID : undefined}
        className={cn(
          "line-clamp-2 min-w-0 text-foreground",
          pageTitleFont === "runr"
            ? "font-runr text-2xl leading-[1.1] font-normal tracking-wider uppercase @max-xl:text-xl phone:text-xl phone:max-[22rem]:text-lg"
            : "text-xl leading-tight font-semibold tracking-tight @max-xl:text-base phone:text-base phone:max-[22rem]:text-sm",
        )}
      >
        {subtitle ? (
          <BadgeHint hint={subtitle} hover="tooltip" side="bottom">
            <span className="cursor-default rounded-sm focus-visible:outline-offset-[-2px]">
              {title}
            </span>
          </BadgeHint>
        ) : (
          title
        )}
      </h1>
      {subtitle && (
        <p id={PAGE_SUBTITLE_ID} className="sr-only">
          {subtitle}
        </p>
      )}
    </div>
  )
}

function OfflineBanner() {
  const [online, setOnline] = useState(true)
  useEffect(() => {
    const update = () => setOnline(navigator.onLine)
    update()
    window.addEventListener("online", update)
    window.addEventListener("offline", update)
    return () => {
      window.removeEventListener("online", update)
      window.removeEventListener("offline", update)
    }
  }, [])
  if (online) return null
  return (
    <div className="bg-destructive/15 text-destructive text-xs px-4 py-1.5 border-b border-destructive/30">
      Offline - live data is unavailable. Content will refresh when the connection returns.
    </div>
  )
}

function GeoDegradedBanner() {
  // Shares the ["health"] cache with the sidebar LiveIndicator poll.
  const { data } = useQuery({ queryKey: ["health"], queryFn: fetchHealth, refetchInterval: 30000 })
  if (!data || data.geoip.available) return null
  return (
    <div className="bg-amber-500/15 text-amber-600 dark:text-amber-400 text-xs px-4 py-1.5 border-b border-amber-500/30">
      Access log collection needs a City database.{" "}
      {data.geoip.source === "releases"
        ? "Check access to the GeoIP feed and GitHub Releases."
        : data.geoip.source === "direct"
          ? "Check your MaxMind credentials."
          : data.geoip.provider === "ip2location"
            ? "Check the mounted City file."
            : "Check your City file. For automatic downloads, unset GEOIP_SOURCE and set GEOIP_PROVIDER=ip2location or supply MAXMINDDB_USER_ID and MAXMINDDB_LICENSE_KEY."}{" "}
      <a
        href={GEOLITE2_DOCS_URL}
        target="_blank"
        rel="noreferrer"
        className="tap-area underline underline-offset-2"
      >
        Setup guide
      </a>
    </div>
  )
}

/** Follows the bottom edge of the banners and header, which move as banners
 *  come and go and as the notch padding changes. */
function useBottomEdge(element: HTMLElement | null): number {
  const [bottom, setBottom] = useState(0)
  useEffect(() => {
    if (!element) return
    const observer = new ResizeObserver(() => setBottom(element.getBoundingClientRect().bottom))
    observer.observe(element, { box: "border-box" })
    return () => observer.disconnect()
  }, [element])
  return bottom
}

type PhoneEdges = { barSide: number; leftInset: number; rightInset: number }

function measurePhoneEdges(): PhoneEdges {
  const { left, right } = safeAreaInsets()
  const barSide =
    parseFloat(getComputedStyle(document.documentElement).getPropertyValue("--tab-bar-side")) || 0
  return { barSide, leftInset: left, rightInset: right }
}

/** The bar's side margin from main.css and the safe-area insets, re-read on
 *  resize because both follow the viewport. */
function usePhoneEdges(phone: boolean): PhoneEdges {
  const [edges, setEdges] = useState<PhoneEdges>({ barSide: 0, leftInset: 0, rightInset: 0 })
  useEffect(() => {
    if (!phone) return
    const measure = () => setEdges(measurePhoneEdges())
    measure()
    window.addEventListener("resize", measure)
    return () => window.removeEventListener("resize", measure)
  }, [phone])
  return edges
}

type MapTopEdges = { chipBottom: number; mapTopInset: number }

/** The range chip's bottom and the top inset on the phone map, re-read when
 *  the banners above the map change and on resize, since both follow them. */
function useMapTopEdges(onPhoneMap: boolean, shellBottom: number): MapTopEdges {
  const [edges, setEdges] = useState<MapTopEdges>({ chipBottom: 0, mapTopInset: 0 })
  useEffect(() => {
    if (!onPhoneMap) return
    const measure = () => setEdges({ chipBottom: rangeChipBottom(), mapTopInset: mapTopInset() })
    measure()
    window.addEventListener("resize", measure)
    return () => window.removeEventListener("resize", measure)
  }, [onPhoneMap, shellBottom])
  return edges
}

function RootToaster({ shellTop }: { shellTop: HTMLElement | null }) {
  const onMap = useRouterState({ select: (state) => state.location.pathname === "/map" })
  const phone = usePhoneLayout()
  const side = usePhoneMapSide()
  const { toastsCovered, barCovered } = usePhoneChrome()
  const shellBottom = useBottomEdge(phone ? shellTop : null)
  const mapEdges = useMapTopEdges(phone && onMap, shellBottom)
  const edges = usePhoneEdges(phone)
  if (!phone) return <Toaster />
  const topEdge = toastTopEdge({ onMap, chipShown: !barCovered, shellBottom, ...mapEdges })
  const placement = phoneToastPlacement({ side, onMap, covered: toastsCovered, topEdge, ...edges })
  // Both offsets: Sonner switches to mobileOffset only up to 600px.
  return (
    <Toaster
      position={placement.position}
      offset={placement.offset}
      mobileOffset={placement.offset}
      className={placement.className}
    />
  )
}

/** The header and the page go inert under the sideways More popover. The
 *  portrait drawer is modal and does this itself. */
function PageInset(props: ComponentProps<typeof SidebarInset>) {
  const { moreOpen } = usePhoneChrome()
  const phoneSide = usePhoneMapSide()
  return <SidebarInset {...props} inert={moreOpen && phoneSide} />
}

/** Where a page's docked record renders, beside the page like the inspector. */
function RecordDockSlot() {
  const { setSlot } = useIpInspectorDock()
  return <div ref={setSlot} className="contents" />
}

function PageDocumentation({ phone }: { phone: boolean }) {
  const { timeRange } = useRouteHeader()
  const guide = usePageGuide()
  if (!guide) return null
  const { url } = guide

  if (!phone) {
    const label = `${guide.label} guide`
    return (
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            asChild
            size="icon-sm"
            variant="ghost"
            className="text-muted-foreground hover:bg-accent"
          >
            <a href={url} aria-label={label} target="_blank" rel="noreferrer">
              <BookOpen aria-hidden className="size-4" />
            </a>
          </Button>
        </TooltipTrigger>
        <TooltipContent side="bottom">{label}</TooltipContent>
      </Tooltip>
    )
  }

  return (
    <a
      href={url}
      target="_blank"
      rel="noreferrer"
      className={cn(
        "inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center gap-1 rounded-md px-1 text-[13px] font-medium text-muted-foreground hover:text-foreground hover:underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-ring",
        timeRange
          ? "@max-3xl:min-w-10 @max-3xl:px-0 @max-3xl:hover:bg-accent"
          : "@max-xs:gap-0.5 @max-xs:px-0 @max-xs:text-xs @max-xs:tracking-tight",
      )}
    >
      <BookOpen
        aria-hidden
        className={timeRange ? "size-4 @max-3xl:size-[18px]" : "size-4 @max-xs:size-3.5"}
      />
      <span
        className={timeRange ? "@3xl:hidden @6xl:inline @max-3xl:sr-only" : "hidden @xl:inline"}
      >
        Documentation
      </span>
      <span className={timeRange ? "hidden @3xl:inline @6xl:hidden" : "@xl:hidden"}>Docs</span>
      <ArrowUpRight
        aria-hidden
        className={cn("hidden size-3.5", timeRange ? "@6xl:block" : "@xl:block")}
      />
    </a>
  )
}

function RootLayout() {
  const isChromeless = useRouterState({
    select: (state) => isChromelessRoute(state.location.pathname),
  })
  const phone = usePhoneLayout()
  const phoneSide = usePhoneMapSide()
  const onMap = useRouterState({ select: (state) => state.location.pathname === "/map" })
  const phoneMap = onMap && phone
  const [shellTop, setShellTop] = useState<HTMLDivElement | null>(null)
  const [main, setMain] = useState<HTMLElement | null>(null)
  usePageScroll(main)

  // No sidebar or data providers on these routes; see isChromelessRoute.
  if (isChromeless) {
    return (
      <ThemeProvider defaultTheme={DEFAULT_MODE}>
        <Outlet />
      </ThemeProvider>
    )
  }

  return (
    <ThemeProvider defaultTheme={DEFAULT_MODE}>
      <PhoneChromeProvider>
        <TooltipProvider delayDuration={0}>
          <TimeRangeProvider>
            <LiveFeedProvider>
              <OverlayHistoryProvider>
                <IpInspectorProvider>
                  <RecordOverlayEntry />
                  <SidebarProvider
                    defaultOpen={!isPhoneSideViewport() && loadSidebarOpenPreference()}
                  >
                    {!phone && <AppSidebar />}
                    <PageInset className="bg-background h-(--app-height)">
                      {/* The phone map has no header, so a banner there clears the notch itself. */}
                      <div
                        data-shell-top=""
                        ref={setShellTop}
                        className={cn(
                          "shrink-0",
                          phoneMap && "pt-[env(safe-area-inset-top,0px)] empty:hidden",
                        )}
                      >
                        <OfflineBanner />
                        <GeoDegradedBanner />
                        {/* Top header bar */}
                        {!phoneMap && (
                          <header className="@container relative z-10 flex h-14 shrink-0 items-center phone-side:h-12 justify-between gap-1 border-b border-border/50 bg-background px-2 pt-[env(safe-area-inset-top,0px)] pl-[max(0.5rem,env(safe-area-inset-left,0px))] pr-[max(0.5rem,env(safe-area-inset-right,0px))] box-content sm:gap-2 sm:px-4 sm:pl-[max(1rem,env(safe-area-inset-left,0px))] sm:pr-[max(1rem,env(safe-area-inset-right,0px))] md:pl-4 phone:pl-[max(1rem,env(safe-area-inset-left,0px))] phone:pr-[max(1rem,env(safe-area-inset-right,0px))]">
                            <div className="flex min-w-0 flex-1 items-center gap-2 md:min-w-min">
                              {!phone && (
                                <>
                                  <span className="relative inline-flex">
                                    <SidebarTrigger
                                      className="-ml-1"
                                      aria-describedby={RELOAD_NOTICE_MENU_DESCRIPTION_ID}
                                    />
                                    <ReloadNoticeMenuDot />
                                  </span>
                                  <Separator
                                    orientation="vertical"
                                    className="mr-2 hidden h-4 sm:block"
                                  />
                                </>
                              )}
                              <AppBreadcrumb />
                            </div>
                            <div
                              className={cn(
                                "flex min-w-0 items-center",
                                phone ? "gap-1.5 @max-xs:gap-0.5" : "gap-1 @xl:gap-3",
                              )}
                            >
                              {!onMap && <PageDocumentation phone={phone} />}
                              {phone ? <PhoneSearchButton /> : <CommandPaletteField />}
                              <TimeRangeToolbar />
                            </div>
                          </header>
                        )}
                      </div>
                      {/* Main content area. Bars that stick to its top set --sticky-top
                  and --table-header-height on it, so content below can keep clear
                  of them. relative keeps sr-only text inside it; placed against an
                  outer box, that text makes the document scroll the app bar away. */}
                      <main
                        ref={setMain}
                        className="relative min-h-0 flex-1 overflow-auto phone:pb-[var(--tab-bar-clear)] phone:scroll-pb-[var(--tab-bar-clear)] phone-side:pl-[max(0px,calc(env(safe-area-inset-left,0px)-1rem))] phone-side:pr-[max(0px,calc(env(safe-area-inset-right,0px)-1rem))] phone-side:has-[.fullscreen-map]:px-0 phone:has-[.fullscreen-map]:pb-0"
                      >
                        <HostIconProvider>
                          <Outlet />
                        </HostIconProvider>
                      </main>
                    </PageInset>
                    {phone && <TabBar compact={phoneSide} />}
                    <RecordDockSlot />
                    <IpInspectorSheet />
                    <KeyboardShortcuts />
                    <CommandPalette />
                    <AbuseIpdbReportHost />
                    <InstallStepsHost />
                  </SidebarProvider>
                </IpInspectorProvider>
              </OverlayHistoryProvider>
            </LiveFeedProvider>
          </TimeRangeProvider>
        </TooltipProvider>
        <RootToaster shellTop={shellTop} />
        <ReloadNotice />
        <InstallNotice />
      </PhoneChromeProvider>
    </ThemeProvider>
  )
}

function RootErrorComponent({ error, reset }: ErrorComponentProps) {
  const message =
    error instanceof Error
      ? error.message
      : typeof error === "string"
        ? error
        : "An unexpected error occurred."

  return (
    <ThemeProvider defaultTheme={DEFAULT_MODE}>
      <BrandScreen
        title="Something went wrong"
        description="Try again, or go back to the overview."
        backdrop="map"
        className="max-w-lg"
      >
        <div className="space-y-4">
          {message && <ErrorBanner title={message} />}
          <div className="flex gap-2 justify-center">
            <Button variant="outline" onClick={reset}>
              <RefreshCw className="h-4 w-4 mr-2" />
              Try again
            </Button>
            <Button variant="default" onClick={() => (window.location.href = "/")}>
              <Home className="h-4 w-4 mr-2" />
              Go home
            </Button>
          </div>
        </div>
      </BrandScreen>
    </ThemeProvider>
  )
}

function NotFoundComponent() {
  return (
    <ThemeProvider defaultTheme={DEFAULT_MODE}>
      <BrandScreen
        title="Page not found"
        description="Nothing lives at this address, or it has moved."
        backdrop="map"
      >
        <div className="flex justify-center">
          <Button variant="default" asChild>
            <Link to="/">
              <Home className="h-4 w-4 mr-2" />
              Go home
            </Link>
          </Button>
        </div>
      </BrandScreen>
    </ThemeProvider>
  )
}
