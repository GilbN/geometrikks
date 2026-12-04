"""Wire shapes for the error logs API."""
from __future__ import annotations

from datetime import datetime
from typing import Annotated

import msgspec

from geometrikks.domain.logs.timeline import TimelineGranularity

# nginx's levels, most severe first.
ERROR_LEVELS = ("emerg", "alert", "crit", "error", "warn", "notice", "info", "debug")


class ErrorLogLine(msgspec.Struct, kw_only=True, rename="camel"):
    """One proxy error log line with the request fields nginx wrote after the message."""

    id: Annotated[int, msgspec.Meta(description="The line's id. Pass it with `timestamp` as `at` to read it again.")]
    timestamp: Annotated[datetime, msgspec.Meta(description="When nginx wrote the line, in UTC.")]
    level: Annotated[str, msgspec.Meta(description="The nginx level, such as `error` or `crit`.")]
    message: Annotated[str, msgspec.Meta(description="The message as written, without the request fields.")]
    problem_key: Annotated[str, msgspec.Meta(description="The key of the problem the line belongs to.")]
    client_ip: Annotated[str | None, msgspec.Meta(description="The `client:` address. Null when nginx wrote none.")]
    country_code: Annotated[str | None, msgspec.Meta(description="The client's two-letter country code from GeoIP.")]
    country_name: Annotated[str | None, msgspec.Meta(description="The client's country name from GeoIP.")]
    city: Annotated[str | None, msgspec.Meta(description="The client's city from GeoIP.")]
    autonomous_system_number: Annotated[
        int | None, msgspec.Meta(description="The client's autonomous system number from GeoLite2 ASN.")
    ]
    autonomous_system_organization: Annotated[
        str | None, msgspec.Meta(description="The client's network name from GeoLite2 ASN.")
    ]
    method: Annotated[str | None, msgspec.Meta(description="The request method from `request:`.")]
    url: Annotated[str | None, msgspec.Meta(description="The request path and query from `request:`.")]
    http_version: Annotated[str | None, msgspec.Meta(description="The HTTP version from `request:`.")]
    host: Annotated[str | None, msgspec.Meta(description="The `host:` value nginx wrote.")]
    server_name: Annotated[str | None, msgspec.Meta(description="nginx's `server:` value, the matched server block.")]
    upstream: Annotated[
        str | None, msgspec.Meta(description="The upstream's origin, such as `http://127.0.0.1:8051`, without a path.")
    ]
    referrer: Annotated[str | None, msgspec.Meta(description="The `referrer:` value nginx wrote.")]
    context: Annotated[
        str | None,
        msgspec.Meta(description="What nginx was doing, such as `while connecting to upstream`. Null when it said nothing."),
    ]
    connection: Annotated[int | None, msgspec.Meta(description="nginx's connection number, the `*N` after the pid.")]
    pid: Annotated[int, msgspec.Meta(description="The nginx worker's process id.")]
    tid: Annotated[int, msgspec.Meta(description="The nginx worker's thread id.")]
    server: Annotated[str | None, msgspec.Meta(description="The GeoMetrikks server name that read the line.")]
    log_format: Annotated[str, msgspec.Meta(description="The error log format the line was read with, such as `nginx`.")]
    source_timezone: Annotated[
        str, msgspec.Meta(description="The IANA zone the source's local timestamps were read in.")
    ]
    raw_line: Annotated[str, msgspec.Meta(description="The line as read, clipped at 2,048 bytes.")]


class ErrorTimelineBucket(msgspec.Struct, kw_only=True, rename="camel"):
    """The error lines logged in one hour or day, by nginx level."""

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
        msgspec.Meta(description="`hourly` up to 7 days and 1 hour, `daily` above, in the `tz` zone."),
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
                "Every bucket from the one holding the start through the last one that has begun, empty ones "
                "with zeros. When the range starts before ANALYTICS_RAW_RETENTION_DAYS ago, they start at that "
                "cutoff, or earlier at the first bucket with lines that retention has not removed yet."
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

    levels: Annotated[list[str], msgspec.Meta(description="nginx levels, most severe first.")]
    hosts: Annotated[list[str], msgspec.Meta(description="`host:` values, sorted.")]
    servers: Annotated[list[str], msgspec.Meta(description="GeoMetrikks server names, sorted.")]
    upstreams: Annotated[list[str], msgspec.Meta(description="Upstream origins, sorted.")]


class ErrorLogStatus(msgspec.Struct, kw_only=True, rename="camel"):
    """Whether error logs are set up or have lines, and how many problems are new."""

    enabled: Annotated[bool, msgspec.Meta(description="This instance has LOGPARSER_ERROR_LOG_PATHS set.")]
    has_lines: Annotated[bool, msgspec.Meta(description="The database holds at least one error line.")]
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
    level: Annotated[str, msgspec.Meta(description="The problem's nginx level.")]
    signature: Annotated[str, msgspec.Meta(description="The masked message every line of the problem shares.")]
    first_seen: Annotated[
        datetime,
        msgspec.Meta(description="When the problem was first seen, in UTC. Kept after retention drops its lines."),
    ]
    lines: Annotated[
        int,
        msgspec.Meta(
            description=(
                "The problem's lines from `fromTimestamp` to `toTimestamp`, or every retained line when neither "
                "is given."
            )
        ),
    ]


class AccessMatchRow(msgspec.Struct, kw_only=True, rename="camel"):
    """The access log request that probably wrote an error line."""

    id: Annotated[int, msgspec.Meta(description="The access log line's id.")]
    timestamp: Annotated[str, msgspec.Meta(description="The access log line's timestamp, as ISO 8601 in UTC.")]
    status_code: Annotated[int, msgspec.Meta(description="The status the client got.")]
    server: Annotated[str | None, msgspec.Meta(description="The GeoMetrikks server name that read it.")]
    host: Annotated[str | None, msgspec.Meta(description="The Host header value the access line carries.")]


class ErrorLogRecord(msgspec.Struct, kw_only=True, rename="camel"):
    """One error line with its problem and its probable access log request."""

    line: Annotated[ErrorLogLine, msgspec.Meta(description="The line, as the list returns it.")]
    problem: Annotated[
        ErrorLogRecordProblem, msgspec.Meta(description="The problem the line belongs to, with its line count.")
    ]
    access_match: Annotated[
        AccessMatchRow | None,
        msgspec.Meta(description="The probable access log request behind the line. Null when none matches."),
    ]

