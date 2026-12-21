/**
 * Map control overlay: one bounded panel with labeled sections, in this
 * order on desktop: Visualization, Live, Filters, Summary, Top IPs.
 * The mobile drawer puts Filters last.
 * Toggles are switch rows rather than buttons so it fits without scrolling.
 * Desktop: a collapsible MapOverlay docked top-right.
 * Phone: an icon pill on the map's right edge, above the tab bar, whose
 * Layers button opens a drawer with the same sections.
 */

import type { VisionPalette } from "@/lib/color-vision"
import { LiveKey, VolumeKey } from "./map-key"
import { useCallback, useEffect, useState } from "react"
import { useMap } from "react-map-gl/maplibre"
import { MapActionPill, usePillSize } from "./MapActionPill"
import { MAP_DOCS_URL } from "@/lib/docs-links"
import { MAP_PANEL_WIDTH } from "@/lib/map-initial-view"
import { MapOverlay } from "./MapOverlay"
import { SideDrawerClose, useSideDrawer } from "./SideDrawer"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerTrigger,
} from "@/components/ui/drawer"
import { InspectIpButton } from "@/components/ip-inspector/inspect-ip-button"
import { CountryFlag } from "@/components/country-flag"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { useCoverBar, usePhoneChrome } from "@/lib/phone-chrome"
import { useOverlayEntry } from "@/lib/overlay-history"
import { FilterCombobox } from "@/components/ui/filter-combobox"
import { FilterListRow, FilterSection } from "@/components/ui/filter-rows"
import {
  FilterPageBack,
  FilterPageHost,
  FilterPagesProvider,
  useFilterPageState,
} from "@/components/ui/filters-drawer"
import { Switch } from "@/components/ui/switch"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import {
  Activity,
  BookOpen,
  ChevronDown,
  Flame,
  Focus,
  Globe2,
  Home,
  Loader2,
  MapPin,
  Maximize2,
  MoreHorizontal,
  Radio,
  Satellite,
  Server,
  SlidersHorizontal,
  Sparkles,
  Shield,
  X,
} from "lucide-react"
import { cn } from "@/lib/utils"
import { SECTION_LABEL } from "@/lib/typography"
import type { LayerType, MapProjection } from "./GeoMap"
import { GeoJSONFeatureStats, TopIPDTO, formatNumber } from "@/lib/api"
import type { BannedMapStats } from "@/generated/api/types.gen"
import type { DemoTrafficMode } from "@/lib/demo-traffic"
import type { LiveOverlayPreferences } from "@/lib/live-overlays"

/** State of the Banned IPs layer, rendered in the summary section. */
export interface BannedSummary {
  stats?: BannedMapStats
  loading: boolean
  /** Detail for a failed map or status request; stats then hold the last result, if any. */
  error?: string
  /** CrowdSec status says the LAPI is down; the last result stays on the map. */
  unreachable: boolean
  onRetry: () => void
}

interface MapControlsProps {
  expanded: boolean
  onExpandedChange: (expanded: boolean) => void
  mapPalette: VisionPalette
  volumeGradient: string
  activeLayer: LayerType
  onLayerChange: (layer: LayerType) => void
  projection: MapProjection
  onProjectionChange: (projection: MapProjection) => void
  satellite: boolean
  /** False without an Esri key, which disables the Satellite switch. */
  satelliteAvailable: boolean
  /** The satellite style failed to load, so the street map is still showing. */
  satelliteFailed: boolean
  onSatelliteChange: (enabled: boolean) => void
  liveMode: boolean
  demoTrafficMode?: DemoTrafficMode
  onLiveModeChange: (enabled: boolean) => void
  liveOverlays: LiveOverlayPreferences
  onLiveOverlayChange: (key: keyof LiveOverlayPreferences, enabled: boolean) => void
  routeEffectsEnabled: boolean
  frameRateEnabled: boolean
  onFrameRateChange: (enabled: boolean) => void
  onRouteEffectsChange: (enabled: boolean) => void
  serverLocationAvailable: boolean
  serverMarkersEnabled: boolean
  onServerMarkersChange: (enabled: boolean) => void
  /** True until the status query says CrowdSec is disabled; hides the Banned tab when false. */
  bannedAvailable: boolean
  banned: BannedSummary
  onFitBounds: () => void
  /** Fly to the resolved server location. Hidden on desktop and disabled on a phone when serverLocationAvailable is false. */
  onGoToServerLocation?: () => void
  isLoading?: boolean
  featureStats: GeoJSONFeatureStats
  topIPs: TopIPDTO[]
  onSelectIp?: (ip: TopIPDTO) => void
  countryOptions: string[]
  countryLabels?: Record<string, string>
  /** Country names for the phone's filter rows, which have no room for the code. */
  countryNames?: Record<string, string>
  cityOptions: string[]
  selectedCountries: string[]
  selectedCities: string[]
  onCountriesChange: (values: string[]) => void
  onCitiesChange: (values: string[]) => void
  serverOptions: string[]
  selectedServers: string[]
  onServersChange: (values: string[]) => void
  serversLoading?: boolean
  /** The phone action pill hides while a MapDetailPanel covers it. */
  phoneDetailOpen?: boolean
}

/**
 * One 28px row per toggle: icon, label, optional metric, switch. The row is
 * a label, so clicking anywhere on it flips the switch, and the switch
 * itself is the keyboard target.
 */
function SwitchRow({
  icon: Icon,
  iconClassName,
  label,
  meta,
  checked,
  disabled = false,
  onCheckedChange,
  tone = "accent",
  title,
}: {
  icon: React.ComponentType<{ className?: string }>
  iconClassName?: string
  label: string
  meta?: string
  checked: boolean
  disabled?: boolean
  onCheckedChange: (checked: boolean) => void
  tone?: "accent" | "danger"
  title?: string
}) {
  return (
    <label
      title={title}
      className={cn(
        "flex h-7 w-full items-center gap-2 rounded-md px-1.5 text-sm font-medium transition-colors pointer-coarse:h-10",
        disabled ? "cursor-default opacity-50" : "cursor-pointer hover:bg-foreground/[0.05]",
        checked && (tone === "danger" ? "text-red-400" : "text-primary"),
      )}
    >
      <Icon className={cn("h-4 w-4 shrink-0", iconClassName)} />
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {meta && (
        <span className="font-mono text-[11px] tabular-nums text-muted-foreground">{meta}</span>
      )}
      <Switch
        size="sm"
        checked={checked}
        disabled={disabled}
        onCheckedChange={onCheckedChange}
        aria-label={label}
        className={cn(tone === "danger" && "data-checked:bg-red-500")}
      />
    </label>
  )
}

// Three icon-and-label tabs share the panel width, so each sits tight.
const LAYER_TAB =
  "gap-1 px-1.5 text-[11px] data-active:bg-primary/15 data-active:text-primary data-active:border-primary/30 dark:data-active:bg-primary/15 dark:data-active:text-primary dark:data-active:border-primary/30"

/**
 * The banned layer's counterpart to the traffic totals. Errors keep the
 * last result on the map and say so; a CrowdSec outage must never read as
 * "no bans".
 */
function BannedSummaryRows({ banned }: { banned: BannedSummary }) {
  const { stats, error, unreachable, onRetry } = banned
  const lastResult = stats && stats.ips > 0 ? " Showing the last result." : ""
  return (
    <div className="flex flex-col gap-1" aria-live="polite">
      {stats && stats.ips > 0 ? (
        [
          `${formatNumber(stats.ips)} banned ${stats.ips === 1 ? "IP" : "IPs"} · ${formatNumber(stats.locations)} ${stats.locations === 1 ? "location" : "locations"}`,
          `${formatNumber(stats.events)} ${stats.events === 1 ? "event" : "events"}`,
          `${formatNumber(stats.countries)} ${stats.countries === 1 ? "country" : "countries"} · ${formatNumber(stats.cities)} ${stats.cities === 1 ? "city" : "cities"}`,
        ].map((line) => (
          <div key={line} className="flex items-center gap-2">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-red-500" />
            <span>{line}</span>
          </div>
        ))
      ) : stats && !error && !unreachable ? (
        <span>No banned IPs with mapped traffic in this range.</span>
      ) : null}
      {error ? (
        <div role="alert" className="flex flex-col gap-0.5">
          <span className="text-destructive">Could not load banned IPs.{lastResult}</span>
          <span>{error}</span>
          <Button variant="link" size="sm" className="h-auto w-fit p-0 text-xs" onClick={onRetry}>
            Retry
          </Button>
        </div>
      ) : unreachable ? (
        <span role="alert" className="text-destructive">
          CrowdSec is unreachable.{lastResult}
        </span>
      ) : null}
    </div>
  )
}

function Section({ label, children }: { label?: string; children: React.ReactNode }) {
  return (
    <section className="space-y-1 border-b border-border/50 pb-2.5 last:border-0 last:pb-0">
      {label && <h3 className={cn(SECTION_LABEL, "mb-1.5")}>{label}</h3>}
      {children}
    </section>
  )
}

export function MapControls({
  expanded,
  onExpandedChange,
  mapPalette,
  volumeGradient,
  activeLayer,
  onLayerChange,
  projection,
  onProjectionChange,
  satellite,
  satelliteAvailable,
  satelliteFailed,
  onSatelliteChange,
  liveMode,
  demoTrafficMode = "off",
  onLiveModeChange,
  liveOverlays,
  onLiveOverlayChange,
  routeEffectsEnabled,
  frameRateEnabled,
  onFrameRateChange,
  onRouteEffectsChange,
  serverLocationAvailable,
  serverMarkersEnabled,
  onServerMarkersChange,
  bannedAvailable,
  banned,
  onFitBounds,
  onGoToServerLocation,
  isLoading = false,
  featureStats,
  topIPs,
  onSelectIp,
  countryOptions,
  countryLabels,
  countryNames,
  cityOptions,
  selectedCountries,
  selectedCities,
  onCountriesChange,
  onCitiesChange,
  serverOptions,
  selectedServers,
  onServersChange,
  serversLoading = false,
  phoneDetailOpen = false,
}: MapControlsProps) {
  const { events, countries, cities, locations } = featureStats
  const hasMapData = activeLayer === "banned" ? (banned.stats?.ips ?? 0) > 0 : events > 0
  const activeFilterCount =
    (selectedCountries.length ? 1 : 0) +
    (selectedCities.length ? 1 : 0) +
    (selectedServers.length ? 1 : 0)
  const [drawerOpen, setDrawerOpen] = useState(false)
  const filterPages = useFilterPageState()
  const { reset: resetFilterPage } = filterPages
  const changeDrawerOpen = useCallback(
    (open: boolean) => {
      setDrawerOpen(open)
      if (!open) resetFilterPage()
    },
    [resetFilterPage],
  )
  const isMobile = usePhoneLayout()
  const drawer = useSideDrawer()
  // vaul cannot turn an open drawer around, so a rotation closes it. The
  // desktop layout has no drawer, and an open one would come back on a
  // search page whose row has remounted under a new id.
  useEffect(() => changeDrawerOpen(false), [drawer.direction, isMobile, changeDrawerOpen])
  useCoverBar(drawerOpen && drawer.side)
  useOverlayEntry("map-layers", drawerOpen, () => changeDrawerOpen(false))
  const { default: map } = useMap()
  const pillSize = usePillSize(isMobile ? map?.getContainer() : undefined)
  const { barCovered } = usePhoneChrome()
  const canFit = !isLoading && hasMapData
  const canGoToServer = serverLocationAvailable && !!onGoToServerLocation
  const actionsInMenu = isMobile && pillSize === "two"

  const toolsMenu = (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size="icon-sm" title="Map tools" aria-label="Map tools">
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto min-w-44">
        {actionsInMenu && (
          <DropdownMenuItem
            disabled={!canFit}
            onSelect={() => {
              changeDrawerOpen(false)
              onFitBounds()
            }}
          >
            <Focus className="h-4 w-4" />
            Show all traffic
          </DropdownMenuItem>
        )}
        {actionsInMenu && (
          <DropdownMenuItem
            disabled={!canGoToServer}
            onSelect={() => {
              changeDrawerOpen(false)
              onGoToServerLocation?.()
            }}
          >
            <Server className="h-4 w-4" />
            Go to server
          </DropdownMenuItem>
        )}
        {!isMobile && canGoToServer && (
          <DropdownMenuItem onSelect={onGoToServerLocation}>
            <Home className="h-4 w-4" />
            Go to server location
          </DropdownMenuItem>
        )}
        {(actionsInMenu || (!isMobile && canGoToServer)) && <DropdownMenuSeparator />}
        <DropdownMenuCheckboxItem checked={frameRateEnabled} onCheckedChange={onFrameRateChange}>
          Show frame rate
        </DropdownMenuCheckboxItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const viewActions = (
    <div className="flex gap-1">
      <Button
        variant="ghost"
        size="icon-sm"
        onClick={onFitBounds}
        disabled={!canFit}
        title="Fit to data bounds"
        className="cursor-pointer"
      >
        <Maximize2 className="h-4 w-4" />
        <span className="sr-only">Fit to data bounds</span>
      </Button>
    </div>
  )

  const showServers = serverOptions.length >= 2 || selectedServers.length > 0
  const clearFilters = () => {
    onCountriesChange([])
    onCitiesChange([])
    onServersChange([])
  }
  const clearButton = activeFilterCount > 0 && (
    <Button
      variant="ghost"
      size="sm"
      className="h-8 w-full justify-start px-2 pointer-coarse:h-11"
      onClick={clearFilters}
    >
      Clear filters
    </Button>
  )

  const filtersSection = isMobile ? (
    <Section label="Filters">
      <FilterSection>
        <FilterListRow
          label="Country"
          search
          iconFor={(code) => <CountryFlag code={code} />}
          options={countryOptions}
          selected={selectedCountries}
          onChange={onCountriesChange}
          labelFor={(code) => countryLabels?.[code] ?? code}
          valueFor={(code) => countryNames?.[code] ?? code}
        />
        <FilterListRow
          label="City"
          search
          options={cityOptions}
          selected={selectedCities}
          onChange={onCitiesChange}
        />
        {showServers && (
          <FilterListRow
            label="Server"
            options={serverOptions}
            selected={selectedServers}
            onChange={onServersChange}
            loading={serversLoading}
            emptyText="No servers recorded"
          />
        )}
      </FilterSection>
      {clearButton}
    </Section>
  ) : (
    <Section label="Filters">
      <FilterCombobox
        label="Country"
        iconFor={(code) => <CountryFlag code={code} />}
        options={countryOptions}
        selected={selectedCountries}
        onChange={onCountriesChange}
        labelFor={(code) => countryLabels?.[code] ?? code}
        className="w-full justify-between"
      />
      <FilterCombobox
        label="City"
        options={cityOptions}
        selected={selectedCities}
        onChange={onCitiesChange}
        className="w-full justify-between"
      />
      {showServers && (
        <FilterCombobox
          label="Server"
          options={serverOptions}
          selected={selectedServers}
          onChange={onServersChange}
          loading={serversLoading}
          emptyText="No servers recorded"
          className="w-full justify-between"
        />
      )}
      {clearButton}
    </Section>
  )

  // The control sections are shared between the desktop top-right panel and the
  // mobile bottom drawer so there is a single source of truth for the controls.
  const sections = (
    <>
      <Section>
        <Collapsible className="space-y-1">
          <div className="flex items-center justify-between">
            <h3 className={SECTION_LABEL}>Visualization</h3>
            <Button
              asChild
              variant="ghost"
              size="xs"
              className="ml-auto gap-1 text-muted-foreground"
            >
              <a href={MAP_DOCS_URL} target="_blank" rel="noreferrer" title="Map documentation">
                <BookOpen aria-hidden className="size-4" />
                <span className="sr-only phone:not-sr-only">Docs</span>
              </a>
            </Button>
            <CollapsibleTrigger asChild>
              <Button variant="ghost" size="xs" className="group text-muted-foreground">
                Legend
                <ChevronDown aria-hidden className="group-data-[state=open]:rotate-180" />
              </Button>
            </CollapsibleTrigger>
          </div>
          <Tabs value={activeLayer} onValueChange={(value) => onLayerChange(value as LayerType)}>
            <TabsList
              className={cn("grid h-8 w-full", bannedAvailable ? "grid-cols-3" : "grid-cols-2")}
            >
              <TabsTrigger value="heatmap" className={LAYER_TAB}>
                <Flame className="h-3.5 w-3.5" />
                Heatmap
              </TabsTrigger>
              <TabsTrigger value="markers" className={LAYER_TAB}>
                <MapPin className="h-3.5 w-3.5" />
                Markers
              </TabsTrigger>
              {bannedAvailable && (
                <TabsTrigger value="banned" className={LAYER_TAB}>
                  <Shield className="h-3.5 w-3.5" />
                  Banned
                </TabsTrigger>
              )}
            </TabsList>
          </Tabs>
          <CollapsibleContent className="py-1">
            {activeLayer === "banned" ? (
              <p className="text-xs leading-normal text-muted-foreground">
                Shield counts show IPs with an active CrowdSec decision seen in this range.
              </p>
            ) : (
              <VolumeKey gradient={volumeGradient} density={activeLayer === "heatmap"} />
            )}
            {liveMode && routeEffectsEnabled && <LiveKey palette={mapPalette} />}
          </CollapsibleContent>
        </Collapsible>
        <SwitchRow
          icon={Globe2}
          label="Globe"
          checked={projection === "globe"}
          onCheckedChange={(on) => onProjectionChange(on ? "globe" : "mercator")}
          title={
            projection === "globe"
              ? "Switch to a flat Mercator map"
              : "Switch to an interactive globe"
          }
        />
        <SwitchRow
          icon={Satellite}
          label="Satellite"
          meta={!satelliteAvailable ? "no key" : satelliteFailed ? "failed" : undefined}
          checked={satellite}
          disabled={!satelliteAvailable}
          onCheckedChange={onSatelliteChange}
          title={
            !satelliteAvailable
              ? "Set MAP_ESRI_API_KEY to turn on satellite imagery"
              : satelliteFailed
                ? "The satellite map failed to load"
                : satellite
                  ? "Switch back to the street map"
                  : "Show satellite imagery"
          }
        />
      </Section>

      <Section label="Live">
        <SwitchRow
          icon={Radio}
          iconClassName={liveMode ? "animate-pulse" : undefined}
          label={demoTrafficMode === "off" ? "Live" : "Demo traffic"}
          meta={demoTrafficMode !== "off" ? demoTrafficMode : undefined}
          checked={liveMode}
          onCheckedChange={onLiveModeChange}
        />
        <SwitchRow
          icon={Sparkles}
          label={serverLocationAvailable ? "Route effects" : "No server location"}
          checked={routeEffectsEnabled && serverLocationAvailable}
          disabled={!serverLocationAvailable}
          onCheckedChange={onRouteEffectsChange}
          title={
            serverLocationAvailable
              ? "Show or hide animated network routes"
              : "No server location could be resolved"
          }
        />
        {serverLocationAvailable && (
          <SwitchRow
            icon={Home}
            label="Server markers"
            checked={serverMarkersEnabled}
            onCheckedChange={onServerMarkersChange}
            title="Show a beacon at each server location"
          />
        )}
        {/* The rail only mounts at md and up; below that the vitals pill is the
            sole entry point into live data, so this switch would control
            nothing. */}
        {liveMode && !isMobile && (
          <SwitchRow
            icon={Activity}
            label="Live rail"
            checked={liveOverlays.rail}
            onCheckedChange={(on) => onLiveOverlayChange("rail", on)}
          />
        )}
      </Section>

      {!isMobile && filtersSection}

      <Section>
        <div className="flex flex-col gap-0.5 text-xs text-muted-foreground">
          {isLoading ? (
            <div className="flex items-center gap-2">
              <Loader2 className="h-3 w-3 animate-spin" />
              <span>Loading...</span>
            </div>
          ) : activeLayer === "banned" ? (
            <BannedSummaryRows banned={banned} />
          ) : (
            <>
              <div className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                <span>
                  {formatNumber(events)} events · {formatNumber(countries)} countries
                </span>
              </div>
              <div className="flex items-center gap-2">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
                <span>
                  {formatNumber(cities)} cities · {formatNumber(locations)} locations
                </span>
              </div>
            </>
          )}
        </div>
      </Section>

      {topIPs && topIPs.length > 0 && (
        <Section label={activeLayer === "banned" ? "Top banned IPs" : "Top IPs"}>
          <div className="flex flex-col gap-1">
            {topIPs.map((ip) => (
              <div key={ip.ipAddress} className="flex items-center gap-1 -mx-1">
                <button
                  onClick={() => {
                    onSelectIp?.(ip)
                    changeDrawerOpen(false)
                  }}
                  disabled={!ip.location}
                  className="flex min-w-0 flex-1 items-center justify-between text-[10px] hover:bg-foreground/[0.07] rounded px-1 py-0.5 cursor-pointer disabled:cursor-default disabled:opacity-50 text-left"
                >
                  <div className="font-mono truncate">
                    <Badge
                      variant="secondary"
                      className="text-[10px] h-5 min-w-5 py-0 font-mono tabular-nums"
                    >
                      {formatNumber(ip.eventCount)}
                    </Badge>{" "}
                    {ip.ipAddress}
                  </div>
                  <CountryFlag
                    code={ip.location?.countryCode}
                    name={
                      [ip.location?.city, ip.location?.countryName].filter(Boolean).join(", ") ||
                      null
                    }
                    standalone
                    className="ml-2"
                  />
                </button>
                {/* Selects before the button opens the inspector, so it lands like a row click. */}
                <span onClickCapture={() => onSelectIp?.(ip)}>
                  <InspectIpButton
                    ip={ip.ipAddress}
                    fromLocationId={ip.location?.id}
                    onOpen={() => changeDrawerOpen(false)}
                  />
                </span>
              </div>
            ))}
          </div>
        </Section>
      )}
      {isMobile && filtersSection}
    </>
  )

  // Phone: Layers opens the full controls in a drawer; the other buttons are
  // the actions a phone reaches for most. Pinch zooms, so there are no zoom
  // buttons.
  if (isMobile) {
    return (
      <Drawer open={drawerOpen} onOpenChange={changeDrawerOpen} direction={drawer.direction}>
        <MapActionPill
          size={pillSize}
          liveMode={liveMode}
          demoTraffic={demoTrafficMode !== "off"}
          activeFilterCount={activeFilterCount}
          canFit={canFit}
          canGoToServer={canGoToServer}
          onFit={onFitBounds}
          onGoToServer={() => onGoToServerLocation?.()}
          onToggleLive={() => onLiveModeChange(!liveMode)}
          layersTrigger={<DrawerTrigger asChild />}
          hidden={phoneDetailOpen || barCovered}
        />
        <DrawerContent className={drawer.contentClassName}>
          <DrawerHeader>
            <div className="flex items-center justify-between gap-2">
              {filterPages.page && <FilterPageBack state={filterPages} label="Map controls" />}
              <DrawerTitle>{filterPages.page?.title ?? "Map controls"}</DrawerTitle>
              {(!filterPages.page || drawer.side) && (
                <div className="flex items-center gap-1">
                  {!filterPages.page && toolsMenu}
                  {drawer.side && <SideDrawerClose />}
                </div>
              )}
            </div>
            <DrawerDescription className="sr-only">
              Switch map layers, filter by country and city, and view statistics.
            </DrawerDescription>
          </DrawerHeader>
          <FilterPagesProvider value={filterPages.pages}>
            <div
              className={cn(
                "flex flex-col gap-3 overflow-y-auto overscroll-contain px-4 pb-6",
                filterPages.page && "hidden",
              )}
            >
              {sections}
            </div>
          </FilterPagesProvider>
          <FilterPageHost state={filterPages} />
        </DrawerContent>
      </Drawer>
    )
  }

  // Desktop collapsed state: one button, with a dot while filters are active
  // so a filtered map is never mistaken for the whole dataset.
  if (!expanded) {
    return (
      <div className="absolute top-4 right-4 z-10">
        <Button
          size="icon"
          variant="outline"
          className="relative bg-floating backdrop-blur cursor-pointer"
          onClick={() => onExpandedChange(true)}
          title="Show map controls"
          aria-label={
            activeFilterCount > 0
              ? `Show map controls, ${activeFilterCount} active filter groups`
              : "Show map controls"
          }
        >
          <SlidersHorizontal className="h-4 w-4" />
          {activeFilterCount > 0 && (
            <span
              aria-hidden
              className="absolute -top-1 -right-1 size-2.5 rounded-full bg-primary ring-2 ring-background"
            />
          )}
        </Button>
      </div>
    )
  }

  // Desktop expanded state: one bounded overlay docked top-right. The height
  // cap leaves room beneath it for the MapLibre navigation controls docked
  // bottom-right (issue #53).
  return (
    <MapOverlay
      placement="top-right"
      role="complementary"
      aria-label="Map controls"
      style={{ width: MAP_PANEL_WIDTH }}
      className="max-h-[calc(100%-9rem)]"
    >
      <div className="flex shrink-0 items-center justify-between gap-1 border-b border-border/50 py-1.5 pl-3 pr-1.5">
        <h2 className={SECTION_LABEL}>Map controls</h2>
        <div className="flex items-center gap-0.5">
          {viewActions}
          {toolsMenu}
          <Button
            size="icon-sm"
            variant="ghost"
            className="cursor-pointer"
            onClick={() => onExpandedChange(false)}
            title="Hide map controls"
          >
            <X className="h-4 w-4" />
            <span className="sr-only">Hide map controls</span>
          </Button>
        </div>
      </div>
      <div
        className="flex min-h-0 flex-col gap-2.5 overflow-y-auto overscroll-contain p-3"
        style={{ touchAction: "pan-y" }}
      >
        {sections}
      </div>
    </MapOverlay>
  )
}
