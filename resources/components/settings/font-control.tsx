import { useId, type ReactNode } from "react"
import { RunrLabel } from "@/components/brand/runr-label"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import type { DisplayFont } from "@/lib/theme"
import { cn } from "@/lib/utils"

export function FontControl({
  label,
  sample,
  value,
  onChange,
}: {
  label: string
  sample: ReactNode
  value: DisplayFont
  onChange: (font: DisplayFont) => void
}) {
  const id = useId()
  const runr = value === "runr" && typeof sample === "string"
  return (
    <Label htmlFor={id} className="min-h-13 cursor-pointer px-4 py-2 leading-5">
      {label}
      <span
        aria-hidden="true"
        className={cn(
          "ml-auto mr-4 shrink-0 text-foreground/80 phone:mr-1",
          typeof sample !== "string" && "flex items-center gap-1.5",
          runr &&
            "font-runr text-lg leading-5 font-normal tracking-wider uppercase max-[22rem]:text-base",
        )}
      >
        {runr ? <RunrLabel label={sample} /> : sample}
      </span>
      <Switch
        id={id}
        aria-label={`Use Runr for ${label.toLowerCase()}`}
        aria-description="Off uses Inter."
        checked={value === "runr"}
        onCheckedChange={(checked) => onChange(checked ? "runr" : "inter")}
      />
    </Label>
  )
}
