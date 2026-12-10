"""Records written per UTC minute, for the heartbeat's live traffic series."""
from collections.abc import Callable
from datetime import UTC, datetime, timedelta

_MINUTE = timedelta(minutes=1)


def _utc_now() -> datetime:
    return datetime.now(UTC)


def _minute_start(moment: datetime) -> datetime:
    return moment.astimezone(UTC).replace(second=0, microsecond=0)


class MinuteCounter:
    """Counts written records per UTC minute since ingestion last started.

    Agents add their minutes up on the head by timestamp, so the buckets follow
    wall-clock minutes rather than time since start.
    """

    def __init__(self, *, clock: Callable[[], datetime] = _utc_now, keep: int = 32) -> None:
        self._clock = clock
        self._keep = keep
        self._counts: dict[datetime, int] = {}
        self._covered_from: datetime | None = None

    def start(self) -> None:
        """Begin counting; a minute counts only if ingestion ran for all of it."""
        started_at = self._clock().astimezone(UTC)
        first_minute = _minute_start(started_at)
        self._covered_from = first_minute if first_minute == started_at else first_minute + _MINUTE
        self._counts.clear()

    def stop(self) -> None:
        """End coverage, so a stopped ingester stops reporting empty minutes."""
        self._covered_from = None
        self._counts.clear()

    def add(self, count: int) -> None:
        if self._covered_from is None:
            return
        minute = _minute_start(self._clock())
        self._counts[minute] = self._counts.get(minute, 0) + count
        oldest_kept = minute - self._keep * _MINUTE
        for stale in [bucket for bucket in self._counts if bucket < oldest_kept]:
            del self._counts[stale]

    def series(self, now: datetime | None = None) -> tuple[list[int], datetime | None]:
        """Complete minutes, oldest first, and the end of the newest one."""
        if self._covered_from is None:
            return [], None
        until = _minute_start(now if now is not None else self._clock())
        first = max(self._covered_from, until - self._keep * _MINUTE)
        if first >= until:
            return [], None
        counts: list[int] = []
        minute = first
        while minute < until:
            counts.append(self._counts.get(minute, 0))
            minute += _MINUTE
        return counts, until
