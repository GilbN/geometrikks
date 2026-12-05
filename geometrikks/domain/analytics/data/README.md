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
- Retrieved: 2026-12-05 (Cloudflare 15 IPv4 and 7 IPv6, Fastly 21 IPv4 and
  3 IPv6)

The file has a `provider,cidr` header. Provider names must match the values
in `CDN_ASNS`. The loader rejects any other row, so a broken refresh fails
the tests instead of quietly switching a provider back to matching by ASN.
A range a provider adds after the last refresh doesn't count until the next
one, so the advisory can miss it but never raises a false one.

To refresh:

```bash
{
  echo "provider,cidr"
  # Cloudflare's files end without a newline, so add one after each.
  for family in v4 v6; do curl -fsSL "https://www.cloudflare.com/ips-$family"; echo; done \
    | grep -v '^$' | sed 's/^/Cloudflare,/'
  curl -fsSL https://api.fastly.com/public-ip-list \
    | python3 -c 'import json,sys; d=json.load(sys.stdin); print("\n".join("Fastly," + c for c in d["addresses"] + d["ipv6_addresses"]))'
} > geometrikks/domain/analytics/data/cdn_edge_ranges.csv
```
