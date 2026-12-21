import { useMatches, useRouterState } from "@tanstack/react-router"

import { usePageHeading } from "@/lib/page-heading"
import type { CardChartsPage } from "@/lib/card-charts"

declare module "@tanstack/react-router" {
  interface StaticDataRouteOption {
    docsUrl?: string
    /** The page follows the global time range: the phone header shows the
     *  range pill and the refresh button. */
    timeRange?: boolean
    /** The page draws time-series charts: the range drawer offers chart buckets. */
    chartBuckets?: boolean
    /** The page's stat cards draw charts: the range drawer can turn them off. */
    cardCharts?: CardChartsPage
  }
}

export const routeLabels: Record<string, string> = {
  "/": "Overview",
  "/map": "Map",
  "/access-logs": "Access Logs",
  "/error-logs": "Error Logs",
  "/geo-logs": "Geo Logs",
  "/debug-logs": "Debug Logs",
  "/analytics": "Analytics",
  "/security": "Security",
  "/settings": "Settings",
  "/settings/status": "Status",
  "/settings/agents": "Agents",
  "/settings/environment": "Environment",
  "/settings/api-keys": "API keys",
  "/settings/muted-ips": "Muted IPs",
  "/settings/scheduler": "Scheduler",
  "/settings/logs": "Logs",
  "/settings/appearance": "Appearance",
  "/settings/appearance/host-icons": "Host icons",
  "/settings/changelog": "Changelog",
  "/settings/about": "About",
  "/login": "Login",
}

export function usePageGuide() {
  const { tabGuide } = usePageHeading()
  const url = useMatches({ select: (matches) => matches.at(-1)?.staticData.docsUrl })
  const pathname = useRouterState({ select: (state) => state.location.pathname })
  return tabGuide ?? (url ? { url, label: routeLabels[pathname] ?? "Page" } : undefined)
}

export function useRouteHeader(): {
  timeRange: boolean
  chartBuckets: boolean
  cardCharts: CardChartsPage | undefined
} {
  const timeRange = useMatches({ select: (matches) => !!matches.at(-1)?.staticData.timeRange })
  const chartBuckets = useMatches({
    select: (matches) => !!matches.at(-1)?.staticData.chartBuckets,
  })
  const cardCharts = useMatches({ select: (matches) => matches.at(-1)?.staticData.cardCharts })
  return { timeRange, chartBuckets, cardCharts }
}
