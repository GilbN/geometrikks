# GeoMetrikks agent guide

GeoMetrikks reads reverse-proxy access logs, geolocates each request with
MaxMind GeoLite2, and serves a live map, log browsers and traffic analytics.
It also integrates CrowdSec, AbuseIPDB and Spamhaus DROP, supports OIDC login
and API keys, and has a multi-source mode where agents on other hosts report
to one head. There is also a Chrome extension. Litestar on Python 3.13, a
React 19 SPA, TimescaleDB with PostGIS.

This file is for coding agents. Most of it is traps that cost someone an
afternoon. For inventories (domain areas, settings prefixes, scheduler jobs,
pages, themes) read the code: `geometrikks/server/routes.py`,
`geometrikks/config/settings.py`, `geometrikks/server/scheduler.py`,
`resources/routes/`, `resources/themes/README.md`.

Longer guides in the repo:

- `site/content/docs/next/contribute/development.mdx` covers dev setup and
  tests.
- `site/content/docs/next/contribute/api-conventions.mdx` covers wire
  casing, error codes and operation IDs. Read it before you add an endpoint.
- `site/README.md` covers the docs site and the docs release step.
- `migrations/README` covers Alembic.
- `tests/seed/README.md` covers seeding a dev database.
- `tests/screenshots/README.md` covers retaking the docs screenshots.

## Layout

- `geometrikks/` is the backend. `server/` holds the app factory, lifespans,
  auth, the scheduler and the TimescaleDB setup. `domain/<area>/` holds the
  API features, `services/` the log parser, ingestion, GeoIP, CrowdSec, OIDC
  and importers, and `lib/` the helpers shared between them.
- A domain package has `controllers.py` or a `controllers/` package,
  `models.py`, `repositories.py`, `service.py` or `services.py`,
  `schemas.py` or `dtos.py`, and `dependencies.py`. Controllers declare only
  their own path segment. `server/routes.py` mounts them under `/api/v1`.
- `resources/` is the React SPA (`@/` maps to it), `extension/` the Chrome
  extension, `site/` the docs site, `migrations/` Alembic, `dev/` the
  multi-source test stack, and `scripts/` the generators and the weekly data
  refreshers.

## Commands

`uv` for Python, `bun` for JS.

```bash
uv sync && bun install && cp .env.example .env   # then set APP_ADMIN_PASSWORD

# Dev database, then the app on :8000. Set VITE_DEV_MODE=true in .env for
# the UI with hot reload, or run `bun run build` once.
docker compose -f docker-compose.dev.yml up -d timescale_db
uv run litestar --app geometrikks.server.core:create_app run --debug

# Multi-source stack: head :8000, agents :8001-8004, own DB :5433, log injector.
# Create nginx_logs/ first, or Docker makes it root-owned and the injector fails.
docker compose -f dev/docker-compose.agents.yml --env-file .env up --build
touch dev/inject-logs.stop   # stop the injector

# Backend checks, same as CI
uv run ruff check
uv run ty check geometrikks tests          # ty, not mypy; always include tests/
uv run pytest --ignore=tests/integration   # unit tests
uv run pytest tests/integration            # needs timescale_db up

# Frontend checks (Vite+ under the hood)
bun run check       # oxfmt + oxlint; CI fails on it
bun run typecheck
bun run test        # vitest. `bun test` is Bun's own runner and the wrong one
bun run build

# Browser tests, against a running app
SMOKE_ADMIN_USER=admin SMOKE_ADMIN_PASSWORD=... bun run test:smoke

# Chrome extension
bun run ext:typecheck && bun run ext:test && bun run ext:build && bun run ext:check-dist

# After changing backend routes or DTOs (CI fails on drift). Dev mode adds vite
# routes to routes.json, and auth-disabled drops the security refs from sdk.gen.ts.
VITE_DEV_MODE=false APP_AUTH_DISABLED=false APP_ADMIN_PASSWORD=typegen-only \
  uv run litestar --app geometrikks.server.core:create_app assets generate-types

# After changing settings fields (CI runs it with --check)
uv run python scripts/generate_config_docs.py

# New migration
uv run litestar --app geometrikks.server.core:create_app database make-migrations -m "..."

# Seed a dev database with GeoLite2-placed traffic. --reset asks you to type
# the database name, so non-interactive runs need -y.
uv run python -m tests.seed --reset -y
```

Bare `alembic` fails, because `migrations/env.py` reads Advanced Alchemy
config. Go through `litestar database`.

There are no pre-commit hooks. Run the checks above before you push.

## Don't break these

- `resources/generated/` and `resources/routeTree.gen.ts` are generated.
  Never hand-edit them. Before committing regenerated files, check that
  `grep -c vite_spa resources/generated/routes.json` prints 0 and that
  `sdk.gen.ts` still has its `name: "session"` security refs. A stale Vite
  server can race typegen. Signs are an unresolvable `./pathSerializer` or an
  `openapi-ts-error-*.log`. Kill old servers and regenerate.
- The app must import cleanly with no GeoIP database and no DB. Build
  settings, the engine and plugin configs inside functions, never at import
  time.
- Storage, ingestion and the API are UTC, and the UI converts for display.
  Endpoints that bucket by day or hour (analytics, the access-log timeline,
  error logs, geo events, alert days) take a `tz` parameter and build local
  buckets on the server.
- Alembic owns the schema. TimescaleDB hypertables, continuous aggregates
  and policies live in `geometrikks/server/timescale.py`, never in a
  migration. Keep a single Alembic head, since `tests/test_migrations.py`
  fails on a fork.
- `geometrikks/domain/system/changelog.py` parses `CHANGELOG.md` at runtime
  for Settings > Changelog. Keep its Keep a Changelog structure.
- `.github/scripts/pr-smoke-summary.cjs` matches the smoke step names in
  `ci.yml` and the `smoke N/M` job name. Rename one and the sticky PR comment
  breaks. `pr-smoke-summary.yml` loads that script from `main`, so a change
  to it shows only after a release.
- The PWA config in `vite.config.ts` is full of comments that matter for
  caching. Read them before you touch it. In dev mode the backend returns 404
  for `/sw.js` on purpose.
- Add shadcn components with the shadcn CLI, never by hand. It writes a
  broken `import { cn } from "cn"`. Fix that and revert its `package.json`
  and `bun.lock` changes.
- `node scripts/generate-brand-assets.mjs` generates the brand assets in
  `resources/static/brand/`. Don't edit them by hand. Docs pages refer to
  screenshot scenes by id, so don't rename a scene.
- The abuse report text goes to third parties. Don't loosen the redaction in
  `geometrikks/domain/reports/abuse_report.py`.

## How it runs

- `APP_MODE=full` runs everything. `agent` runs the log parser and the
  health endpoints, with no auth, OpenAPI or Vite. It waits in
  `server/schema_wait.py` until the head has migrated.
- The app runs one worker. Sessions, the scheduler, ingestion, `/ws/crowdsec`
  and `/ws/logs` are process-local. Only `/ws/live` fans out across
  processes, over LISTEN/NOTIFY on `live_events`.
- Startup is a chain of lifespans in `server/lifecycle.py`. It runs
  `alembic upgrade head`, then the TimescaleDB setup. With the DB down, the
  API starts degraded and `db_recovery_lifespan` finishes startup once the DB
  answers. If the DB answers but a migration fails, startup fails on purpose.
  With no GeoLite2 files, the UI and API run and ingestion stays off.
- Auth (`server/auth.py`, `server/api_key_auth.py`) is one admin with
  server-side sessions in Postgres, or Bearer API keys with a `read` or
  `read_write` scope. Everything under `/api/` and `/ws/` needs one of the
  two. With the DB down, logins return 503. Startup revokes all sessions
  when any setting that decides who can log in changes.
  `APP_AUTH_DISABLED=true` is for a reverse proxy that authenticates, and
  settings validation rejects it together with OIDC.
- A `read` key is limited by HTTP method only (`api_key_scope_guard`). Keep
  state changes off GET and WebSocket handlers, and put key and account
  management behind `requires_session_user`.
- There is no CSRF middleware, and the session cookie is SameSite=Lax. A
  sensitive endpoint that takes a body uses the `requires_json_body` guard.
- Dev is single-origin. With `VITE_DEV_MODE=true`, `litestar run` serves
  :8000 and proxies to a Vite sidecar that litestar-vite starts and records
  in `.litestar.json`. Running `bun run dev` by itself isn't supported. The
  production build goes to `public/`. Never `bun run build` in a worktree
  whose dev server is running. `emptyOutDir` wipes `public/`, hot file
  included, and every page goes blank.
- litestar-granian binds with SO_REUSEPORT, so a leftover server on :8000
  silently shares requests with yours. Kill old servers first.

## Settings

- Settings fields need `description=`, because `generate_config_docs.py`
  renders the config docs from it. A renamed field keeps its old env name
  working through `LegacyEnvNamesSettings`, but only for names that shipped
  in a stable release. A rename that never shipped needs no alias, though a
  DB rename still needs a new migration.
- Env vars configure how the server runs. What users create in the app (API
  keys, muted IPs, reports) lives in the database. A setting never lives in
  both.
- Settings classes read `.env` when the class is created. An empty env var
  still counts as set, so `CROWDSEC_LAPI_URL=` starts the poller. An empty
  `GEOMETRIKKS_ENV_FILE=` skips `.env` entirely, and pointing it at another
  file swaps it. A new settings prefix also goes into
  `_SETTINGS_ENV_PREFIXES` in `tests/conftest.py`.
- The database name is `DB_DATABASE`. `DB_NAME` is silently ignored, so a
  scratch server started with it lands on the dev DB. Database TLS uses the
  `PGSSL*` variables, which asyncpg reads itself. Don't add `DB_SSL*`
  settings.
- Ban and unban need `CROWDSEC_MACHINE_ID` and `CROWDSEC_MACHINE_PASSWORD`.
  Leave them out of test servers that exercise the ban UI, and never ban a
  real IP.
- `MAP_CARTO_API_KEY` and `MAP_ESRI_API_KEY` belong to each deployment. Never
  commit one or default to one.

## Backend

- Check `resources/generated/openapi.json` before you add an endpoint. It
  may already exist.
- Request and response structs go in the domain's `schemas.py` or `dtos.py`.
  A controller module holds its routes and the helpers only they call.
- Every route needs a summary of more than one word with no trailing period,
  and a description. Every query and path parameter needs a description, and
  every response struct a docstring. `tests/test_openapi_docs.py` enforces it.
- Give each table a `SQLAlchemyAsyncRepository` subclass and write custom
  statements as named methods on it. Use `get_many()`, not the deprecated
  `list()`. Keep an atomic UPDATE or DELETE ... RETURNING in one method
  rather than read-then-write. Pass `wrap_exceptions=False` where an outage
  must surface as a 503. If a failed refresh after `auto_commit` must not
  strand a committed row, pass `auto_refresh=False`.
- Litestar resolves sibling dependencies concurrently, and the request
  `db_session` refuses concurrent use. A dependency that queries next to
  another one opens its own connection from `db_engine`
  (`domain/muted_ips/dependencies.py`). Test apps built by hand must provide
  `db_engine`.
- `NotInCollectionFilter` compiles to `NOT IN`, which drops NULL rows. Pair
  it with `NullFilter` in `FilterGroup(or_, ...)`.
- Paged lists use `limit_offset_provider` with `MAX_PAGE_SIZE` (500). Use
  `MAX_LOG_PAGE_SIZE` (1000) only where the UI offers 1000 rows.
- One IPv6 address has several spellings, and IPv4 can arrive IPv4-mapped.
  Postgres `host()` can print `::3.5.140.9`. Build IP filters with
  `ip_match_sql` and `parse_ip_filter` in `geometrikks/lib/ip_filters.py`,
  which writes ranges as explicit bounds so the `ip_address` btree is used and
  matches each IPv4 value's `::ffff:` twin. Normalize IP text through
  `ipaddress` before comparing it with frontend values. The frontend keys
  caches by `canonicalIp`, and `resources/lib/ip-filter-values.ts` must
  accept the same syntax as the backend.
- Ingestion drops IP types it doesn't monitor (private, loopback and others)
  in `check_ip_type`. Fixtures need addresses that pass it. Use the
  documentation ranges (192.0.2.0/24, 198.51.100.0/24, 203.0.113.0/24,
  2001:db8::/32) and AS64496, never real visitor IPs.
- A new varchar column on `access_logs` needs an entry in
  `ACCESS_LOG_COLUMN_WIDTHS`. Otherwise one wide value fails the whole
  ingestion batch.
- A new log source is one class implementing the `LogSource` protocol plus
  its settings. A JSON format's `stored_columns` mirror its `parse`, so
  change both together.
- WebSocket feeds accept first and then close with 1013 when their backing
  service is down. The client treats 1013 as unavailable and falls back to
  refetching, so don't reject before accept.
- Constants and helpers shared between services go in `geometrikks/lib/`. A
  service doesn't import from another service. Outbound HTTP sends
  `USER_AGENT` from `lib/outbound.py`.
- The machine a log came from is "Server" in the UI and `server` in code, DB,
  API and env (`LOGPARSER_SERVER_NAME`). It is never hostname, home or site.
  The HTTP Host header stays `host`. `geo_events` has `server` but no request
  host, so a host filter can't reach Geo Logs or the map.
- ASN class comes from the vendored `hosting_asns.csv` at read time. An ASN
  not on the list is `other`, never "residential". An access log can carry
  an ASN with no geo event, so rollups built from geo events miss those IPs.
- Emit structlog events for actions and state changes such as bans, logins,
  imports, scheduler runs and agent state. Use `get_logger(__name__)` from
  `geometrikks.server.logging`, snake_case event names and keyword fields.
  Never log secrets.

## Database and TimescaleDB

- Read ranges up to 24h from raw rows, up to 30 days from the hourly
  continuous aggregates (CAGGs), and beyond that from the daily ones. A
  filter the CAGGs lack (host, ASN, IP, muted IPs) falls back to raw rows
  within raw retention. `AnalyticsFilters.needs_raw_rows()` decides. Read the
  docstring at the top of `domain/analytics/repositories.py` first.
- Per-IP views (IP inspector, abuse reports) read raw `access_logs` and
  `error_logs` rows. The per-IP CAGGs hold only counts.
- A CAGG read whose window doesn't line up with buckets reads whole buckets
  from the CAGG and the partial edges from raw rows. `stitch_params` (geo) and
  `_stitch_params` (analytics) are twins, so fix both. Run bounds through
  `ensure_utc` before flooring them. Bind stitched bounds as plain
  parameters, not through a CTE, or TimescaleDB can't exclude chunks.
- Send a time zone to SQL through `postgres_zone_name()`. Postgres reads CET,
  EET, MET and WET as fixed winter offsets. A local day runs 23 or 25 hours,
  so never step days by a fixed 24h. Time-series endpoints return only
  non-empty buckets, and `resources/lib/sparklines.ts` fills the gaps.
- Hypertables compress with `orderby time DESC` and no `segmentby`. A raw
  query without a time bound decompresses every chunk, which is why records
  are fetched by id plus time (`?at=`). Wide raw `access_logs` scans call
  `plan_for_wide_scan(session)` first in the transaction.
- `CREATE MATERIALIZED VIEW IF NOT EXISTS` never alters an existing view. Add
  CAGG columns through a new `CaggGeneration` in `CAGG_GENERATIONS`, which
  alters the view in place and keeps history. Changing grouping columns
  means drop and recreate, which loses history older than raw retention.
  Treat that as a one-way door.
- A new CAGG that groups by an unbounded text column goes in
  `UNBOUNDED_GROUP_COLUMNS`. Otherwise one value over the btree's 2704-byte
  limit fails the refresh window.
- Refresh through `refresh_caggs_range`, up to `open_bucket_start()`.
  Never call `refresh_continuous_aggregate` directly because it deletes
  buckets for days without raw rows, which `refresh_caggs_range` skips.
  `refresh_continuous_aggregate` materializes only buckets wholly inside its
  window, and refreshing the bucket still filling hides its later rows from
  real-time reads. Startup runs `backfill_cagg_gaps`.
- Run DDL on large hypertables inside
  `op.get_context().autocommit_block()` with `IF NOT EXISTS` or `IF EXISTS`,
  so a crash before the stamp can rerun. Don't backfill old rows in a
  migration, because that decompresses chunks. Bulk UPDATE or DELETE across
  compressed chunks hits `max_tuples_decompressed_per_dml_transaction`, so
  decompress first, as the CLI backfills do.
- After `docker compose pull`, the dev `timescale_db` keeps its old extension
  version and jobs log `cannot drop portal`. Run `ALTER EXTENSION` with the
  app stopped, as `upgrading.mdx` describes.

## Frontend

- TanStack Router file routes live in `resources/routes/`, and TanStack Query
  hooks and `queryKeys` in `resources/lib/queries.ts`. Fetchers in
  `resources/lib/api.ts` wrap axios and the generated `sdk.gen` functions.
  The axios instance sets `paramsSerializer: { indexes: null }`, so don't
  override it per fetcher. TanStack Router quotes number-like search
  strings, so write numeric ids as numbers.
- `resources/lib/design-system.test.ts` reads the source tree. It enforces
  the card label component, `ErrorBanner` for errors, `PageHeader` on every
  route, no data imports in `components/data/`, and Runr only in the
  wordmark, page titles, sidebar labels, host initials and font previews.
  Read it before you add a card, page or brand asset.
- The phone layout is `PHONE_QUERY` in `resources/hooks/use-phone-map.ts`,
  which means narrower than 48rem or a phone held sideways
  (`PHONE_SIDE_QUERY`). `useIsMobile` is width-only, so a sideways phone
  counts as desktop there. Use the `phone:` and `phone-side:` Tailwind
  variants or `usePhoneLayout()`. Tables switch on card width with
  `useNarrowLayout`. Check portrait and landscape.
- Full-height shells use `var(--app-height)`, not dvh or `h-screen`. A bar
  stuck to the top of `<main>` publishes `--sticky-top` or
  `--table-header-height`, and `VirtualTable` reads both. iOS PWA behavior
  can only be checked on a real iPhone or the Simulator.
- Every ban and unban goes through `useIpActions`
  (`resources/lib/pending-ip-actions.tsx`). Ban UI is spread over several
  components, so grep `useIpActions` before changing ban UX. Pending bans
  flush through a keepalive `fetch` on `pagehide`, which bypasses Playwright's
  `page.route`.
- Show IPs with `IpLabel`. A CrowdSec decision is a fill, and an outside list
  (DROP, AbuseIPDB blacklist) is a dashed outline. Don't invent new IP
  badges. Map popups use `PopupCard` and `PopupRow`.
- Explanatory text on a badge uses `BadgeHint`, because touch shows neither
  `title` nor tooltips. Pass `tappable={false}` when the badge sits inside a
  button.
- A menu or dialog that belongs to a table row calls `usePollingHold(open)`,
  so a refresh doesn't unmount it. While a hold is on, TanStack sees the
  window as unfocused and pauses retries, so a failed query sits pending.
  Queries used under a hold set `retry: false`.
- AbuseIPDB calls spend the instance's quota. They run only on user action,
  with no focus, reconnect or interval refetch and `retry: false`.
- Wrap controls inside clickable rows in `stopRowActivation`. Never
  `stopPropagation` clicks from portaled menus, because on touch Radix and
  vaul see an outside tap only when the click reaches the document.
- Never close or unmount in a capture-phase handler. React flushes between
  capture and bubble, so the target's `onClick` is lost.
- A clickable element inside cmdk's `<Command>` must stop Enter, or cmdk runs
  the highlighted row. To switch off a Radix tooltip, keep it uncontrolled
  and set `hidden` on `TooltipContent`, since a controlled `open` gated to
  false latches open. A Radix dialog opened without a trigger drops focus to
  `body` on close, so pass a `returnFocusTo` element.
- MapLibre CSS is unlayered and beats Tailwind on `.maplibregl-*`. Override
  those rules in `main.css`.
- The pre-React theme script comes from `theme-html-plugin.ts`, which fills
  `<!-- theme-head -->` in `index.html` at build time. Don't copy the raw
  `index.html` over Vite's output.
- Test layouts with the longest stored values, such as a 32-character
  method, 255-character hosts and a full IPv6 address.
- `http://localhost:8000/map?demoTraffic=1` (or `=burst`) animates the map
  without real traffic. It works only with the Vite dev server.

## Tests and CI

- `pyproject.toml` turns every Litestar deprecation and `RuntimeWarning` into
  a test failure, with a few pinned exemptions. New code that warns fails CI.
- Check structlog events with `structlog.testing.capture_logs`, not caplog.
- A plain `uv run pytest` also runs the integration suite whenever the
  database answers. The suite skips, not fails, when the database doesn't
  answer at collection time, so a database that is still starting gives a
  false green. Read the skip count.
- The integration suite uses a scratch database, `geometrikks_it` by
  default. Give each worktree its own name with `IT_DB_NAME`. CI pins
  `timescaledb-ha:pg18-ts2.30` for that suite because 2.31 rejects TRUNCATE
  on continuous aggregates, and `development.mdx` has the workaround for the
  unpinned dev image. The smoke job runs the floating image on purpose.
- A test that refreshes a CAGG seeds rows in completed buckets, a day back
  for daily CAGGs. Startup gap fill means a test of a later refresh must
  materialize an older bucket first.
- `LogIngestionService.start()` only schedules tailing, and lines written
  before `wait_ready` are skipped. Use the `start_tailing` helper. Read the
  fake repos in `tests/test_ingestion.py` through `added_access_logs`,
  `added_debug_rows` and `added_geo_events`, or ty fails.
- Tests never reach AbuseIPDB, because `tests/conftest.py` swaps
  `default_transport` for a refusing `MockTransport`.
- A branch with a migration upgrades whatever database `.env` names, and
  develop then won't start on it. Test it on a scratch database. Instances
  that share a database with different admin passwords revoke each other's
  sessions.
- Unit tests import from `vite-plus/test`, never `vitest`. Vitest picks up
  `resources/**/*.test.ts` and `tests/screenshots/**/*.test.ts`.
- Browser specs are `tests/browser/*.pw.ts`. Playwright runs with
  `workers: 1`, because the map renders WebGL on the CPU and can hold every
  core. CI runs only the `smoke` project, against the production image, in
  shards balanced by `tests/browser/smoke-durations.json`. For PRs to
  develop, `.github/scripts/smoke-scope.cjs` selects essential tests (three
  shards), core tests (seven), core plus affected specs (ten) or all tests
  (ten). Pushes run all tests. When you rename a protected test, update
  `tests/browser/smoke-core.json`. New specs run in every core selection
  until you map their pages in `specAreas`. Update that mapping when a spec
  visits another page, including through a link or helper. To refresh the
  medians, run `node .github/scripts/smoke-shards.cjs durations <results.json>...`
  with all shards from several successful full runs. The `themes` project and the
  extension e2e suite never run in CI, so run them yourself after touching
  themes or the extension. Leave broad runs to CI.
- A spec that renders the map needs a top-level
  `test.use` with SwiftShader. In smoke specs, import `mapLaunchOptions` from
  `./map-fixtures` and use `test.use({ launchOptions: mapLaunchOptions })`
  so Playwright can reuse the worker.
  `--use-gl=swiftshader` gives no WebGL2.
- Prefer behavior checks to bounding boxes. Specs that measure a panel, sheet
  or toast wait for `getAnimations()` to finish. For Radix sheets, assert
  `[data-state="open"]` rather than `toBeVisible`. Time range, poll interval
  and granularity persist in localStorage, so set them in the test. Specs
  that count requests on Access Logs, Geo Logs or Analytics set
  `localStorage.mutedIpsVersion = "empty"` in an init script.
- Against a built bundle, use `serviceWorkers: "block"` and restart the
  backend after a rebuild. Scripted instances start with
  `.venv/bin/uvicorn --factory geometrikks.server.core:create_app --port N`,
  as `scripts/extension-e2e-server.sh` does.
- `gh run download <run> --name container-smoke-<shard>-<attempt>` fetches a
  failed shard's traces plus the container and DB logs.
- Verify frontend changes in a browser at desktop and phone widths (375px
  and 320px), including empty and missing-data states. Check `:hover` with a
  real pointer, since synthetic events miss it.

## Docs and site

`site/` is the geometrikks.dev site (Fumadocs on Next.js, static export,
Cloudflare Workers). User docs are `.mdx` files under
`site/content/docs/next/`. `README.md` is a short front page, and `docs/*.md`
are stubs that point to the site. Run site commands inside `site/`.

- A new page has to be listed in its folder's `meta.json`. A moved page needs
  an entry in `site/content/renames.json`.
- `bun test` in `site/` rejects em dashes and absolute `/docs/` links. Every
  env var a page names needs a row on the generated configuration page or a
  place in `EXTRA_ENV_NAMES`.
- Links from the app to the docs go through `resources/lib/docs-links.ts` as
  unversioned `https://geometrikks.dev/docs/...` URLs.
- `README.md` stays under 100 lines with no em dash and no `/docs/next/`
  links (`tests/test_readme.py`).
- `hosting_asns.csv` and `cdn_edge_ranges.csv` are refreshed weekly by
  `scripts/refresh_*.py`. Drop an upstream row through `LOCAL_REMOVALS`, never
  by editing the CSV.
- Docs state consequences. Don't label a setup "unsupported". Give a general
  caveat once, on its home page.

## Conventions

- Branch off `origin/develop` as `<type>/<short-description>` and target
  `develop`. `main` only gets releases, merged from develop with a merge
  commit.
- Commits and PR titles are conventional commits with a scope, such as
  `fix(analytics): ...`. PRs are squash-merged. A subject names the change,
  never the process ("after review"). A PR body describes what the change
  does, with no decision stories, rejected options or "tests added" bullets.
  It says how each change was proven.
- A PR that changes the UI includes before and after screenshots of each
  changed screen, at desktop width and at 375px. Take them against seeded
  data so no real visitor IPs show. With write access, `--attach` on
  `gh pr create` or `gh pr edit` uploads them. Otherwise drag them into the
  PR on github.com.
- Measure performance on a seeded database sized like the case you fix
  (`uv run python -m tests.seed -r <rows> -d <days> --reset -y`), and run
  each side several times. Reads route by range (raw rows up to 24h, hourly
  CAGGs up to 30 days, daily beyond), so time each range your change
  touches. For a query change, show `EXPLAIN (ANALYZE, BUFFERS)` from both
  sides.
- Add a one-sentence entry under `[Unreleased]` in `CHANGELOG.md` for every
  change a user can see. State what changed and link to the docs page or
  section for setup, env vars and details instead of explaining them inline.
  Combine a feature's UI and API changes into one bullet when they ship
  together. Skip implementation details, issue or PR numbers, and fixes to
  features that haven't shipped yet. After rebasing across a release, check
  your entries are still under `[Unreleased]`.
- A comment must name a real trap. No restating the code and no decision
  records, in `description=` strings and docstrings too. Code you move keeps
  its comments.
- Name variables after their role (`log_input`), never `item`, `obj` or `x`.
- Check what exists before you build: a component, a helper, the OpenAPI
  schema, an installed dependency. If users can already do the thing, the
  change is docs.
- Flag a breaking change and what it breaks. The maintainer decides on a
  deprecation path.
- Don't run `ruff format`. CI runs only `ruff check`.
- Keep `litestar-vite` (pyproject) and `litestar-vite-plugin` (package.json)
  on the same release. Upgrade vite-plus with
  `bunx --package=vite-plus@<v> vp migrate --no-interactive`, then revert the
  `core.hooksPath`, `.vite-hooks/`, `prepare` script and `staged` block it
  adds, and any change it makes to this file.
- With the Litestar Claude plugin installed (`.claude/settings.json` enables
  it), load the `litestar` skill before backend work and run the
  `litestar-reviewer` subagent on a diff that touches `geometrikks/` or
  `migrations/`. Tell it which base to diff against, `origin/develop` or the
  parent branch in a stack. It defaults to `main`, which pulls in every
  unreleased commit on develop.

## Release

The version comes from hatch-vcs, so never bump `pyproject.toml`. A
`chore(release): X.Y.Z` commit adds the CHANGELOG section and both compare
links, updates the example version in `quickstart.mdx`, `upgrading.mdx` and
`multiple-sources.mdx`, and runs `bun run docs:release X.Y.Z` in `site/`. A
maintainer pushes the tag. `release.yml` rejects a `vX.Y.Z-dev.N` tag that
isn't at the develop head or a `vX.Y.Z` tag that isn't at the main head. A
`vX.Y.Z` tag also needs a `vX.Y.Z-dev.N` tag with the same files, so tag the
release commit on develop first and try that build. The workflow then publishes
the image (`develop` or `latest`). A stable tag also rebuilds the docs.
