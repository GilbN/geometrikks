"""Exercise both release layouts through the same startup and scheduler paths."""

from __future__ import annotations

import hashlib
import json
import tarfile
import zipfile
from io import BytesIO
from pathlib import Path
from threading import Event
from typing import Any

import httpx2
import maxminddb
import pytest
from litestar import Litestar
from pydantic import ValidationError
from structlog.testing import capture_logs

from geometrikks.config.settings import GeoIPSettings, Settings
from geometrikks.domain.system.health_report import build_health_response
from geometrikks.lib import geoip
from geometrikks.server.lifecycle import geoip_lifespan
from geometrikks.server.scheduler import refresh_geoip_job
from geometrikks.services.geoip import archives, downloader, releases
from geometrikks.services.geoip.downloader import refresh_geoip_databases
from tests.test_geoip_reader_reload import make_service

pytestmark = pytest.mark.anyio


class Feed:
    def __init__(self, spec: geoip.ProviderSpec, tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
        self.spec = spec
        self.requests: list[httpx2.Request] = []
        self.files: dict[str, bytes] = {}
        self.redirect: str | None = None
        self.tag = f"{spec.provider}-2026.12.15.1"
        self.manifest: dict[str, Any] = {"schema": 1, "provider": spec.provider, "tag": self.tag}
        self.manifest_url = f"{releases.FEED}/{spec.provider}/manifest-v1.json"
        client = httpx2.Client
        monkeypatch.setattr(httpx2, "Client", lambda **kwargs: client(transport=httpx2.MockTransport(self.respond), **kwargs))
        self.settings = Settings(geoip=GeoIPSettings(
            provider=spec.provider, source="releases", account_id="ignored", license_key="private", refresh_days=9999,
        ))
        self.settings.map.auto_detect_server_location = False
        self.settings.geoip.db_path = tmp_path / spec.city.filename
        self.settings.geoip.asn_db_path = tmp_path / spec.asn.filename
        for edition in (spec.city, spec.asn):
            self.publish(edition)

    def publish(self, edition: geoip.Edition, *, extra: str | None = None, broken_notice: bool = False) -> None:
        source = Path(f"tests/{edition.database_type}-Test.mmdb")
        database = source.read_bytes()
        with maxminddb.open_database(str(source)) as reader:
            build = reader.metadata().build_epoch
        buffer = BytesIO()
        files = {edition.filename: database}
        if extra:
            files[extra] = b"unexpected"
        if self.spec.layout == "zip":
            files["README_LITE.TXT"] = b"Copyright Hexasoft"
            files["LICENSE-CC-BY-SA-4.0.TXT"] = b"wrong" if broken_notice else b"CC BY-SA 4.0"
            with zipfile.ZipFile(buffer, "w") as archive:
                for name, content in files.items():
                    archive.writestr(name, content)
        else:
            files["COPYRIGHT.txt"] = b"MaxMind"
            files["LICENSE.txt"] = b"wrong" if broken_notice else b"license"
            date = "20261209" if edition.key == "asn" else "20261211"
            with tarfile.open(fileobj=buffer, mode="w:gz") as tar:
                for name, content in files.items():
                    member = tarfile.TarInfo(f"{edition.database_type}_{date}/{name}")
                    member.size = len(content)
                    tar.addfile(member, BytesIO(content))
        url = f"{releases.RELEASES}/{self.tag}/{edition.asset}"
        data = buffer.getvalue()
        self.files[url] = data
        self.manifest[edition.key] = {
            "build_epoch": build, "size": len(data), "download_url": url,
            "archive_sha256": hashlib.sha256(data).hexdigest(), "mmdb_sha256": hashlib.sha256(database).hexdigest(),
        }

    def respond(self, request: httpx2.Request) -> httpx2.Response:
        self.requests.append(request)
        url = str(request.url)
        if url == self.manifest_url:
            data = json.dumps(self.manifest).encode()
        elif self.redirect:
            return httpx2.Response(302, headers={"Location": self.redirect})
        else:
            data = self.files[url]
        return httpx2.Response(200, stream=httpx2.ByteStream(data))

    def check_requests(self, *assets: str) -> None:
        expected = [self.manifest_url, *(f"{releases.RELEASES}/{self.tag}/{asset}" for asset in assets)]
        assert [str(request.url) for request in self.requests] == expected
        for request in self.requests:
            assert "authorization" not in request.headers and "cookie" not in request.headers
        self.requests.clear()


@pytest.fixture(params=[geoip.IP2LOCATION, geoip.MAXMIND], ids=["ip2location", "maxmind"])
def feed(request, tmp_path, monkeypatch):
    monkeypatch.delenv("GEOIP_DB_PATH", raising=False)
    return Feed(request.param, tmp_path, monkeypatch)


async def test_startup_refresh_and_notice_repair(feed: Feed):
    app = Litestar(route_handlers=[])
    app.state.settings = settings = feed.settings
    db = settings.geoip
    spec = feed.spec
    db.source = None
    db.account_id = None
    db.license_key = None
    async with geoip_lifespan(app):
        feed.check_requests(spec.city.asset, spec.asn.asset)
        health = build_health_response(app, settings, None, db_reachable=True)
        assert health.geoip.available and health.geoip.asn_available
        assert (health.geoip.provider, health.geoip.source) == (spec.provider, "releases")
        assert health.geoip.db_build_date and health.geoip.asn_db_build_date
    async with geoip_lifespan(app):
        assert not feed.requests
    service = make_service(db.db_path, db.asn_db_path)
    service.provider = spec.provider
    app.state.ingestion_service = service
    await service.start()
    try:
        original = db.db_path.stat()
        assert service.asn_loaded
        await refresh_geoip_job(settings, app)
        feed.check_requests()
        notices = db.db_path.parent / "notices" / spec.provider / "city" / feed.manifest["city"]["mmdb_sha256"]
        next(notices.iterdir()).unlink()
        await refresh_geoip_job(settings, app)
        feed.check_requests(spec.city.asset)
        assert archives.complete_notices(spec, notices)
        assert db.db_path.stat().st_ino == original.st_ino
        assert db.db_path.stat().st_mtime_ns == original.st_mtime_ns
        assert not service.readers_stale()
    finally:
        await service.stop()


async def test_missing_link_is_independent_and_legacy_pair_recovers(feed: Feed):
    db = feed.settings.geoip
    del feed.manifest["asn"]["download_url"]
    with pytest.raises(RuntimeError, match="ASN: release: invalid asset link"):
        await refresh_geoip_job(feed.settings, None)
    feed.check_requests(feed.spec.city.asset)
    assert db.db_path.is_file() and not db.asn_db_path.exists()
    del feed.manifest["city"]["download_url"]
    result = await refresh_geoip_databases(db)
    feed.check_requests(feed.spec.asn.asset)
    assert result.city_available and result.asn_available and not result.errors


@pytest.mark.parametrize(("key", "value"), [
    ("schema", True), ("schema", 2), ("provider", "other"), ("tag", "latest"), ("tag", "{provider}-2026.02.30.1"),
])
async def test_bad_envelope_never_fetches_assets(feed: Feed, key, value):
    feed.manifest[key] = value.format(provider=feed.spec.provider) if isinstance(value, str) else value
    assert (await refresh_geoip_databases(feed.settings.geoip)).errors
    feed.check_requests()


@pytest.mark.parametrize(("key", "value"), [
    ("download_url", "https://github.com/other?secret"), ("size", 129 * archives.MIB),
    ("archive_sha256", "0" * 64), ("mmdb_sha256", "0" * 64), ("build_epoch", 1),
])
async def test_invalid_record_does_not_block_other_edition(feed: Feed, key, value):
    feed.manifest["city"][key] = value
    result = await refresh_geoip_databases(feed.settings.geoip)
    assert result.city_error and not result.city_available and result.asn_available
    assert "secret" not in result.city_error


@pytest.mark.parametrize("damage", ["../outside", "wrong.mmdb", "notice"])
async def test_bad_archive_preserves_database_and_retries(feed: Feed, damage):
    db = feed.settings.geoip
    assert not (await refresh_geoip_databases(db)).errors
    before = db.db_path.stat()
    digest = feed.manifest["city"]["mmdb_sha256"]
    directory = db.db_path.parent / "notices" / feed.spec.provider / "city" / digest
    next(directory.iterdir()).write_bytes(b"invalid")
    feed.publish(feed.spec.city, extra=None if damage == "notice" else damage, broken_notice=damage == "notice")
    result = await refresh_geoip_databases(db)
    assert result.city_error and result.city_available and result.asn_available
    assert db.db_path.stat().st_ino == before.st_ino
    assert not (db.db_path.parent / "outside").exists()
    feed.publish(feed.spec.city)
    assert not (await refresh_geoip_databases(db)).errors
    assert archives.complete_notices(feed.spec, directory)


@pytest.mark.parametrize("url", [
    "http://release-assets.githubusercontent.com/file", "https://other.example/file",
    "https://user@objects.githubusercontent.com/file", "https://objects.githubusercontent.com:9999/file",
])
async def test_reject_redirect_before_following_or_logging_it(feed: Feed, url, caplog):
    feed.redirect = url + "?signature=private"
    with capture_logs() as logs:
        result = await refresh_geoip_databases(feed.settings.geoip)
    feed.check_requests(feed.spec.city.asset, feed.spec.asn.asset)
    assert result.city_error and result.asn_error
    assert "private" not in str(result.errors) + str(logs) + caplog.text


@pytest.mark.parametrize("runtime", ["host", "container"])
def test_maxmind_default_source(monkeypatch, runtime):
    monkeypatch.delenv("GEOIP_DB_PATH", raising=False)
    db = Settings(runtime=runtime).geoip
    assert db.effective_source == "releases"
    for name, path in (("GEOIP_DB_PATH", db.db_path), ("GEOIP_ASN_DB_PATH", db.asn_db_path)):
        with monkeypatch.context() as env:
            env.setenv(name, str(Path("data/geoip") / path.name))
            assert Settings(runtime=runtime, geoip=GeoIPSettings()).geoip.effective_source == "local"
            env.setenv("MAXMINDDB_USER_ID", "test")
            env.setenv("MAXMINDDB_LICENSE_KEY", "fake")
            assert Settings(runtime=runtime).geoip.effective_source == "direct"


async def test_partial_maxmind_credentials_warn_without_exposing_the_key(monkeypatch, tmp_path):
    monkeypatch.delenv("GEOIP_DB_PATH", raising=False)
    feed = Feed(geoip.MAXMIND, tmp_path, monkeypatch)
    feed.settings.geoip.source = None
    feed.settings.geoip.account_id = None
    app = Litestar(route_handlers=[])
    app.state.settings = feed.settings
    with capture_logs() as logs:
        async with geoip_lifespan(app):
            feed.check_requests(feed.spec.city.asset, feed.spec.asn.asset)
    [warning] = [log for log in logs if log["event"] == "maxmind_credentials_incomplete"]
    assert warning["missing"] == "MAXMINDDB_USER_ID" and warning["source"] == "releases"
    assert "private" not in str(logs)


async def test_source_selection_and_custom_targets(monkeypatch, tmp_path):
    monkeypatch.delenv("GEOIP_DB_PATH", raising=False)
    assert GeoIPSettings(account_id="partial").effective_source == "releases"
    assert GeoIPSettings(account_id="test", license_key="fake").effective_source == "direct"
    assert GeoIPSettings(provider="ip2location", locales=["de"]).locales == ["de", "en"]
    assert GeoIPSettings(account_id="", license_key="").effective_source == "releases"
    mirror = GeoIPSettings(provider="maxmind", source="releases", account_id="test", license_key="fake")
    assert mirror.effective_source == "releases" and not downloader.has_credentials(mirror)
    with pytest.raises(ValidationError, match="GEOIP_SOURCE"):
        GeoIPSettings(provider="ip2location", source="direct")
    with pytest.raises(ValidationError, match="GEOIP_SOURCE"):
        GeoIPSettings(source="direct", account_id="partial")
    with pytest.raises(ValidationError, match="GEOIP_DB_PATH"):
        Settings(geoip=GeoIPSettings(provider="ip2location", db_path=tmp_path / "custom"))
    with pytest.raises(ValidationError, match="same file"):
        Settings(geoip=GeoIPSettings(db_path=tmp_path / "db", asn_db_path=tmp_path / "db"))
    for spec in (geoip.MAXMIND, geoip.IP2LOCATION):
        with pytest.raises(ValidationError, match="GEOIP_DB_PATH"):
            Settings(geoip=GeoIPSettings(provider=spec.provider, source="releases", db_path=tmp_path / "custom"))
        with pytest.raises(ValidationError, match="GEOIP_ASN_DB_PATH"):
            Settings(geoip=GeoIPSettings(provider=spec.provider, source="releases", asn_db_path=tmp_path / "custom"))
        db = Settings(runtime="container", geoip=GeoIPSettings(
            provider=spec.provider, source="releases", db_path=Path("/app/data/geoip") / spec.city.filename,
        )).geoip
        assert db.asn_db_path == Path("/app/data/geoip") / spec.asn.filename
        db = Settings(geoip=GeoIPSettings(
            provider=spec.provider, source="local", account_id="unused", license_key="unused",
            db_path=tmp_path / "custom", asn_db_path=tmp_path / "networks",
        )).geoip
        result = await refresh_geoip_databases(db, force=True)
        assert not result.errors and not result.city_available and not result.asn_available
        assert not list(tmp_path.iterdir())


@pytest.mark.parametrize("edition", ["City", "ASN"])
async def test_failed_local_replacement_keeps_active_build_until_recovery(feed: Feed, tmp_path: Path, edition: str):
    db = feed.settings.geoip
    await refresh_geoip_databases(db)
    db.source = "local"
    app = Litestar(route_handlers=[])
    service = make_service(db.db_path, db.asn_db_path)
    service.provider = db.provider
    app.state.ingestion_service = service
    await service.start()
    try:
        before = build_health_response(app, feed.settings, service, db_reachable=True)
        target = db.db_path if edition == "City" else db.asn_db_path
        replacement = tmp_path / "replacement"
        replacement.write_bytes(b"damaged")
        replacement.replace(target)
        with pytest.raises(RuntimeError, match=f"{edition} replacement failed"):
            await refresh_geoip_job(feed.settings, app)
        after = build_health_response(app, feed.settings, service, db_reachable=True)
        assert after.geoip.available and after.geoip.asn_available
        assert not (app.state.geoip_available if edition == "City" else app.state.asn_available)
        assert before.geoip == after.geoip
        assert {a.id for a in before.advisories} == {a.id for a in after.advisories}
        replacement.write_bytes(Path(f"tests/GeoLite2-{edition}-Test.mmdb").read_bytes())
        replacement.replace(target)
        await refresh_geoip_job(feed.settings, app)
        assert app.state.geoip_available and app.state.asn_available
        assert not service.readers_stale()
    finally:
        await service.stop()


async def test_older_build_never_replaces_files_or_repairs_their_notices(feed: Feed):
    db = feed.settings.geoip
    await refresh_geoip_databases(db)
    feed.check_requests(feed.spec.city.asset, feed.spec.asn.asset)
    for key in ("city", "asn"):
        feed.manifest[key]["build_epoch"] -= 1
        feed.manifest[key]["mmdb_sha256"] = "0" * 64
    next((db.db_path.parent / "notices" / db.provider / "asn").glob("*/*")).unlink()
    result = await refresh_geoip_databases(db, force=True)
    assert not result.city_error and result.asn_error and result.asn_available
    feed.check_requests()


async def test_error_only_instance_retains_its_reader_when_city_replacement_fails(feed: Feed, tmp_path: Path):
    from tests.test_error_ingestion import file_input
    from tests.test_error_ingestion import make_service as make_error_service

    db = feed.settings.geoip
    await refresh_geoip_databases(db)
    db.source = "local"
    feed.settings.logparser.enabled = False
    path = tmp_path / "error.log"
    path.touch()
    service, _flushed = make_error_service([file_input(path)], geoip_path=db.db_path, provider=db.provider)
    app = Litestar(route_handlers=[])
    app.state.error_ingestion_service = service
    await service.start()
    try:
        before = build_health_response(app, feed.settings, None, db_reachable=True)
        db.db_path.unlink()
        with pytest.raises(RuntimeError, match="City replacement failed for error logs"):
            await refresh_geoip_job(feed.settings, app)
        after = build_health_response(app, feed.settings, None, db_reachable=True)
        assert after.geoip.available and after.geoip.db_build_date == before.geoip.db_build_date
    finally:
        await service.stop()


def test_incomplete_credentials_stay_out_of_validation_errors(monkeypatch):
    monkeypatch.setenv("GEOIP_SOURCE", "direct")
    monkeypatch.setenv("MAXMINDDB_LICENSE_KEY", "dummy-secret")
    with pytest.raises(ValidationError, match="GEOIP_SOURCE") as failure:
        Settings()
    assert "dummy-secret" not in str(failure.value)


def test_release_alias_installs_to_the_standard_path(monkeypatch, tmp_path):
    alias = tmp_path / "city"
    standard = Path("/app/data/geoip") / geoip.IP2LOCATION.city.filename
    alias.symlink_to(standard)
    monkeypatch.setenv("GEOIP_PROVIDER", "ip2location")
    monkeypatch.setenv("GEOIP_DB_PATH", str(alias))
    settings = Settings(runtime="container")
    assert settings.geoip.db_path == standard


async def test_scheduled_connection_retries_and_redirect_privacy(feed: Feed, monkeypatch, caplog):
    import logging

    waits = []
    stop = Event()
    monkeypatch.setattr(stop, "wait", waits.append)
    monkeypatch.setattr(downloader, "Event", lambda: stop)
    caplog.set_level(logging.DEBUG)
    send = feed.respond
    attempts = 0

    def respond(request):
        nonlocal attempts
        attempts += 1
        if attempts <= 2:
            raise httpx2.ConnectError("unreachable")
        if request.url.host == "github.com":
            logging.getLogger("httpcore2.http11").debug("Location: signed-secret")
            return httpx2.Response(302, headers={
                "Location": "https://release-assets.githubusercontent.com/data?token=signed-secret",
                "Set-Cookie": "session=private; Domain=github.com",
            })
        if request.url.host == "release-assets.githubusercontent.com":
            return httpx2.Response(429)
        return send(request)

    monkeypatch.setattr(feed, "respond", respond)
    with capture_logs() as logs:
        result = await refresh_geoip_databases(feed.settings.geoip, force=True)
    assert waits == [30.0, 120.0] and attempts == 7
    assert "signed-secret" not in caplog.text + str(logs) + str(result.errors)
    assert result.asn_error and "429" in result.asn_error


def test_invalid_local_epoch_does_not_hide_the_other_reader(tmp_path, monkeypatch):
    service = make_service(tmp_path / "city")
    monkeypatch.setattr(type(service), "reader_builds", property(lambda self: (1_700_000_000, 2**64 - 1)))
    app = Litestar(route_handlers=[])
    app.state.ingestion_service = service
    health = build_health_response(app, Settings(), service, db_reachable=True)
    assert health.geoip.db_build_date == "2023-11-14T22:13:20+00:00"
    assert health.geoip.asn_db_build_date is None
    assert "geoip-database-stale" in {a.id for a in health.advisories}
