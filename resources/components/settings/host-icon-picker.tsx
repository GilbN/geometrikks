import { useLayoutEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Check, ChevronLeft, Search, Upload } from "lucide-react"
import { ErrorBanner } from "@/components/error-banner"
import { HostIcon } from "@/components/host-icon"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { usePhoneLayout } from "@/hooks/use-phone-map"
import { fetchCatalog, findLogos, iconName, matchesUpload } from "@/lib/host-icon-catalog"
import { isLogoId, logoUrl } from "@/lib/host-icons"
import { readUpload } from "@/lib/host-icon-upload"
import { PANEL_TITLE } from "@/lib/typography"
import { cn } from "@/lib/utils"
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

const DEFAULT_PAGE_SIZE = 20

function useLogoPageSize(grid: HTMLDivElement | null) {
  const phone = usePhoneLayout()
  const [size, setSize] = useState(DEFAULT_PAGE_SIZE)
  useLayoutEffect(() => {
    const main = grid?.closest("main")
    const card = grid?.closest("section")
    if (!phone || !grid || !main || !card) return

    const measure = () => {
      const first = grid.firstElementChild
      if (!first) return
      const style = getComputedStyle(grid)
      const columns = style.gridTemplateColumns.split(" ").length
      const gap = parseFloat(style.rowGap)
      const tile = parseFloat(getComputedStyle(first).minHeight)
      // Count only the space outside the grid so one extra row cannot shrink the next measurement.
      const available =
        main.getBoundingClientRect().bottom - parseFloat(getComputedStyle(main).paddingBottom)
      const otherContent = card.getBoundingClientRect().bottom + main.scrollTop - grid.offsetHeight
      const rows = Math.floor((available - otherContent + gap) / (tile + gap))
      setSize(
        tile > 0 && Number.isFinite(rows)
          ? Math.max(DEFAULT_PAGE_SIZE, rows * columns)
          : DEFAULT_PAGE_SIZE,
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(main)
    observer.observe(card)
    return () => observer.disconnect()
  }, [phone, grid])
  return phone ? size : DEFAULT_PAGE_SIZE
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
  onPick: (value: string | undefined, expectedRevision?: string, filename?: string) => void
  back?: () => void
}) {
  const catalog = useQuery({
    queryKey: ["host-icon-catalog"],
    queryFn: fetchCatalog,
    retry: false,
    staleTime: Infinity,
  })
  const [search, setSearch] = useState("")
  const [grid, setGrid] = useState<HTMLDivElement | null>(null)
  const pageSize = useLogoPageSize(grid)
  const [offset, setOffset] = useState(0)
  const page = Math.floor(offset / pageSize)
  const start = page * pageSize
  const [failed, setFailed] = useState(false)
  const [error, setError] = useState("")
  const input = useRef<HTMLInputElement>(null)
  const pending = useRef(0)
  const uploadRevision = useRef<string | undefined>(undefined)
  const uploads = library.uploads.filter((upload) => matchesUpload(upload.filename, search))
  const selectedIndex = uploads.findIndex((entry) => "upload:" + entry.id === choice)
  if (selectedIndex > 0) uploads.unshift(...uploads.splice(selectedIndex, 1))
  const results = findLogos(catalog.data ?? [], search)
  const upload = choice && !isLogoId(choice)
  function pick(value?: string) {
    pending.current++
    setError("")
    onPick(value, revision)
  }
  async function uploadFile(file: File) {
    const attempt = ++pending.current
    const expected = uploadRevision.current
    try {
      const icon = await readUpload(file)
      if (input.current && attempt === pending.current) {
        setError("")
        onPick(icon, expected, file.name)
      }
    } catch (reason) {
      if (input.current && attempt === pending.current)
        setError(reason instanceof Error ? reason.message : "Could not read this image.")
    }
  }
  return (
    <section
      className="min-w-0 space-y-3 rounded-xl border bg-card p-4 phone:p-2"
      onKeyDown={(event) => {
        if (event.key === "Escape") back?.()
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
        <h2 className="min-w-0 font-semibold wrap-anywhere">
          {!back && <span className="font-normal text-muted-foreground">Icon for </span>}
          {host}
        </h2>
      </div>
      <div className="flex gap-2">
        <button
          type="button"
          className={cn(
            option,
            "min-w-0 flex-1 gap-2 px-2 py-2.5 text-left text-[13px] font-medium",
          )}
          aria-pressed={!choice}
          onClick={() => pick()}
        >
          <HostIcon host={host} size={30} preview />
          Generated initial
          {!choice && <Check className="ml-auto size-4 shrink-0 text-primary" />}
        </button>
        <input
          type="file"
          ref={input}
          hidden
          accept="image/png,image/jpeg,image/webp,.png,.jpg,.jpeg,.webp"
          onChange={(event) => {
            const file = event.target.files?.[0]
            event.target.value = ""
            if (file) void uploadFile(file)
          }}
        />
        <button
          type="button"
          aria-label="Upload image"
          className={cn(option, "gap-1.5 px-2 text-xs")}
          onClick={() => {
            // Polling can change the host revision while the file chooser is open.
            if (busy) return
            uploadRevision.current = revision
            input.current?.click()
          }}
        >
          <Upload className="size-4" />
          Upload
        </button>
      </div>
      {error && <ErrorBanner title={error} />}
      {failed && <ErrorBanner title="Some logos could not load. Reload to try again." />}
      <SearchBox
        label="Search logos"
        value={search}
        onChange={(value) => {
          setOffset(0)
          setSearch(value)
        }}
      />
      <UploadError library={library} />
      <UploadedIcons
        uploads={uploads}
        host={host}
        choice={choice}
        onPick={pick}
        onDelete={(upload, trigger) => {
          pending.current++
          library.confirm(upload, trigger)
        }}
        busy={busy}
      />
      {results.length > 0 && (
        <div className="flex items-center gap-2 pt-1">
          <h3 className={PANEL_TITLE}>App logos</h3>
          <span className="rounded-md bg-muted px-1.5 py-0.5 text-xs">{results.length}</span>
          {choice && !upload && (
            <span className="ml-auto min-w-0 truncate text-xs text-muted-foreground">
              {iconName(choice)}
            </span>
          )}
        </div>
      )}
      {catalog.isError ? (
        <>
          <ErrorBanner title="Could not load app logos." />
          <Button onClick={() => void catalog.refetch()}>Retry</Button>
        </>
      ) : catalog.isPending ? (
        <p>Loading logos…</p>
      ) : !results.length ? (
        uploads.length === 0 && library.query.isSuccess && <p>No logos match.</p>
      ) : (
        <div
          ref={setGrid}
          role="group"
          aria-label="App logos"
          className="grid grid-cols-5 gap-1.5 phone:grid-cols-4 phone:gap-1 max-[22rem]:grid-cols-3"
        >
          {results.slice(start, start + pageSize).map(({ id, name }) => (
            <LogoOption
              key={id}
              host={host}
              id={id}
              name={name}
              selected={choice === id}
              onPick={pick}
              onFailure={() => setFailed(true)}
            />
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <div className="flex-1 basis-24">
          <a
            href="https://dashboardicons.com/"
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex min-h-8 flex-wrap items-center content-center gap-x-1 underline underline-offset-2 hover:text-foreground pointer-coarse:min-h-10"
          >
            <span>Dashboard Icons</span>
            <span>by Homarr Labs</span>
          </a>
        </div>
        {results.length > pageSize && (
          <div className="ml-auto flex items-center gap-1">
            <Button
              size="sm"
              variant="ghost"
              disabled={!page}
              onClick={() => setOffset(start - pageSize)}
            >
              Previous
            </Button>
            {page + 1} / {Math.ceil(results.length / pageSize)}
            <Button
              size="sm"
              variant="ghost"
              disabled={start + pageSize >= results.length}
              onClick={() => setOffset(start + pageSize)}
            >
              Next
            </Button>
          </div>
        )}
      </div>
    </section>
  )
}

function LogoOption({
  host,
  id,
  name,
  selected,
  onPick,
  onFailure,
}: {
  host: string
  id: string
  name: string
  selected: boolean
  onPick: (id: string) => void
  onFailure: () => void
}) {
  const [loaded, setLoaded] = useState(false)
  return (
    <button
      type="button"
      title={name}
      aria-pressed={selected}
      aria-label={`Use ${name} for ${host}`}
      disabled={!loaded}
      onClick={() => onPick(id)}
      className={cn(
        option,
        "relative min-h-20 min-w-0 flex-col justify-center gap-1 px-1 py-2 text-xs phone:min-h-16 phone:text-[10px]",
      )}
    >
      <img
        src={logoUrl(id)}
        onLoad={() => setLoaded(true)}
        onError={onFailure}
        alt=""
        className="size-8 object-contain drop-shadow-[0_0_1px_#0007] dark:drop-shadow-[0_0_1px_#fff8] phone:size-6"
      />
      <span className="max-w-full leading-tight wrap-anywhere">{name}</span>
      {selected && (
        <Check className="absolute right-1 top-1 size-3.5 rounded-full bg-primary p-0.5 text-primary-foreground" />
      )}
    </button>
  )
}
