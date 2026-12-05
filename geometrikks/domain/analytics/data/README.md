# Vendored ASN classification data

## hosting_asns.csv

A vendored copy of the community-maintained
[bad-asn-list](https://github.com/brianhama/bad-asn-list), a catalogue of
autonomous systems belonging to hosting, datacenter, and VPN operators.
Networks on this list get the Hosting badge in the analytics views; every
other network shows as Other, which means unclassified, not residential.

- Source: <https://raw.githubusercontent.com/brianhama/bad-asn-list/master/bad-asn-list.csv>
- Upstream filename: `bad-asn-list.csv` (renamed on vendoring)
- Retrieved: 2026-08-18
- License: MIT, Copyright (c) 2025 Brian Hamachek (see `hosting_asns.LICENSE`)

The file has a `ASN,Entity` header. Some ASNs appear more than once under
different entity spellings; the loader in `../asn_classification.py`
deduplicates on ASN, first row wins. Classification happens at read time,
so refreshing this file applies retroactively to all existing data with no
backfill or aggregate rebuild.

Upstream's stated purpose is "ASNs you may want to block" (abuse-oriented).
A few entries are not hosting providers in the literal sense (universities,
a bank), which is why the category is labeled Hosting rather than Datacenter.

### Local changes

Rows removed from the vendored copy. A refresh overwrites the file, so delete
these again unless upstream has already dropped them.

- `8100` (QuadraNet). ARIN transferred AS8100 to APNIC on 2026-08-18. It now
  belongs to Splice Internet, an Australian residential ISP. Upstream
  removal: brianhama/bad-asn-list#37.

To refresh:

```bash
curl -fsSL https://raw.githubusercontent.com/brianhama/bad-asn-list/master/bad-asn-list.csv \
  -o geometrikks/domain/analytics/data/hosting_asns.csv
```

Then update the retrieval date above and check the license upstream has not
changed.

## cdn_edge_ranges.csv

The address ranges Cloudflare and Fastly use to connect to origin servers,
as each provider publishes them. The proxy advisory (`../cdn_asns.py`)
counts a peer on a Cloudflare or Fastly ASN as a CDN edge only inside these
ranges. iCloud Private Relay and Cloudflare WARP send real visitors out from
the same ASNs but from addresses outside these lists.

- Sources: <https://www.cloudflare.com/ips-v4>,
  <https://www.cloudflare.com/ips-v6> and
  <https://api.fastly.com/public-ip-list>
- History: `git log` on this file shows each refresh.

The file has a `provider,cidr` header. Provider names must match the values
in `CDN_ASNS`. The loader rejects any other row, so a broken refresh fails
the tests instead of quietly switching a provider back to matching by ASN.

The "Refresh CDN edge ranges" workflow (`.github/workflows/cdn-edge-ranges.yml`)
runs every Monday and on demand. When either list has changed, it runs the
tests that read this file and opens a PR against `develop` from
`chore/refresh-cdn-edge-ranges`, or updates the open one. Once `develop`
has those ranges, the next run closes the PR and deletes the branch.
A refresh PR closed without merging comes back the next Monday while the
lists still differ from `develop`. GitHub only runs a workflow on a schedule or on
demand once it is on the default branch, so neither works until this one
reaches `main`. Until then, refresh by hand. Opening the PR needs "Allow
GitHub Actions to create and approve pull requests" on in the repository's
Actions settings. A range a provider adds counts only once its refresh PR
merges, so in between the advisory can miss it but never raises a false
one.

To refresh by hand:

```bash
uv run python scripts/refresh_cdn_edge_ranges.py
```
