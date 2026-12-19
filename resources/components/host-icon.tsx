import { useState } from "react"
import { hostKey, logoUrl } from "@/lib/host-icons"
import { useHostIcons } from "@/components/host-icon-provider"
import { cn } from "@/lib/utils"

const colors = [
  "bg-teal-500/15 text-teal-800 dark:text-teal-300",
  "bg-amber-500/15 text-amber-800 dark:text-amber-300",
  "bg-violet-500/15 text-violet-800 dark:text-violet-300",
  "bg-blue-500/15 text-blue-800 dark:text-blue-300",
  "bg-rose-500/15 text-rose-800 dark:text-rose-300",
  "bg-cyan-500/15 text-cyan-800 dark:text-cyan-300",
]
type Props = { host: string; size?: number; className?: string }

export function HostIcon({ host, ...props }: Props) {
  const choice = useHostIcons().choices.get(hostKey(host))
  return <IconTile host={host} choice={choice} {...props} />
}

export function IconTile({ host, choice, size = 24, className }: Props & { choice?: string }) {
  const [broken, setBroken] = useState<string>()
  const key = hostKey(host)
  if (!key) return null
  let hash = 0
  for (const char of key) hash = (Math.imul(31, hash) + char.charCodeAt(0)) >>> 0
  const image = choice && choice !== broken ? logoUrl(choice) : undefined
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center align-middle font-sans font-semibold leading-none ring-1 ring-inset",
        image ? "bg-muted ring-border" : cn(colors[hash % colors.length], "ring-current/20"),
        className,
      )}
      style={{ height: size, width: size, borderRadius: size * 0.26, fontSize: size * 0.52 }}
    >
      {image ? (
        <img
          className="size-[84%] object-contain drop-shadow-[0_0_1px_#0007] dark:drop-shadow-[0_0_1px_#fff8]"
          alt=""
          src={image}
          onError={() => setBroken(choice)}
        />
      ) : (
        <span className="[text-box:trim-both_cap_alphabetic]">
          {key
            .match(/[\p{L}\p{N}]/u)?.[0]
            .toUpperCase()
            .slice(0, 2) ?? "?"}
        </span>
      )}
    </span>
  )
}
