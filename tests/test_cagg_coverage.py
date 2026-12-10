"""Unit tests for CAGG chunk-coverage and history-gap checks."""
from __future__ import annotations

from datetime import UTC, datetime, timedelta
from types import SimpleNamespace
from typing import Any

import pytest

from geometrikks.lib.cagg_coverage import (
    cagg_covered_by_raw,
    cagg_pair_subtraction_safe,
    uncovered_bucket_gaps,
)

pytestmark = pytest.mark.anyio

DAY = timedelta(days=1)
HOUR = timedelta(hours=1)
D0 = datetime(2026, 6, 1, 0, tzinfo=UTC)
MAT_ASN = "_timescaledb_internal._materialized_hypertable_11"
MAT_URL = "_timescaledb_internal._materialized_hypertable_12"
MAT_LOC = "_timescaledb_internal._materialized_hypertable_13"
MAT_IP_LOC = "_timescaledb_internal._materialized_hypertable_14"


@pytest.mark.parametrize(
    ("chunks", "expected"),
    [
        ([(D0, D0 + 5 * DAY)], []),
        ([(D0, D0 + 2 * DAY), (D0 + 2 * DAY, D0 + 5 * DAY)], []),
        ([(D0 + DAY, D0 + 5 * DAY)], [(D0, D0 + DAY)]),
        ([(D0, D0 + 3 * DAY)], [(D0 + 3 * DAY, D0 + 5 * DAY)]),
        ([(D0, D0 + 2 * DAY), (D0 + 3 * DAY, D0 + 5 * DAY)], [(D0 + 2 * DAY, D0 + 3 * DAY)]),
        # Partial-day chunk start at 06:00 cannot cover the full 00:00..24:00 day bucket.
        ([(D0 + 6 * HOUR, D0 + 5 * DAY)], [(D0, D0 + DAY)]),
        ([], [(D0, D0 + 5 * DAY)]),
    ],
    ids=[
        "single-continuous",
        "adjacent-continuous",
        "missing-head",
        "missing-tail",
        "middle-gap",
        "partial-start",
        "empty",
    ],
)
def test_uncovered_bucket_gaps(
    chunks: list[tuple[datetime, datetime]],
    expected: list[tuple[datetime, datetime]],
) -> None:
    assert uncovered_bucket_gaps(D0, D0 + 5 * DAY, DAY, chunks) == expected


class _StubSession:
    def __init__(self, responses: list[Any]) -> None:
        self._responses = list(responses)
        self.sql: list[str] = []

    async def execute(self, statement: Any, params: Any = None) -> Any:
        self.sql.append(str(statement))
        return self._responses.pop(0)


async def test_cagg_covered_by_raw_short_circuits_daily_without_scanning_cagg() -> None:
    session: Any = _StubSession(
        [
            SimpleNamespace(
                fetchall=lambda: [
                    SimpleNamespace(range_start=D0, range_end=D0 + 5 * DAY, mat_table=MAT_URL)
                ]
            )
        ]
    )
    assert await cagg_covered_by_raw(
        session,
        cagg_table="url_daily_stats",
        raw_table="access_logs",
        a_start=D0,
        a_end=D0 + 5 * DAY,
        step=DAY,
    )
    assert len(session.sql) == 1
    assert "to_regclass" in session.sql[0]


async def test_cagg_covered_by_raw_checks_actual_min_bucket_for_hourly_retention() -> None:
    # Hourly CAGG first real bucket starts 3 days into the window while raw rows exist earlier -> unsafe
    expired_session: Any = _StubSession(
        [
            SimpleNamespace(
                fetchall=lambda: [
                    SimpleNamespace(range_start=D0, range_end=D0 + 5 * DAY, mat_table=MAT_ASN)
                ]
            ),
            SimpleNamespace(scalar_one=lambda: D0 + 3 * DAY),
            SimpleNamespace(scalar_one=lambda: True),
        ]
    )
    assert not await cagg_covered_by_raw(
        expired_session,
        cagg_table="asn_hourly_stats",
        raw_table="access_logs",
        a_start=D0,
        a_end=D0 + 5 * DAY,
        step=HOUR,
        require_cagg_covers_raw=True,
    )
    assert f"SELECT MIN(bucket) FROM {MAT_ASN}" in expired_session.sql[1]
    assert "FROM access_logs" in expired_session.sql[2]

    # Same first bucket at +3h on day 1, but NO raw rows before +3h -> safe
    quiet_start_session: Any = _StubSession(
        [
            SimpleNamespace(
                fetchall=lambda: [
                    SimpleNamespace(range_start=D0, range_end=D0 + 5 * DAY, mat_table=MAT_ASN)
                ]
            ),
            SimpleNamespace(scalar_one=lambda: D0 + 3 * HOUR),
            SimpleNamespace(scalar_one=lambda: False),
        ]
    )
    assert await cagg_covered_by_raw(
        quiet_start_session,
        cagg_table="asn_hourly_stats",
        raw_table="access_logs",
        a_start=D0,
        a_end=D0 + 5 * DAY,
        step=HOUR,
        require_cagg_covers_raw=True,
    )


async def test_cagg_covered_by_raw_probes_materialization_table_on_middle_gap() -> None:
    session: Any = _StubSession(
        [
            SimpleNamespace(
                fetchall=lambda: [
                    SimpleNamespace(range_start=D0, range_end=D0 + 2 * DAY, mat_table=MAT_URL),
                    SimpleNamespace(range_start=D0 + 3 * DAY, range_end=D0 + 5 * DAY, mat_table=MAT_URL),
                ]
            ),
            SimpleNamespace(scalar_one=lambda: True),
        ]
    )
    assert not await cagg_covered_by_raw(
        session,
        cagg_table="url_daily_stats",
        raw_table="access_logs",
        a_start=D0,
        a_end=D0 + 5 * DAY,
        step=DAY,
    )
    assert len(session.sql) == 2
    assert f"FROM {MAT_URL}" in session.sql[1]


async def test_cagg_pair_subtraction_safe_uses_actual_min_buckets_even_within_same_chunk() -> None:
    # Base CAGG has a bucket at D0 + 1d while sub CAGG starts at D0 + 4d (inside same 10-day chunk) -> unsafe
    leak_session: Any = _StubSession(
        [
            SimpleNamespace(
                one=lambda: SimpleNamespace(
                    base_mat=MAT_LOC, sub_mat=MAT_IP_LOC, raw_first=D0
                )
            ),
            SimpleNamespace(
                one=lambda: SimpleNamespace(base_min=D0 + DAY, sub_min=D0 + 4 * DAY)
            ),
            SimpleNamespace(scalar_one=lambda: True),
        ]
    )
    assert not await cagg_pair_subtraction_safe(
        leak_session,
        base_cagg="location_daily_stats",
        sub_cagg="ip_location_daily_stats",
        raw_table="geo_events",
        bucket_start=D0,
        to_ts=D0 + 30 * DAY,
    )
    assert "oid = to_regclass(:base_cagg)" in leak_session.sql[0]
    assert f"FROM {MAT_LOC}" in leak_session.sql[2]

    # Sub CAGG older than base CAGG (rebuilt location_daily_stats) -> safe (per-bucket join handles it)
    rebuilt_session: Any = _StubSession(
        [
            SimpleNamespace(
                one=lambda: SimpleNamespace(
                    base_mat=MAT_LOC, sub_mat=MAT_IP_LOC, raw_first=D0 + 10 * DAY
                )
            ),
            SimpleNamespace(
                one=lambda: SimpleNamespace(base_min=D0 + 10 * DAY, sub_min=D0)
            ),
        ]
    )
    assert await cagg_pair_subtraction_safe(
        rebuilt_session,
        base_cagg="location_daily_stats",
        sub_cagg="ip_location_daily_stats",
        raw_table="geo_events",
        bucket_start=D0,
        to_ts=D0 + 30 * DAY,
    )
    assert len(rebuilt_session.sql) == 2

    # Hourly base CAGG first bucket is 3 days after raw geo_events start -> unsafe
    expired_hourly: Any = _StubSession(
        [
            SimpleNamespace(
                one=lambda: SimpleNamespace(
                    base_mat=MAT_LOC, sub_mat=MAT_IP_LOC, raw_first=D0
                )
            ),
            SimpleNamespace(
                one=lambda: SimpleNamespace(base_min=D0 + 3 * DAY, sub_min=D0 + 3 * DAY)
            ),
            SimpleNamespace(scalar_one=lambda: True),
        ]
    )
    assert not await cagg_pair_subtraction_safe(
        expired_hourly,
        base_cagg="location_hourly_stats",
        sub_cagg="ip_location_hourly_stats",
        raw_table="geo_events",
        bucket_start=D0,
        to_ts=D0 + 5 * DAY,
        require_base_covers_raw=True,
    )
