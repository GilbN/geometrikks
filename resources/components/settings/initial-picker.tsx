import { useState } from "react"
import { Check, ChevronDown } from "lucide-react"
import { HostIcon, HostInitial, IconTile } from "@/components/host-icon"
import { useHostIcons } from "@/components/host-icon-provider"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from "@/components/ui/dialog"
import { customInitial, INITIAL_CHARACTERS } from "@/lib/host-icons"
import { useOverlayEntry } from "@/lib/overlay-history"
import { cn } from "@/lib/utils"

export function InitialPicker({
  host,
  choice,
  revision,
  busy,
  onOpen,
  onPick,
  className,
}: {
  host: string
  choice?: string
  revision?: string
  busy: boolean
  onOpen: () => void
  onPick: (value: string | undefined, expectedRevision?: string) => void
  className: string
}) {
  const { colorHosts } = useHostIcons()
  const initial = customInitial(choice)
  // A refresh can change the assignment while the dialog is open.
  const [opening, setOpening] = useState<{ revision?: string }>()
  const close = () => setOpening(undefined)
  useOverlayEntry("host-initial", !!opening, close)
  function select(value?: string) {
    if (busy || !opening) return
    close()
    onPick(value, opening.revision)
  }
  return (
    <Dialog
      open={!!opening}
      onOpenChange={(open) => {
        if (!open) return close()
        if (busy) return
        onOpen()
        setOpening({ revision })
      }}
    >
      <DialogTrigger asChild>
        <button
          type="button"
          className={cn(
            className,
            "min-w-0 flex-1 gap-2 px-2 py-2.5 text-left text-[13px] font-medium aria-disabled:opacity-50 max-[22rem]:gap-1 max-[22rem]:px-1",
            (!choice || initial) && "border-primary bg-primary/10",
          )}
          aria-label="Choose initial"
          aria-disabled={busy}
          aria-description={
            initial ? "Custom initial " + initial : !choice ? "Generated initial" : undefined
          }
        >
          <IconTile
            host={host}
            choice={initial ? choice : undefined}
            colorHosts={colorHosts}
            size={30}
            preview
          />
          Initial
          <ChevronDown className="ml-auto size-4 shrink-0" />
        </button>
      </DialogTrigger>
      <DialogContent
        className="max-h-[calc(var(--app-height)-2rem)] max-w-[min(22rem,calc(100%-1rem))] gap-3 overflow-y-auto p-4 sm:max-w-[22rem] max-[22rem]:p-3"
        onKeyDown={(event) => {
          if (event.key === "Escape") event.stopPropagation()
          const character = event.key.normalize().toUpperCase()
          // Option and AltGr can produce Æ, Ø and Å on non-Nordic keyboards.
          const typedLetter =
            (event.altKey || event.getModifierState("AltGraph")) && /^[ÆØÅ]$/.test(character)
          if (
            !event.nativeEvent.isComposing &&
            !event.metaKey &&
            (typedLetter || (!event.ctrlKey && !event.altKey)) &&
            INITIAL_CHARACTERS.includes(character)
          ) {
            const button = event.currentTarget.querySelector<HTMLButtonElement>(
              `button[value="${character}"]`,
            )
            if (button) {
              event.preventDefault()
              button.focus()
            }
          }
        }}
      >
        <DialogHeader className="min-w-0 gap-1 pr-7 text-left">
          <DialogTitle>Choose initial</DialogTitle>
          <DialogDescription className="wrap-anywhere">{host}</DialogDescription>
        </DialogHeader>
        <Button
          variant="outline"
          className="h-12 justify-start gap-2 aria-pressed:border-primary! aria-pressed:bg-primary/10!"
          aria-pressed={!choice}
          onClick={() => select()}
        >
          <HostIcon host={host} size={28} preview />
          Generated initial
          {!choice && <Check className="ml-auto text-primary" />}
        </Button>
        <div className="grid grid-cols-6 gap-1.5">
          {INITIAL_CHARACTERS.map((character) => (
            <Button
              key={character}
              value={character}
              variant="outline"
              className="relative h-11 px-0 text-base tabular-nums aria-pressed:border-primary! aria-pressed:bg-primary/10! aria-pressed:text-primary"
              aria-pressed={initial === character}
              onClick={() => select("initial:" + character)}
            >
              <HostInitial character={character} />
              {initial === character && <Check className="absolute top-0.5 right-0.5 size-3" />}
            </Button>
          ))}
        </div>
      </DialogContent>
    </Dialog>
  )
}
