import pytest
from pydantic import ValidationError

from geometrikks.config.settings import DropSettings


def test_refresh_hours_below_one_is_rejected(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("DROP_REFRESH_HOURS", "0")
    with pytest.raises(ValidationError):
        DropSettings()
