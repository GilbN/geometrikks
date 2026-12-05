"""The log-format-rejected advisory, worded from what each rejected source needs.

/health is public: the wording uses format names and source labels only,
never sample lines or adapter exception text.
"""

from __future__ import annotations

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
    several: bool
    single_value: bool


def _kind_settings(kind: str, settings: Settings) -> _KindSettings:
    if kind == "loki":
        return _KindSettings(
            formats_name="LOKI_FORMATS",
            sources_name="LOKI_QUERIES",
            several=len(settings.loki.queries) > 1,
            single_value=len(settings.loki.formats) == 1,
        )
    return _KindSettings(
        formats_name="LOGPARSER_LOG_FORMATS",
        sources_name="LOGPARSER_LOG_PATHS",
        several=len(settings.logparser.log_paths) > 1,
        single_value=len(settings.logparser.log_formats) == 1,
    )


def _needs_format_fix(source: FormatRejectedSource) -> bool:
    rejection = source.rejection
    return rejection.detected is not None or rejection.reason == "no-match"


def _offers_auto(source: FormatRejectedSource) -> bool:
    # Auto mode's own sniff hits the same adapter exception on these lines.
    return not source.rejection.auto and not source.rejection.adapter_raised


def _position_note(kind: _KindSettings) -> str:
    if kind.single_value:
        return (
            f"{kind.formats_name} has one value, which applies to every source. Write it as a "
            f"JSON list that matches {kind.sources_name} by position."
        )
    return f"{kind.formats_name} is a JSON list that matches {kind.sources_name} by position."


def _single_format_remedy(source: FormatRejectedSource, settings: Settings) -> str:
    kind = _kind_settings(source.kind, settings)
    detected = source.rejection.detected
    target = f"to {detected}" if detected is not None else "to the format your proxy writes"
    if _offers_auto(source):
        target += ", or to auto"
    if kind.several:
        return f"{_position_note(kind)} Set this source's entry {target}, then {RESTART}"
    return f"Set {kind.formats_name} {target}, then {RESTART}"


def _fields_remedy(fmt: str) -> str:
    return (
        f"Make your proxy log the fields the {fmt} format needs, listed on the docs page for "
        "your proxy. If you only want the map, set LOGPARSER_SEND_LOGS=false instead. It turns "
        "access log rows off for every source on this instance and stops this warning. Either "
        f"way, {RESTART}"
    )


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
            f"{looks_like} Lines that match the relaxed pattern still reach the map, but access "
            "log rows from it stay off until GeoMetrikks restarts."
        )
    else:
        summary = f"{source.label} doesn't match the {fmt} format."
        looks_like = (
            f"Its newest lines look like {detected} and fail"
            if detected is not None
            else "None of the formats GeoMetrikks reads fully matched its newest lines, and they fail"
        )
        detail = (
            f"{looks_like} even the relaxed {fmt} pattern. Access log rows from it stay off until "
            "GeoMetrikks restarts, and lines that don't parse are stored on Debug Logs."
        )
    remedy = (
        _single_format_remedy(source, settings)
        if _needs_format_fix(source)
        else _fields_remedy(fmt)
    )
    return Advisory(
        id=LOG_FORMAT_REJECTED_ID,
        severity="warning",
        summary=summary,
        detail=detail,
        remedy=remedy,
    )


def _listed(labels: list[str]) -> str:
    shown = labels[:SUMMARY_LABELS]
    hidden = len(labels) - len(shown)
    if hidden:
        return f"{', '.join(shown)} and {hidden} more"
    return f"{', '.join(shown[:-1])} and {shown[-1]}"


def _several_format_remedy(sources: list[FormatRejectedSource], settings: Settings) -> str:
    kinds: dict[str, _KindSettings] = {}
    for source in sources:
        kinds.setdefault(source.kind, _kind_settings(source.kind, settings))
    names = " or ".join(kind.formats_name for kind in kinds.values())
    target = "to the one its proxy writes"
    if all(_offers_auto(source) for source in sources):
        target += ", or to auto"
    sentences = [
        f"For a source that doesn't match, set its format in {names} {target}.",
        "Its row names that format when GeoMetrikks recognizes the lines.",
    ]
    sentences.extend(_position_note(kind) for kind in kinds.values() if kind.several)
    return " ".join(sentences)


def _several(sources: list[FormatRejectedSource], settings: Settings) -> Advisory:
    page = "Settings > Agents" if settings.is_agent else "Settings > Status"
    detail = (
        f"Each source's row on {page} shows its format and what its lines look like. Access log "
        "rows from these sources stay off until GeoMetrikks restarts."
    )
    if any(source.rejection.reason == "no-match" for source in sources):
        detail += " Lines that don't parse are stored on Debug Logs."

    format_fix = [source for source in sources if _needs_format_fix(source)]
    fields_fix = [source for source in sources if not _needs_format_fix(source)]
    sentences: list[str] = []
    if format_fix:
        sentences.append(_several_format_remedy(format_fix, settings))
    if fields_fix:
        sentences.append(
            "For a source that matches only on its relaxed pattern, make your proxy log the fields "
            "its format needs, listed on the docs page for your proxy. If you only want the map, "
            "set LOGPARSER_SEND_LOGS=false instead. It turns access log rows off for every source "
            "on this instance and stops the warning for those sources."
        )
    sentences.append(f"Then {RESTART}")
    return Advisory(
        id=LOG_FORMAT_REJECTED_ID,
        severity="warning",
        summary=(
            f"The log format was rejected for {len(sources)} sources: "
            f"{_listed([source.label for source in sources])}."
        ),
        detail=detail,
        remedy=" ".join(sentences),
    )


def format_rejected_advisory(sources: list[FormatRejectedSource], settings: Settings) -> Advisory:
    """The warning for the sources whose log format was rejected.

    Args:
        sources: The rejected sources, at least one.
        settings: The settings the remedy names, per source kind.

    Returns:
        One warning advisory that names the sources and the fix for each.
    """
    if len(sources) == 1:
        return _single(sources[0], settings)
    return _several(sources, settings)
