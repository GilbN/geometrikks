"""Written records per UTC minute, as the heartbeat sends them."""
from datetime import UTC, datetime, timedelta

from geometrikks.services.ingestion.minute_counter import MinuteCounter


class Clock:
    def __init__(self, at: datetime) -> None:
        self.at = at

    def __call__(self) -> datetime:
        return self.at


def at(minute: int, second: int = 0, microsecond: int = 0) -> datetime:
    return datetime(2026, 12, 5, 12, 0, tzinfo=UTC) + timedelta(
        minutes=minute, seconds=second, microseconds=microsecond
    )


def counter_at(start: datetime) -> tuple[MinuteCounter, Clock]:
    clock = Clock(start)
    counter = MinuteCounter(clock=clock)
    counter.start()
    return counter, clock


def test_reports_nothing_before_start() -> None:
    clock = Clock(at(0, 10))
    counter = MinuteCounter(clock=clock)
    counter.add(5)
    clock.at = at(3)
    assert counter.series() == ([], None)


def test_start_mid_minute_skips_that_minute() -> None:
    counter, clock = counter_at(at(0, 30))
    clock.at = at(0, 40)
    counter.add(3)
    clock.at = at(1, 10)
    counter.add(4)
    assert counter.series(at(2, 5)) == ([4], at(2))


def test_start_on_the_minute_covers_it() -> None:
    counter, clock = counter_at(at(0))
    clock.at = at(0, 10)
    counter.add(2)
    assert counter.series(at(1)) == ([2], at(1))


def test_empty_complete_minutes_are_zero() -> None:
    counter, clock = counter_at(at(0))
    clock.at = at(0, 5)
    counter.add(1)
    assert counter.series(at(3, 30)) == ([1, 0, 0], at(3))


def test_keeps_the_newest_32() -> None:
    counter, clock = counter_at(at(0))
    for minute in range(40):
        clock.at = at(minute, 1)
        counter.add(minute)
    counts, until = counter.series(at(40))
    assert counts == list(range(8, 40))
    assert until == at(40)


def test_until_is_utc_aware() -> None:
    counter, clock = counter_at(at(0))
    clock.at = at(0, 5)
    counter.add(1)
    _counts, until = counter.series(at(1, 1))
    assert until is not None
    assert until.tzinfo is UTC


def test_start_again_clears() -> None:
    counter, clock = counter_at(at(0))
    clock.at = at(0, 5)
    counter.add(7)
    clock.at = at(5, 20)
    counter.start()
    clock.at = at(6, 5)
    counter.add(2)
    assert counter.series(at(7)) == ([2], at(7))


def test_no_complete_minute_yet() -> None:
    counter, _clock = counter_at(at(0))
    assert counter.series(at(0, 59)) == ([], None)


def test_series_defaults_to_the_clock() -> None:
    counter, clock = counter_at(at(0))
    clock.at = at(0, 5)
    counter.add(1)
    clock.at = at(2, 30)
    assert counter.series() == ([1, 0], at(2))


def test_stop_ends_coverage() -> None:
    counter, clock = counter_at(at(0))
    clock.at = at(0, 5)
    counter.add(3)
    counter.stop()
    clock.at = at(1, 5)
    counter.add(4)
    assert counter.series(at(3)) == ([], None)
