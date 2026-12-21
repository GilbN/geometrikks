import { useLayoutEffect, useState } from "react"
import { hostColor, reserveHostColor } from "@/lib/host-colors"
import {
  customInitial,
  generatedInitial,
  hostKey,
  INITIAL_CHARACTERS,
  logoUrl,
} from "@/lib/host-icons"
import { useHostIcons } from "@/components/host-icon-provider"
import { useTheme } from "@/components/theme-provider"
import { cn } from "@/lib/utils"

type Props = { host: string; size?: number; className?: string }

export function HostInitial({ character }: { character: string }) {
  const { hostInitialFont } = useTheme()
  const runr = hostInitialFont === "runr" && INITIAL_CHARACTERS.includes(character)
  return (
    <span
      className={cn(
        "[text-box:trim-both_cap_alphabetic]",
        runr && "font-runr font-normal text-[1.25em]",
      )}
    >
      {character}
    </span>
  )
}

export function HostIcon({ host, preview = false, ...props }: Props & { preview?: boolean }) {
  const { choices, colorHosts, loaded } = useHostIcons()
  const choice = preview ? undefined : choices.get(hostKey(host))
  return (
    <IconTile
      host={host}
      choice={choice}
      colorHosts={colorHosts}
      reserve={loaded && !preview}
      preview={preview}
      {...props}
    />
  )
}

type TileProps = Props & {
  choice?: string
  colorHosts?: readonly string[]
  reserve?: boolean
  preview?: boolean
}

export function IconTile({
  host,
  choice,
  colorHosts = [],
  reserve,
  preview,
  size = 24,
  className,
}: TileProps) {
  const { colorVision, resolvedTheme } = useTheme()
  const [broken, setBroken] = useState<string>()
  const key = hostKey(host)
  const src = choice && logoUrl(choice, resolvedTheme)
  const image = src !== broken ? src : undefined
  useLayoutEffect(() => {
    if (reserve && !image && key) reserveHostColor(key, colorHosts)
  }, [reserve, image, key, colorHosts])
  if (!key) return null
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-flex shrink-0 items-center justify-center align-middle font-sans font-semibold leading-none ring-1 ring-inset",
        image
          ? "bg-muted ring-border"
          : cn(hostColor(key, colorHosts, preview)[colorVision], "ring-current/20"),
        className,
      )}
      style={{ height: size, width: size, borderRadius: size * 0.26, fontSize: size * 0.52 }}
    >
      {image ? (
        <img
          className="size-[84%] object-contain"
          alt=""
          src={image}
          onError={() => setBroken(image)}
        />
      ) : (
        <HostInitial character={customInitial(choice) ?? generatedInitial(key)} />
      )}
    </span>
  )
}
