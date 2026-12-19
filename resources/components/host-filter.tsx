import { HostIcon } from "@/components/host-icon"

export function hostOptionIcon(host: string) {
  return <HostIcon host={host} size={16} />
}

export function hostChipValue(host: string, count: number) {
  if (count !== 1) return host
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <HostIcon host={host} size={16} />
      <span className="min-w-0 truncate">{host}</span>
    </span>
  )
}
