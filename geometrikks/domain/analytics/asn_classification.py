"""Read-time ASN categorization: DROP-listed, hosting/datacenter or everything else.

Classification is not stored per row. Keyed by ASN, it applies
retroactively when the list changes, and the analytics queries already
group by ASN. The dataset is the MIT-licensed brianhama/bad-asn-list (see
data/README.md), refreshed weekly by a workflow. Unlisted ASNs read as "other", never
"residential"; absence from a hosting list proves nothing.
"""
from __future__ import annotations

import csv
import html
from functools import lru_cache
from pathlib import Path
from typing import Literal

from geometrikks.domain.drop.snapshot import DropSnapshot, current_drop_snapshot

AsnCategory = Literal["drop", "hosting", "other"]
ASN_CATEGORY_DESCRIPTION = (
    "`drop` when the ASN is on the Spamhaus ASN-DROP list, `hosting` when it is on the bad-asn-list of "
    "hosting and datacenter networks, and `other` for every other ASN. `other` does not mean residential."
)

DATASET_NAME = "bad-asn-list"
DATASET_URL = "https://github.com/brianhama/bad-asn-list"
DATASET_LICENSE = "MIT"

_DATA_PATH = Path(__file__).parent / "data" / "hosting_asns.csv"


@lru_cache(maxsize=1)
def hosting_asn_entries() -> tuple[tuple[int, str], ...]:
    """(asn, entity) pairs from the vendored list, deduplicated and sorted.

    Upstream lists a handful of ASNs several times under different entity
    spellings; the first row wins. Entity names are HTML-unescaped because
    a few upstream values are still encoded.
    """
    entries: dict[int, str] = {}
    with _DATA_PATH.open(newline="", encoding="utf-8") as f:
        for row in csv.reader(f):
            if not row:
                continue
            try:
                asn = int(row[0].strip().strip('"'))
            except ValueError:
                continue  # header row and any malformed lines
            if asn not in entries:
                entries[asn] = html.unescape(row[1].strip()) if len(row) > 1 else ""
    return tuple(sorted(entries.items()))


@lru_cache(maxsize=1)
def _hosting_asns() -> frozenset[int]:
    return frozenset(asn for asn, _ in hosting_asn_entries())


def classify_asn(asn: int, snapshot: DropSnapshot | None = None) -> AsnCategory:
    """Category for one autonomous system number.

    ``drop`` reads the given DROP snapshot, or the process-wide one when none is
    given. Handlers pass the snapshot injected through the ``drop_snapshot``
    dependency so one response never mixes two snapshots.
    """
    drop_snapshot = current_drop_snapshot() if snapshot is None else snapshot
    if drop_snapshot.is_drop_asn(asn):
        return "drop"
    return "hosting" if asn in _hosting_asns() else "other"


def hosting_asn_count() -> int:
    """Number of distinct ASNs in the vendored list."""
    return len(_hosting_asns())
