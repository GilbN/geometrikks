import { useId } from "react"
import { Label } from "@/components/ui/label"
import { Switch } from "@/components/ui/switch"
import type { DisplayFont } from "@/lib/theme"

export function FontControl({
  label,
  value,
  onChange,
}: {
  label: string
  value: DisplayFont
  onChange: (font: DisplayFont) => void
}) {
  const id = useId()
  return (
    <Label htmlFor={id} className="cursor-pointer justify-between px-4 py-4 leading-5">
      {label}
      <Switch
        id={id}
        aria-description="Off uses Inter."
        checked={value === "runr"}
        onCheckedChange={(checked) => onChange(checked ? "runr" : "inter")}
      />
    </Label>
  )
}
