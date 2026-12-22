import { useState, useRef, useMemo } from "react"
import { Check, Trash2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useHostIcons } from "@/components/host-icon-provider"
import { IconTile } from "@/components/host-icon"
import type { IconUploadView } from "@/generated/api/types.gen"
import { useIconUploads, useDeleteIconUpload } from "@/lib/queries"
import { useOverlayEntry } from "@/lib/overlay-history"
import { useRecordWhileClosing } from "@/components/data/detail-sheet"
import { ErrorBanner } from "@/components/error-banner"
import {
  AlertDialog,
  AlertDialogContent,
  AlertDialogCancel,
  AlertDialogTitle,
  AlertDialogHeader,
  AlertDialogDescription,
  AlertDialogFooter,
} from "@/components/ui/alert-dialog"
import { cn } from "@/lib/utils"
import { PANEL_TITLE } from "@/lib/typography"
import { PaginationFooter } from "@/components/ui/pagination-footer"
import type { useIconGrid } from "./use-icon-grid"

export function UploadedIcons({
  uploads,
  grid,
  host,
  choice,
  onPick,
  onDelete,
  busy,
}: {
  uploads: IconUploadView[]
  grid: ReturnType<typeof useIconGrid>
  host?: string
  choice?: string
  onPick?: (id: string) => void
  onDelete: (upload: IconUploadView, trigger: HTMLButtonElement) => void
  busy: boolean
}) {
  const { choices } = useHostIcons()
  const counts = new Map<string, number>()
  for (const value of choices.values()) counts.set(value, (counts.get(value) ?? 0) + 1)
  const filenames = new Map<string, number>()
  for (const { filename } of uploads) filenames.set(filename, (filenames.get(filename) ?? 0) + 1)
  if (!uploads.length) return null
  return (
    <div className="min-w-0 space-y-2">
      {!host && (
        <h3 className={PANEL_TITLE}>
          Custom uploads{" "}
          <span className="text-xs font-normal text-muted-foreground">{uploads.length}</span>
        </h3>
      )}
      <div
        ref={grid.ref}
        role="group"
        aria-label="Custom uploads"
        className="grid grid-cols-[repeat(auto-fill,minmax(max(var(--tile-width),18%),1fr))] gap-1.5 [--tile-width:5rem] phone:gap-1 phone:[--tile-width:6rem] pointer-coarse:[--tile-width:6rem]"
      >
        {uploads.slice(grid.start, grid.end).map((upload) => {
          const id = "upload:" + upload.id
          const count = counts.get(id) ?? 0
          const usage = count === 0 ? "Unused" : count === 1 ? "1 host" : count + " hosts"
          const suffix = filenames.get(upload.filename)! > 1 ? " · " + upload.id.slice(0, 8) : ""
          const extension = upload.filename.lastIndexOf(".")
          const label = (
            <>
              <IconTile
                host={upload.filename}
                choice={id}
                size={28}
                className="pointer-coarse:@max-[7rem]:mr-4"
              />
              <span className="line-clamp-2 pointer-coarse:line-clamp-none max-w-full text-xs @max-[6.75rem]:text-[11px] font-medium leading-tight wrap-anywhere text-balance">
                {extension > 0 ? (
                  <>
                    {upload.filename.slice(0, extension)}
                    <wbr />
                    {upload.filename.slice(extension)}
                  </>
                ) : (
                  upload.filename
                )}
              </span>
              <span className="max-w-full text-[11px] leading-tight text-muted-foreground wrap-anywhere">
                {usage}
                {suffix}
              </span>
              {choice === id && (
                <Check className="absolute top-1.5 left-1.5 size-3.5 rounded-full bg-primary p-0.5 text-primary-foreground" />
              )}
            </>
          )
          const tile =
            "flex w-full flex-col items-center gap-0.5 rounded-lg border bg-muted/40 px-1 pt-2 pb-1 text-center"
          return (
            <div className="@container relative grid min-h-[5.625rem] min-w-0" key={upload.id}>
              {host && onPick ? (
                <button
                  type="button"
                  className={cn(
                    tile,
                    "hover:border-primary/70 focus-visible:outline-2 focus-visible:outline-ring aria-pressed:border-primary aria-pressed:bg-primary/10",
                  )}
                  title={upload.filename + suffix}
                  aria-label={`Use ${upload.filename} for ${host}${suffix}`}
                  aria-description={usage}
                  aria-pressed={choice === id}
                  onClick={() => onPick(id)}
                >
                  {label}
                </button>
              ) : (
                <div className={tile} title={upload.filename + suffix}>
                  {label}
                </div>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                className="absolute top-0 right-0 size-7 text-muted-foreground hover:text-destructive"
                aria-label={`Delete ${upload.filename}${suffix}`}
                aria-description={usage}
                disabled={busy}
                onClick={(event) => onDelete(upload, event.currentTarget)}
              >
                <Trash2 />
              </Button>
            </div>
          )
        })}
      </div>
      {grid.footer.pageCount > 1 && (
        <PaginationFooter
          {...grid.footer}
          summary={`${uploads.length} uploads`}
          label="Custom upload pages"
          className="gap-y-0 p-0 [&>nav]:grow [&>nav]:basis-60"
        />
      )}
    </div>
  )
}

type Removal = { upload: IconUploadView; hosts: string[]; expectedRevisions: string[] }

export function useUploadLibrary() {
  const { choices, revisions } = useHostIcons()
  const query = useIconUploads()
  const names = useMemo(
    () => new Map(query.data?.map((upload) => ["upload:" + upload.id, upload.filename])),
    [query.data],
  )
  const [removal, setRemoval] = useState<Removal>()
  const trigger = useRef<HTMLButtonElement | null>(null)
  const deletion = useDeleteIconUpload()
  function confirm(upload: IconUploadView, button: HTMLButtonElement) {
    const hosts = [...choices]
      .filter(([, choice]) => choice === "upload:" + upload.id)
      .map(([host]) => host)
    trigger.current = button
    deletion.reset()
    setRemoval({ upload, hosts, expectedRevisions: hosts.map((host) => revisions.get(host)!) })
  }
  function close() {
    setRemoval(undefined)
    if (!deletion.isPending) deletion.reset()
  }
  useOverlayEntry("delete-uploaded-icon", !!removal, close)
  return {
    uploads: query.data ?? [],
    names,
    confirm,
    query,
    removal,
    trigger,
    deletion,
    close,
  }
}

export type UploadLibrary = ReturnType<typeof useUploadLibrary>

export function UploadError({ library }: { library: UploadLibrary }) {
  if (!library.query.isError) return null
  return (
    <div className="space-y-2">
      <ErrorBanner title="Could not load uploaded icons." />
      <Button onClick={() => void library.query.refetch()}>Retry uploads</Button>
    </div>
  )
}

export function DeleteUploadDialog({
  library,
  focusSearch,
}: {
  library: UploadLibrary
  focusSearch: () => void
}) {
  const { removal, trigger, deletion, close } = library
  const shown = useRecordWhileClosing(removal, !!removal)
  const reason = deletion.error
  const status =
    reason && typeof reason === "object" && "status_code" in reason ? reason.status_code : undefined
  const changed = status === 409 || status === 404
  return (
    <AlertDialog
      open={!!removal}
      onOpenChange={(open) => {
        if (!open && !deletion.isPending) close()
      }}
    >
      <AlertDialogContent
        className="max-h-[85vh] overflow-y-auto gap-4 p-5"
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (trigger.current?.isConnected && !trigger.current.disabled) trigger.current.focus()
          else focusSearch()
        }}
      >
        <AlertDialogHeader className="min-w-0">
          <AlertDialogTitle className="min-w-0 wrap-anywhere">
            Delete {shown?.upload.filename}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            This removes the icon for everyone. You can’t undo this.
            {shown?.hosts.length ? " These hosts will use initials." : ""}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {shown && shown.hosts.length > 0 && (
          <ul className="max-h-36 overflow-y-auto rounded-lg border p-3 text-sm">
            {shown.hosts.map((host) => (
              <li key={host} className="wrap-anywhere">
                {host}
              </li>
            ))}
          </ul>
        )}
        {reason && (
          <ErrorBanner
            title={
              status === 404
                ? "Someone already deleted this icon."
                : status === 409
                  ? "The hosts using this icon changed. Close this dialog and check the list again."
                  : "Could not delete the icon. Try again."
            }
          />
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={deletion.isPending}>
            {changed ? "Close" : "Cancel"}
          </AlertDialogCancel>
          {!changed && (
            <Button
              variant="destructive"
              disabled={deletion.isPending}
              onClick={() => {
                if (!removal) return
                deletion.mutate(
                  { uploadId: removal.upload.id, expectedRevisions: removal.expectedRevisions },
                  { onSuccess: close },
                )
              }}
            >
              {deletion.isPending ? "Deleting…" : "Delete icon"}
            </Button>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
