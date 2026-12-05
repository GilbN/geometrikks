# Vendored ASN classification data

## hosting_asns.csv

A vendored copy of the community-maintained
[bad-asn-list](https://github.com/brianhama/bad-asn-list), a catalogue of
autonomous systems belonging to hosting, datacenter, and VPN operators.
Networks on this list get the Hosting badge in the analytics views; every
other network shows as Other, which means unclassified, not residential.

- Source: <https://raw.githubusercontent.com/brianhama/bad-asn-list/master/bad-asn-list.csv>
- Upstream filename: `bad-asn-list.csv` (renamed on vendoring)
- History: `git log` on this file shows each refresh.
- License: MIT (see `hosting_asns.LICENSE`)

The file has a `ASN,Entity` header. Some ASNs appear more than once under
different entity spellings; the loader in `../asn_classification.py`
deduplicates on ASN, first row wins. Classification happens at read time,
so refreshing this file applies retroactively to all existing data with no
backfill or aggregate rebuild.

Upstream's stated purpose is "ASNs you may want to block" (abuse-oriented).
A few entries are not hosting providers in the literal sense (universities,
a bank), which is why the category is labeled Hosting rather than Datacenter.

### Local changes

`LOCAL_REMOVALS` in `scripts/refresh_hosting_asns.py` lists the upstream rows
we drop, each with its reason. Today that is AS8100, which now belongs to an
Australian home ISP. To drop another row, add its ASN there. Keeping a row
that upstream removed needs a code change, because the script has no local
additions.

### Refresh

The "Refresh hosting ASNs" workflow (`.github/workflows/hosting-asns.yml`)
runs every Monday and on demand. It rewrites this file from upstream minus
`LOCAL_REMOVALS`. When that changes the file, it runs the tests that read it
and opens a PR against `develop` from `chore/refresh-hosting-asns`, or updates
the open one. Once `develop` has the same list, the next run closes the PR
and deletes the branch. A PR closed without merging comes back the next
Monday, and a commit pushed to its branch is lost at the next run, so decline
a row through `LOCAL_REMOVALS` instead.

The script checks the header and needs more than 500 distinct ASNs. It skips
blank rows, rows without an entity and rows whose ASN isn't a plain number,
and keeps rows with extra fields. Each of those gets a warning on the run
page. If upstream's `LICENSE` differs from `hosting_asns.LICENSE`, the run
fails and writes nothing until someone updates the license file,
`DATASET_LICENSE` and this README together.

GitHub only runs a workflow on a schedule or on demand once it is on the
default branch, so neither works until this one reaches `main`. Opening the
PR needs "Allow GitHub Actions to create and approve pull requests" on in
the repository's Actions settings.

To refresh by hand:

```bash
uv run python scripts/refresh_hosting_asns.py
```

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
lists still differ from `develop`. GitHub only runs a workflow on a schedule
or on demand once it is on the default branch, so neither works until this
one reaches `main`. Until then, refresh by hand. Opening the PR needs "Allow
GitHub Actions to create and approve pull requests" on in the repository's
Actions settings. A range a provider adds counts only once its refresh PR
merges, so in between the advisory can miss it but never raises a false
one.

To refresh by hand:

```bash
uv run python scripts/refresh_cdn_edge_ranges.py
```
