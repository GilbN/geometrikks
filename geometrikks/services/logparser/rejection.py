"""The record of a log format rejected at startup, and what the lines look like instead."""
from collections.abc import Mapping
from dataclasses import dataclass
from itertools import islice

from .formats.base import LogLineFormat

# Imports hand over up to a whole page of lines; a few are enough to name another
# format, and that scan runs every adapter on each of them.
REJECTION_SAMPLE_LINES = 3


@dataclass(frozen=True, slots=True)
class FormatRejection:
    """Why a source's format was rejected, read from its startup sample.

    Attributes:
        reason: "no-match" when the sample fails even the relaxed pattern,
            "geo-only" when only the relaxed ip+timestamp pattern matches.
        format: Name of the rejected format.
        detected: Another live format that fully parses the sample without
            raising on any of its lines, or None.
        auto: Whether the source's format setting is "auto".
        adapter_raised: Whether any adapter raised while parsing the sample.
    """

    reason: str
    format: str
    detected: str | None
    auto: bool
    adapter_raised: bool


def relaxed_match(fmt: LogLineFormat, lines: list[str]) -> bool:
    """Whether any non-blank line passes the format's relaxed ip+timestamp pattern.

    Reads the whole sample: auto mode's sniff may have found its relaxed match
    on any line of an import page, and the reason has to agree with it.
    """
    for line in lines:
        if not line.strip():
            continue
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

    Every adapter, ``exclude`` included, runs on each of the first
    ``REJECTION_SAMPLE_LINES`` non-blank lines, so ``adapter_raised`` reports
    what auto mode's own sniff would hit on those lines no matter where among
    them the match is.

    Args:
        lines: Sample raw log lines.
        formats: The registry to try, in order.
        exclude: Name of the rejected format, never returned.

    Returns:
        The first format in registry order that fully parses one of those
        lines and raises on none (or None), and whether any adapter raised
        on any of them.
    """
    detected: str | None = None
    adapter_raised = False
    sample = list(islice((line for line in lines if line.strip()), REJECTION_SAMPLE_LINES))
    for name, fmt in formats.items():
        matched = raised = False
        for line in sample:
            try:
                matched = fmt.parse(line) is not None or matched
            except Exception:
                raised = True
        adapter_raised = adapter_raised or raised
        # A pinned format that raises on a line stops the tailer at startup,
        # so one that raised on this sample is never the advice.
        if matched and not raised and name != exclude and detected is None:
            detected = name
    return detected, adapter_raised
