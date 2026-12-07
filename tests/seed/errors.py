"""nginx error log lines for the seeded requests that nginx would have logged one for.

The maker writes each line in nginx's error log format and parses it with the
app's own adapter, so its problem key, signature and request fields are the
ones live ingestion would store. Opening a seeded 502, 503 or 504 on Access
Logs shows its line as a Probable proxy error, because the seeded access lines
have no ``$connection``.
"""

from __future__ import annotations

import random
from datetime import UTC, datetime, timedelta
from typing import TYPE_CHECKING
from zoneinfo import ZoneInfo

from geometrikks.services.logparser.error_formats import parse_error_line
from geometrikks.services.logparser.error_lines import ErrorLine
from tests.seed.catalog import SITES
from tests.seed.config import SeedConfig

if TYPE_CHECKING:
    from tests.seed.traffic import AccessLogRow

UTC_ZONE = ZoneInfo("UTC")

# The upstream nginx proxies each host to, as a Docker network address.
UPSTREAMS: dict[str, str] = {
    host: f"http://172.18.0.{index + 10}:{port}"
    for index, (host, port) in enumerate(zip(SITES, (80, 80, 8096, 3000, 3001, 9091, 8123), strict=True))
}

# media.example.com's backend refuses connections for this long before the
# window ends, so that problem is first seen inside the last 24 hours and the
# Error Logs page marks it new. OUTAGE_SHARE of the host's requests in that
# time turn into 502s.
OUTAGE_HOST = "media.example.com"
OUTAGE = timedelta(hours=18)
OUTAGE_SHARE = 0.5
CLIENT_CLOSED_SHARE = 0.3

BUFFERED_MIN_BYTES = 512_000
BUFFERED_SHARE = 0.5
HANDSHAKE_SHARE = 0.03
# Time between config reloads. Each reload logs the stapling warning once per server.
RELOAD_EVERY = timedelta(days=3)
STAPLING_CERT = "/etc/letsencrypt/live/example.com/fullchain.pem"


class ErrorLineMaker:
    """Writes the nginx error line for a seeded request, when nginx would have logged one.

    Draws from its own random stream, so the access log history of a seed
    differs from one without error lines only in the outage's 502s.
    """

    def __init__(self, config: SeedConfig) -> None:
        self.config = config
        self.rng = random.Random(f"{config.seed}-error-lines")
        self._connections = {server: self.rng.randint(10_000, 90_000) for server in config.servers}
        self._outage_start = config.end - OUTAGE

    def in_outage(self, log: AccessLogRow) -> AccessLogRow:
        """The request, or the 502 it became while the outage host's backend was down."""
        if (
            log.host != OUTAGE_HOST
            or log.method is None
            or log.timestamp < self._outage_start
            or self.rng.random() >= OUTAGE_SHARE
        ):
            return log
        request_time = round(self.rng.uniform(0.001, 0.004), 3)
        return log._replace(
            status_code=502,
            bytes_sent=0 if log.method == "HEAD" else self.rng.randint(150, 600),
            request_time=request_time,
            upstream_response_time=round(request_time * self.rng.uniform(0.3, 0.9), 3),
        )

    def for_request(self, log: AccessLogRow) -> ErrorLine | None:
        """The error line for a request nginx proxied, or None when nginx logs nothing for it."""
        if log.method is None or log.url is None or log.host is None:
            return None
        status = log.status_code
        if status == 502:
            if log.host == OUTAGE_HOST and log.timestamp >= self._outage_start:
                return self._request_line(
                    log, "error", "connect() failed (111: Connection refused) while connecting to upstream"
                )
            return self._request_line(
                log, "error", "upstream prematurely closed connection while reading response header from upstream"
            )
        if status == 504:
            return self._request_line(
                log, "error", "upstream timed out (110: Connection timed out) while reading response header from upstream"
            )
        if status == 503:
            excess = f"{self.rng.uniform(5, 40):.3f}"
            return self._request_line(
                log, "error", f'limiting requests, excess: {excess} by zone "perip"', upstream=False
            )
        if status == 499 and self.rng.random() < CLIENT_CLOSED_SHARE:
            return self._request_line(
                log,
                "info",
                "epoll_wait() reported that client prematurely closed connection, "
                "so upstream connection is closed too while reading upstream",
            )
        if (
            status == 200
            and log.bytes_sent >= BUFFERED_MIN_BYTES
            and log.upstream_response_time is not None
            and self.rng.random() < BUFFERED_SHARE
        ):
            bucket = self.rng.randint(1, 9)
            name = self.rng.randint(1, 99_999)
            return self._request_line(
                log,
                "warn",
                "an upstream response is buffered to a temporary file "
                f"/var/cache/nginx/proxy_temp/{bucket}/{name % 100:02d}/{name:010d} while reading upstream",
            )
        return None

    def for_probe(self, log: AccessLogRow) -> ErrorLine | None:
        """Now and then, the TLS handshake failure a scanner's probe leaves in the error log."""
        if self.rng.random() >= HANDSHAKE_SHARE:
            return None
        line = (
            f"{self._head(log.server, log.timestamp, 'crit')}"
            "SSL_do_handshake() failed (SSL: error:0A00006C:SSL routines::bad key share) while SSL handshaking, "
            f"client: {log.ip_address}, server: 0.0.0.0:443"
        )
        return self._parse(line, log.server, log)

    def server_lines(self) -> list[ErrorLine]:
        """The warning each config reload logs, with no client, every few days on every server."""
        lines: list[ErrorLine] = []
        start, end = self.config.start.astimezone(UTC), self.config.end.astimezone(UTC)
        for server in self.config.servers:
            moment = start + timedelta(hours=self.rng.uniform(1, 30))
            while moment < end:
                line = (
                    f"{moment:%Y/%m/%d %H:%M:%S} [warn] 1#1: "
                    f'"ssl_stapling" ignored, no OCSP responder URL in the certificate "{STAPLING_CERT}"'
                )
                lines.append(self._parse(line, server, None))
                moment += RELOAD_EVERY + timedelta(hours=self.rng.uniform(-12, 12))
        return lines

    def _request_line(
        self, log: AccessLogRow, level: str, message: str, *, upstream: bool = True
    ) -> ErrorLine:
        assert log.host is not None
        line = (
            f"{self._head(log.server, log.timestamp, level)}{message}, "
            f"client: {log.ip_address}, server: {log.host}, "
            f'request: "{log.method} {log.url} {log.http_version or "HTTP/1.1"}"'
        )
        if upstream:
            line += f', upstream: "{UPSTREAMS[log.host]}{log.url}"'
        line += f', host: "{log.host}"'
        if log.referrer:
            line += f', referrer: "{log.referrer}"'
        return self._parse(line, log.server, log)

    def _head(self, server: str, timestamp: datetime, level: str) -> str:
        self._connections[server] += self.rng.randint(1, 40)
        worker = 29 + self.rng.randint(0, 3)
        return f"{timestamp:%Y/%m/%d %H:%M:%S} [{level}] {worker}#{worker}: *{self._connections[server]} "

    @staticmethod
    def _parse(raw: str, server: str, log: AccessLogRow | None) -> ErrorLine:
        line = parse_error_line(raw, UTC_ZONE)
        if line is None:
            raise AssertionError(f"the nginx error adapter refused a seeded line: {raw}")
        line.server = server
        if log is not None:
            line.country_code = log.country_code
            line.country_name = log.country_name
            line.city = log.city
            line.autonomous_system_number = log.autonomous_system_number
            line.autonomous_system_organization = log.autonomous_system_organization
        return line
