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
import { PANEL_TITLE } from "@/lib/typography"

export function UploadedIcons({
  uploads,
  host,
  choice,
  onPick,
  onDelete,
  busy,
}: {
  uploads: IconUploadView[]
  host?: string
  choice?: string
  onPick?: (id: string) => void
  onDelete: (upload: IconUploadView, trigger: HTMLButtonElement) => void
  busy: boolean
}) {
  const [limit, setLimit] = useState(6)
  const { choices } = useHostIcons()
  const counts = new Map<string, number>()
  for (const value of choices.values()) counts.set(value, (counts.get(value) ?? 0) + 1)
  const filenames = new Map<string, number>()
  for (const { filename } of uploads) filenames.set(filename, (filenames.get(filename) ?? 0) + 1)
  if (!uploads.length) return null
  return (
    <section className="min-w-0 space-y-2" aria-label="Uploaded icons">
      <div className="flex items-center gap-2">
        <h3 className={PANEL_TITLE}>Uploaded icons</h3>
        <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs">{uploads.length}</span>
      </div>
      <div className="max-h-48 overflow-y-auto rounded-lg border divide-y">
        {uploads.slice(0, limit).map((upload) => {
          const id = "upload:" + upload.id
          const count = counts.get(id) ?? 0
          const usage = count === 0 ? "Unused" : count === 1 ? "1 host" : count + " hosts"
          const suffix = filenames.get(upload.filename)! > 1 ? " · " + upload.id.slice(0, 8) : ""
          const label = (
            <>
              <IconTile host={upload.filename} choice={id} size={30} />
              <span className="min-w-0 flex-1">
                <span className="block text-[13px] font-medium wrap-anywhere">
                  {upload.filename}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {usage}
                  {suffix}
                </span>
              </span>
              {choice === id && <Check className="size-4 shrink-0 text-primary" />}
            </>
          )
          return (
            <div className="flex min-w-0 items-center gap-1 pr-1" key={upload.id}>
              {host && onPick ? (
                <button
                  type="button"
                  className="flex min-w-0 flex-1 items-center gap-2 p-2 text-left hover:bg-muted focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring aria-pressed:bg-primary/10"
                  aria-label={`Use ${upload.filename} for ${host}${suffix}`}
                  aria-description={usage}
                  aria-pressed={choice === id}
                  onClick={() => onPick(id)}
                >
                  {label}
                </button>
              ) : (
                <div className="flex flex-1 min-w-0 items-center gap-2 p-2">{label}</div>
              )}
              <Button
                type="button"
                variant="ghost"
                size="icon"
                className="size-10 shrink-0 text-muted-foreground hover:text-destructive"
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
        {uploads.length > limit && (
          <Button variant="ghost" onClick={() => setLimit(limit + 12)}>
            Show more uploads
          </Button>
        )}
      </div>
    </section>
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
