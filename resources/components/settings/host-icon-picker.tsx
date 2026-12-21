import { useLayoutEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Check, ChevronLeft, ImageOff, Link2, Search, Upload } from "lucide-react"
import { ErrorBanner } from "@/components/error-banner"
import { useTheme } from "@/components/theme-provider"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { PaginationFooter } from "@/components/ui/pagination-footer"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { fetchCatalog, findLogos, iconName, matchesUpload } from "@/lib/host-icon-catalog"
import { isLogoId, logoUrl, sameIcon } from "@/lib/host-icons"
import { readUpload } from "@/lib/host-icon-upload"
import { cn } from "@/lib/utils"
import { InitialPicker } from "./initial-picker"
import { useIconGrid } from "./use-icon-grid"
import { UploadedIcons, UploadError, type UploadLibrary } from "./uploaded-icons"

export function SearchBox({
  label,
  value,
  onChange,
}: {
  label: string
  value: string
  onChange: (value: string) => void
}) {
  return (
    <div className="relative">
      <Search
        aria-hidden
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
      />
      <Input
        type="search"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        className="h-10 pl-9"
        aria-label={label}
        placeholder={label}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.stopPropagation()
            onChange("")
          }
        }}
      />
    </div>
  )
}

const option =
  "flex items-center rounded-lg border border-border bg-muted/40 hover:border-primary/70 aria-pressed:border-primary aria-pressed:bg-primary/10 focus-visible:outline-2 focus-visible:outline-ring"
export function HostIconPicker({
  host,
  choice,
  onPick,
  revision,
  back,
  library,
  busy,
}: {
  library: UploadLibrary
  busy: boolean
  host: string
  choice?: string
  revision?: string
  onPick: (
    value: string | undefined,
    expectedRevision?: string,
    upload?: { filename?: string; onSaved: (id: string) => void },
  ) => void
  back?: () => void
}) {
  const catalog = useQuery({
    queryKey: ["host-icon-catalog"],
    queryFn: fetchCatalog,
    retry: false,
    staleTime: Infinity,
  })
  const [tab, setTab] = useState(choice?.startsWith("upload:") ? "uploads" : "apps")
  // Pin the opening choice so picking a tile on a later page doesn't move it out of focus.
  const [pinned, setPinned] = useState(choice?.startsWith("upload:") ? choice : undefined)
  const [search, setSearch] = useState("")
  const { resolvedTheme } = useTheme()
  const [error, setError] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef<AbortController | null>(null)
  const [link, setLink] = useState<string | null>(null)
  const [importing, setImporting] = useState(false)
  const linkForm = useRef<HTMLFormElement>(null)
  const linkButton = useRef<HTMLButtonElement>(null)
  const uploadRevision = useRef<string | undefined>(undefined)
  const uploads = library.uploads.filter((upload) => matchesUpload(upload.filename, search))
  const selectedIndex = uploads.findIndex((entry) => "upload:" + entry.id === pinned)
  if (selectedIndex > 0) uploads.unshift(...uploads.splice(selectedIndex, 1))
  const results = findLogos(catalog.data ?? [], search)
  const logos = useIconGrid(results.length)
  const custom = useIconGrid(uploads.length)
  const loadingUpload =
    library.query.isFetching && pinned && choice === pinned && !library.names.has(pinned)

  function cancelUpload() {
    pending.current?.abort()
    pending.current = null
    setImporting(false)
    setError("")
  }
  useLayoutEffect(() => {
    if (busy && pending.current) cancelUpload()
    return () => pending.current?.abort()
  }, [busy])

  function closeLink() {
    cancelUpload()
    setLink(null)
    linkButton.current?.focus()
  }
  function pick(value?: string) {
    cancelUpload()
    setLink(null)
    onPick(value, revision)
  }
  async function uploadImage(source: File | string, expected?: string) {
    cancelUpload()
    const controller = new AbortController()
    pending.current = controller
    setImporting(typeof source === "string")
    try {
      const icon = await readUpload(source, controller.signal)
      if (controller.signal.aborted) return
      if (typeof source === "string") {
        setLink(null)
        if (linkForm.current?.contains(document.activeElement)) linkButton.current?.focus()
      }
      onPick(icon, expected, {
        filename: typeof source === "string" ? undefined : source.name,
        onSaved(id) {
          setPinned("upload:" + id)
          setSearch("")
          logos.footer.onPageChange(1)
          custom.footer.onPageChange(1)
          setTab("uploads")
        },
      })
    } catch (reason) {
      if (!controller.signal.aborted)
        setError(
          reason instanceof Error && !(reason instanceof DOMException)
            ? reason.message
            : "Could not read this image.",
        )
    } finally {
      if (!controller.signal.aborted) {
        pending.current = null
        setImporting(false)
      }
    }
  }
  return (
    <section
      data-icon-column=""
      className="min-w-0 space-y-3 rounded-xl border bg-card p-4 phone:p-2 [@media(max-height:50rem)]:space-y-2 [@media(max-height:50rem)]:py-2"
      onKeyDown={(event) => {
        if (event.key !== "Escape") return
        if (link === null) back?.()
        else {
          event.stopPropagation()
          closeLink()
        }
      }}
    >
      <div className="flex items-center gap-2 text-sm">
        {back ? (
          <Button
            variant="ghost"
            className="px-1 text-primary"
            onClick={back}
            aria-label="Back to hosts"
          >
            <ChevronLeft />
            Hosts
          </Button>
        ) : null}
        <h2 className="min-w-0 flex-1 font-semibold wrap-anywhere">
          {!back && <span className="font-normal text-muted-foreground">Icon for </span>}
          {host}
        </h2>
        <span
          className={cn(
            "max-w-[40%] shrink-0 truncate text-right text-xs text-muted-foreground",
            back ? "empty:hidden" : "w-44",
          )}
        >
          {choice && isLogoId(choice) ? iconName(choice) : null}
        </span>
      </div>
      <div className="flex gap-2 max-[22rem]:gap-1">
        <InitialPicker
          className={option}
          host={host}
          choice={choice}
          revision={revision}
          busy={busy}
          onOpen={() => {
            cancelUpload()
            setLink(null)
          }}
          onPick={onPick}
        />
        <input
          type="file"
          ref={input}
          hidden
          accept="image/png,image/jpeg,image/webp,image/svg+xml,.png,.jpg,.jpeg,.webp,.svg"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ""
            if (file) void uploadImage(file, uploadRevision.current)
          }}
        />
        <button
          type="button"
          aria-label="Upload image"
          aria-disabled={busy}
          className={cn(option, "gap-1.5 px-2 text-xs aria-disabled:opacity-50")}
          onClick={() => {
            if (busy) return
            // Polling can change the host revision while the file chooser is open.
            cancelUpload()
            setLink(null)
            uploadRevision.current = revision
            input.current?.click()
          }}
        >
          <Upload className="size-4 max-[22rem]:hidden" />
          Upload
        </button>
        <button
          ref={linkButton}
          type="button"
          className={cn(
            option,
            "gap-1.5 px-2 text-xs aria-expanded:border-primary aria-expanded:text-primary",
          )}
          aria-expanded={link !== null}
          onClick={() => {
            cancelUpload()
            setLink(link === null ? "" : null)
          }}
        >
          <Link2 className="size-4 max-[22rem]:hidden" />
          {importing ? "Cancel" : "From URL"}
        </button>
      </div>
      {link !== null && (
        <form
          ref={linkForm}
          className="space-y-2"
          noValidate
          onSubmit={(event) => {
            event.preventDefault()
            if (!busy && !importing && link.trim()) void uploadImage(link.trim(), revision)
          }}
        >
          <div className="flex gap-2">
            <Input
              type="url"
              aria-label="Image URL"
              placeholder="https://example.org/icon.svg"
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              autoFocus
              value={link}
              readOnly={importing}
              onChange={(event) => {
                setError("")
                setLink(event.target.value)
              }}
            />
            <Button
              type="submit"
              disabled={busy || !link.trim()}
              aria-disabled={importing}
              className="aria-disabled:opacity-50"
            >
              Import
            </Button>
          </div>
          <p className="text-xs text-muted-foreground" role="status">
            {importing
              ? "Downloading image…"
              : "Use a direct image link. GeoMetrikks saves a copy."}
          </p>
        </form>
      )}
      {error && <ErrorBanner title={error} />}
      <SearchBox
        label="Search logos"
        value={search}
        onChange={(value) => {
          logos.footer.onPageChange(1)
          custom.footer.onPageChange(1)
          setSearch(value)
        }}
      />
      <Tabs value={tab} onValueChange={setTab} className="gap-3 phone:gap-2">
        <TabsList aria-label="Icon source" className="w-full">
          <TabsTrigger value="apps" className="phone:px-1 phone:text-xs">
            App logos
            {catalog.isSuccess && (
              <span className="text-xs text-muted-foreground tabular-nums">{results.length}</span>
            )}
          </TabsTrigger>
          <TabsTrigger value="uploads" className="phone:px-1 phone:text-xs">
            Custom uploads
            {library.query.isSuccess && !loadingUpload && (
              <span className="text-xs text-muted-foreground tabular-nums">{uploads.length}</span>
            )}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="uploads" className="space-y-2">
          <UploadError library={library} />
          {library.query.isPending || loadingUpload ? (
            <p className="text-muted-foreground">Loading uploads…</p>
          ) : !uploads.length && (library.query.isSuccess || library.uploads.length > 0) ? (
            <p className="text-muted-foreground">
              {library.uploads.length
                ? "No uploads match."
                : "No uploaded icons yet. Choose Upload or From URL to add one."}
            </p>
          ) : (
            <UploadedIcons
              grid={custom}
              uploads={uploads}
              host={host}
              choice={choice}
              onPick={pick}
              onDelete={(upload, trigger) => {
                cancelUpload()
                library.confirm(upload, trigger)
              }}
              busy={busy}
            />
          )}
        </TabsContent>
        <TabsContent value="apps" className="space-y-3 phone:space-y-1">
          {catalog.isError ? (
            <>
              <ErrorBanner title="Could not load app logos." />
              <Button onClick={() => void catalog.refetch()}>Retry</Button>
            </>
          ) : catalog.isPending ? (
            <p>Loading logos…</p>
          ) : !results.length ? (
            <p className="text-muted-foreground">No logos match.</p>
          ) : (
            <div
              ref={logos.ref}
              role="group"
              aria-label="App logos"
              className="grid grid-cols-5 gap-1.5 phone:grid-cols-4 phone:gap-1 phone:max-[22rem]:grid-cols-3"
            >
              {results.slice(logos.start, logos.end).map(({ id, name }) => (
                <LogoOption
                  key={id}
                  host={host}
                  id={id}
                  name={name}
                  src={logoUrl(id, resolvedTheme)}
                  selected={sameIcon(choice, id)}
                  onPick={pick}
                />
              ))}
            </div>
          )}
          {logos.footer.pageCount > 1 ? (
            <PaginationFooter
              {...logos.footer}
              label="App logo pages"
              className="gap-y-0 p-0 [&>nav]:grow [&>nav]:basis-60"
              summary={<DashboardIconsCredit />}
            />
          ) : (
            <DashboardIconsCredit />
          )}
        </TabsContent>
      </Tabs>
    </section>
  )
}

function DashboardIconsCredit() {
  return (
    <a
      href="https://dashboardicons.com/"
      target="_blank"
      rel="noopener noreferrer"
      className="inline-flex min-h-8 pointer-coarse:min-h-10 items-center text-xs whitespace-normal text-muted-foreground underline underline-offset-2 hover:text-foreground"
    >
      Dashboard Icons by Homarr Labs
    </a>
  )
}

function LogoOption({
  host,
  id,
  src,
  name,
  selected,
  onPick,
}: {
  host: string
  id: string
  src: string | undefined
  name: string
  selected: boolean
  onPick: (id: string) => void
}) {
  // A banner can push the failed row off the page, hide itself and repeat.
  const [result, setResult] = useState<{ src: string | undefined; loaded: boolean }>()
  const loaded = result?.src === src ? result?.loaded : undefined
  const failure = loaded === false ? "Logo unavailable. Reload to try again." : undefined
  return (
    <button
      type="button"
      title={failure ?? name}
      aria-pressed={selected}
      aria-label={`Use ${name} for ${host}`}
      aria-description={failure}
      disabled={!loaded}
      onClick={() => onPick(id)}
      className={cn(
        option,
        "relative min-h-20 min-w-0 flex-col justify-center gap-1 px-1 py-1.5 text-xs phone:min-h-14 phone:gap-0.5 phone:py-1 phone:text-[10px]",
      )}
    >
      <img
        key={src}
        src={src}
        onLoad={() => setResult({ src, loaded: true })}
        onError={() => setResult({ src, loaded: false })}
        hidden={!!failure}
        alt=""
        className="size-8 object-contain phone:size-6"
      />
      {failure && <ImageOff aria-hidden className="size-8 text-muted-foreground phone:size-6" />}
      <span className="max-w-full leading-tight wrap-anywhere pointer-fine:line-clamp-2">
        {name}
      </span>
      {selected && (
        <Check className="absolute right-1 top-1 size-3.5 rounded-full bg-primary p-0.5 text-primary-foreground" />
      )}
    </button>
  )
}
