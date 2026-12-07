"""Wire shape of the heartbeat payload stored in instance_heartbeats.payload.

Every field, nested ones included, has a default so a row written by an older
or newer release still decodes. Keys are only ever added, never renamed or
repurposed.
"""
from datetime import datetime
from typing import Annotated, Any

import msgspec

ERROR_MESSAGE_MAX_CHARS = 500


class ForwardedAdvisory(msgspec.Struct, rename="camel", kw_only=True):
    """An advisory an instance reported about itself.

    severity is a plain str so a value from a newer release does not make the
    whole heartbeat undecodable. The evaluator maps unknown values later.
    """

    id: str
    severity: str = "warning"
    summary: str = ""
    detail: str | None = None
    remedy: str | None = None
    docs_url: str | None = None


class SourceReport(msgspec.Struct, rename="camel", kw_only=True):
    """A log source the instance tails."""

    kind: Annotated[str, msgspec.Meta(description="`file` or `loki`.")] = ""
    label: Annotated[str, msgspec.Meta(description="The file path, or the LogQL query of a Loki source.")] = ""
    server_name: Annotated[str, msgspec.Meta(description="The server name its log lines are recorded under.")] = ""
    log_format: Annotated[
        str | None, msgspec.Meta(description="The parser's log format, such as `traefik-json`. Null until it is known.")
    ] = None
    available: bool = True
    reason: Annotated[str | None, msgspec.Meta(description="Why the source is unavailable, when it is.")] = None
    parsed_lines: Annotated[
        int,
        msgspec.Meta(description="Lines parsed from this source since the instance started."),
    ] = 0
    last_read_at: Annotated[
        datetime | None,
        msgspec.Meta(description=(
            "When this instance last read a new line from this source. Format samples and empty polls "
            "do not count. Uses the instance's clock. Null until a line is read, or for older agents."
        )),
    ] = None
    last_parsed_at: Annotated[
        datetime | None,
        msgspec.Meta(description=(
            "When this instance last parsed a line from this source into a record with a client IP. "
            "Unmatched lines and ignored IPs do not count. Processing time, not log time or commit time. "
            "Null until a record is parsed, or for older agents."
        )),
    ] = None
    format_rejection: Annotated[
        str | None,
        msgspec.Meta(description=(
            "Why the source's log format was rejected at startup: `no-match` or `geo-only`. "
            "Null when it wasn't, or for older agents."
        )),
    ] = None
    detected_format: Annotated[
        str | None,
        msgspec.Meta(description=(
            "When the source's format was rejected, another log format that fully parsed a line of "
            "the startup sample without raising on any. Null when none did, or for older agents."
        )),
    ] = None
    size_bytes: Annotated[
        int | None,
        msgspec.Meta(description=(
            "File size in bytes once the file has been stat'd and while it is available. "
            "Null for Loki sources, unavailable files, before the first stat, or for older agents."
        )),
    ] = None
    modified_at: Annotated[
        datetime | None,
        msgspec.Meta(description=(
            "When the file was last modified, in UTC, once stat'd and while it is available. "
            "Null for Loki sources, unavailable files, before the first stat, or for older agents."
        )),
    ] = None


class ErrorSourceReport(msgspec.Struct, rename="camel", kw_only=True):
    """An error log source the instance reads."""

    path: Annotated[str, msgspec.Meta(description="The error log path or Loki LogQL query as configured.")] = ""
    kind: Annotated[str, msgspec.Meta(description="`file` or `loki`.")] = "file"
    log_format: Annotated[
        str | None,
        msgspec.Meta(description="The error log format (`nginx`, `traefik-json`, or `caddy-json`). Null when omitted."),
    ] = None
    server_name: Annotated[
        str, msgspec.Meta(description="The server name its error lines are recorded under.")
    ] = ""
    available: Annotated[
        bool, msgspec.Meta(description="False while the instance cannot read this error log.")
    ] = True
    reason: Annotated[
        str | None,
        msgspec.Meta(
            description=(
                "`missing` or `unreadable` while a file cannot be read, `unreachable` or `rejected` while a "
                "Loki query cannot be read, `paused` while error ingestion waits for the database, `failed` "
                "when it failed to start, stopped on its own or failed a GeoIP reload. Null while the source "
                "is available."
            )
        ),
    ] = None
    lines_read: Annotated[
        int, msgspec.Meta(description="Lines read from this source since error ingestion last started.")
    ] = 0
    skipped_lines: Annotated[
        int,
        msgspec.Meta(
            description=(
                "Raw lines from this source skipped since error ingestion last started: unparsed lines, "
                "orphaned continuation lines, or access-log entries skipped by JSON error formats."
            )
        ),
    ] = 0
    size_bytes: Annotated[
        int | None,
        msgspec.Meta(
            description=(
                "File size in bytes from the latest stat while the source is available. "
                "Null for Loki sources, while unavailable, before the first stat, or for older agents."
            )
        ),
    ] = None


class JobReport(msgspec.Struct, rename="camel", kw_only=True):
    """A scheduler job on the instance."""

    id: str = ""
    name: str = ""
    next_run_time: datetime | None = None
    last_start: datetime | None = None
    last_status: Annotated[str | None, msgspec.Meta(description="`success`, `error` or `missed`.")] = None
    last_error: Annotated[
        str | None, msgspec.Meta(description=f"The error of the last run, cut to {ERROR_MESSAGE_MAX_CHARS} characters.")
    ] = None


class LastErrorReport(msgspec.Struct, rename="camel", kw_only=True):
    """The last failed database write on the instance."""

    message: str = ""
    at: datetime | None = None


class DatabaseLinkReport(msgspec.Struct, rename="camel", kw_only=True):
    """The TLS state of the instance's database connection."""

    encrypted: Annotated[
        bool, msgspec.Meta(description="The session that wrote this heartbeat uses TLS.")
    ] = False
    server_verified: Annotated[
        bool,
        msgspec.Meta(description="The instance checked the server's certificate chain and its name."),
    ] = False


class HeartbeatPayload(msgspec.Struct, rename="camel", kw_only=True):
    """The details an instance sends with each heartbeat.

    The 5-minute counts are null until the instance has run for 5 minutes.
    """

    health: Annotated[
        dict[str, Any],
        msgspec.Meta(
            description=(
                "The instance's health report as raw JSON. The instance's `health` field holds the same report with a "
                "schema."
            )
        ),
    ] = {}
    jobs: list[JobReport] = []
    last_error: LastErrorReport | None = None
    lines_5m: Annotated[int | None, msgspec.Meta(description="Log lines parsed in the last 5 minutes.")] = None
    failed_5m: Annotated[
        int | None,
        msgspec.Meta(description="Records that failed to write in the last 5 minutes."),
    ] = None
    written_5m: Annotated[int | None, msgspec.Meta(description="Records written in the last 5 minutes.")] = None
    written_per_minute: Annotated[
        list[int] | None,
        msgspec.Meta(
            description=(
                "Records written in each complete minute, oldest first, for up to the last 32 minutes."
                " Null when the instance does not ingest or has no complete minute yet."
            )
        ),
    ] = None
    written_per_minute_until: Annotated[
        datetime | None, msgspec.Meta(description="The end of the newest minute in writtenPerMinute, in UTC.")
    ] = None
    failed_batches_5m: Annotated[
        int | None, msgspec.Meta(description="Database writes that failed in the last 5 minutes.")
    ] = None
    processed_records: Annotated[
        int | None,
        msgspec.Meta(description=(
            "Parsed records passed to a database write since the instance started. "
            "Null when access ingestion is disabled or for older agents."
        )),
    ] = None
    skipped_lines: Annotated[
        int | None,
        msgspec.Meta(description=(
            "Log lines that did not match the log format since the instance started. "
            "Null when access ingestion is disabled or for older agents."
        )),
    ] = None
    ignored_lines: Annotated[
        int | None,
        msgspec.Meta(description=(
            "Log lines ignored by LOGPARSER_IGNORE_IPS since the instance started. "
            "Null when access ingestion is disabled or for older agents."
        )),
    ] = None
    recent_starts: Annotated[
        list[datetime], msgspec.Meta(description="When the process started, for up to its last 10 starts.")
    ] = []
    name_conflict_at: Annotated[
        datetime | None,
        msgspec.Meta(description="When another process last sent heartbeats under the same instance name."),
    ] = None
    server_names: Annotated[
        list[str], msgspec.Meta(description="The server names the instance records log lines under.")
    ] = []
    sources: list[SourceReport] = []
    error_sources: Annotated[
        list[ErrorSourceReport],
        msgspec.Meta(
            description=(
                "Each configured error log source in LOGPARSER_ERROR_LOG_PATHS and LOKI_ERROR_LOG_QUERIES, "
                "files first then Loki queries. Empty when none are set, or for older agents."
            )
        ),
    ] = msgspec.field(default_factory=list)
    error_ignored_lines: Annotated[
        int,
        msgspec.Meta(
            description=(
                "Since error ingestion last started, error log entries ignored because the client IP is in "
                "LOGPARSER_IGNORE_IPS. A multi-line entry counts once."
            )
        ),
    ] = 0
    error_dropped_lines: Annotated[
        int,
        msgspec.Meta(
            description=(
                "Error log entries lost to failed database writes since error ingestion last started. "
                "A multi-line entry counts once."
            )
        ),
    ] = 0
    instance_name_source: Annotated[
        str,
        msgspec.Meta(
            description="`configured` when APP_INSTANCE_NAME is set, `fallback` when the name is the default."
        ),
    ] = "fallback"
    database_link: Annotated[
        DatabaseLinkReport | None,
        msgspec.Meta(
            description=(
                "The TLS state of the instance's database connection. Null from an older release or when the state "
                "could not be read."
            )
        ),
    ] = None


def decode_payload(raw: dict[str, Any]) -> HeartbeatPayload | None:
    """Decode a stored payload; None when it does not fit the schema."""
    try:
        return msgspec.convert(raw, HeartbeatPayload, strict=False)
    except msgspec.ValidationError:
        return None


def payload_advisories(payload: HeartbeatPayload) -> list[ForwardedAdvisory]:
    """The advisories inside payload.health, skipping malformed entries."""
    raw_advisories = payload.health.get("advisories")
    if not isinstance(raw_advisories, list):
        return []
    advisories: list[ForwardedAdvisory] = []
    for raw_advisory in raw_advisories:
        try:
            advisories.append(
                msgspec.convert(raw_advisory, ForwardedAdvisory, strict=False)
            )
        except msgspec.ValidationError:
            continue
    return advisories
