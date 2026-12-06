"""Shared datetime helpers."""

from __future__ import annotations

from datetime import UTC, datetime


def ensure_utc(dt: datetime) -> datetime:
    """Treat naive API timestamps as UTC and normalize aware ones to UTC."""
    return dt.replace(tzinfo=UTC) if dt.tzinfo is None else dt.astimezone(UTC)


# Postgres looks a zone name up in its abbreviation table first, so these four are fixed offsets
# there, while tzdata links them to zones with summer time.
_POSTGRES_ABBREVIATION_ZONES = {
    "CET": "Europe/Brussels",
    "MET": "Europe/Brussels",
    "EET": "Europe/Athens",
    "WET": "Europe/Lisbon",
}


def postgres_zone_name(tz: str) -> str:
    """The zone name to send to Postgres so it keeps the offsets Python's ``ZoneInfo(tz)`` has.

    Assumes Postgres runs with ``timezone_abbreviations = 'Default'``.
    """
    return _POSTGRES_ABBREVIATION_ZONES.get(tz.upper(), tz)
