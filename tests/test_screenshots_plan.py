"""The docs screenshot shot list: scenes, viewports, file names and the plan handed to Playwright."""

import json
import re
from pathlib import Path

import pytest

from tests.screenshots.plan import (
    CLIPS,
    SCENES,
    VIEWPORTS,
    MissingParamError,
    Take,
    UnknownSceneError,
    ViewportSpec,
    build_shots,
    build_takes,
    capture_plan,
    parse_shot_filename,
    resolve_path,
    shot_filename,
    split_only,
)
from tests.screenshots.teardown import REPO_ROOT


def test_filename_round_trip() -> None:
    assert shot_filename("access-logs", "phone", "dark") == "access-logs-phone-dark.webp"
    assert parse_shot_filename("access-logs-phone-dark.webp") == ("access-logs", "phone", "dark")
    assert parse_shot_filename("live-tail-landscape-light.webp") == ("live-tail", "landscape", "light")
    assert parse_shot_filename("dashboard.png") is None
    assert parse_shot_filename("manifest.json") is None
    assert parse_shot_filename("map-tablet-dark.webp") is None


def test_viewports_match_the_constraints() -> None:
    assert VIEWPORTS == {
        "desktop": ViewportSpec(width=1440, height=900, device_scale_factor=1.5, mobile=False, safe_area=None),
        "phone": ViewportSpec(width=393, height=852, device_scale_factor=2, mobile=True, safe_area=(0, 0, 34, 0)),
        "landscape": ViewportSpec(width=852, height=393, device_scale_factor=2, mobile=True, safe_area=(0, 59, 21, 59)),
    }


def test_debug_logs_alt_avoids_the_phrase_the_site_smoke_forbids() -> None:
    assert all("raw source lines behind every request" not in scene.alt for scene in SCENES)


def test_scene_ids_are_unique_and_kebab_case() -> None:
    ids = [scene.id for scene in SCENES]
    assert len(ids) == len(set(ids)) and all(re.fullmatch(r"[a-z][a-z0-9-]*", scene_id) for scene_id in ids)


def test_every_scene_has_alt_text_and_a_known_viewport() -> None:
    assert all(scene.alt and scene.viewports and set(scene.viewports) <= set(VIEWPORTS) for scene in SCENES)


def test_capture_plan_matches_published_screenshots() -> None:
    manifest = json.loads((REPO_ROOT / "data/screenshots/manifest.json").read_text(encoding="utf-8"))
    published = {
        (scene_id, variant): image["file"]
        for scene_id, scene in manifest["scenes"].items()
        for variant, image in scene["variants"].items()
    }
    shots = build_shots()
    assert len(shots) == len(published)
    assert published == {
        (shot.scene.id, f"{shot.viewport}-{shot.theme}"): f"{shot.name}.webp" for shot in shots
    }


def test_build_shots_order_and_viewports() -> None:
    shots = build_shots()
    assert [shot.name for shot in shots[:2]] == ["login-desktop-dark", "login-desktop-light"]
    assert {shot.scene.id for shot in shots if shot.scene.live} == {"status", "live", "live-tail"}
    first_live = next(index for index, shot in enumerate(shots) if shot.scene.live)
    assert all(shot.scene.live for shot in shots[first_live:])
    assert {shot.viewport for shot in shots if shot.scene.id == "map"} == {"desktop", "phone", "landscape"}
    assert {shot.viewport for shot in shots if shot.scene.id == "filter-drawer"} == {"phone"}


def test_build_shots_only_and_unknown() -> None:
    assert {shot.scene.id for shot in build_shots(only={"map"})} == {"map"}
    with pytest.raises(UnknownSceneError, match="maps"):
        build_shots(only={"maps"})


def test_resolve_path_requires_params() -> None:
    scene = next(scene for scene in SCENES if scene.id == "ip-inspector")
    assert resolve_path(scene, {"inspect_ip": "198.51.100.7"}) == "/map?inspect=198.51.100.7"
    with pytest.raises(MissingParamError, match="inspect_ip"):
        resolve_path(scene, {})


def test_capture_plan_shape(tmp_path: Path) -> None:
    answers = {"status": {"enabled": True}, "blacklist": {"ips": []}, "checks": {}}
    plan = capture_plan(
        build_shots(only={"live"}), {}, base_url="http://127.0.0.1:9", png_dir=tmp_path, abuseipdb=answers
    )
    shots = plan["shots"]
    assert isinstance(shots, list)
    landscape = next(shot for shot in shots if shot["viewport"]["name"] == "landscape")
    assert landscape["viewport"] == {
        "name": "landscape",
        "width": 852,
        "height": 393,
        "deviceScaleFactor": 2,
        "isMobile": True,
        "safeArea": {"top": 0, "right": 59, "bottom": 21, "left": 59},
    }
    assert landscape["live"] is True
    assert plan["baseUrl"] == "http://127.0.0.1:9"
    assert plan["pngDir"] == str(tmp_path)
    assert plan["abuseipdb"] == answers
    desktop = next(shot for shot in shots if shot["viewport"]["name"] == "desktop")
    assert {key: desktop[key] for key in ("name", "scene", "title", "path", "theme")} == {
        "name": "live-desktop-dark",
        "scene": "live",
        "title": "Live map",
        "path": "/map",
        "theme": "dark",
    }
    assert desktop["viewport"]["safeArea"] is None


def test_capture_plan_uses_a_scene_desktop_size(tmp_path: Path) -> None:
    answers = {"status": {"enabled": True}, "blacklist": {"ips": []}, "checks": {}}
    plan = capture_plan(
        build_shots(only={"docked-inspector", "dashboard"}),
        {"inspect_ip": "198.51.100.14"},
        base_url="http://127.0.0.1:9",
        png_dir=tmp_path,
        abuseipdb=answers,
    )
    shots = plan["shots"]
    assert isinstance(shots, list)
    sizes = {(shot["scene"], shot["viewport"]["name"]): (shot["viewport"]["width"], shot["viewport"]["height"]) for shot in shots}
    assert sizes == {
        ("dashboard", "desktop"): (1440, 900),
        ("dashboard", "phone"): (393, 852),
        ("docked-inspector", "desktop"): (1680, 1050),
    }


def test_clip_ids_never_collide_with_scene_ids() -> None:
    assert not {clip.id for clip in CLIPS} & {scene.id for scene in SCENES}


def test_build_takes_puts_attack_last() -> None:
    names = [take.name for take in build_takes()]
    assert names == [
        "tour-clip-desktop",
        "tour-clip-phone",
        "attack-clip-desktop",
        "attack-clip-phone",
    ]


def test_build_takes_only_and_unknown() -> None:
    assert [take.name for take in build_takes({"tour-clip"})] == ["tour-clip-desktop", "tour-clip-phone"]
    assert build_takes(set()) == []
    with pytest.raises(UnknownSceneError, match="nope-clip"):
        build_takes({"nope-clip"})


def test_split_only_sorts_scenes_from_clips_and_rejects_strangers() -> None:
    assert split_only({"map", "tour-clip"}) == ({"map"}, {"tour-clip"})
    assert split_only(["tour-clip"]) == (set(), {"tour-clip"})
    assert split_only(None) == (None, None)
    with pytest.raises(UnknownSceneError, match="nope"):
        split_only({"nope"})


def test_take_media_stem_drops_the_clip_suffix() -> None:
    tour = next(clip for clip in CLIPS if clip.id == "tour-clip")
    assert Take(clip=tour, cut="phone").media_stem == "tour-phone"


def test_clip_descriptions_and_chapter_names_are_unambiguous() -> None:
    for clip in CLIPS:
        assert clip.alt and clip.title
        assert clip.chapters and len(set(clip.chapters)) == len(clip.chapters)


def test_capture_plan_lists_clips_with_their_viewports(tmp_path: Path) -> None:
    params = {"attackers": ["203.0.113.9", "203.0.113.10"], "burstDir": "/b", "framesDir": "/f", "liveDir": "/l"}
    plan = capture_plan(
        [],
        {},
        base_url="http://127.0.0.1:9",
        png_dir=tmp_path,
        abuseipdb={},
        takes=build_takes({"tour-clip"}),
        clip_params=params,
    )
    clips = plan["clips"]
    assert isinstance(clips, list)
    desktop, phone = clips
    assert (desktop["name"], desktop["clip"], desktop["cut"]) == ("tour-clip-desktop", "tour-clip", "desktop")
    assert desktop["viewport"] == {
        "name": "desktop",
        "width": 1912,
        "height": 1034,
        "deviceScaleFactor": 1,
        "isMobile": False,
        "safeArea": None,
    }
    assert phone["viewport"] == {
        "name": "phone",
        "width": 393,
        "height": 852,
        "deviceScaleFactor": 2,
        "isMobile": True,
        "safeArea": {"top": 0, "right": 0, "bottom": 34, "left": 0},
    }
    assert desktop["chapters"][0] == "Overview"
    assert desktop["params"] == params


def test_capture_plan_without_takes_has_no_clips(tmp_path: Path) -> None:
    plan = capture_plan([], {}, base_url="http://127.0.0.1:9", png_dir=tmp_path, abuseipdb={})
    assert plan["clips"] == []
