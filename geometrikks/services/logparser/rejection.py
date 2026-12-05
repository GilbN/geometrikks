"""The record of a log format rejected at startup, and what the lines look like instead."""
from collections.abc import Mapping
from dataclasses import dataclass

from .formats.base import LogLineFormat

# Imports hand over up to a whole page of lines; a few are enough to name the
# format, and the scan runs every adapter on each of them.
REJECTION_SAMPLE_LINES = 3


@dataclass(frozen=True, slots=True)
class FormatRejection:
    """Why a source's format was rejected, read from its startup sample.

    Attributes:
        reason: "no-match" when the sample fails even the relaxed pattern,
            "geo-only" when only the relaxed ip+timestamp pattern matches.
        format: Name of the rejected format.
        detected: Another live format that fully parses the sample, or None.
        auto: Whether the source's format setting is "auto".
        adapter_raised: Whether any adapter raised while parsing the sample.
    """

    reason: str
    format: str
    detected: str | None
    auto: bool
    adapter_raised: bool


def rejection_sample(lines: list[str]) -> list[str]:
    """The first non-blank lines a rejection is judged on."""
    return [line for line in lines if line.strip()][:REJECTION_SAMPLE_LINES]


def relaxed_match(fmt: LogLineFormat, lines: list[str]) -> bool:
    """Whether any sample line passes the format's relaxed ip+timestamp pattern."""
    for line in rejection_sample(lines):
        try:
            matched = fmt.parse(line, geo_only=True) is not None
        except Exception:
            matched = False
        if matched:
            return True
    return False


def detect_full_match(
    lines: list[str], formats: Mapping[str, LogLineFormat], exclude: str
) -> tuple[str | None, bool]:
    """Find a format other than ``exclude`` that fully parses a sample line.

    Every adapter runs on every sample line, ``exclude`` included, so
    ``adapter_raised`` reports what auto mode's own sniff would hit no matter
    where in the sample the match is.

    Args:
        lines: Sample raw log lines.
        formats: The registry to try, in order.
        exclude: Name of the rejected format, never returned.

    Returns:
        The first matching format name in registry order (or None), and
        whether any adapter raised on any line.
    """
    detected: str | None = None
    adapter_raised = False
    sample = rejection_sample(lines)
    for name, fmt in formats.items():
        for line in sample:
            try:
                matched = fmt.parse(line) is not None
            except Exception:
                adapter_raised = True
                continue
            if matched and name != exclude and detected is None:
                detected = name
    return detected, adapter_raised
