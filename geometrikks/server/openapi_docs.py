"""The API introduction and tag descriptions shown at the top of /schema."""

from __future__ import annotations

from litestar.openapi.spec import Tag

API_INTRO = """\
GeoMetrikks reads your reverse proxy's access logs and looks up the location of each client IP. \
The web app uses the same endpoints as your scripts.

## Authentication

1. In the web app, open Settings > API keys.
2. Create a key with the scope your script needs. Copy it now. GeoMetrikks shows it only once.
3. Send the key in the `Authorization` header.

```bash
curl -H "Authorization: Bearer gmk_..." https://geo.example.com/api/v1/stats
```

A logged-in browser sends a `session` cookie. You can try requests in the interactive reference \
on your instance without a separate key.

Paths under `/api/` and `/ws/` require a key or a session. The following login routes are exceptions.

- `/api/v1/auth/login` and `/api/v1/auth/options`
- `/api/v1/auth/oidc/start` and `/api/v1/auth/oidc/callback`

The `/health` and `/health/ready` probes also accept requests without credentials. \
If you set `APP_AUTH_DISABLED=true`, the server accepts all requests without credentials. \
You cannot create API keys in this mode.

To test the connection, call `GET /api/v1/auth/connection`. The response gives the app and API \
versions, authentication mode and configured features. If you supply a valid key, the response \
includes its name, scope and expiry. It omits the secret.

Invalid or expired keys return HTTP 401 with an error code. If you see `mode: disabled`, \
the server did not check your key. A configured feature can still be offline. \
The list of features does not grant write access to a Read key.

## Scopes

- **Read** keys allow `GET` and `HEAD` requests. They can open `/ws/live`, `/ws/crowdsec` and \
`/ws/logs`. Other methods return HTTP 403.
- **Read/write** keys also allow changes. You can ban or unban IPs, ban DROP networks, run \
scheduler jobs and rotate logs. You can also delete server locations and retired instances.

Use a browser session to manage API keys, log out, call `/api/v1/auth/me` or read \
`/api/v1/auth/oidc/status`. These operations return HTTP 403 for either key scope.

## Errors

An API error response includes the HTTP status, a message and a stable error code.

```json
{"status_code": 404, "detail": "The API key does not exist.", "code": "not_found"}
```

If a parameter fails validation, the HTTP 400 response lists each invalid parameter in `extra`.

```json
{
  "status_code": 400,
  "code": "validation_failed",
  "detail": "Validation failed for GET /api/v1/logs/tail?lines=abc",
  "extra": [{"message": "Expected `int`, got `str`", "key": "lines", "source": "query"}]
}
```

Use the HTTP status and `code` to handle errors. The wording of `detail` can change. \
If the code is unknown or missing, use the HTTP status. Unexpected internal errors can omit `code`.

| Error | Codes |
| --- | --- |
| API key or session | `api_key_invalid`, `api_key_expired`, `api_key_read_only`, `session_required`, `api_keys_unavailable` |
| Parameter | `validation_failed`, `invalid_request` |
| Resource | `not_found`, `conflict` |
| CrowdSec | `crowdsec_unreachable`, `crowdsec_credentials_rejected`, `crowdsec_unsupported` |

Other errors use codes such as `not_authenticated`, `forbidden` or `unavailable`. \
Error keys use snake_case. Successful responses use camelCase. \
The readiness probe `/health/ready` returns `{"ready": false}` for HTTP 503.

- **400** A parameter or the request body failed validation. For example, the IP address may \
be invalid. A CrowdSec request can also require a newer LAPI.
- **401** The request lacks credentials, or the key is malformed, unknown, revoked or expired.
- **403** A Read key attempted a write, or the endpoint requires a browser session. \
CrowdSec ban, unban and alert requests also require machine credentials on the server.
- **404** The route or resource does not exist. If CrowdSec is off, all its endpoints except \
the status endpoint return 404.
- **409** The request conflicts with the current state. For example, a key already has that name.
- **415** The body of `POST /api/v1/auth/api-keys` must use `application/json`.
- **500** CrowdSec rejected the configured credentials or the server encountered an unexpected error.
- **502** The CrowdSec LAPI or an RDAP registry failed to respond or returned an error.
- **503** The database is unreachable, so the server cannot check API keys. An agent also returns \
503 from `/health/ready` if its startup schema check timed out, even if the database responds.

## Time ranges

Use the parameter names for the endpoint you call.

- Analytics and abuse reports use `startDate` and `endDate`.
- Geo events, geo locations, access logs, access log debug and CrowdSec banned locations use \
`fromTimestamp` and `toTimestamp`.

Send ISO 8601 timestamps with a time zone, such as `2026-11-01T00:00:00Z`. GeoMetrikks stores \
and returns times in UTC. Responses that echo `startDate` and `endDate` keep the original offsets.

For any `/api/v1/analytics` endpoint, you can replace both dates with `window=15m`, `window=24h` \
or `window=7d`. Use positive whole minutes, hours or days up to 365 days. The response includes \
the resolved bounds.

Analytics returns HTTP 400 with `code: invalid_range` if you mix the two formats or omit the range. \
Both dates need a time zone. The start must precede the end.

The default bucket size for `/api/v1/analytics/time-series`, `/api/v1/analytics/geo-time-series` \
and `/api/v1/geo-events/time-series` depends on the range.

- Up to 30 days, the default is hourly. To request local days, send `granularity=daily` and \
an IANA time zone such as `tz=Europe/Oslo`.
- For longer ranges, the default is daily. Days follow UTC unless the endpoint specifies otherwise.

Use `granularity` to request either size. The response reports the size in `granularity`. \
The `tz` parameter has no effect on hourly buckets. Daily buckets default to UTC.

For each poll of recent access logs, keep the same time range across pages.

1. Request `/api/v1/access-logs?window=10m&orderBy=id&sortOrder=asc`.
2. Read the inclusive bounds from `X-Range-Start` and `X-Range-End`.
3. For later pages, replace `window` with those URL-encoded values as `fromTimestamp` and `toTimestamp`.
4. Use `id` to skip duplicates across polls.

Records can move between pages. Choose an overlap longer than the polling interval plus the \
ingestion delay. Polling can miss late imports and backfills. IDs do not indicate commit order.

## Dashboard summary

`GET /api/v1/integration/summary?window=24h` returns traffic totals, instance health, local \
ingestion status and active CrowdSec decision counts. Each section includes `available`, `reason` \
and `data`. A null `data` value means the section is unavailable. A count of zero is a valid result.

`latestEventAt` gives the latest retained log timestamp in the range. Parser activity describes one \
process and does not prove a database commit. GeoMetrikks counts decisions from the CrowdSec \
poller when available. Otherwise, it queries the LAPI with a two-second deadline. \
For individual records, use the detailed endpoints.

## Source activity

`GET /api/v1/instances` lists each instance's sources in `payload.sources`.

- `lastReadAt` shows when the instance last received a new line, including unmatched lines and ignored IPs.
- `lastParsedAt` shows when the instance last parsed a record with a client IP. \
Unmatched lines and ignored IPs do not change this value.

Format samples, empty polls and Loki overlap duplicates change neither timestamp. \
The times come from the instance's clock and measure processing activity. Log timestamps and \
database commit times can differ.

Each instance normally sends a heartbeat every 30 seconds. Check `lastSeen` and `checkingIn` \
before you use the values. On restart, `lastReadAt` and `lastParsedAt` reset to null. \
A null value indicates no activity yet or an older agent.

## Pagination

Most lists accept `currentPage` (starting at 1) and `pageSize`. Responses include `items`, \
`total`, `limit` and `offset`. The `total` counts matches across all pages.

- For `/api/v1/crowdsec/drop-networks`, use `page` and a `pageSize` of up to 100. The response \
includes `items`, `totalNetworks` and traffic totals. It omits `limit` and `offset`.
- For `/api/v1/crowdsec/alerts`, pass `nextCursor` as `before` to get the next page of older alerts.
- Top lists accept a `limit` and have no pages.
"""

API_TAGS: list[Tag] = [
    Tag(name="Integrations", description="A compact overview for scripts and dashboard widgets, with per-section availability."),
    Tag(
        name="Auth",
        description=(
            "Log in and out of the web app, see who is logged in, and list, create and revoke API keys. "
            "Login, the login options and the OIDC login routes need no credentials. Everything else here "
            "needs a browser session."
        ),
    ),
    Tag(
        name="Host icons",
        description="Instance-wide HTTP host icons. Read keys can list assignments and fetch uploads. Changes require a session or a read_write key.",
    ),
    Tag(
        name="Muted IPs",
        description=(
            "The saved list of IPs and CIDR ranges that the hide switch on the log pages filters out. "
            "Read keys can list it. Adding and removing entries needs a read_write key or a session."
        ),
    ),
    Tag(
        name="Analytics",
        description="Request counts, time series and top lists for a time range, and the profile of one IP.",
    ),
    Tag(
        name="Geo Events",
        description=(
            "One event per logged request whose client IP has a GeoIP location, and the summaries and top "
            "lists the Geo Logs page shows."
        ),
    ),
    Tag(
        name="Geo Locations",
        description=(
            "The places requests come from, as a list and as GeoJSON for the map, plus the locations of your "
            "own servers."
        ),
    ),
    Tag(
        name="Access Logs",
        description="The parsed access log lines with their HTTP fields, filtered, searched and paged.",
    ),
    Tag(
        name="Access Log Debug",
        description=(
            "Raw log lines kept for troubleshooting. By default only malformed requests are kept, and "
            "LOGPARSER_STORE_DEBUG_LINES=true keeps every line."
        ),
    ),
    Tag(
        name="Error Logs",
        description=(
            "The proxy error log lines, filtered, searched and paged, with a timeline by level, the filter "
            "values and the new problem count. Needs LOGPARSER_ERROR_LOG_PATHS or LOKI_ERROR_LOG_QUERIES on "
            "this instance or an agent."
        ),
    ),
    Tag(
        name="CrowdSec",
        description=(
            "Decisions, alerts and ban statistics from your CrowdSec LAPI, and banning or unbanning IPs. "
            "Every endpoint except the status answers 404 when the CrowdSec integration is off."
        ),
    ),
    Tag(
        name="Drop",
        description="The networks and ASNs on the Spamhaus DROP lists, and the state of each feed.",
    ),
    Tag(
        name="Reports",
        description="Abuse reports for one IP or one ASN, and the RDAP abuse contact to send them to.",
    ),
    Tag(
        name="AbuseIPDB",
        description=(
            "Check IPs on AbuseIPDB and report them there. Checks need ABUSEIPDB_API_KEY, reports also need "
            "ABUSEIPDB_REPORTING_ENABLED=true, and the blacklist also needs ABUSEIPDB_BLACKLIST_ENABLED=true."
        ),
    ),
    Tag(
        name="Instances",
        description="The head and every agent that sends heartbeats, with the problems each one reports.",
    ),
    Tag(
        name="Logs",
        description="Tail the app and login logs, list and download them and the access log files, and rotate them.",
    ),
    Tag(
        name="System",
        description=(
            "Version and database details, the full settings overview, the release check, the changelog and "
            "the scheduler jobs."
        ),
    ),
    Tag(
        name="Settings",
        description="The settings the web app reads to set itself up, such as retention days and the map defaults.",
    ),
    Tag(
        name="Health",
        description=(
            "Liveness and readiness probes for Docker, load balancers and orchestrators. No credentials needed."
        ),
    ),
]
