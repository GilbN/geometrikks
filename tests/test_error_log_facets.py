"""Unit tests for stitched error-log facet leg partitioning and query rendering."""
from __future__ import annotations

import re
from datetime import UTC, datetime, timedelta, timezone

import pytest

from geometrikks.domain.error_logs.repositories import (
    _facet_legs,
    _FacetLeg,
    _render_facet_query,
)
from geometrikks.domain.error_logs.schemas import ErrorLogFacets
from geometrikks.domain.error_logs.services import _build_facets
from geometrikks.domain.logs.schemas import AsnFacet, CountryFacet

PLUS_TWO = timezone(timedelta(hours=2))


@pytest.mark.parametrize(
    ("start", "end", "expected"),
    [
        pytest.param(
            datetime(2026, 12, 1, 14, 30, tzinfo=UTC),
            datetime(2026, 12, 5, 10, 15, tzinfo=UTC),
            (
                _FacetLeg("raw", datetime(2026, 12, 1, 14, 30, tzinfo=UTC), datetime(2026, 12, 2, tzinfo=UTC), False),
                _FacetLeg("cagg", datetime(2026, 12, 2, tzinfo=UTC), datetime(2026, 12, 5, tzinfo=UTC), False),
                _FacetLeg("raw", datetime(2026, 12, 5, tzinfo=UTC), datetime(2026, 12, 5, 10, 15, tzinfo=UTC), True),
            ),
            id="multi-day-misaligned",
        ),
        pytest.param(
            datetime(2026, 12, 1, tzinfo=UTC),
            datetime(2026, 12, 5, tzinfo=UTC),
            (
                _FacetLeg("cagg", datetime(2026, 12, 1, tzinfo=UTC), datetime(2026, 12, 5, tzinfo=UTC), False),
                _FacetLeg("raw", datetime(2026, 12, 5, tzinfo=UTC), datetime(2026, 12, 5, tzinfo=UTC), True),
            ),
            id="multi-day-exact-midnights",
        ),
        pytest.param(
            datetime(2026, 12, 5, tzinfo=UTC),
            datetime(2026, 12, 6, tzinfo=UTC),
            (
                _FacetLeg("cagg", datetime(2026, 12, 5, tzinfo=UTC), datetime(2026, 12, 6, tzinfo=UTC), False),
                _FacetLeg("raw", datetime(2026, 12, 6, tzinfo=UTC), datetime(2026, 12, 6, tzinfo=UTC), True),
            ),
            id="one-exact-utc-day-plus-end-instant",
        ),
        pytest.param(
            datetime(2026, 12, 5, 14, 0, tzinfo=UTC),
            datetime(2026, 12, 5, 15, 0, tzinfo=UTC),
            (_FacetLeg("raw", datetime(2026, 12, 5, 14, 0, tzinfo=UTC), datetime(2026, 12, 5, 15, 0, tzinfo=UTC), True),),
            id="sub-day-single-raw-leg",
        ),
        pytest.param(
            datetime(2026, 12, 5, 14, 0, tzinfo=UTC),
            datetime(2026, 12, 6, 14, 0, tzinfo=UTC),
            (_FacetLeg("raw", datetime(2026, 12, 5, 14, 0, tzinfo=UTC), datetime(2026, 12, 6, 14, 0, tzinfo=UTC), True),),
            id="24h-crossing-midnight-has-no-full-day",
        ),
        pytest.param(
            datetime(2026, 12, 5, tzinfo=UTC),
            datetime(2026, 12, 5, tzinfo=UTC),
            (_FacetLeg("raw", datetime(2026, 12, 5, tzinfo=UTC), datetime(2026, 12, 5, tzinfo=UTC), True),),
            id="single-instant-at-utc-midnight",
        ),
        pytest.param(
            datetime(2026, 12, 2, 1, 0, tzinfo=PLUS_TWO),
            datetime(2026, 12, 5, 3, 0, tzinfo=PLUS_TWO),
            (
                _FacetLeg("raw", datetime(2026, 12, 1, 23, 0, tzinfo=UTC), datetime(2026, 12, 2, tzinfo=UTC), False),
                _FacetLeg("cagg", datetime(2026, 12, 2, tzinfo=UTC), datetime(2026, 12, 5, tzinfo=UTC), False),
                _FacetLeg("raw", datetime(2026, 12, 5, tzinfo=UTC), datetime(2026, 12, 5, 1, 0, tzinfo=UTC), True),
            ),
            id="non-utc-offset-snaps-after-utc-conversion",
        ),
        pytest.param(
            datetime(2026, 12, 2, 2, 0, tzinfo=PLUS_TWO),
            datetime(2026, 12, 4, 2, 0, tzinfo=PLUS_TWO),
            (
                _FacetLeg("cagg", datetime(2026, 12, 2, tzinfo=UTC), datetime(2026, 12, 4, tzinfo=UTC), False),
                _FacetLeg("raw", datetime(2026, 12, 4, tzinfo=UTC), datetime(2026, 12, 4, tzinfo=UTC), True),
            ),
            id="non-utc-offset-landing-on-utc-midnight",
        ),
        pytest.param(
            datetime(2026, 12, 1, 14, 30),
            datetime(2026, 12, 3, 10, 0),
            (
                _FacetLeg("raw", datetime(2026, 12, 1, 14, 30, tzinfo=UTC), datetime(2026, 12, 2, tzinfo=UTC), False),
                _FacetLeg("cagg", datetime(2026, 12, 2, tzinfo=UTC), datetime(2026, 12, 3, tzinfo=UTC), False),
                _FacetLeg("raw", datetime(2026, 12, 3, tzinfo=UTC), datetime(2026, 12, 3, 10, 0, tzinfo=UTC), True),
            ),
            id="naive-datetimes-treated-as-utc",
        ),
        pytest.param(
            datetime(2026, 12, 1, 14, 30, tzinfo=UTC),
            None,
            (
                _FacetLeg("raw", datetime(2026, 12, 1, 14, 30, tzinfo=UTC), datetime(2026, 12, 2, tzinfo=UTC), False),
                _FacetLeg("cagg", datetime(2026, 12, 2, tzinfo=UTC), None, False),
            ),
            id="open-end-mid-day-start",
        ),
        pytest.param(
            datetime(2026, 12, 2, tzinfo=UTC),
            None,
            (_FacetLeg("cagg", datetime(2026, 12, 2, tzinfo=UTC), None, False),),
            id="open-end-midnight-start",
        ),
        pytest.param(
            datetime(2026, 12, 5, 10, 0, tzinfo=UTC),
            datetime(2026, 12, 5, 9, 59, tzinfo=UTC),
            (),
            id="inverted-range-returns-no-legs",
        ),
    ],
)
def test_facet_legs_partition(
    start: datetime, end: datetime | None, expected: tuple[_FacetLeg, ...]
) -> None:
    legs = _facet_legs(start, end)
    assert legs == expected
    for leg in legs:
        assert leg.start.tzinfo is UTC
        if leg.end is not None:
            assert leg.end.tzinfo is UTC


@pytest.mark.parametrize(
    ("start", "end"),
    [
        (datetime(2026, 12, 1, 14, 30, tzinfo=UTC), datetime(2026, 12, 5, 10, 15, tzinfo=UTC)),
        (datetime(2026, 12, 1, tzinfo=UTC), datetime(2026, 12, 5, tzinfo=UTC)),
        (datetime(2026, 12, 5, 14, 0, tzinfo=UTC), datetime(2026, 12, 5, 15, 0, tzinfo=UTC)),
        (datetime(2026, 12, 1, 14, 30, tzinfo=UTC), None),
        (datetime(2026, 12, 2, tzinfo=UTC), None),
    ],
)
def test_render_facet_query_params_match_placeholders(start: datetime, end: datetime | None) -> None:
    sql, params = _render_facet_query(_facet_legs(start, end))
    placeholders = set(re.findall(r":(leg_\d+_(?:start|end))", sql))
    assert placeholders == set(params)
    assert all(value.tzinfo is UTC for value in params.values())


def test_build_facets_coalesces_null_arrays_and_sorts_levels() -> None:
    facets = _build_facets(
        levels=["warn", "custom", "crit", "error", "alpha"],
        hosts=None,
        server_names=["app.example"],
        servers=["web1"],
        upstreams=None,
        log_formats=["caddy-json", "nginx"],
        contexts=None,
        countries=[{"code": "NO", "name": "Norway"}],
        cities=["Oslo"],
        asns=[{"asn": 64496, "organization": "Example Net"}],
    )

    assert facets == ErrorLogFacets(
        levels=["crit", "error", "warn", "alpha", "custom"],
        hosts=[],
        server_names=["app.example"],
        servers=["web1"],
        upstreams=[],
        log_formats=["caddy-json", "nginx"],
        contexts=[],
        countries=[CountryFacet(code="NO", name="Norway")],
        cities=["Oslo"],
        asns=[AsnFacet(asn=64496, organization="Example Net")],
    )
