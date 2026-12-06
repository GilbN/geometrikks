import { useQuery } from "@tanstack/react-query"
import { fetchHealth } from "@/lib/api"
import { useInstances } from "@/lib/queries"
import {
  attentionParts,
  sidebarIngestionVariant,
  sidebarStatusTooltip,
  type SidebarIngestionVariant,
} from "@/components/settings/status-logic"
import { agentsNeedingAttention } from "@/components/settings/agents-logic"
import { agentSidebarIngestion } from "@/components/settings/status-ingestion"
import { footerTraffic, liveTraffic, type LiveTraffic } from "@/lib/sidebar-status"

const INDICATOR_STYLES: Record<
  SidebarIngestionVariant,
  { color: string; label: string; tooltip: string }
> = {
  offline: { color: "bg-gray-400", label: "Offline", tooltip: "Cannot connect to backend" },
  degraded: {
    color: "bg-amber-400",
    label: "Degraded",
    tooltip: "Service degraded - see Settings > Status",
  },
  attention: {
    color: "bg-amber-400",
    label: "Attention",
    tooltip: "Advisories need attention - see Settings > Status",
  },
  // Neutral, not amber: LOGPARSER_ENABLED=false is a deliberate setting
  // (UI-head deployments); other instances or agents write the data.
  disabled: {
    color: "bg-sidebar-foreground/30",
    label: "Ingestion off",
    tooltip: "Log tailing is turned off (LOGPARSER_ENABLED=false)",
  },
  running: { color: "bg-emerald-400", label: "Live ingestion", tooltip: "Live ingestion active" },
  inactive: { color: "bg-gray-400", label: "Inactive", tooltip: "Service status unknown" },
}

export function useServiceStatus(): {
  variant: SidebarIngestionVariant
  color: string
  label: string
  tooltip: string
  /** What needs attention, for degraded and attention only. */
  attention: string[]
  statusRoute: "/settings/status" | "/settings/agents"
  crowdsecDown: boolean
  /** Null until an instance reports a 5-minute count, and while the health or instances request fails. */
  requestsPerMinute: number | null
  /** The rate and the per-minute chart, both null while either request fails. */
  traffic: LiveTraffic
  footer: "card" | "none"
  /** False before the first health response or error. Until then the variant is a placeholder. */
  healthKnown: boolean
} {
  const { data: health, isError } = useQuery({
    queryKey: ["health"],
    queryFn: fetchHealth,
    refetchInterval: 10000, // Poll every 10 seconds
    retry: 1,
  })

  const { data: instances, isError: instancesError, isLoading: instancesLoading } = useInstances()
  // A failed refetch keeps the last answer cached, so without the isError
  // check the dot would keep reporting agents from a stale answer.
  const agentAttentionCount = instancesError ? 0 : agentsNeedingAttention(instances).length
  const headAdvisoryCount = health?.advisories?.length ?? 0
  const agentIngestion = agentSidebarIngestion(instances, {
    isError: instancesError,
    isLoading: instancesLoading,
  })

  const variant = sidebarIngestionVariant(health, isError, agentAttentionCount, { agentIngestion })
  const statusRoute =
    variant === "attention" && headAdvisoryCount === 0 ? "/settings/agents" : "/settings/status"

  const { color, label, tooltip: baseTooltip } = INDICATOR_STYLES[variant]
  const tooltip =
    variant === "degraded" || variant === "attention"
      ? sidebarStatusTooltip(baseTooltip, headAdvisoryCount, variant, agentAttentionCount)
      : baseTooltip

  const attention =
    variant === "degraded" || variant === "attention"
      ? attentionParts(headAdvisoryCount, agentAttentionCount)
      : []

  const crowdsecDown = health?.crowdsec?.enabled === true && health.crowdsec.lapiReachable === false

  const traffic = liveTraffic(isError || instancesError ? undefined : instances)
  const healthKnown = health !== undefined || isError

  return {
    variant,
    color,
    label,
    tooltip,
    attention,
    statusRoute,
    crowdsecDown,
    requestsPerMinute: traffic.rate,
    traffic,
    footer: footerTraffic(variant, healthKnown, traffic),
    healthKnown,
  }
}
