"""Encoding a clip take's screencast frames into the landing page's mp4, WebM and poster."""

from __future__ import annotations

import json
import re
import shutil
import subprocess
from collections.abc import Sequence
from dataclasses import dataclass
from itertools import pairwise
from pathlib import Path
from typing import Final

import imageio_ffmpeg

from tests.screenshots.plan import Chapter, ClipCut, Take

ENCODED_WIDTH: Final[dict[ClipCut, int]] = {"desktop": 1280, "phone": 590}
FPS: Final = 30
BT709: Final = ("-color_range", "tv", "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709")
X264: Final = ("-c:v", "libx264", "-crf", "28", "-preset", "slow", "-pix_fmt", "yuv420p", *BT709, "-movflags", "+faststart")
VP9: Final = ("-c:v", "libvpx-vp9", "-crf", "38", "-b:v", "0", "-row-mt", "1", "-pix_fmt", "yuv420p", *BT709)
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


def cfr_slots(frames: Sequence[tuple[str, float]], end: float, fps: int = FPS) -> list[str]:
    """The frame on screen at each tick of a constant ``fps`` clock from 0 to ``end``.

    A tick shows the newest frame that had arrived by then, and the first frame stands in for the time
    before it, since the screencast sends nothing while the page does not change.
    """
    for (name, start), (later, later_start) in pairwise(frames):
        if later_start < start:
            raise ValueError(f"frame {later} comes before {name}")
    slots: list[str] = []
    shown = 0
    for tick in range(max(1, round(end * fps))):
        time = tick / fps
        while shown + 1 < len(frames) and frames[shown + 1][1] <= time:
            shown += 1
        slots.append(frames[shown][0])
    return slots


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
    # Slot N links to the frame shown at N/30 s, so ffmpeg reads a plain constant-rate image sequence.
    sequence = frames_dir / "cfr"
    if sequence.exists():
        shutil.rmtree(sequence)
    sequence.mkdir()
    for index, name in enumerate(cfr_slots(frames, end)):
        (sequence / f"{index:06d}.jpg").symlink_to(frames_dir / name)
    stem = take.media_stem
    # The screencast's JPEGs are full-range BT.601. Browsers play web video as limited-range BT.709, so
    # the frames are converted to that and tagged with it; left as they were, the clips play dark.
    # Without accurate rounding the dark panels lose two luma levels. FFmpeg 8 can also drop the
    # output primaries and transfer tags unless the filtered frames carry them.
    scale = (
        f"scale={ENCODED_WIDTH[take.cut]}:-2:flags=lanczos+accurate_rnd+full_chroma_int:in_range=pc:out_range=tv"
        ":in_color_matrix=bt601:out_color_matrix=bt709,setsar=1,format=yuv420p"
        ",setparams=range=limited:color_primaries=bt709:color_trc=bt709:colorspace=bt709"
    )
    source = (
        ffmpeg, "-y", "-v", "error", "-framerate", str(FPS), "-i", str(sequence / "%06d.jpg"),
        "-vf", scale, "-an", "-r", str(FPS),
    )  # fmt: skip
    mp4 = out_dir / f"{stem}.mp4"
    webm = out_dir / f"{stem}.webm"
    poster = out_dir / f"{stem}-poster.jpg"
    _run([*source, *X264, str(mp4)])
    _run([*source, *VP9, str(webm)])
    poster_at = record.get("poster")
    at = float(poster_at) if poster_at is not None else min(POSTER_AT, end / 2)
    # Browsers decode JPEGs as full-range BT.601. Leaving the video matrix shifts reds and greens.
    jpeg = "scale=out_color_matrix=bt601:out_range=pc:flags=accurate_rnd+full_chroma_int"
    _run([
        ffmpeg, "-y", "-v", "error", "-ss", f"{at:.3f}", "-i", str(mp4), "-frames:v", "1",
        "-vf", jpeg, "-q:v", "3", str(poster),
    ])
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
