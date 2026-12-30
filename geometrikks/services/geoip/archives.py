"""Read the two public release layouts without extracting archive paths."""

import gzip
import re
import stat
import tarfile
import zipfile
from datetime import datetime
from pathlib import Path
from typing import BinaryIO

from geometrikks.lib.geoip import Edition, ProviderSpec

MIB = 1024 * 1024
BLOCK = tarfile.BLOCKSIZE
ZIP_NOTICES = ("README_LITE.TXT", "LICENSE-CC-BY-SA-4.0.TXT")
TAR_NOTICES = ("COPYRIGHT.txt", "LICENSE.txt")


class InvalidRelease(Exception):
    """A fixed diagnostic that contains no upstream text or signed URLs."""


def require(condition: object, reason: str) -> None:
    if not condition:
        raise InvalidRelease(reason)


def validate_notices(spec: ProviderSpec, files: dict[str, bytes]) -> None:
    if spec.layout == "zip":
        readme, license_file = (files.get(name, b"").lower() for name in ZIP_NOTICES)
        text = readme + license_file
        require(readme and b"hexasoft" in text and any(mark in text for mark in (b"copyright", b"(c)", b"\xa9")),
                "missing IP2Location copyright")
        require(b"creativecommons.org/licenses/by-sa/4.0" in license_file or re.search(rb"(?:attribution[\s-]*sharealike|cc by-sa)[\s-]*4\.0", license_file),
                "missing CC BY-SA license")
    else:
        copyright_file, license_file = (files.get(name, b"").lower() for name in TAR_NOTICES)
        require(b"maxmind" in copyright_file, "missing MaxMind copyright")
        require(b"license" in license_file or b"eula" in license_file, "missing MaxMind license")


def complete_notices(spec: ProviderSpec, directory: Path) -> bool:
    try:
        files = {}
        for name in ZIP_NOTICES if spec.layout == "zip" else TAR_NOTICES:
            path = directory / name
            if path.is_symlink() or not path.is_file() or path.stat().st_size > MIB:
                return False
            files[name] = path.read_bytes()
        validate_notices(spec, files)
    except (OSError, InvalidRelease):
        return False
    return True


def _read_zip(path: Path, edition: Edition, output: BinaryIO) -> dict[str, bytes]:
    notices = {}
    names: set[str] = set()
    with zipfile.ZipFile(path) as archive:
        require(len(archive.infolist()) <= 32, "too many ZIP entries")
        require(sum(entry.file_size for entry in archive.infolist()) <= 256 * MIB, "ZIP too large")
        for entry in archive.infolist():
            name = entry.filename
            require(
                name == entry.orig_filename and name not in ("", ".", "..")
                and not any(char in name for char in "/\\:")
                and name.casefold() not in names
                and stat.S_IFMT(entry.external_attr >> 16) in (0, stat.S_IFREG)
                and not entry.flag_bits & 1,
                "unsafe ZIP entry",
            )
            names.add(name.casefold())
            with archive.open(entry) as stream:
                if name == edition.filename:
                    while chunk := stream.read(MIB):
                        require(output.tell() + len(chunk) <= entry.file_size, "oversized database")
                        output.write(chunk)
                    require(output.tell() == entry.file_size, "truncated ZIP entry")
                else:
                    require(not name.lower().endswith(".mmdb") and entry.file_size <= MIB, "unexpected ZIP entry")
                    data = stream.read(MIB + 1)
                    require(len(data) == entry.file_size, "invalid ZIP entry size")
                    if name in ZIP_NOTICES:
                        notices[name] = data
    require(output.tell(), "missing database")
    return notices


def _read_tar(path: Path, edition: Edition, output: BinaryIO) -> dict[str, bytes]:
    # Extended headers can override paths and sizes. Check the raw headers
    # before consuming any payload, including the final padding.
    files: dict[str, bytes] = {}
    root = None
    seen_directory = False
    with gzip.open(path, "rb") as stream:
        while (header := stream.read(BLOCK)) != bytes(BLOCK):
            entry = tarfile.TarInfo.frombuf(header, "utf-8", "strict")
            folder, separator, name = entry.name.partition("/")
            if root is None:
                require(re.fullmatch(rf"{re.escape(edition.database_type)}_[0-9]{{8}}", folder), "invalid tar directory")
                datetime.strptime(folder[-8:], "%Y%m%d")
                root = folder
            require(folder == root, "unexpected tar directory")
            if entry.isdir():
                require(not separator and not seen_directory and entry.size == 0, "invalid directory")
                seen_directory = True
                continue
            require(entry.type in (tarfile.REGTYPE, tarfile.AREGTYPE) and name not in files, "unsafe tar entry")
            if name == edition.filename:
                require(not output.tell() and 0 < entry.size <= 256 * MIB, "invalid database entry")
                remaining = entry.size
                while remaining:
                    data = stream.read(min(remaining, MIB))
                    require(data, "truncated database")
                    output.write(data)
                    remaining -= len(data)
            else:
                require(name in (*TAR_NOTICES, "README.txt") and 0 < entry.size <= MIB, "invalid tar notice")
                files[name] = stream.read(entry.size)
                require(len(files[name]) == entry.size, "truncated notice")
            padding = -entry.size % BLOCK
            require(stream.read(padding) == bytes(padding), "invalid tar padding")
        tail = stream.read(MIB + 1)
        require(BLOCK <= len(tail) <= MIB and len(tail) % BLOCK == 0 and not any(tail), "invalid tar end")
    require(output.tell(), "missing database")
    return files


def unpack(spec: ProviderSpec, edition: Edition, path: Path, destination: Path) -> dict[str, bytes]:
    with destination.open("xb") as output:
        reader = _read_zip if spec.layout == "zip" else _read_tar
        notices = reader(path, edition, output)
    validate_notices(spec, notices)
    return notices
