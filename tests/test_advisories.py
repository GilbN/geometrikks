"""Advisory registry: upsert by id, clear, critical-first ordering."""
from __future__ import annotations

from types import SimpleNamespace
from typing import Any, cast

import pytest

from geometrikks.config.settings import LegacyEnvName
from geometrikks.lib.advisories import (
    Advisory,
    AdvisoryRegistry,
    error_headline,
    error_log_timezone_advisory,
    last_write_error_sentence,
    legacy_env_advisory,
    outdated_extensions_advisory,
)
from geometrikks.server import runtime
from geometrikks.server.timescale import OutdatedExtension


def _adv(id_: str, severity: str = "warning") -> Advisory:
    return Advisory(id=id_, severity=cast("Any", severity), summary=f"{id_} summary")


def test_set_then_snapshot_returns_the_advisory() -> None:
    reg = AdvisoryRegistry()
    reg.set(_adv("a"))
    assert [a.id for a in reg.snapshot()] == ["a"]


def test_set_same_id_replaces_without_duplicating() -> None:
    reg = AdvisoryRegistry()
    reg.set(_adv("a"))
    reg.set(Advisory(id="a", severity="warning", summary="updated"))
    snap = reg.snapshot()
    assert len(snap) == 1 and snap[0].summary == "updated"


def test_clear_returns_whether_it_was_set() -> None:
    reg = AdvisoryRegistry()
    reg.set(_adv("a"))
    assert reg.clear("a") is True
    assert reg.clear("a") is False
    assert reg.snapshot() == []


def test_snapshot_orders_critical_first_then_insertion() -> None:
    reg = AdvisoryRegistry()
    reg.set(_adv("w1"))
    reg.set(_adv("c1", "critical"))
    reg.set(_adv("w2"))
    assert [a.id for a in reg.snapshot()] == ["c1", "w1", "w2"]


def test_runtime_accessor_creates_one_registry_per_app() -> None:
    app = SimpleNamespace(state=SimpleNamespace())
    first = runtime.get_advisories(cast("Any", app))
    first.set(_adv("a"))
    assert runtime.get_advisories(cast("Any", app)) is first
    assert [a.id for a in runtime.get_advisories(cast("Any", app)).snapshot()] == ["a"]


def test_legacy_env_advisory_puts_one_rename_per_line() -> None:
    advisory = legacy_env_advisory([
        LegacyEnvName(old="LOGPARSER_HOST_NAME", new="LOGPARSER_SERVER_NAME"),
        LegacyEnvName(old="MAP_HOME_LATITUDE", new="MAP_SERVER_LATITUDE"),
    ])

    assert advisory.remedy is not None
    assert advisory.remedy.splitlines() == [
        "LOGPARSER_HOST_NAME → LOGPARSER_SERVER_NAME",
        "MAP_HOME_LATITUDE → MAP_SERVER_LATITUDE",
    ]


@pytest.mark.parametrize(
    ("tz_set", "reason"),
    [(False, "because TZ is not set"), (True, "because TZ is not an IANA time zone name")],
)
def test_error_log_timezone_advisory_names_the_fix(tz_set: bool, reason: str) -> None:
    advisory = error_log_timezone_advisory(tz_set=tz_set)

    assert advisory.id == "error-log-timezone-fallback"
    assert advisory.severity == "warning"
    assert advisory.summary == f"GeoMetrikks reads error log times as UTC {reason}."
    assert advisory.remedy is not None
    assert "TZ=Europe/Oslo" in advisory.remedy
    assert "docker compose up -d" in advisory.remedy
    assert advisory.detail is not None
    assert "TZ=UTC" in advisory.detail
    assert "LOGPARSER_ERROR_LOG_TIMEZONES" in advisory.detail
    assert "LOKI_ERROR_LOG_TIMEZONES" in advisory.detail
    assert ("CET-1CEST" in advisory.detail) is tz_set
    assert ("mounted /etc/localtime" in advisory.detail) is not tz_set
    assert advisory.docs_url == "https://geometrikks.dev/docs/sources/error-logs/#time-zones"


def test_last_write_error_sentence_leads_with_the_database_message() -> None:
    message = (
        "(sqlalchemy.dialects.postgresql.asyncpg.IntegrityError) "
        "<class 'asyncpg.exceptions.NotNullViolationError'>: null value in column "
        '"country_code" violates not-null constraint\n[SQL: INSERT INTO geo_events ...]'
    )
    assert last_write_error_sentence(message) == (
        'The last error was: null value in column "country_code" violates not-null constraint.'
    )


def test_last_write_error_sentence_keeps_a_final_period() -> None:
    assert last_write_error_sentence("disk full.") == "The last error was: disk full."


def test_last_write_error_sentence_is_none_without_a_message() -> None:
    assert (last_write_error_sentence(None), last_write_error_sentence("  ")) == (None, None)


def test_error_headline_cuts_a_bound_argument_value() -> None:
    message = (
        "(sqlalchemy.dialects.postgresql.asyncpg.Error) <class 'asyncpg.exceptions.DataError'>: "
        "invalid input for query argument $4: '/login?token=s3cr3t' (expected str, got int)\n"
        "[SQL: INSERT INTO access_logs ...]"
    )
    assert error_headline(message) == "invalid input for query argument $4"


def test_error_headline_hides_quoted_literals_and_keeps_names() -> None:
    message = "value 's3cr3t' too long for column \"url\" of relation \"access_logs\""
    assert error_headline(message) == "value '…' too long for column \"url\" of relation \"access_logs\""


def test_error_headline_hides_an_unclosed_quoted_literal() -> None:
    assert error_headline("bad value 'user:s3cr3t") == "bad value '…'"


def test_error_headline_hides_rejected_input_after_a_colon() -> None:
    message = 'invalid input syntax for type inet: "10.0.0.5 s3cr3t"'
    assert error_headline(message) == 'invalid input syntax for type inet: "…"'


def test_error_headline_strips_repeated_exception_prefixes() -> None:
    message = (
        "(sqlalchemy.exc.DBAPIError) (sqlalchemy.dialects.postgresql.asyncpg.Error) "
        "<class 'asyncpg.exceptions.DiskFullError'>: could not extend file"
    )
    assert error_headline(message) == "could not extend file"


def test_error_headline_keeps_a_message_that_starts_with_a_parenthesis() -> None:
    assert error_headline("(see the server log) connection reset") == "(see the server log) connection reset"


def test_scheduled_jobs_failing_names_one_job() -> None:
    from geometrikks.lib.advisories import scheduled_jobs_failing_advisory

    advisory = scheduled_jobs_failing_advisory(["Refresh GeoLite2 databases from MaxMind"])
    assert advisory.id == "scheduled-jobs-failing"
    assert advisory.severity == "warning"
    assert advisory.summary == 'The scheduled job "Refresh GeoLite2 databases from MaxMind" failed.'


def test_scheduled_jobs_failing_counts_and_lists_several_jobs() -> None:
    from geometrikks.lib.advisories import scheduled_jobs_failing_advisory

    advisory = scheduled_jobs_failing_advisory(["Alpha", "Beta", "Gamma"])
    assert advisory.summary == '3 scheduled jobs failed: "Alpha", "Beta" and "Gamma".'
    assert advisory.detail is not None and "Settings > Scheduler" in advisory.detail


TIMESCALEDB = OutdatedExtension("timescaledb", "2.30.2", "2.32.1")
TOOLKIT = OutdatedExtension("timescaledb_toolkit", "1.26.0", "1.29.0")
UPDATE_STEPS = (
    "Stop GeoMetrikks and its agents, connect to its database as the extension owner, run "
    "the {} below as the first thing in that session, then start them again. Other databases "
    "on the server, such as postgres, keep their own copies, so check each one and update what "
    "is behind."
)
NOT_UPDATED = "Pulling a new database image does not update the extensions in an existing database."
PORTAL_ERRORS = (
    "An older TimescaleDB can make every background job report an error on newer PostgreSQL "
    'releases, which shows as "cannot drop portal" errors in the database log.'
)


def test_outdated_extensions_advisory_for_both_extensions() -> None:
    advisory = outdated_extensions_advisory([TIMESCALEDB, TOOLKIT])

    assert advisory == Advisory(
        id="timescaledb-extension-outdated",
        severity="warning",
        summary=(
            "The database runs TimescaleDB 2.30.2 and TimescaleDB Toolkit 1.26.0, older than "
            "the database server's default versions 2.32.1 and 1.29.0."
        ),
        detail=f"{NOT_UPDATED} {PORTAL_ERRORS} {UPDATE_STEPS.format('statements')}",
        remedy="ALTER EXTENSION timescaledb UPDATE;\nALTER EXTENSION timescaledb_toolkit UPDATE;",
        docs_url="https://geometrikks.dev/docs/get-started/upgrading/#database-image-updates",
    )


def test_outdated_timescaledb_alone_names_the_portal_errors() -> None:
    advisory = outdated_extensions_advisory([TIMESCALEDB])

    assert advisory.summary == (
        "The database runs TimescaleDB 2.30.2, older than the database server's default version 2.32.1."
    )
    assert advisory.detail == f"{NOT_UPDATED} {PORTAL_ERRORS} {UPDATE_STEPS.format('statement')}"
    assert advisory.remedy == "ALTER EXTENSION timescaledb UPDATE;"


def test_outdated_toolkit_alone_leaves_out_the_portal_errors() -> None:
    advisory = outdated_extensions_advisory([TOOLKIT])

    assert advisory.summary == (
        "The database runs TimescaleDB Toolkit 1.26.0, older than the database server's default "
        "version 1.29.0."
    )
    assert advisory.detail == f"{NOT_UPDATED} {UPDATE_STEPS.format('statement')}"
    assert advisory.remedy == "ALTER EXTENSION timescaledb_toolkit UPDATE;"
