"""Encoding a clip take's screencast frames into the landing page's mp4, WebM and poster."""

from __future__ import annotations

import json
import re
import subprocess
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Final

import imageio_ffmpeg

from tests.screenshots.plan import Chapter, ClipCut, Take

ENCODED_WIDTH: Final[dict[ClipCut, int]] = {"desktop": 1280, "phone": 590}
FPS: Final = 30
X264: Final = ("-c:v", "libx264", "-crf", "28", "-preset", "slow", "-pix_fmt", "yuv420p", "-movflags", "+faststart")
VP9: Final = ("-c:v", "libvpx-vp9", "-crf", "38", "-b:v", "0", "-row-mt", "1", "-pix_fmt", "yuv420p")
POSTER_AT: Final = 1.0
ENCODE_SECONDS: Final = 900

_DURATION = re.compile(r"Duration: (\d+):(\d+):(\d+(?:\.\d+)?)")
_VIDEO = re.compile(r"Video: .*?, (\d{2,5})x(\d{2,5})[, \[].*?(\d+(?:\.\d+)?) fps")


@dataclass(frozen=True, slots=True)
class EncodedClip:
    stem: str
    width: int
    height: int
    duration: float
    chapters: tuple[Chapter, ...]
    files: tuple[str, ...]


@dataclass(frozen=True, slots=True)
class Probe:
    duration: float
    width: int
    height: int
    fps: float


def ffmpeg_exe() -> str:
    return imageio_ffmpeg.get_ffmpeg_exe()


def concat_list(frames: Sequence[tuple[str, float]], end: float) -> str:
    """The concat demuxer's input: each frame shown until the next one arrived, the last until ``end``."""
    lines = []
    for index, (name, start) in enumerate(frames):
        until = frames[index + 1][1] if index + 1 < len(frames) else end
        if until < start:
            raise ValueError(f"frame {frames[index + 1][0] if index + 1 < len(frames) else 'end'} comes before {name}")
        lines.append(f"file '{name}'\nduration {until - start:.6f}\n")
    if frames:
        # The demuxer ignores the last entry's duration unless the file is listed once more, and then it
        # holds that frame for a second turn, so the encode cuts the output at ``end`` with -t.
        lines.append(f"file '{frames[-1][0]}'\n")
    return "".join(lines)


def probe(path: Path, *, ffmpeg: str) -> Probe:
    """Duration, size and frame rate from ffmpeg's own report, since the wheel ships no ffprobe."""
    result = subprocess.run([ffmpeg, "-hide_banner", "-i", str(path)], capture_output=True, text=True, check=False)
    duration = _DURATION.search(result.stderr)
    video = _VIDEO.search(result.stderr)
    if duration is None or video is None:
        raise RuntimeError(f"ffmpeg could not read {path}: {result.stderr.strip()[-400:]}")
    hours, minutes, seconds = duration.groups()
    return Probe(
        duration=int(hours) * 3600 + int(minutes) * 60 + float(seconds),
        width=int(video[1]),
        height=int(video[2]),
        fps=float(video[3]),
    )


def _run(argv: Sequence[str]) -> None:
    result = subprocess.run(argv, capture_output=True, text=True, timeout=ENCODE_SECONDS, check=False)
    if result.returncode != 0:
        raise RuntimeError(f"{Path(argv[-1]).name}: ffmpeg exited {result.returncode}: {result.stderr.strip()[-600:]}")


def encode_take(take: Take, frames_dir: Path, out_dir: Path, *, ffmpeg: str) -> EncodedClip:
    """Write ``<stem>.mp4``, ``<stem>.webm`` and ``<stem>-poster.jpg`` to ``out_dir``."""
    record = json.loads((frames_dir / "frames.json").read_text())
    frames = [(str(frame["file"]), float(frame["t"])) for frame in record["frames"]]
    if not frames:
        raise RuntimeError(f"{take.name}: the screencast delivered no frames")
    end = float(record["end"])
    listing = frames_dir / "concat.txt"
    listing.write_text(concat_list(frames, end))
    stem = take.media_stem
    scale = f"fps={FPS},scale={ENCODED_WIDTH[take.cut]}:-2:flags=lanczos"
    source = (
        ffmpeg, "-y", "-v", "error", "-f", "concat", "-safe", "0", "-i", str(listing),
        "-vf", scale, "-an", "-t", f"{end:.3f}",
    )  # fmt: skip
    mp4 = out_dir / f"{stem}.mp4"
    webm = out_dir / f"{stem}.webm"
    poster = out_dir / f"{stem}-poster.jpg"
    _run([*source, *X264, str(mp4)])
    _run([*source, *VP9, str(webm)])
    poster_at = record.get("poster")
    at = float(poster_at) if poster_at is not None else min(POSTER_AT, end / 2)
    _run([ffmpeg, "-y", "-v", "error", "-ss", f"{at:.3f}", "-i", str(mp4), "-frames:v", "1", "-q:v", "3", str(poster)])
    found = probe(mp4, ffmpeg=ffmpeg)
    chapters = tuple(Chapter(str(chapter["label"]), float(chapter["start"])) for chapter in record.get("chapters", []))
    return EncodedClip(
        stem=stem,
        width=found.width,
        height=found.height,
        duration=found.duration,
        chapters=chapters,
        files=(mp4.name, webm.name, poster.name),
    )
