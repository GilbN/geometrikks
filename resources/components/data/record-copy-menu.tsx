import { Copy, EllipsisVertical } from "lucide-react"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { formatRecord, type CopyField } from "@/lib/copy-rows"
import { copyWithToast } from "@/lib/copy-with-toast"

export function recordCopies<Row>(fields: readonly CopyField<Row>[], row: Row) {
  return (["JSON", "Markdown"] as const).map((format) => ({
    key: format,
    label: "Copy as " + format,
    icon: <Copy />,
    run: (source: HTMLElement) =>
      void copyWithToast(formatRecord(fields, row, format), "Copied as " + format, source),
  }))
}

export function RecordCopyMenu({
  actions,
}: {
  actions: readonly {
    key: string
    label: string
    icon: React.ReactNode
    run: (source: HTMLElement) => void
  }[]
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="icon-lg" title="More actions" aria-label="More actions">
          <EllipsisVertical />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" side="top" collisionPadding={8} className="w-auto">
        {actions.map((action) => (
          <DropdownMenuItem
            key={action.key}
            onSelect={(event) => action.run(event.currentTarget as HTMLElement)}
          >
            {action.icon}
            {action.label}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
