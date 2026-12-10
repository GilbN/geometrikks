"""Rewrite hosting_asns.csv from upstream brianhama/bad-asn-list.

The weekly "Refresh hosting ASNs" workflow runs this and opens a PR when the
file changes.

Usage:
    uv run python scripts/refresh_hosting_asns.py
"""
from __future__ import annotations

import csv
import io
import os
import tempfile
from collections.abc import Mapping
from pathlib import Path
from typing import NamedTuple
from urllib.request import Request, urlopen

REPO_ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = REPO_ROOT / "geometrikks" / "domain" / "analytics" / "data"
OUTPUT_PATH = DATA_DIR / "hosting_asns.csv"
LICENSE_PATH = DATA_DIR / "hosting_asns.LICENSE"
CSV_URL = "https://raw.githubusercontent.com/brianhama/bad-asn-list/master/bad-asn-list.csv"
LICENSE_URL = "https://raw.githubusercontent.com/brianhama/bad-asn-list/master/LICENSE"

# Upstream rows we drop, with the reason. Once upstream drops a row itself,
# the run prints a notice and the entry can go.
LOCAL_REMOVALS: dict[int, str] = {
    8100: (
        "ARIN transferred AS8100 to APNIC on 2026-08-18 and it now belongs to Splice Internet, "
        "an Australian home ISP. Upstream removal: brianhama/bad-asn-list#37."
    ),
}

HEADER = ["ASN", "Entity"]
# tests/test_asn_classification.py asserts more than this many ASNs.
MIN_DISTINCT_ASNS = 500
MAX_ASN = 4_294_967_295


class RefreshResult(NamedTuple):
    text: str
    unused_removals: list[int]
    warnings: list[str]


def fetch(url: str) -> bytes:
    request = Request(url, headers={"User-Agent": "geometrikks-hosting-asns-refresh"})
    with urlopen(request, timeout=30) as response:
        return response.read()


def _parse_asn(field: str) -> int | None:
    # int() also takes "8_100", "+8100" and non-ASCII digits like "١٢٣", which
    # the lenient loader would then keep as the wrong ASN.
    token = field.strip().strip('"').strip()
    if not (token.isascii() and token.isdigit()):
        return None
    asn = int(token)
    return asn if 1 <= asn <= MAX_ASN else None


def build_csv(upstream_text: str, removals: Mapping[int, str] = LOCAL_REMOVALS) -> RefreshResult:
    """Validate upstream, drop the removals, and rewrite it with csv.writer.

    Warnings hold the line number and at most an ASN and a field count. They
    never quote upstream text, so nothing upstream writes can become a
    workflow command.
    """
    reader = csv.reader(io.StringIO(upstream_text.removeprefix("\ufeff"), newline=""))
    header = next(reader, None)
    if header is None:
        raise ValueError("upstream CSV is empty")
    if header != HEADER:
        raise ValueError("upstream CSV header is not ASN,Entity")

    kept_rows: list[list[str]] = []
    kept_asns: set[int] = set()
    removed_asns: set[int] = set()
    warnings: list[str] = []
    while True:
        # line_num after a read is the record's last line. A stray quote makes
        # a record span lines, so take the start before reading.
        line = reader.line_num + 1
        row = next(reader, None)
        if row is None:
            break
        asn = _parse_asn(row[0]) if row else None
        # Upstream has no multi-line field, so a line break inside one is a
        # stray quote that swallowed the rows after it. That holds for a
        # removed row too.
        if any("\r" in field or "\n" in field for field in row):
            warnings.append(f"line {line}: a field holds a line break. Rows after it may be missing.")
        if asn is not None and asn in removals:
            removed_asns.add(asn)
            continue
        if not row:
            warnings.append(f"line {line}: skipped a blank row")
            continue
        if asn is None:
            warnings.append(f"line {line}: skipped a row whose ASN is not a number from 1 to {MAX_ASN}")
            continue
        if len(row) < 2:
            warnings.append(f"line {line}: skipped AS{asn}, which has no entity field")
            continue
        if len(row) > 2:
            warnings.append(f"line {line}: kept AS{asn} with {len(row)} fields. The app reads the first two.")
        kept_rows.append(row)
        kept_asns.add(asn)

    if len(kept_asns) <= MIN_DISTINCT_ASNS:
        # The warnings often name the cause, such as a stray quote early in
        # the file, and they hold no upstream text. Line breaks go first
        # because a stray quote is the usual reason a list shrinks.
        ordered = sorted(warnings, key=lambda warning: "line break" not in warning)
        details = "".join(f"\n  {warning}" for warning in ordered[:20])
        if len(warnings) > 20:
            details += f"\n  and {len(warnings) - 20} more"
        raise ValueError(
            f"only {len(kept_asns)} distinct ASNs after removals. Expected more than {MIN_DISTINCT_ASNS}.{details}"
        )

    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(HEADER)
    writer.writerows(kept_rows)
    unused = sorted(asn for asn in removals if asn not in removed_asns)
    return RefreshResult(buffer.getvalue(), unused, warnings)


def _write_atomically(path: Path, body: str) -> None:
    fd, staged_path = tempfile.mkstemp(dir=path.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as staged:
            staged.write(body)
        os.chmod(staged_path, 0o644)
        os.replace(staged_path, path)
    except BaseException:
        Path(staged_path).unlink(missing_ok=True)
        raise


def main() -> int:
    if fetch(LICENSE_URL) != LICENSE_PATH.read_bytes():
        print(
            "::error::The bad-asn-list LICENSE changed upstream. Update hosting_asns.LICENSE, "
            "DATASET_LICENSE in asn_classification.py and data/README.md together by hand."
        )
        return 1
    result = build_csv(fetch(CSV_URL).decode("utf-8"), LOCAL_REMOVALS)
    _write_atomically(OUTPUT_PATH, result.text)

    messages = [("warning", warning) for warning in result.warnings]
    for asn, reason in LOCAL_REMOVALS.items():
        if asn in result.unused_removals:
            messages.append(("notice", f"Upstream no longer lists AS{asn}. Delete it from LOCAL_REMOVALS."))
        else:
            messages.append(("notice", f"Dropped AS{asn}. {reason}"))
    for level, message in messages:
        print(f"::{level}::{message}")
    summary_path = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary_path and messages:
        with open(summary_path, "a", encoding="utf-8") as summary:
            summary.writelines(f"- {message}\n" for _, message in messages)
            summary.write("\n")
    print(f"Wrote {OUTPUT_PATH.name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
