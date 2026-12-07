"""Registry and dispatch for proxy error log format adapters."""
from __future__ import annotations

from zoneinfo import ZoneInfo

from geometrikks.services.logparser.error_lines import (
    ErrorLine,
    ErrorLogFormat,
    SkipReason,
    finalize_error_line,
)

from .caddy import CaddyJsonErrorFormat
from .nginx import NginxErrorFormat
from .traefik import TraefikJsonErrorFormat

ERROR_FORMAT_ADAPTERS: dict[str, ErrorLogFormat] = {
    adapter.name: adapter
    for adapter in (
        NginxErrorFormat(),
        TraefikJsonErrorFormat(),
        CaddyJsonErrorFormat(),
    )
}


def get_error_format(log_format: str) -> ErrorLogFormat:
    """Return the adapter registered for ``log_format``, raising ValueError if unknown."""
    adapter = ERROR_FORMAT_ADAPTERS.get(log_format)
    if adapter is None:
        raise ValueError(
            f"Unknown error log format {log_format!r}; allowed: {list(ERROR_FORMAT_ADAPTERS)}"
        )
    return adapter


def parse_with_adapter(
    adapter: ErrorLogFormat, line: str, zone: ZoneInfo
) -> tuple[ErrorLine | None, SkipReason | None]:
    """Parse one error log head line with a resolved adapter and finalize it."""
    result = adapter.parse(line, zone)
    if isinstance(result, SkipReason):
        return None, result
    source_timezone = zone.key if adapter.uses_source_timezone else None
    return finalize_error_line(result, log_format=adapter.name, source_timezone=source_timezone), None


def parse_error_line_result(
    line: str, zone: ZoneInfo, *, log_format: str = "nginx"
) -> tuple[ErrorLine | None, SkipReason | None]:
    """Parse one error log head line and finalize it, or return its skip reason."""
    return parse_with_adapter(get_error_format(log_format), line, zone)


def parse_error_line(line: str, zone: ZoneInfo, *, log_format: str = "nginx") -> ErrorLine | None:
    """Parse one error log head line, or return None when it does not parse."""
    error_line, _reason = parse_error_line_result(line, zone, log_format=log_format)
    return error_line


__all__ = [
    "ERROR_FORMAT_ADAPTERS",
    "CaddyJsonErrorFormat",
    "NginxErrorFormat",
    "TraefikJsonErrorFormat",
    "get_error_format",
    "parse_error_line",
    "parse_error_line_result",
    "parse_with_adapter",
]
