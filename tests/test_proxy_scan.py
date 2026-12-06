"""Head-side CDN scan: aggregation, hysteresis, failure handling."""
from __future__ import annotations

from typing import Any, cast

import pytest
import structlog

from geometrikks.domain.system.proxy_scan import (
    ScanRow,
    apply_scan_results,
    get_scan_error,
    get_scan_findings,
    reset_scan_state,
    run_proxy_scan,
)


@pytest.fixture(autouse=True)
def _clean_state():
    reset_scan_state()
    yield
    reset_scan_state()


CLOUDFLARE_EDGE = "172.69.1.1"
FASTLY_EDGE = "151.101.1.1"
PRIVATE_RELAY = "2a09:bac3:4da1:341::53:65"  # AS13335, outside Cloudflare's edge list


def scan(
    server: str, rows: int, cdn: int, *, fmt="traefik-json", asn: int = 13335, ip: str | None = CLOUDFLARE_EDGE
) -> list[ScanRow]:
    """``rows`` hits on ``server``, ``cdn`` of them from ``asn`` at ``ip``."""
    scan_rows = [ScanRow(server, fmt, asn, ip, cdn)] if cdn else []
    if rows - cdn:
        scan_rows.append(ScanRow(server, fmt, None, None, rows - cdn))
    return scan_rows


def test_empty_before_first_run() -> None:
    assert get_scan_findings() == []


def test_source_over_threshold_produces_finding() -> None:
    apply_scan_results([
        ScanRow("traefik-01", "traefik-json", 13335, CLOUDFLARE_EDGE, 900),
        ScanRow("traefik-01", "traefik-json", 54113, FASTLY_EDGE, 40),
        ScanRow("traefik-01", "traefik-json", None, None, 60),
    ])
    [f] = get_scan_findings()
    assert f.server == "traefik-01" and f.kind == "cdn"
    assert f.share == 0.94 and f.lines == 1000
    assert f.provider == "Cloudflare" and f.log_format == "traefik-json"
    assert f.path == ""


def test_provider_sums_across_asns_of_one_name() -> None:
    # 13335 and 209242 are both Cloudflare; together they beat Fastly.
    apply_scan_results([
        ScanRow("web", "nginx", 13335, CLOUDFLARE_EDGE, 300),
        ScanRow("web", "nginx", 209242, "172.69.1.2", 300),
        ScanRow("web", "nginx", 54113, FASTLY_EDGE, 300),
        ScanRow("web", "nginx", None, None, 100),
    ])
    assert get_scan_findings()[0].provider == "Cloudflare"


def test_row_floor_and_share_threshold() -> None:
    apply_scan_results(scan("small", 499, 499))
    assert get_scan_findings() == [], "499 rows is below the floor"
    apply_scan_results(scan("mixed", 1000, 690))
    assert get_scan_findings() == [], "69% is below PEER_SHARE_ON"
    apply_scan_results(scan("edge", 1000, 700))
    assert [finding.server for finding in get_scan_findings()] == ["edge"], "70% triggers"


def test_unranged_provider_counts_without_an_address() -> None:
    apply_scan_results(scan("web", 1000, 900, asn=20940, ip=None))
    [f] = get_scan_findings()
    assert f.provider == "Akamai" and f.share == 0.9


def test_private_relay_on_cdn_asn_is_not_counted() -> None:
    """One phone on iCloud Private Relay making most of a quiet hour, exiting
    on AS13335 and AS54113 as it did on prod. 80% would trigger by ASN alone."""
    apply_scan_results([
        ScanRow("Nostromo", "nginx", 13335, PRIVATE_RELAY, 392),
        ScanRow("Nostromo", "nginx", 54113, "146.75.200.20", 4),
        ScanRow("Nostromo", "nginx", 54113, "2a04:4e41:1c0:64ee::9f98:a4ee", 4),
        ScanRow("Nostromo", "nginx", None, None, 100),
    ])
    assert get_scan_findings() == []


def test_relay_traffic_clears_an_active_finding() -> None:
    apply_scan_results(scan("web", 1000, 800))
    assert len(get_scan_findings()) == 1
    apply_scan_results(scan("web", 1000, 800, ip=PRIVATE_RELAY))
    assert get_scan_findings() == []


def test_modal_format_wins() -> None:
    # nginx's hits are split across edge addresses, each row smaller than
    # traefik-json's single row; the format total decides.
    apply_scan_results([
        *(ScanRow("web", "nginx", 13335, f"172.69.1.{host}", 225) for host in range(1, 5)),
        ScanRow("web", "traefik-json", None, None, 300),
    ])
    [f] = get_scan_findings()
    assert f.log_format == "nginx"
    assert f.lines == 1200 and f.share == 0.75


def test_hysteresis_across_runs_logged_once() -> None:
    with structlog.testing.capture_logs() as logs:
        apply_scan_results(scan("web", 1000, 800))
        apply_scan_results(scan("web", 1000, 600))
        assert len(get_scan_findings()) == 1, "60% is between OFF and ON: stays active"
        apply_scan_results(scan("web", 1000, 400))
        assert get_scan_findings() == []
    detected = [e for e in logs if e["event"] == "proxy_peer_detected"]
    cleared = [e for e in logs if e["event"] == "proxy_peer_cleared"]
    assert len(detected) == 1 and detected[0]["origin"] == "db-scan"
    assert detected[0]["server"] == "web" and detected[0]["kind"] == "cdn"
    assert len(cleared) == 1


def test_vanished_source_clears() -> None:
    with structlog.testing.capture_logs() as logs:
        apply_scan_results(scan("web", 1000, 800))
        apply_scan_results([])
    assert get_scan_findings() == []
    assert [e["event"] for e in logs] == ["proxy_peer_detected", "proxy_peer_cleared"]


@pytest.mark.anyio
async def test_failed_run_keeps_findings_and_records_the_error() -> None:
    """A down database must not read as "problem resolved": the last good
    findings stay and the failure is exposed for /health."""
    apply_scan_results(scan("web", 1000, 800))
    assert len(get_scan_findings()) == 1

    def broken_factory():
        raise RuntimeError("db down")

    with structlog.testing.capture_logs() as logs:
        await run_proxy_scan(broken_factory, set())
    assert len(get_scan_findings()) == 1
    assert get_scan_error() == "db down"
    assert any(e["event"] == "proxy_scan_failed" for e in logs)

    apply_scan_results(scan("web", 1000, 600))
    assert len(get_scan_findings()) == 1, "failed scan must retain active hysteresis state"


@pytest.mark.anyio
async def test_successful_run_clears_the_error(monkeypatch) -> None:
    apply_scan_results(scan("old", 1000, 800))
    assert [finding.server for finding in get_scan_findings()] == ["old"]

    def broken_factory():
        raise RuntimeError("db down")

    await run_proxy_scan(broken_factory, set())
    assert get_scan_error() == "db down"

    from geometrikks.domain.system import proxy_scan

    async def fake_query(session, exclude):
        return scan("new", 1000, 900)

    monkeypatch.setattr(proxy_scan, "_query_scan_rows", fake_query)

    class _Session:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

    with structlog.testing.capture_logs() as logs:
        await run_proxy_scan(cast(Any, lambda: _Session()), set())
    assert get_scan_error() is None
    assert [finding.server for finding in get_scan_findings()] == ["new"]
    assert any(e["event"] == "proxy_scan_recovered" for e in logs)


@pytest.mark.anyio
async def test_classification_failure_records_the_error(monkeypatch) -> None:
    from geometrikks.domain.system import proxy_scan

    apply_scan_results(scan("web", 1000, 800))

    async def fake_query(session, exclude):
        return scan("web", 1000, 100)

    def broken_classifier(asn, ip):
        raise ValueError("bad edge list")

    monkeypatch.setattr(proxy_scan, "_query_scan_rows", fake_query)
    monkeypatch.setattr(proxy_scan, "cdn_provider", broken_classifier)

    class _Session:
        async def __aenter__(self):
            return self

        async def __aexit__(self, *exc):
            return False

    await run_proxy_scan(cast(Any, lambda: _Session()), set())
    assert get_scan_error() == "bad edge list"
    assert len(get_scan_findings()) == 1, "a failed scan keeps the last findings"


@pytest.mark.anyio
async def test_scheduler_registers_scan_job_on_head_only() -> None:
    from geometrikks.config.settings import Settings
    from geometrikks.server.scheduler import create_scheduler

    settings = Settings()
    factory = cast(Any, object())  # never called at registration time

    scheduler = await create_scheduler(factory, settings, mode="full", app=None)
    assert scheduler.get_job("proxy-peer-scan") is not None
    scheduler2 = await create_scheduler(factory, settings, mode="agent", app=None)
    assert scheduler2.get_job("proxy-peer-scan") is None

    settings.app.proxy_advisory = False
    try:
        scheduler3 = await create_scheduler(factory, settings, mode="full", app=None)
        assert scheduler3.get_job("proxy-peer-scan") is None
    finally:
        settings.app.proxy_advisory = True
