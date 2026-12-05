"""Enumerate, resolve and tail application/access log files.

resolve() is the download allowlist: a (kind, name) pair is only served if
list_files() enumerates it, so no client-supplied path ever hits the
filesystem directly.
"""

from __future__ import annotations

import json
import os
import re
import stat
from collections import deque
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Literal, TypedDict, cast

from geometrikks.server.logging import LOGIN_LOG_NAME, LOGIN_LOGGER_NAME, MAIN_LOG_NAME

if TYPE_CHECKING:
    from geometrikks.config.settings import Settings

_LOGIN_LINE_RE = re.compile(
    r'^(?P<timestamp>\S+) (?P<event>[A-Za-z0-9_]+) user="(?P<user>[^"]*)" ip=(?P<ip>\S+)'
    r'(?: key="(?P<key>[^"]*)")?$'
)

_WARNING_LOGIN_EVENTS = frozenset({"login_failed", "api_key_rejected"})

LogFileKind = Literal["app", "login", "access"]


# App-log records are structlog JSONL events, so they carry arbitrary
# additional context keys at runtime; a TypedDict is a plain dict, so
# those keys pass through the API untouched while the schema documents
# the fields every record can be expected to have.
class LogTailRecord(TypedDict, total=False):
    """One log record.

    An app log record holds the JSON event as GeoMetrikks wrote it, with more keys than these. A login log
    record has `timestamp`, `level`, `event`, `logger` and `user`, plus `ip` and `key` when the line has them.
    """

    timestamp: str
    level: str
    event: str
    logger: str
    exception: str
    user: str
    ip: str
    key: str


@dataclass
class LogFileEntry:
    name: str
    kind: LogFileKind
    size_bytes: int
    modified_at: datetime | None
    available: bool
    path: str | None = None


def _entry(path: Path, kind: LogFileKind, name: str | None = None) -> LogFileEntry:
    configured_path = str(path) if kind == "access" else None
    try:
        stat_result = path.stat()
        readable = stat.S_ISREG(stat_result.st_mode) and os.access(path, os.R_OK)
        return LogFileEntry(
            name=name or path.name,
            kind=kind,
            size_bytes=stat_result.st_size,
            modified_at=datetime.fromtimestamp(stat_result.st_mtime, tz=UTC),
            available=readable,
            path=configured_path,
        )
    except OSError:
        return LogFileEntry(
            name=name or path.name,
            kind=kind,
            size_bytes=0,
            modified_at=None,
            available=False,
            path=configured_path,
        )


class LogFilesService:
    def __init__(self, log_dir: Path, access_log_paths: list[Path]) -> None:
        self._log_dir = log_dir
        self._access_log_paths = access_log_paths

    def _candidates(self) -> list[tuple[LogFileEntry, Path]]:
        pairs: list[tuple[LogFileEntry, Path]] = []
        for stem, kind in ((MAIN_LOG_NAME, "app"), (LOGIN_LOG_NAME, "login")):
            active = self._log_dir / stem
            if active.exists():
                pairs.append((_entry(active, kind), active))
            for archive in sorted(self._log_dir.glob(f"{stem}.*.gz")):
                pairs.append((_entry(archive, kind), archive))
        seen: dict[str, int] = {}
        for path in self._access_log_paths:
            name = path.name
            if name in seen:  # two configured paths with the same basename
                seen[name] += 1
                name = f"{path.name}.{seen[path.name]}"
            else:
                seen[name] = 1
            pairs.append((_entry(path, "access", name=name), path))
        return pairs

    def list_files(self) -> list[LogFileEntry]:
        return [entry for entry, _ in self._candidates()]

    def resolve(self, kind: str, name: str) -> Path | None:
        """Allowlisted download resolution; None for anything not listed."""
        for entry, path in self._candidates():
            if entry.kind == kind and entry.name == name and entry.available:
                return path
        return None

    def tail_main(self, lines: int) -> list[LogTailRecord]:
        """Last N parsed JSONL records of the main log; malformed lines skipped."""
        main = self._log_dir / MAIN_LOG_NAME
        if not main.is_file():
            return []
        with main.open("r", encoding="utf-8", errors="replace") as fh:
            raw = deque(fh, maxlen=lines)
        records: list[LogTailRecord] = []
        for line in raw:
            try:
                parsed = json.loads(line)
            except json.JSONDecodeError:
                continue
            if isinstance(parsed, dict):
                records.append(cast("LogTailRecord", parsed))
        return records

    def tail_login(self, lines: int) -> list[LogTailRecord]:
        """Last N parsed records of the plain-text login log; malformed lines skipped."""
        login = self._log_dir / LOGIN_LOG_NAME
        if not login.is_file():
            return []
        with login.open("r", encoding="utf-8", errors="replace") as fh:
            raw = deque(fh, maxlen=lines)
        records: list[LogTailRecord] = []
        for line in raw:
            match = _LOGIN_LINE_RE.match(line.rstrip("\r\n"))
            if match is None:
                continue
            event = match.group("event")
            ip = match.group("ip")
            record: LogTailRecord = {
                "timestamp": match.group("timestamp"),
                "level": "warning" if event in _WARNING_LOGIN_EVENTS else "info",
                "event": event,
                "logger": LOGIN_LOGGER_NAME,
                "user": match.group("user"),
            }
            if ip != "-":
                record["ip"] = ip
            key_name = match.group("key")
            if key_name is not None:
                record["key"] = key_name
            records.append(record)
        return records


def create_log_files_service(settings: Settings | None = None) -> LogFilesService:
    if settings is None:
        from geometrikks.config.settings import get_settings

        settings = get_settings()
    # LOGPARSER_ENABLED=false: nothing tails these paths, so listing them
    # (as "missing" on a UI head that never mounts them) would be noise.
    access_log_paths = list(settings.logparser.log_paths) if settings.logparser.enabled else []
    return LogFilesService(
        log_dir=settings.log.dir,
        access_log_paths=access_log_paths,
    )
