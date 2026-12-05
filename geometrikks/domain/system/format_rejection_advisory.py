"""The log-format-rejected advisory, worded from what each rejected source needs.

/health is public: the wording uses format names and source labels only,
never sample lines or adapter exception text.
"""

from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass

from geometrikks.config.settings import Settings
from geometrikks.lib.advisories import LOG_FORMAT_REJECTED_ID, Advisory
from geometrikks.services.ingestion import FormatRejectedSource

SUMMARY_LABELS = 3
RESTART = "restart GeoMetrikks."


@dataclass(frozen=True, slots=True)
class _KindSettings:
    formats_name: str
    sources_name: str
    source_noun: str
    several: bool
    single_value: str | None


def _kind_settings(kind: str, settings: Settings) -> _KindSettings:
    if kind == "loki":
        formats = settings.loki.formats
        return _KindSettings(
            formats_name="LOKI_FORMATS",
            sources_name="LOKI_QUERIES",
            source_noun="query",
            several=len(settings.loki.queries) > 1,
            single_value=formats[0] if len(formats) == 1 else None,
        )
    formats = settings.logparser.log_formats
    return _KindSettings(
        formats_name="LOGPARSER_LOG_FORMATS",
        sources_name="LOGPARSER_LOG_PATHS",
        source_noun="path",
        several=len(settings.logparser.log_paths) > 1,
        single_value=formats[0] if len(formats) == 1 else None,
    )


def _needs_format_fix(source: FormatRejectedSource) -> bool:
    rejection = source.rejection
    return rejection.detected is not None or rejection.reason == "no-match"


def _offers_auto(source: FormatRejectedSource) -> bool:
    # Auto locks a format that fully parses the sample. When no other format
    # did, it would lock a relaxed match and be rejected again, or never lock
    # at all. When an adapter raised, auto's own sniff hits the same exception.
    rejection = source.rejection
    return rejection.detected is not None and not rejection.auto and not rejection.adapter_raised


def _ordinal(number: int) -> str:
    suffix = "th" if 10 <= number % 100 <= 20 else {1: "st", 2: "nd", 3: "rd"}.get(number % 10, "th")
    return f"{number}{suffix}"


def _loki_count_note(labels: list[str]) -> str:
    # Loki labels are loki:1, loki:2, ... in LOKI_QUERIES order (lifecycle.py).
    for label in labels:
        _, _, index = label.partition(":")
        if index.isdigit():
            return f" Loki sources count from 1, so {label} is the {_ordinal(int(index))} query."
    return ""


def _position_note(kind: _KindSettings, labels: list[str], *, setting_known_wrong: bool) -> str:
    """How the format setting lines up with the sources of one kind.

    When no source of the kind has a detected format, the setting may be right
    and the proxy wrong, so splitting a single value into a list is only an
    "if you change it" step.
    """
    count_note = _loki_count_note(labels) if kind.formats_name == "LOKI_FORMATS" else ""
    if kind.single_value is None:
        return (
            f"{kind.formats_name} is a JSON list that matches {kind.sources_name} by position."
            f"{count_note}"
        )
    if setting_known_wrong:
        return (
            f"{kind.formats_name} has one value, {kind.single_value}, which applies to every "
            f"{kind.source_noun}. Write it as a JSON list that matches {kind.sources_name} by "
            f"position.{count_note}"
        )
    return (
        f"If you change {kind.formats_name}, write it as a JSON list that matches "
        f"{kind.sources_name} by position, since its one value, {kind.single_value}, applies to "
        f"every {kind.source_noun}.{count_note}"
    )


def _target(source: FormatRejectedSource) -> str:
    target = f"to {source.rejection.detected}"
    if _offers_auto(source):
        target += ", or to auto"
    return target


def _single_format_remedy(source: FormatRejectedSource, settings: Settings) -> str:
    kind = _kind_settings(source.kind, settings)
    setting = "this source's entry" if kind.several else kind.formats_name
    if not kind.several:
        if source.rejection.detected is not None:
            return f"Set {setting} {_target(source)}, then {RESTART}"
        return (
            f"Compare {setting} with the format your proxy writes and correct whichever is "
            f"wrong, then {RESTART}"
        )
    if source.rejection.detected is not None:
        note = _position_note(kind, [source.label], setting_known_wrong=True)
        return f"{note} Set {setting} {_target(source)}, then {RESTART}"
    note = _position_note(kind, [source.label], setting_known_wrong=False)
    entry = (
        f"this source's entry in {kind.formats_name}"
        if kind.single_value is None
        else kind.formats_name
    )
    return (
        f"Compare {entry} with the format your proxy writes and correct whichever is wrong. "
        f"{note} Then {RESTART}"
    )


def _send_logs_note(scope: str) -> str:
    return (
        f"If you only want the map, set LOGPARSER_SEND_LOGS=false instead. It turns access log "
        f"rows off for every source on this instance and stops {scope}."
    )


def _no_match_detail(looks_like: str, fmt: str, settings: Settings) -> str:
    detail = (
        f"{looks_like} even the relaxed {fmt} pattern, so lines like these don't reach the map "
        "and GeoMetrikks stores them on Debug Logs."
    )
    if settings.logparser.send_logs:
        detail += " Access log rows from it stay off until GeoMetrikks restarts."
    return detail


def _single(source: FormatRejectedSource, settings: Settings) -> Advisory:
    rejection = source.rejection
    fmt = rejection.format
    detected = rejection.detected
    if rejection.reason == "geo-only":
        summary = f"{source.label} matches the {fmt} format only on its relaxed pattern."
        looks_like = (
            f"Its newest lines look like {detected} and match only the relaxed {fmt} pattern."
            if detected is not None
            else (
                "Its newest lines have the client IP and time but lack fields the full "
                f"{fmt} format needs."
            )
        )
        detail = (
            f"{looks_like} Lines that match the relaxed pattern can still reach the map, but access "
            "log rows from it stay off until GeoMetrikks restarts."
        )
    else:
        summary = f"{source.label} doesn't match the {fmt} format."
        looks_like = (
            f"Its newest lines look like {detected} and fail"
            if detected is not None
            else "None of the formats GeoMetrikks reads fully matched its newest lines, and they fail"
        )
        detail = _no_match_detail(looks_like, fmt, settings)
    if _needs_format_fix(source):
        remedy = _single_format_remedy(source, settings)
    else:
        remedy = (
            f"Make your proxy log the fields the {fmt} format needs, listed on the docs page for "
            f"your proxy. {_send_logs_note('this warning')} Either way, {RESTART}"
        )
    return Advisory(
        id=LOG_FORMAT_REJECTED_ID,
        severity="warning",
        summary=summary,
        detail=detail,
        remedy=remedy,
    )


def _joined(labels: list[str]) -> str:
    if len(labels) == 1:
        return labels[0]
    return f"{', '.join(labels[:-1])} and {labels[-1]}"


def _listed(labels: list[str]) -> str:
    shown = labels[:SUMMARY_LABELS]
    hidden = len(labels) - len(shown)
    if hidden:
        return f"{', '.join(shown)} and {hidden} more"
    return _joined(shown)


def _grouped(
    sources: list[FormatRejectedSource], key: Callable[[FormatRejectedSource], tuple[str, ...]]
) -> dict[tuple[str, ...], list[str]]:
    groups: dict[tuple[str, ...], list[str]] = {}
    for source in sources:
        groups.setdefault(key(source), []).append(source.label)
    return groups


def _several_remedy(sources: list[FormatRejectedSource], settings: Settings) -> str:
    kinds: dict[str, _KindSettings] = {}
    for source in sources:
        kinds.setdefault(source.kind, _kind_settings(source.kind, settings))

    def setting_for(kind_name: str, labels: list[str]) -> str:
        kind = kinds[kind_name]
        if kind.several:
            entries = "entry" if len(labels) == 1 else "entries"
            return f"the {kind.formats_name} {entries} for {_joined(labels)}"
        return f"{kind.formats_name}, which {_joined(labels)} reads,"

    format_fix = [source for source in sources if _needs_format_fix(source)]
    detected = [source for source in format_fix if source.rejection.detected is not None]
    undetected = [source for source in format_fix if source.rejection.detected is None]

    def labels_of(kind_name: str, group: list[FormatRejectedSource]) -> list[str]:
        return [source.label for source in group if source.kind == kind_name]

    sentences = [
        _position_note(kind, labels_of(kind_name, format_fix), setting_known_wrong=True)
        for kind_name, kind in kinds.items()
        if kind.several and labels_of(kind_name, detected)
    ]
    for (kind_name, target), labels in _grouped(
        detected, lambda source: (source.kind, _target(source))
    ).items():
        sentences.append(f"Set {setting_for(kind_name, labels)} {target}.")
    sentences.extend(
        f"Compare {setting_for(source.kind, [source.label])} with the format its proxy writes "
        "and correct whichever is wrong."
        for source in undetected
    )
    sentences.extend(
        _position_note(kind, labels_of(kind_name, undetected), setting_known_wrong=False)
        for kind_name, kind in kinds.items()
        if kind.several and labels_of(kind_name, undetected) and not labels_of(kind_name, detected)
    )

    fields_fix = [source for source in sources if not _needs_format_fix(source)]
    for (fmt,), labels in _grouped(
        fields_fix, lambda source: (source.rejection.format,)
    ).items():
        owner = f"each of {_joined(labels)}" if len(labels) > 1 else labels[0]
        sentences.append(
            f"For {owner}, make its proxy log the fields the {fmt} format needs, listed on the "
            "docs page for that proxy."
        )
    if fields_fix:
        names = _joined([source.label for source in fields_fix])
        sentences.append(_send_logs_note(f"the warning for {names}"))

    sentences.append(f"Then {RESTART}")
    return " ".join(sentences)


def _several(sources: list[FormatRejectedSource], settings: Settings) -> Advisory:
    page = "Settings > Agents" if settings.is_agent else "Settings > Status"
    detail = f"Each source's row on {page} shows its format and what its lines look like."
    if any(source.rejection.reason == "no-match" for source in sources):
        detail += (
            " Lines that fail even the relaxed pattern don't reach the map, and GeoMetrikks "
            "stores them on Debug Logs."
        )
    if settings.logparser.send_logs:
        detail += " Access log rows from these sources stay off until GeoMetrikks restarts."
    return Advisory(
        id=LOG_FORMAT_REJECTED_ID,
        severity="warning",
        summary=(
            f"GeoMetrikks rejected the log format of {len(sources)} sources: "
            f"{_listed([source.label for source in sources])}."
        ),
        detail=detail,
        remedy=_several_remedy(sources, settings),
    )


def format_rejected_advisory(sources: list[FormatRejectedSource], settings: Settings) -> Advisory:
    """The warning for the sources whose log format was rejected.

    Args:
        sources: The rejected sources, at least one.
        settings: The settings the remedy names, per source kind.

    Returns:
        One warning advisory that names the sources and the fix for each.

    Raises:
        ValueError: When ``sources`` is empty.
    """
    if not sources:
        raise ValueError("format_rejected_advisory needs at least one source")
    if len(sources) == 1:
        return _single(sources[0], settings)
    return _several(sources, settings)
