"""Reusable Advanced Alchemy query filter helpers."""

from __future__ import annotations

from collections.abc import Sequence
from typing import Any

from advanced_alchemy.filters import FilterGroup, NotInCollectionFilter, NullFilter
from sqlalchemy import or_


def exclude_nullable_filter(field_name: str, values: Sequence[Any]) -> FilterGroup:
    """Exclude ``values`` on a nullable column while keeping NULL rows.

    SQL evaluates ``NULL NOT IN (...)`` as NULL rather than TRUE, so a bare
    ``NotInCollectionFilter`` would drop every row whose column is NULL.
    """
    return FilterGroup(
        logical_operator=or_,
        filters=[
            NotInCollectionFilter(field_name=field_name, values=values),
            NullFilter(field_name=field_name),
        ],
    )
