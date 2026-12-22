"""Turning screencast frames into the landing clips: real frame timing, sizes, formats and the poster."""

from __future__ import annotations

import json
import subprocess
from pathlib import Path

import pytest

from tests.screenshots.clip_encode import cfr_slots, encode_take, ffmpeg_exe, probe
from tests.screenshots.plan import CLIPS, Chapter, ClipCut, Take

TOUR = next(clip for clip in CLIPS if clip.id == "tour-clip")


def test_cfr_slots_hold_each_frame_until_the_next_one_arrives() -> None:
    slots = cfr_slots([("a.jpg", 0.0), ("b.jpg", 0.5), ("c.jpg", 0.6)], end=1.0, fps=10)
    assert slots == ["a.jpg"] * 5 + ["b.jpg"] + ["c.jpg"] * 4


def test_cfr_slots_hold_the_first_frame_from_the_start_of_the_recording() -> None:
    # The page sat still for 0.4 s after the recording began, so the first frame came late.
    slots = cfr_slots([("a.jpg", 0.4), ("b.jpg", 0.9)], end=1.4, fps=10)
    assert slots == ["a.jpg"] * 9 + ["b.jpg"] * 5


def test_cfr_slots_refuse_frames_out_of_order() -> None:
    with pytest.raises(ValueError, match=r"b\.jpg"):
        cfr_slots([("a.jpg", 0.5), ("b.jpg", 0.2)], end=1.0, fps=10)


def _frames(folder: Path, size: str, times: list[float], end: float) -> None:
    folder.mkdir(parents=True)
    source = f"testsrc=size={size}:rate=10"
    argv = [ffmpeg_exe(), "-v", "error", "-f", "lavfi", "-i", source, "-frames:v", str(len(times)), str(folder / "%06d.jpg")]
    subprocess.run(argv, check=True)
    frames = [{"file": f"{index + 1:06d}.jpg", "t": t} for index, t in enumerate(times)]
    chapters = [{"label": "Overview", "start": 0.0}, {"label": "Map", "start": 1.2}]
    (folder / "frames.json").write_text(json.dumps({"frames": frames, "end": end, "poster": None, "chapters": chapters}))


@pytest.mark.parametrize(("cut", "size", "width"), [("desktop", "1912x1034", 1280), ("phone", "786x1704", 590)])
def test_encode_take_matches_wall_time_with_uneven_frames(tmp_path: Path, cut: ClipCut, size: str, width: int) -> None:
    # Bursts and gaps, as a busy GPU delivers them: 40 frames over 3 s.
    times = [round(i * 0.02, 3) for i in range(20)] + [round(1.5 + i * 0.07, 3) for i in range(20)]
    take = Take(clip=TOUR, cut=cut)
    frames_dir = tmp_path / "frames" / take.name
    _frames(frames_dir, size, times, end=3.0)
    out = tmp_path / "out"
    out.mkdir()

    encoded = encode_take(take, frames_dir, out, ffmpeg=ffmpeg_exe())

    assert encoded.stem == f"tour-{cut}"
    assert set(encoded.files) == {f"tour-{cut}.mp4", f"tour-{cut}.webm", f"tour-{cut}-poster.jpg"}
    assert encoded.width == width and encoded.height % 2 == 0
    assert encoded.chapters == (Chapter("Overview", 0.0), Chapter("Map", 1.2))
    for name in (f"tour-{cut}.mp4", f"tour-{cut}.webm"):
        found = probe(out / name, ffmpeg=ffmpeg_exe())
        assert abs(found.duration - 3.0) <= 0.2, name
        assert (found.width, found.height, round(found.fps)) == (encoded.width, encoded.height, 30), name
    assert abs(encoded.duration - 3.0) <= 0.2
    assert (out / f"tour-{cut}-poster.jpg").stat().st_size > 0


def test_encode_take_holds_a_long_still_ending_only_once(tmp_path: Path) -> None:
    # The page stops changing 2 s before the end, so the screencast sends no frames for the last 2 s.
    times = [round(i * 0.05, 3) for i in range(20)]
    take = Take(clip=TOUR, cut="desktop")
    frames_dir = tmp_path / "frames" / take.name
    _frames(frames_dir, "1912x1034", times, end=3.0)
    out = tmp_path / "out"
    out.mkdir()

    encoded = encode_take(take, frames_dir, out, ffmpeg=ffmpeg_exe())

    for name in encoded.files[:2]:
        assert abs(probe(out / name, ffmpeg=ffmpeg_exe()).duration - 3.0) <= 0.1, name



def test_cfr_slots_give_a_60_fps_recording_a_distinct_frame_every_30_fps_tick() -> None:
    frames = [(f"{index:06d}.jpg", index / 60) for index in range(60)]
    slots = cfr_slots(frames, end=1.0, fps=30)
    assert len(slots) == 30 and len(set(slots)) == 30


def test_encode_take_can_run_twice_over_the_same_frames(tmp_path: Path) -> None:
    take = Take(clip=TOUR, cut="desktop")
    frames_dir = tmp_path / "frames" / take.name
    _frames(frames_dir, "1912x1034", [0.0, 0.5], end=1.0)
    out = tmp_path / "out"
    out.mkdir()
    encode_take(take, frames_dir, out, ffmpeg=ffmpeg_exe())
    encode_take(take, frames_dir, out, ffmpeg=ffmpeg_exe())


def _grey_frames(folder: Path, levels: list[int]) -> None:
    """Full-range JPEGs like the screencast's: one flat grey per frame."""
    folder.mkdir(parents=True)
    for index, level in enumerate(levels):
        colour = f"0x{level:02x}{level:02x}{level:02x}"
        source = f"color=c={colour}:size=1912x1034"
        argv = [ffmpeg_exe(), "-v", "error", "-f", "lavfi", "-i", source, "-frames:v", "1", str(folder / f"{index + 1:06d}.jpg")]
        subprocess.run(argv, check=True)
    frames = [{"file": f"{index + 1:06d}.jpg", "t": index * 0.5} for index in range(len(levels))]
    (folder / "frames.json").write_text(json.dumps({"frames": frames, "end": len(levels) * 0.5, "poster": None, "chapters": []}))


def _stream_line(path: Path) -> str:
    result = subprocess.run([ffmpeg_exe(), "-hide_banner", "-i", str(path)], capture_output=True, text=True, check=False)
    return next(line for line in result.stderr.splitlines() if "Video:" in line)


@pytest.mark.parametrize("cut", ["desktop", "phone"])
def test_encoded_clips_are_limited_range_bt709_with_square_pixels(tmp_path: Path, cut: ClipCut) -> None:
    # Browsers play web video as limited-range BT.709; a full-range or BT.601 tag plays darker and harsher.
    take = Take(clip=TOUR, cut=cut)
    frames_dir = tmp_path / "frames" / take.name
    _grey_frames(frames_dir, [8, 16, 30, 128, 220])
    out = tmp_path / "out"
    out.mkdir()
    encoded = encode_take(take, frames_dir, out, ffmpeg=ffmpeg_exe())
    for name in encoded.files[:2]:
        line = _stream_line(out / name)
        assert "yuv420p(tv, bt709" in line and "bt709/" not in line, line
        assert "SAR 1:1" in line or "SAR" not in line, line
        # Decoded as tagged, each grey comes back as the grey the screencast captured.
        for at, level in ((0.25, 8), (0.75, 16), (1.25, 30), (1.75, 128), (2.25, 220)):
            rgb = subprocess.run(
                [ffmpeg_exe(), "-v", "error", "-ss", str(at), "-i", str(out / name), "-frames:v", "1",
                 "-f", "rawvideo", "-pix_fmt", "rgb24", "-"],
                capture_output=True, check=True,
            ).stdout  # fmt: skip
            assert abs(sum(rgb) / len(rgb) - level) <= 4, (name, at, sum(rgb) / len(rgb))
