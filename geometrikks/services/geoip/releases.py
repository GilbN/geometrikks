"""Install City and ASN independently from one immutable release."""

import hashlib
import json
import logging
import re
import tempfile
import threading
import time
from collections.abc import Generator
from contextlib import closing, contextmanager
from dataclasses import dataclass
from datetime import datetime
from io import BytesIO
from pathlib import Path
from typing import BinaryIO

import httpx2
import maxminddb

from geometrikks.lib.geoip import Edition, ProviderSpec
from geometrikks.lib.outbound import USER_AGENT
from geometrikks.services.geoip.archives import (
    MIB,
    InvalidRelease,
    complete_notices,
    require,
    unpack,
)

FEED = "https://geoip.geometrikks.dev"
RELEASES = "https://github.com/GilbN/geometrikks-geoip/releases/download"
REDIRECT_HOSTS = {"release-assets.githubusercontent.com", "objects.githubusercontent.com"}
_refresh_lock = threading.Lock()


@dataclass(frozen=True)
class Record:
    url: str
    size: int
    build: int
    archive_hash: str
    database_hash: str


@dataclass(frozen=True)
class Installed:
    build: int
    digest: str
    complete: bool


def _digest(path: Path) -> str:
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _build(path: Path, edition: Edition) -> int:
    with maxminddb.open_database(str(path)) as reader:
        metadata = reader.metadata()
        require(metadata.database_type == edition.database_type and metadata.ip_version == 6, "wrong database edition")
        require(0 < metadata.build_epoch <= time.time(), "invalid database build time")
        return metadata.build_epoch


def _notice_dir(dest: Path, spec: ProviderSpec, edition: Edition, digest: str) -> Path:
    directory = dest.parent
    for component in ("notices", spec.provider, edition.key, digest):
        directory /= component
        require(not directory.is_symlink(), "invalid notice directory")
    return directory


def _installed(dest: Path, spec: ProviderSpec, edition: Edition) -> Installed | None:
    require(not dest.is_symlink(), "managed database is a symlink")
    if not dest.is_file():
        return None
    try:
        build = _build(dest, edition)
    except (ValueError, maxminddb.InvalidDatabaseError, InvalidRelease):
        return None
    digest = _digest(dest)
    return Installed(build, digest, complete_notices(spec, _notice_dir(dest, spec, edition, digest)))


@contextmanager
def _private_requests() -> Generator[None]:
    # The client logs signed URLs at INFO and the transport logs Location
    # headers at DEBUG. Suppress only this download thread's protocol logs.
    worker = threading.get_ident()

    def other_thread(record: logging.LogRecord) -> bool:
        return record.thread != worker

    loggers = [logging.getLogger(name) for name in (
        "httpx2", "httpcore2.http11", "httpcore2.http2", "httpcore2.connection", "httpcore2.proxy", "httpcore2.socks",
    )]
    for logger in loggers:
        logger.addFilter(other_thread)
    try:
        yield
    finally:
        for logger in loggers:
            logger.removeFilter(other_thread)


@dataclass(frozen=True)
class ReleaseClient:
    client: httpx2.Client
    retry_waits: tuple[float, ...]
    stop: threading.Event

    def send(self, url: str) -> httpx2.Response:
        waits = iter(self.retry_waits)
        while True:
            require(not self.stop.is_set(), "refresh cancelled")
            # A fresh request per hop keeps cookies out of redirect requests.
            request = httpx2.Request("GET", url, headers={"User-Agent": USER_AGENT, "Accept-Encoding": "identity"})
            try:
                return self.client.send(request, stream=True)
            except (httpx2.ConnectError, httpx2.ConnectTimeout):
                wait = next(waits, None)
                if wait is None or self.stop.wait(wait):
                    raise


def _fetch(transport: ReleaseClient, url: str, output: BinaryIO, limit: int, *, asset: bool) -> None:
    for _hop in range(6):
        with closing(transport.send(url)) as response:
            if asset and response.has_redirect_location:
                redirect = httpx2.URL(response.headers["location"])
                require(
                    redirect.scheme == "https" and redirect.host in REDIRECT_HOSTS
                    and not redirect.userinfo and redirect.port is None and not redirect.fragment,
                    "invalid asset redirect",
                )
                url = str(redirect)
                continue
            require(response.status_code == 200, f"HTTP {response.status_code}")
            for chunk in response.iter_raw():
                require(not transport.stop.is_set(), "refresh cancelled")
                require(output.tell() + len(chunk) <= limit, "response exceeds size limit")
                output.write(chunk)
            return
    raise InvalidRelease("too many redirects")


def _manifest(transport: ReleaseClient, spec: ProviderSpec) -> dict:
    buffer = BytesIO()
    _fetch(transport, f"{FEED}/{spec.provider}/manifest-v1.json", buffer, 64 * 1024, asset=False)
    data = json.loads(buffer.getvalue().decode("utf-8"))
    require(isinstance(data, dict) and type(data.get("schema")) is int and data["schema"] == 1, "invalid schema")
    require(data.get("provider") == spec.provider, "wrong provider")
    tag = data.get("tag")
    require(isinstance(tag, str) and re.fullmatch(rf"{re.escape(spec.provider)}-[0-9]{{4}}\.[0-9]{{2}}\.[0-9]{{2}}\.[1-9][0-9]*", tag),
            "invalid release tag")
    datetime.strptime(tag.removeprefix(f"{spec.provider}-")[:10], "%Y.%m.%d")
    return data


def _record(data: dict, edition: Edition) -> Record:
    legacy = all(isinstance(data.get(key), dict) and "download_url" not in data[key] for key in ("city", "asn"))
    entry = data.get(edition.key)
    if not isinstance(entry, dict):
        raise InvalidRelease("missing edition")
    expected = f"{RELEASES}/{data['tag']}/{edition.asset}"
    url = expected if legacy else entry.get("download_url")
    require(url == expected, "invalid asset link")
    size = entry.get("size")
    build = entry.get("build_epoch")
    require(type(size) is int and 0 < size <= 128 * MIB, "invalid archive size")
    require(type(build) is int and 0 < build <= time.time(), "invalid build time")
    for key in ("archive_sha256", "mmdb_sha256"):
        require(isinstance(entry.get(key), str) and re.fullmatch("[0-9a-f]{64}", entry[key]), "invalid digest")
    return Record(url, size, build, entry["archive_sha256"], entry["mmdb_sha256"])


def _install(
    transport: ReleaseClient, spec: ProviderSpec, edition: Edition, dest: Path,
    local: Installed | None, record: Record,
) -> None:
    if local and local.build > record.build:
        require(local.complete, "feed predates local database with missing notices")
        return
    matches = local is not None and local.digest == record.database_hash
    if local and matches:
        require(local.build == record.build, "database build mismatch")
        if local.complete:
            return
    dest.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix=".geoip-", dir=dest.parent) as directory:
        stage = Path(directory)
        archive = stage / "archive"
        with archive.open("xb") as output:
            _fetch(transport, record.url, output, record.size, asset=True)
            require(output.tell() == record.size, "archive size mismatch")
        require(_digest(archive) == record.archive_hash, "archive digest mismatch")
        database = stage / edition.filename
        notices = unpack(spec, edition, archive, database)
        require(_digest(database) == record.database_hash, "database digest mismatch")
        require(_build(database, edition) == record.build, "database build mismatch")
        require(not transport.stop.is_set(), "refresh cancelled")
        target = _notice_dir(dest, spec, edition, record.database_hash)
        target.mkdir(parents=True, exist_ok=True)
        for name, content in notices.items():
            notice = stage / name
            notice.write_bytes(content)
            notice.replace(target / name)
        if not matches:
            database.replace(dest)


def _reason(exc: Exception) -> str:
    if isinstance(exc, InvalidRelease):
        return str(exc)
    if isinstance(exc, httpx2.HTTPError):
        return "network request failed"
    if isinstance(exc, OSError):
        return "file operation failed"
    return "invalid or unreadable data"


def refresh_releases(
    spec: ProviderSpec, city: Path, asn: Path, refresh_days: int, *, force: bool, stop: threading.Event,
    retry_waits: tuple[float, ...] = (),
) -> dict[str, str]:
    """Run in a worker thread. Only checked diagnostics may reach the job history."""
    errors: dict[str, str] = {}
    targets = ((spec.city, city), (spec.asn, asn))
    installed = {}
    with _refresh_lock:
        for edition, dest in targets:
            try:
                installed[edition.key] = _installed(dest, spec, edition)
            except Exception as exc:
                errors[edition.key] = f"local check: {_reason(exc)}"
        cutoff = time.time() - refresh_days * 86400
        if not force and not errors and all(db and db.complete and db.build >= cutoff for db in installed.values()):
            return {}
        with _private_requests(), httpx2.Client(timeout=httpx2.Timeout(120, connect=10), follow_redirects=False) as client:
            transport = ReleaseClient(client, retry_waits, stop)
            try:
                data = _manifest(transport, spec)
            except Exception as exc:
                return {"manifest": _reason(exc)}
            for edition, dest in targets:
                if edition.key in errors:
                    continue
                try:
                    record = _record(data, edition)
                    _install(transport, spec, edition, dest, installed[edition.key], record)
                except Exception as exc:
                    errors[edition.key] = f"release: {_reason(exc)}"
    return errors
