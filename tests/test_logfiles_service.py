"""LogFilesService: listing, allowlisted resolution, JSONL tail."""
from __future__ import annotations

import json
import os

import pytest


@pytest.fixture()
def service(tmp_path):
    from geometrikks.services.logfiles import LogFilesService
    log_dir = tmp_path / "logs"
    log_dir.mkdir()
    (log_dir / "geometrikks.log").write_text(
        "\n".join(json.dumps({"event": f"e{i}", "level": "info"}) for i in range(10)) + "\n",
        encoding="utf-8",
    )
    (log_dir / "geometrikks.log.1.gz").write_bytes(b"\x1f\x8b_fake")
    (log_dir / "login.log").write_text("2026-07-23T00:00:00Z logout user=\"a\" ip=-\n", encoding="utf-8")
    nginx = tmp_path / "access.log"
    nginx.write_text("nginx line\n", encoding="utf-8")
    missing_nginx = tmp_path / "missing" / "other.log"
    return LogFilesService(log_dir=log_dir, access_log_paths=[nginx, missing_nginx])


class TestListFiles:
    def test_lists_all_kinds(self, service):
        entries = {(e.kind, e.name): e for e in service.list_files()}
        assert ("app", "geometrikks.log") in entries
        assert ("app", "geometrikks.log.1.gz") in entries
        assert ("login", "login.log") in entries
        assert ("access", "access.log") in entries

    def test_unreadable_access_marked_unavailable(self, service):
        entries = {e.name: e for e in service.list_files() if e.kind == "access"}
        assert entries["access.log"].available is True
        assert entries["other.log"].available is False

    def test_directory_at_access_path_marked_unavailable(self, tmp_path):
        from geometrikks.services.logfiles import LogFilesService
        (tmp_path / "access.log").mkdir()
        svc = LogFilesService(log_dir=tmp_path / "logs", access_log_paths=[tmp_path / "access.log"])
        assert [(e.name, e.available) for e in svc.list_files()] == [("access.log", False)]

    @pytest.mark.skipif(os.geteuid() == 0, reason="root ignores directory permissions")
    def test_access_log_in_unsearchable_directory_marked_unavailable(self, tmp_path):
        from geometrikks.services.logfiles import LogFilesService
        locked = tmp_path / "caddy"
        locked.mkdir()
        (locked / "access.log").write_text("line\n", encoding="utf-8")
        svc = LogFilesService(log_dir=tmp_path / "logs", access_log_paths=[locked / "access.log"])
        locked.chmod(0)
        try:
            entries = svc.list_files()
            assert svc.resolve("access", "access.log") is None
        finally:
            locked.chmod(0o755)
        assert [(e.name, e.available) for e in entries] == [("access.log", False)]


    def test_access_entries_carry_configured_path(self, tmp_path):
        from geometrikks.services.logfiles import LogFilesService
        log_dir = tmp_path / "logs"
        log_dir.mkdir()
        (log_dir / "geometrikks.log").write_text("{}\n", encoding="utf-8")
        readable = tmp_path / "traefik" / "access.log"
        readable.parent.mkdir()
        readable.write_text("line\n", encoding="utf-8")
        missing = tmp_path / "nginx" / "access.log"
        svc = LogFilesService(log_dir=log_dir, access_log_paths=[readable, missing])

        entries = svc.list_files()

        assert [(e.kind, e.name, e.available, e.path) for e in entries] == [
            ("app", "geometrikks.log", True, None),
            ("access", "access.log", True, str(readable)),
            ("access", "access.log.2", False, str(missing)),
        ]


class TestResolve:
    def test_resolves_listed_file(self, service):
        path = service.resolve("app", "geometrikks.log")
        assert path is not None and path.name == "geometrikks.log"

    def test_rejects_traversal_and_unknown(self, service):
        assert service.resolve("app", "../../etc/passwd") is None
        assert service.resolve("app", "passwd") is None
        assert service.resolve("access", "geometrikks.log") is None
        assert service.resolve("bogus", "geometrikks.log") is None

    def test_rejects_unavailable_access_file(self, service):
        assert service.resolve("access", "other.log") is None


class TestTail:
    def test_returns_last_n_parsed_records(self, service):
        records = service.tail_main(lines=3)
        assert [r["event"] for r in records] == ["e7", "e8", "e9"]

    def test_skips_malformed_lines(self, service, tmp_path):
        main = tmp_path / "logs" / "geometrikks.log"
        main.write_text('{"event": "good"}\nnot json\n', encoding="utf-8")
        records = service.tail_main(lines=10)
        assert [r["event"] for r in records] == ["good"]

    def test_missing_file_returns_empty(self, tmp_path):
        from geometrikks.services.logfiles import LogFilesService
        svc = LogFilesService(log_dir=tmp_path / "nope", access_log_paths=[])
        assert svc.tail_main(lines=5) == []


class TestTailLogin:
    def test_parses_valid_lines(self, service):
        records = service.tail_login(lines=10)
        assert len(records) == 1
        record = records[0]
        assert record["timestamp"] == "2026-07-23T00:00:00Z"
        assert record["event"] == "logout"
        assert record["user"] == "a"
        assert record["level"] == "info"
        assert record["logger"] == "geometrikks.auth.login"

    def test_login_failed_gets_warning_level(self, service, tmp_path):
        login = tmp_path / "logs" / "login.log"
        login.write_text(
            '2026-07-23T00:01:00Z login_failed user="bob" ip=1.2.3.4\n', encoding="utf-8"
        )
        records = service.tail_login(lines=10)
        assert records[0]["level"] == "warning"
        assert records[0]["event"] == "login_failed"

    def test_ip_dash_omits_ip_key(self, service):
        records = service.tail_login(lines=10)
        assert "ip" not in records[0]

    def test_ip_present_when_valid(self, service, tmp_path):
        login = tmp_path / "logs" / "login.log"
        login.write_text(
            '2026-07-23T00:01:00Z login_success user="bob" ip=1.2.3.4\n', encoding="utf-8"
        )
        records = service.tail_login(lines=10)
        assert records[0]["ip"] == "1.2.3.4"

    def test_skips_malformed_lines(self, service, tmp_path):
        login = tmp_path / "logs" / "login.log"
        login.write_text(
            '2026-07-23T00:01:00Z login_success user="ok" ip=-\nnot a valid line\n',
            encoding="utf-8",
        )
        records = service.tail_login(lines=10)
        assert [r["event"] for r in records] == ["login_success"]

    def test_tail_login_parses_key_and_marks_rejections_as_warnings(self, service, tmp_path):
        login = tmp_path / "logs" / "login.log"
        login.write_text(
            '2026-11-02T10:00:00Z api_key_created user="admin" ip=192.168.1.5 key="homepage"\n'
            '2026-11-02T10:06:00Z api_key_rejected user="gmk_7Hq2" ip=192.168.1.20\n'
            '2026-11-02T10:07:00Z api_key_rejected user="gmk_Ve8s" ip=192.168.1.20 key="test-curl"\n',
            encoding="utf-8",
        )
        records = service.tail_login(lines=10)
        assert [
            (login_record["event"], login_record["level"], login_record.get("key"))
            for login_record in records
        ] == [
            ("api_key_created", "info", "homepage"),
            ("api_key_rejected", "warning", None),
            ("api_key_rejected", "warning", "test-curl"),
        ]
        assert [login_record["user"] for login_record in records] == ["admin", "gmk_7Hq2", "gmk_Ve8s"]
        assert [login_record["ip"] for login_record in records] == [
            "192.168.1.5", "192.168.1.20", "192.168.1.20",
        ]

    def test_old_lines_parse_without_key(self, service, tmp_path):
        login = tmp_path / "logs" / "login.log"
        login.write_text(
            '2026-07-23T00:01:00Z login_success user="bob" ip=1.2.3.4\n'
            '2026-07-23T00:02:00Z login_failed user="eve" ip=-\n'
            '2026-07-23T00:03:00Z logout user="bob" ip=1.2.3.4\n',
            encoding="utf-8",
        )
        records = service.tail_login(lines=10)
        assert [login_record["event"] for login_record in records] == [
            "login_success", "login_failed", "logout",
        ]
        assert all("key" not in login_record for login_record in records)

    def test_missing_file_returns_empty(self, tmp_path):
        from geometrikks.services.logfiles import LogFilesService
        svc = LogFilesService(log_dir=tmp_path / "nope", access_log_paths=[])
        assert svc.tail_login(lines=5) == []


class TestFactory:
    def test_disabled_logparser_omits_access_entries(self, tmp_path):
        """A UI head (LOGPARSER_ENABLED=false) tails nothing, so configured
        access-log paths must not be listed as (missing) files."""
        from geometrikks.config.settings import LogParserSettings, LogSettings, Settings
        from geometrikks.services.logfiles import create_log_files_service

        nginx = tmp_path / "access.log"
        nginx.write_text("line\n", encoding="utf-8")
        settings = Settings(
            _env_file=None,
            log=LogSettings(dir=tmp_path),
            logparser=LogParserSettings(enabled=False, log_paths=[nginx]),
        )
        kinds = {e.kind for e in create_log_files_service(settings).list_files()}
        assert "access" not in kinds

    def test_enabled_logparser_lists_access_entries(self, tmp_path):
        from geometrikks.config.settings import LogParserSettings, LogSettings, Settings
        from geometrikks.services.logfiles import create_log_files_service

        nginx = tmp_path / "access.log"
        nginx.write_text("line\n", encoding="utf-8")
        settings = Settings(
            _env_file=None,
            log=LogSettings(dir=tmp_path),
            logparser=LogParserSettings(enabled=True, log_paths=[nginx]),
        )
        kinds = {e.kind for e in create_log_files_service(settings).list_files()}
        assert "access" in kinds
