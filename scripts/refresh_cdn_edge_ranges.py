"""Rewrite cdn_edge_ranges.csv from the ranges Cloudflare and Fastly publish.

The proxy advisory counts a peer on a Cloudflare or Fastly ASN as a CDN edge
only inside these ranges. The weekly "Refresh CDN edge ranges" workflow runs
this and opens a PR when the file changes.

Usage:
    uv run python scripts/refresh_cdn_edge_ranges.py
"""
from __future__ import annotations

import csv
import io
import json
import os
import sys
import tempfile
from pathlib import Path
from urllib.request import Request, urlopen

# Running this file directly puts scripts/ on sys.path instead of the repo
# root, so the geometrikks import below would fail without this.
REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from geometrikks.domain.analytics.cdn_asns import load_cdn_edge_ranges

OUTPUT_PATH = REPO_ROOT / "geometrikks" / "domain" / "analytics" / "data" / "cdn_edge_ranges.csv"
CLOUDFLARE_URLS = ("https://www.cloudflare.com/ips-v4", "https://www.cloudflare.com/ips-v6")
FASTLY_URL = "https://api.fastly.com/public-ip-list"


def fetch(url: str) -> str:
    request = Request(url, headers={"User-Agent": "geometrikks-edge-ranges-refresh"})
    with urlopen(request, timeout=30) as response:
        return response.read().decode("utf-8")


def build_csv() -> str:
    rows = [("Cloudflare", cidr) for url in CLOUDFLARE_URLS for cidr in fetch(url).split()]
    fastly = json.loads(fetch(FASTLY_URL))
    rows += [("Fastly", cidr) for cidr in fastly["addresses"] + fastly["ipv6_addresses"]]
    # csv.writer quotes a value holding a newline or comma, so the loader sees
    # it whole and rejects it instead of reading it as extra rows.
    buffer = io.StringIO()
    writer = csv.writer(buffer, lineterminator="\n")
    writer.writerow(("provider", "cidr"))
    writer.writerows(rows)
    return buffer.getvalue()


def main() -> None:
    body = build_csv()
    with tempfile.TemporaryDirectory() as scratch_dir:
        candidate = Path(scratch_dir) / "cdn_edge_ranges.csv"
        candidate.write_text(body, encoding="utf-8")
        edge_ranges = load_cdn_edge_ranges(candidate)
    if set(edge_ranges) != {"Cloudflare", "Fastly"}:
        raise SystemExit(f"Expected Cloudflare and Fastly ranges, got {sorted(edge_ranges)}")
    for provider in ("Cloudflare", "Fastly"):
        by_version = edge_ranges[provider]
        if not (by_version.get(4) and by_version.get(6)):
            raise SystemExit(f"{provider} returned no IPv4 or no IPv6 ranges; keeping the old file")
    fd, staged_path = tempfile.mkstemp(dir=OUTPUT_PATH.parent, suffix=".tmp")
    try:
        with os.fdopen(fd, "w", encoding="utf-8", newline="\n") as staged:
            staged.write(body)
        os.chmod(staged_path, 0o644)
        os.replace(staged_path, OUTPUT_PATH)
    except BaseException:
        Path(staged_path).unlink(missing_ok=True)
        raise
    print(f"Wrote {len(body.splitlines()) - 1} ranges to {OUTPUT_PATH.relative_to(REPO_ROOT)}")


if __name__ == "__main__":
    main()
