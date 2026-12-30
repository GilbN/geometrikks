"""Schemas for parsed log data - pure data, no ORM dependencies."""
from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime

from geometrikks.server.logging import get_logger

logger = get_logger(__name__)

# access_logs varchar widths for the fields a log line fills with free text.
ACCESS_LOG_COLUMN_WIDTHS: dict[str, int] = {
    "remote_user": 100,
    "method": 32,
    "http_version": 10,
    "host": 255,
    "city": 100,
    "country_code": 2,
    "country_name": 100,
}
# access_log_debug.parse_error width. A reason can quote the offending value.
PARSE_ERROR_WIDTH = 255
ASN_ORGANIZATION_WIDTH = 255
MAX_ASN = 2**32 - 1

# Fields already reported at warning level. Scanners send these by the
# thousand, so every later clip of a field logs at debug.
_clipped_fields_warned: set[str] = set()


def _replace_nul(text: str) -> str:
    """Swap NUL for U+FFFD. Postgres text cannot hold NUL, and one fails the whole ingestion batch."""
    return text.replace("\x00", "\ufffd")


@dataclass
class ParsedGeoData:
    """Geographic data extracted from GeoIP lookup."""

    latitude: float
    longitude: float
    geohash: str
    country_code: str
    country_name: str
    timestamp: datetime # The access log timestamp so we can set a correct time for GeoEvent
    state: str | None = None
    state_code: str | None = None
    city: str | None = None
    postal_code: str | None = None
    timezone: str | None = None
    autonomous_system_number: int | None = None
    autonomous_system_organization: str | None = None
    accuracy_radius_km: int | None = None


@dataclass
class ParsedAccessLog:
    """Parsed access log entry."""

    timestamp: datetime
    ip_address: str
    remote_user: str | None
    method: str | None
    url: str | None
    http_version: str | None
    status_code: int
    bytes_sent: int
    referrer: str | None
    user_agent: str | None
    request_time: float | None
    upstream_response_time: float | None
    host: str | None
    country_code: str | None
    country_name: str | None
    city: str | None
    autonomous_system_number: int | None = None
    autonomous_system_organization: str | None = None
    connection: int | None = None

    def __post_init__(self) -> None:
        # A visitor can put a NUL here: nginx decodes it from the Basic auth user name.
        for name, value in vars(self).items():
            if isinstance(value, str):
                setattr(self, name, _replace_nul(value))
        # A value wider than its varchar column fails the insert, and the
        # insert carries the whole ingestion batch with it.
        for name, width in ACCESS_LOG_COLUMN_WIDTHS.items():
            value = getattr(self, name)
            if value is not None and len(value) > width:
                setattr(self, name, value[:width])
                log = logger.debug if name in _clipped_fields_warned else logger.warning
                _clipped_fields_warned.add(name)
                log(
                    "log_field_clipped",
                    field=name, length=len(value), width=width, ip_address=self.ip_address,
                )


@dataclass
class ParsedLogRecord:
    """Complete parsed log record ready for ingestion service.

    This is a pure data container with no ORM dependencies.
    The ingestion service converts this to ORM models.
    """

    ip_address: str | None
    geo_data: ParsedGeoData | None
    access_log: ParsedAccessLog | None
    raw_line: str
    is_malformed: bool = field(default=False)
    parse_error: str | None = field(default=None)
    source: str = field(default="")
    log_format: str | None = field(default=None)
    server: str = field(default="")
    # The line's own timestamp, set whenever the line parsed, even when the
    # client IP gave no geo data or access log.
    timestamp: datetime | None = field(default=None)

    def __post_init__(self) -> None:
        self.raw_line = _replace_nul(self.raw_line)
        if self.parse_error is not None:
            self.parse_error = _replace_nul(self.parse_error)[:PARSE_ERROR_WIDTH]
