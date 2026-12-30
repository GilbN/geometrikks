"""Wire shapes for the error logs API."""
from __future__ import annotations

from datetime import datetime
from typing import Annotated, Literal

import msgspec

from geometrikks.domain.logs.schemas import AsnFacet, CountryFacet
from geometrikks.domain.logs.timeline import TimelineGranularity

# Normalized error levels, most severe first.
ERROR_LEVELS = ("emerg", "alert", "crit", "error", "warn", "notice", "info", "debug")
LEVEL_RANK = {level: rank for rank, level in enumerate(ERROR_LEVELS)}
MatchKind = Literal["exact", "probable"]


class ErrorLogLine(msgspec.Struct, kw_only=True, rename="camel"):
    """One proxy error log line with the request and context fields the proxy wrote."""

    id: Annotated[int, msgspec.Meta(description="The line's id. Pass it with `timestamp` as `at` to read it again.")]
    timestamp: Annotated[datetime, msgspec.Meta(description="When the proxy wrote the line, in UTC.")]
    level: Annotated[str, msgspec.Meta(description="The normalized error level, such as `error` or `crit`.")]
    message: Annotated[str, msgspec.Meta(description="The error message text, without trailing request fields.")]
    problem_key: Annotated[str, msgspec.Meta(description="The key of the problem the line belongs to.")]
    client_ip: Annotated[str | None, msgspec.Meta(description="The client IP address. Null when the proxy logged none.")]
    country_code: Annotated[str | None, msgspec.Meta(description="The client's two-letter country code from GeoIP.")]
    country_name: Annotated[str | None, msgspec.Meta(description="The client's country name from GeoIP.")]
    city: Annotated[str | None, msgspec.Meta(description="The client's city from GeoIP.")]
    autonomous_system_number: Annotated[
        int | None, msgspec.Meta(description="The client's autonomous system number from the ASN database.")
    ]
    autonomous_system_organization: Annotated[
        str | None, msgspec.Meta(description="The client's network name from the ASN database.")
    ]
    method: Annotated[str | None, msgspec.Meta(description="The HTTP request method, when logged.")]
    url: Annotated[str | None, msgspec.Meta(description="The request path and query, when logged.")]
    http_version: Annotated[str | None, msgspec.Meta(description="The HTTP protocol version, when logged.")]
    host: Annotated[str | None, msgspec.Meta(description="The request host or TLS SNI hostname, when logged.")]
    server_name: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "The matched server block or router name (nginx `server:`, Caddy TLS `server_name`, "
                "or Traefik `routerName`)."
            )
        ),
    ]
    upstream: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "The upstream origin, such as `http://127.0.0.1:8051` or `10.0.0.5:8080`, or the proxy's "
                "service name when the format logs no origin."
            )
        ),
    ]
    referrer: Annotated[str | None, msgspec.Meta(description="The HTTP Referer value, when logged.")]
    context: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "Proxy component or phase context: ngx_lua `context:` phase (such as `ngx.timer`), Caddy "
                "`logger` (such as `http.log.error` or `tls.obtain`), or Traefik `routerName`, "
                "`middlewareName`, `providerName` or `entryPointName`. Null when the line has none."
            )
        ),
    ]
    connection: Annotated[int | None, msgspec.Meta(description="nginx's connection number, the `*N` after the pid.")]
    pid: Annotated[int | None, msgspec.Meta(description="The worker process id (nginx). Null for JSON formats.")]
    tid: Annotated[int | None, msgspec.Meta(description="The worker thread id (nginx). Null for JSON formats.")]
    server: Annotated[str | None, msgspec.Meta(description="The GeoMetrikks server name that read the line.")]
    log_format: Annotated[
        str,
        msgspec.Meta(description="The error log format the line was read with (`nginx`, `traefik-json`, or `caddy-json`)."),
    ]
    source_timezone: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "The IANA zone used to read local timestamps without an offset (nginx). Null for formats "
                "whose timestamps carry UTC or an explicit offset."
            )
        ),
    ]
    raw_line: Annotated[str, msgspec.Meta(description="The line as read, clipped at 2,048 bytes.")]


class ErrorTimelineBucket(msgspec.Struct, kw_only=True, rename="camel"):
    """The error lines logged in one hour or day, by error level."""

    timestamp: Annotated[str, msgspec.Meta(description="The bucket start, as ISO 8601 in UTC.")]
    total: Annotated[int, msgspec.Meta(description="Lines in the bucket, whatever their level.")]
    emerg: Annotated[int, msgspec.Meta(description="Lines at level `emerg`, the most severe.")]
    alert: Annotated[
        int, msgspec.Meta(description="Lines at level `alert`, such as the CrowdSec bouncer's block notices.")
    ]
    crit: Annotated[int, msgspec.Meta(description="Lines at level `crit`, such as TLS handshake failures.")]
    error: Annotated[int, msgspec.Meta(description="Lines at level `error`, such as failed upstream connections.")]
    warn: Annotated[int, msgspec.Meta(description="Lines at level `warn`, such as buffered request bodies.")]
    notice: Annotated[int, msgspec.Meta(description="Lines at level `notice`.")]
    info: Annotated[int, msgspec.Meta(description="Lines at level `info`, such as clients closing the connection.")]
    debug: Annotated[int, msgspec.Meta(description="Lines at level `debug`.")]


class ErrorLogOverview(msgspec.Struct, kw_only=True, rename="camel"):
    """Counts across all retained error lines in the selected range, including acknowledged problems."""

    total: Annotated[int, msgspec.Meta(description="Matching lines across all levels.")]
    problems: Annotated[int | None, msgspec.Meta(description="Distinct problem keys, or null without distinct counts.")]
    clients: Annotated[int | None, msgspec.Meta(description="Distinct known client IPs, or null without distinct counts.")]
    kept_since: Annotated[datetime, msgspec.Meta(description="Lines before this time may have expired.")]
    sparse: Annotated[bool, msgspec.Meta(description="True when the bucket limit leaves out empty intervals.")]
    buckets: Annotated[list[ErrorTimelineBucket], msgspec.Meta(description="Counts by level, empty without granularity.")]


class ErrorTimelineMarker(msgspec.Struct, kw_only=True, rename="camel"):
    """A problem first seen inside the range."""

    timestamp: Annotated[str, msgspec.Meta(description="When the problem was first seen, as ISO 8601 in UTC.")]
    problem_key: Annotated[str, msgspec.Meta(description="The problem's key.")]
    signature: Annotated[str, msgspec.Meta(description="The problem's masked message.")]
    lines: Annotated[int, msgspec.Meta(description="The problem's lines in scope.")]


class ErrorLogTimeline(msgspec.Struct, kw_only=True, rename="camel"):
    """Error lines per hour or day over a range, oldest first, with markers for new problems."""

    granularity: Annotated[
        TimelineGranularity,
        msgspec.Meta(description="The bucket size used for this range. Daily buckets start at midnight in `tz`."),
    ]
    start_date: Annotated[str, msgspec.Meta(description="The range's resolved start, as ISO 8601.")]
    end_date: Annotated[
        str,
        msgspec.Meta(
            description=(
                "The range's resolved end, inclusive, as ISO 8601. Without `toTimestamp` it is the time of the "
                "count. Without `window` either, lines stamped later still count, as on the list."
            )
        ),
    ]
    buckets: Annotated[
        list[ErrorTimelineBucket],
        msgspec.Meta(
            description=(
                "The first bucket covers the range start or the raw retention cutoff, whichever comes later. "
                "Older lines still awaiting removal can move the first bucket back. The timeline includes zeros "
                "for quiet periods through the last bucket that has begun. If the grid exceeds 10,000 buckets, "
                "only buckets with matching lines appear."
            )
        ),
    ]
    markers: Annotated[
        list[ErrorTimelineMarker],
        msgspec.Meta(
            description=(
                "Problems first seen inside the range that have lines in scope, the 20 with the most lines, "
                "most lines first."
            )
        ),
    ]


class ErrorLogFacets(msgspec.Struct, kw_only=True, rename="camel"):
    """The filter values that have error lines in the range."""

    levels: Annotated[list[str], msgspec.Meta(description="Error levels, most severe first.")]
    hosts: Annotated[list[str], msgspec.Meta(description="Host values, sorted.")]
    server_names: Annotated[list[str], msgspec.Meta(description="Server block or router names, sorted.")]
    servers: Annotated[list[str], msgspec.Meta(description="GeoMetrikks server names, sorted.")]
    upstreams: Annotated[list[str], msgspec.Meta(description="Upstream origins and service names, sorted.")]
    log_formats: Annotated[
        list[str],
        msgspec.Meta(description="Error log formats, such as `nginx`, `caddy-json` or `traefik-json`, sorted."),
    ]
    contexts: Annotated[list[str], msgspec.Meta(description="Proxy component or phase contexts, sorted.")]
    countries: Annotated[list[CountryFacet], msgspec.Meta(description="Client countries, sorted by name.")]
    cities: Annotated[list[str], msgspec.Meta(description="Client cities, sorted.")]
    asns: Annotated[
        list[AsnFacet],
        msgspec.Meta(description="Client autonomous systems, sorted by organization with unnamed ones last."),
    ]


class ErrorLogStatus(msgspec.Struct, kw_only=True, rename="camel"):
    """Whether error logs are set up or have lines, and how many problems are new."""

    enabled: Annotated[
        bool,
        msgspec.Meta(
            description=(
                "This instance has LOGPARSER_ERROR_LOG_PATHS or LOKI_ERROR_LOG_QUERIES set, "
                "or a checking-in agent reports error log sources."
            )
        ),
    ]
    has_lines: Annotated[bool, msgspec.Meta(description="The database holds at least one error line.")]
    attention_count: Annotated[
        int, msgspec.Meta(description="Unacknowledged new or returned problems with a visible line in the last day.")
    ]
    new_count: Annotated[
        int,
        msgspec.Meta(
            description=(
                "Problems first seen in the last 24 hours that have a line in the last 24 hours from a client "
                "that is not muted, or from no client."
            )
        ),
    ]


class ErrorLogRecordProblem(msgspec.Struct, kw_only=True, rename="camel"):
    """The problem a line belongs to."""

    key: Annotated[str, msgspec.Meta(description="The problem's key.")]
    level: Annotated[str, msgspec.Meta(description="The problem's error level.")]
    signature: Annotated[str, msgspec.Meta(description="The masked message every line of the problem shares.")]
    first_seen: Annotated[
        datetime,
        msgspec.Meta(description="When the problem was first seen, in UTC. Kept after retention drops its lines."),
    ]


class AccessMatchRow(msgspec.Struct, kw_only=True, rename="camel"):
    """The access log request matched to an error line."""

    id: Annotated[int, msgspec.Meta(description="The access log line's id.")]
    timestamp: Annotated[str, msgspec.Meta(description="The access log line's timestamp, as ISO 8601 in UTC.")]
    status_code: Annotated[int, msgspec.Meta(description="The status the client got.")]
    server: Annotated[str | None, msgspec.Meta(description="The GeoMetrikks server name that read it.")]
    host: Annotated[str | None, msgspec.Meta(description="The Host header value the access line carries.")]
    match_kind: Annotated[
        MatchKind,
        msgspec.Meta(
            description=(
                "`exact` when both rows carried the same nginx connection number, `probable` when matched on "
                "shared request fields and time alone."
            )
        ),
    ]


class ErrorLogRecord(msgspec.Struct, kw_only=True, rename="camel"):
    """One error line with its problem and its matched access log request."""

    line: Annotated[ErrorLogLine, msgspec.Meta(description="The line, as the list returns it.")]
    problem: Annotated[
        ErrorLogRecordProblem, msgspec.Meta(description="The problem the line belongs to.")
    ]
    access_match: Annotated[
        AccessMatchRow | None,
        msgspec.Meta(description="The access log request matched to the line. Null when none matches."),
    ]


class ProblemTop(msgspec.Struct, kw_only=True, rename="camel"):
    """One value among a problem's lines, with how many lines carry it."""

    value: Annotated[str, msgspec.Meta(description="The value, such as a host or an upstream origin.")]
    lines: Annotated[int, msgspec.Meta(description="The problem's lines in scope with this value.")]


class SetAcknowledgement(msgspec.Struct, kw_only=True, rename="camel"):
    """The requested state and the revision the operator saw."""

    acknowledged: Annotated[bool, msgspec.Meta(description="True to acknowledge, false to undo.")]
    ack_revision: Annotated[int, msgspec.Meta(ge=0, le=9223372036854775807, description="Current ackRevision.")]


class ProblemAcknowledgement(msgspec.Struct, kw_only=True, rename="camel"):
    """Shared alert state for one problem across all hosts and devices."""

    acknowledged_at: Annotated[datetime | None, msgspec.Meta(description="When someone acknowledged this problem.")]
    returned_at: Annotated[datetime | None, msgspec.Meta(description="Last return after 24 quiet hours, if any.")]
    ack_revision: Annotated[int, msgspec.Meta(description="Changes on acknowledgement, undo or return.")]


class ProblemSummary(ProblemAcknowledgement, kw_only=True, rename="camel"):
    """One problem with lines in scope, as the Problems table shows it."""

    key: Annotated[str, msgspec.Meta(description="The problem's key.")]
    level: Annotated[str, msgspec.Meta(description="The problem's error level.")]
    log_format: Annotated[str, msgspec.Meta(description="The error log format its lines were read with.")]
    signature: Annotated[str, msgspec.Meta(description="The masked message every line of the problem shares.")]
    lines: Annotated[int, msgspec.Meta(description="The problem's lines in scope.")]
    clients: Annotated[int, msgspec.Meta(description="Distinct client addresses among those lines.")]
    top_hosts: Annotated[
        list[ProblemTop], msgspec.Meta(description="Up to 3 hosts with the most lines, most first.")
    ]
    host_count: Annotated[int, msgspec.Meta(description="Distinct hosts among the lines.")]
    top_upstreams: Annotated[
        list[ProblemTop],
        msgspec.Meta(description="Up to 3 upstream origins or service names with the most lines, most first."),
    ]
    upstream_count: Annotated[int, msgspec.Meta(description="Distinct upstream origins or service names among the lines.")]
    first_seen: Annotated[
        datetime,
        msgspec.Meta(
            description=(
                "When the problem was first seen, in UTC. It can be before the range, and retention never "
                "removes it."
            )
        ),
    ]
    last_seen: Annotated[datetime, msgspec.Meta(description="The problem's latest line in scope, in UTC.")]
    is_new: Annotated[bool, msgspec.Meta(description="First seen in the last 24 hours.")]
    counts: Annotated[
        list[int], msgspec.Meta(description="The problem's lines per bucket, one count for each entry in `buckets`.")
    ]


class ProblemList(msgspec.Struct, kw_only=True, rename="camel"):
    """One page of the problems that have lines in scope."""

    granularity: Annotated[
        TimelineGranularity,
        msgspec.Meta(description="`hourly` up to 7 days and 1 hour, `daily` above, in the `tz` zone."),
    ]
    buckets: Annotated[
        list[str],
        msgspec.Meta(
            description="The bucket starts each problem's `counts` follow, oldest first, as ISO 8601 in UTC."
        ),
    ]
    items: Annotated[list[ProblemSummary], msgspec.Meta(description="The problems on this page.")]
    total_problems: Annotated[int, msgspec.Meta(description="Problems with lines in scope, on every page.")]
    total_lines: Annotated[int, msgspec.Meta(description="Lines in scope, across every problem.")]
    limit: Annotated[int, msgspec.Meta(description="The page size.")]
    offset: Annotated[int, msgspec.Meta(description="How many problems come before this page.")]


class ProblemOption(msgspec.Struct, kw_only=True, rename="camel"):
    """One problem entry for the Problem filter picker."""

    key: Annotated[str, msgspec.Meta(description="The problem's key.")]
    signature: Annotated[str, msgspec.Meta(description="The masked message every line of the problem shares.")]
    lines: Annotated[int, msgspec.Meta(description="The problem's lines in scope.")]


class ProblemOptionList(msgspec.Struct, kw_only=True, rename="camel"):
    """Matching problems in scope for the Problem filter picker, most lines first."""

    items: Annotated[list[ProblemOption], msgspec.Meta(description="Matching problems, most lines first, ties by key.")]
    total: Annotated[int, msgspec.Meta(description="Total matching problems in scope, before `limit`.")]


class ProblemLabel(msgspec.Struct, kw_only=True, rename="camel"):
    """A problem's key and signature, for labeling a selected filter."""

    key: Annotated[str, msgspec.Meta(description="The problem's key.")]
    signature: Annotated[str, msgspec.Meta(description="The masked message every line of the problem shares.")]


class ProblemLabelList(msgspec.Struct, kw_only=True, rename="camel"):
    """Signatures for the requested problem keys that exist."""

    items: Annotated[
        list[ProblemLabel],
        msgspec.Meta(description="Found problems, ordered by key. Unknown keys are omitted."),
    ]


class ProblemClient(msgspec.Struct, kw_only=True, rename="camel"):
    """A client address among a problem's lines, with its place from GeoIP."""

    ip: Annotated[str, msgspec.Meta(description="The client address.")]
    lines: Annotated[int, msgspec.Meta(description="The problem's lines in scope from this address.")]
    country_code: Annotated[
        str | None, msgspec.Meta(description="The two-letter country code on its latest line in scope.")
    ]
    country_name: Annotated[str | None, msgspec.Meta(description="The country name on its latest line in scope.")]
    city: Annotated[str | None, msgspec.Meta(description="The city on its latest line in scope.")]


class AccessStatusMatch(msgspec.Struct, kw_only=True, rename="camel"):
    """Access log requests matched to a problem's lines, for one status."""

    status: Annotated[int, msgspec.Meta(description="The status the clients got.")]
    count: Annotated[int, msgspec.Meta(description="Matched access log requests with this status.")]
    servers: Annotated[list[str], msgspec.Meta(description="The GeoMetrikks server names of those requests.")]
    hosts: Annotated[
        list[str] | None,
        msgspec.Meta(description="Their hosts. Null when any of them has no stored host."),
    ]


class ProblemDetail(ProblemAcknowledgement, kw_only=True, rename="camel"):
    """One problem under the list's scope, for its dock."""

    key: Annotated[str, msgspec.Meta(description="The problem's key.")]
    level: Annotated[str, msgspec.Meta(description="The problem's error level.")]
    log_format: Annotated[str, msgspec.Meta(description="The error log format its lines were read with.")]
    signature: Annotated[str, msgspec.Meta(description="The masked message every line of the problem shares.")]
    is_new: Annotated[bool, msgspec.Meta(description="First seen in the last 24 hours.")]
    first_seen: Annotated[
        datetime,
        msgspec.Meta(description="When the problem was first seen, in UTC. Retention never removes it."),
    ]
    alert_in_scope: Annotated[
        bool, msgspec.Meta(description="A new or returned problem in its 24-hour alert window with a line in scope.")
    ]
    first_seen_in_scope: Annotated[
        datetime | None, msgspec.Meta(description="Its earliest line in scope, in UTC. Null without lines in scope.")
    ]
    last_seen_in_scope: Annotated[
        datetime | None, msgspec.Meta(description="Its latest line in scope, in UTC. Null without lines in scope.")
    ]
    lines: Annotated[int, msgspec.Meta(description="The problem's lines in scope.")]
    clients: Annotated[int, msgspec.Meta(description="Distinct client addresses among those lines.")]
    granularity: Annotated[
        TimelineGranularity,
        msgspec.Meta(description="`hourly` up to 7 days and 1 hour, `daily` above, in the `tz` zone."),
    ]
    buckets: Annotated[
        list[str], msgspec.Meta(description="The bucket starts `counts` follows, oldest first, as ISO 8601 in UTC.")
    ]
    counts: Annotated[list[int], msgspec.Meta(description="The problem's lines per bucket, one for each of `buckets`.")]
    top_paths: Annotated[
        list[ProblemTop], msgspec.Meta(description="Up to 10 request paths with the most lines, most first.")
    ]
    top_clients: Annotated[
        list[ProblemClient], msgspec.Meta(description="Up to 10 client addresses with the most lines, most first.")
    ]
    hosts: Annotated[list[ProblemTop], msgspec.Meta(description="Up to 10 hosts with the most lines, most first.")]
    upstreams: Annotated[
        list[ProblemTop],
        msgspec.Meta(description="Up to 10 upstream origins or service names with the most lines, most first."),
    ]
    servers: Annotated[
        list[ProblemTop],
        msgspec.Meta(description="Up to 10 GeoMetrikks server names with the most lines, most first."),
    ]
    latest_raw_line: Annotated[
        str | None, msgspec.Meta(description="The latest line in scope as read. Null without lines in scope.")
    ]
    access_matches: Annotated[
        list[AccessStatusMatch],
        msgspec.Meta(
            description=(
                "Access log requests matched to up to 50 of the latest lines in scope, by status, most "
                "requests first."
            )
        ),
    ]


class ErrorMatch(msgspec.Struct, kw_only=True, rename="camel"):
    """The error line matched to an access log request, with its problem."""

    line: Annotated[ErrorLogLine, msgspec.Meta(description="The error line, as the error logs list returns it.")]
    problem_key: Annotated[str, msgspec.Meta(description="The key of the problem the line belongs to.")]
    level: Annotated[str, msgspec.Meta(description="The problem's error level.")]
    signature: Annotated[str, msgspec.Meta(description="The masked message every line of the problem shares.")]
    problem_lines: Annotated[
        int,
        msgspec.Meta(
            description=(
                "The problem's lines from `fromTimestamp` to `toTimestamp`, or every retained line when neither "
                "is given."
            )
        ),
    ]
    match_kind: Annotated[
        MatchKind,
        msgspec.Meta(
            description=(
                "`exact` when both rows carried the same nginx connection number, `probable` when matched on "
                "shared request fields and time alone."
            )
        ),
    ]


class ErrorMatchResponse(msgspec.Struct, kw_only=True, rename="camel"):
    """The error line matched to an access log request."""

    match: Annotated[
        ErrorMatch | None,
        msgspec.Meta(description="The matched error line with its problem. Null when none matches."),
    ]
