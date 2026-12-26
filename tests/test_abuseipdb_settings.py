from pathlib import Path

import pytest
from pydantic import ValidationError

from geometrikks.config.settings import AbuseIpdbSettings


def test_key_enables_checks_only(monkeypatch):
    monkeypatch.setenv("ABUSEIPDB_API_KEY", "k" * 80)
    settings = AbuseIpdbSettings()
    assert settings.enabled is True
    assert settings.reporting_enabled is False
    assert settings.blacklist_enabled is False


@pytest.mark.parametrize("blank", ["", "   "])
def test_blank_key_reads_as_unset(monkeypatch, blank):
    monkeypatch.setenv("ABUSEIPDB_API_KEY", blank)
    assert AbuseIpdbSettings().api_key is None


@pytest.mark.parametrize("padded", ["abc \n", "  abc", "abc\r\n"])
def test_key_is_stripped(monkeypatch, padded):
    monkeypatch.setenv("ABUSEIPDB_API_KEY", padded)
    api_key = AbuseIpdbSettings().api_key
    assert api_key is not None
    assert api_key.get_secret_value() == "abc"


def test_reporting_without_key_fails_at_startup(monkeypatch):
    monkeypatch.setenv("ABUSEIPDB_REPORTING_ENABLED", "true")
    with pytest.raises(ValidationError, match="ABUSEIPDB_REPORTING_ENABLED requires ABUSEIPDB_API_KEY"):
        AbuseIpdbSettings()


def test_timeout_must_be_positive(monkeypatch):
    monkeypatch.setenv("ABUSEIPDB_REQUEST_TIMEOUT", "0")
    with pytest.raises(ValidationError):
        AbuseIpdbSettings()


def test_blacklist_without_key_fails_at_startup(monkeypatch):
    monkeypatch.setenv("ABUSEIPDB_BLACKLIST_ENABLED", "true")
    with pytest.raises(
        ValidationError, match="ABUSEIPDB_BLACKLIST_ENABLED requires ABUSEIPDB_API_KEY or ABUSEIPDB_BLACKLIST_FILE"
    ):
        AbuseIpdbSettings()


def test_blacklist_with_a_file_starts_without_a_key(monkeypatch):
    monkeypatch.setenv("ABUSEIPDB_BLACKLIST_ENABLED", "true")
    monkeypatch.setenv("ABUSEIPDB_BLACKLIST_FILE", "/data/abuseipdb/blacklist.json")
    settings = AbuseIpdbSettings()
    assert settings.blacklist_file == Path("/data/abuseipdb/blacklist.json")
    assert settings.enabled is False


def test_an_empty_blacklist_file_reads_as_unset(monkeypatch):
    monkeypatch.setenv("ABUSEIPDB_BLACKLIST_FILE", " ")
    assert AbuseIpdbSettings().blacklist_file is None


def test_blacklist_with_key_starts(monkeypatch):
    monkeypatch.setenv("ABUSEIPDB_API_KEY", "k" * 80)
    monkeypatch.setenv("ABUSEIPDB_BLACKLIST_ENABLED", "true")
    assert AbuseIpdbSettings().blacklist_enabled is True


@pytest.mark.parametrize("hours", ["5", "37"])
def test_blacklist_refresh_interval_rejects_out_of_range(monkeypatch, hours):
    monkeypatch.setenv("ABUSEIPDB_BLACKLIST_REFRESH_HOURS", hours)
    with pytest.raises(ValidationError):
        AbuseIpdbSettings()


def test_blacklist_refresh_interval_of_36_hours_is_accepted(monkeypatch):
    monkeypatch.setenv("ABUSEIPDB_BLACKLIST_REFRESH_HOURS", "36")
    assert AbuseIpdbSettings().blacklist_refresh_hours == 36
