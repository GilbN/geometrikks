"""What to capture: scenes, viewports, themes, file names and the plan the Playwright spec reads."""

from __future__ import annotations

import re
from collections.abc import Collection, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

Viewport = Literal["desktop", "phone", "landscape"]
Theme = Literal["dark", "light"]

VIEWPORT_ORDER: tuple[Viewport, ...] = ("desktop", "phone", "landscape")
THEMES: tuple[Theme, ...] = ("dark", "light")

_SCENE_ID = re.compile(r"[a-z][a-z0-9-]*")


@dataclass(frozen=True, slots=True)
class ViewportSpec:
    width: int
    height: int
    device_scale_factor: float
    mobile: bool
    safe_area: tuple[int, int, int, int] | None
    """Insets as (top, right, bottom, left), or None for no override."""


VIEWPORTS: dict[Viewport, ViewportSpec] = {
    "desktop": ViewportSpec(width=1440, height=900, device_scale_factor=1.5, mobile=False, safe_area=None),
    "phone": ViewportSpec(width=393, height=852, device_scale_factor=2, mobile=True, safe_area=(0, 0, 34, 0)),
    "landscape": ViewportSpec(width=852, height=393, device_scale_factor=2, mobile=True, safe_area=(0, 59, 21, 59)),
}


@dataclass(frozen=True, slots=True)
class Scene:
    id: str
    title: str
    alt: str
    path: str
    viewports: tuple[Viewport, ...]
    live: bool = False
    phone_alt: str | None = None
    desktop_size: tuple[int, int] | None = None
    """(width, height) in place of the desktop viewport's, for a scene that needs a wider window."""


SCENES: tuple[Scene, ...] = (
    Scene(
        id="login",
        title="Login",
        alt="The GeoMetrikks sign-in form with username and password fields.",
        path="/login",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="dashboard",
        title="Overview",
        alt="The Overview summary with a proxy error alert, a request chart and CrowdSec decisions.",
        path="/",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="flagged-traffic",
        title="Flagged traffic",
        alt="Overview breaks down requests by list and shows the busiest IPs on Spamhaus DROP, the AbuseIPDB blacklist or both.",
        path="/",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="all-metrics",
        title="All metrics",
        alt="The All metrics tab in Overview compares requests and geo events over the last seven days.",
        path="/",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="map",
        title="Map",
        alt="The map zoomed in on one city, its detail view open with the city's event counts and top IPs.",
        path="/map?focus={focus_location}",
        viewports=("desktop", "phone", "landscape"),
    ),
    Scene(
        id="satellite",
        title="Satellite map",
        alt="The map's Satellite view, with request markers over Esri World Imagery and CARTO's borders and place names.",
        path="/map",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="access-logs",
        title="Access logs",
        alt="The Access Logs request history under a strip of requests per hour, each request with its time, status, method, URL and client IP.",
        path="/access-logs",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="copy-rows",
        title="Copy rows",
        alt="Access Logs with three rows selected for copying.",
        phone_alt="The request menu on a phone offers Copy as JSON and Copy as Markdown.",
        path="/access-logs?ip=%5B%22203.0.113.0%2F24%22%5D",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="filter-drawer",
        title="Filters on a phone",
        alt="The Access Logs filter drawer open on a phone with compact filter rows.",
        path="/access-logs",
        viewports=("phone",),
    ),
    Scene(
        id="error-logs",
        title="Error logs",
        alt=(
            "The Error Logs page's Problems tab with a timeline of nginx error lines per hour by level above the "
            "problems they group into, a new connection refused problem first."
        ),
        path="/error-logs",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="error-problem",
        title="Error problem",
        alt=(
            "An Error Logs problem opened: an upstream refusing connections, marked new, with its lines per hour, "
            "client and line counts, host, upstream, the 502 its clients got and the paths it hit."
        ),
        path="/error-logs",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="error-line",
        title="Error line",
        alt=(
            "One nginx error line opened from the Lines tab, with its problem, request, client, upstream and "
            "connection number, and the 502 request it matched in Access Logs."
        ),
        path="/error-logs?tab=lines",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="proxy-error",
        title="Proxy error on a request",
        alt=(
            "A 502 request opened on Access Logs, filtered to 502s on one host, with the Probable proxy error card "
            "naming the upstream that refused the connection."
        ),
        path="/access-logs?status=%5B502%5D&host=%5B%22media.example.com%22%5D",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="geo-logs",
        title="Geo logs",
        alt="The Geo Logs page with event, unique IP, country and city totals above a map of where the traffic comes from.",
        path="/geo-logs",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="debug-logs",
        title="Debug logs",
        alt="The Debug Logs page with debug line and malformed request totals above the captured source lines and their parse errors.",
        path="/debug-logs",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="analytics",
        title="Analytics",
        alt="The Analytics page with hourly requests stacked by status class, and bandwidth and request latency charts below.",
        path="/analytics",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="request-preview",
        title="Request preview",
        alt="Analytics lists requests from one hour with a link to all matches in Access Logs.",
        path="/analytics",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="traffic-flow",
        title="Traffic flow",
        alt="Traffic flow groups requests by country, host and HTTP status class. Wider bands mean more requests.",
        path="/analytics",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="ip-inspector",
        title="IP inspector",
        alt="The IP inspector for a banned documentation address under AS64496 with no known location, showing its DROP and AbuseIPDB blacklist marks, its AbuseIPDB score, its request stats, targets and paths.",
        path="/map?inspect={inspect_ip}",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="inspector-location",
        title="IP inspector with a location map",
        alt="The IP inspector shows an approximate location above the network, security badges and request chart.",
        phone_alt="The IP inspector on a phone with a location map, simulated security badges and a request chart.",
        path="/access-logs?inspect={located_ip}",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="banned-inspector",
        title="IP inspector with an active ban",
        alt="The IP inspector shows a scanner's approximate location, simulated CrowdSec ban and request history.",
        path="/map?inspect={banned_ip}",
        viewports=("desktop",),
    ),
    Scene(
        id="abuse-report",
        title="Abuse report",
        alt="The abuse report dialog for a documentation address, with a notice that it and its AS are on DROP lists and a fictional abuse contact.",
        path="/map?inspect={inspect_ip}",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="docked-inspector",
        title="Docked IP inspector",
        alt="Access Logs in a 1680 px wide window with the IP inspector docked beside the table, open on a banned documentation address under AS64496.",
        path="/access-logs?inspect={inspect_ip}",
        viewports=("desktop",),
        desktop_size=(1680, 1050),
    ),
    Scene(
        id="security",
        title="Security",
        alt="The Security page with CrowdSec stat cards above the Decisions, Alerts, DROP and Reports tabs, open on the active decisions.",
        path="/security",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="drop-networks",
        title="DROP networks",
        alt="The Security page's DROP tab with the DROP networks in your traffic card, listing three documentation-range networks under AS64496, two of them banned, and two single addresses from hosting networks.",
        path="/security?tab=drop",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="abuseipdb-report",
        title="Report to AbuseIPDB",
        alt="The Report to AbuseIPDB form for a documentation address, with Web App Attack picked from its CrowdSec alerts and a comment prefilled from its requests.",
        path="/security?tab=reports",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="abuseipdb-reports",
        title="AbuseIPDB reports",
        alt="The Security page's Reports tab listing reports sent to AbuseIPDB for documentation addresses, one of them unconfirmed, with the newest expanded to its comment and attack time.",
        path="/security?tab=reports",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="banned-map",
        title="Banned IPs map",
        alt="The map in its Banned view, with markers for IPs that CrowdSec has banned.",
        path="/map",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="status",
        title="Status",
        alt="The Status settings page with a Healthy verdict over the state of each component, ingestion first.",
        path="/settings/status",
        viewports=("desktop", "phone"),
        live=True,
    ),
    Scene(
        id="settings",
        title="Appearance",
        alt="The Appearance settings page with the color scheme choices and the themes.",
        path="/settings/appearance",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="color-vision",
        title="Color vision",
        alt="The Standard and Colorblind friendly palettes in Appearance with chart patterns on for Colorblind friendly.",
        path="/settings/appearance",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="host-icons",
        title="Host icons",
        alt="The app logo picker for media.example.com in Host icons.",
        path="/settings/appearance/host-icons",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="muted-ips",
        title="Muted IPs",
        alt="The Muted IPs settings page with the form for adding an IP or CIDR range, above a table of three saved entries with their notes.",
        path="/settings/muted-ips",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="palette",
        title="Search and commands",
        alt="The search and commands palette with 198.51.100 typed, listing the two documentation addresses seen with that start, their DROP and ban badges, page filters and actions.",
        path="/",
        viewports=("desktop", "phone"),
    ),
    Scene(
        id="cheat-sheet",
        title="Keyboard shortcuts",
        alt="The keyboard shortcuts cheat sheet with its Anywhere, Go to and Tables columns.",
        path="/",
        viewports=("desktop",),
    ),
    Scene(
        id="live",
        title="Live map",
        alt="The map in live mode, with arcs carrying incoming requests to the servers and a readout of the live request rate.",
        path="/map",
        viewports=("desktop", "phone", "landscape"),
        live=True,
    ),
    Scene(
        id="live-tail",
        title="Live tail",
        alt="The Access Logs Live tail tab streaming new requests as they arrive.",
        path="/access-logs",
        viewports=("desktop", "phone"),
        live=True,
    ),
)


@dataclass(frozen=True, slots=True)
class Shot:
    scene: Scene
    viewport: Viewport
    theme: Theme

    @property
    def name(self) -> str:
        return f"{self.scene.id}-{self.viewport}-{self.theme}"


ClipCut = Literal["desktop", "phone"]

CLIP_CUT_ORDER: tuple[ClipCut, ...] = ("desktop", "phone")

CLIP_VIEWPORTS: dict[ClipCut, ViewportSpec] = {
    "desktop": ViewportSpec(width=1912, height=1034, device_scale_factor=1, mobile=False, safe_area=None),
    "phone": ViewportSpec(width=393, height=852, device_scale_factor=2, mobile=True, safe_area=(0, 0, 34, 0)),
}


@dataclass(frozen=True, slots=True)
class Chapter:
    label: str
    start: float
    """Seconds from the start of the clip."""


@dataclass(frozen=True, slots=True)
class Clip:
    id: str
    title: str
    alt: str
    cuts: tuple[ClipCut, ...]
    chapters: tuple[str, ...]
    phone_alt: str | None = None
    """The phone cut's alt text when it leaves out beats the desktop cut has."""


CLIPS: tuple[Clip, ...] = (
    Clip(
        id="tour-clip",
        title="A tour of GeoMetrikks",
        alt=(
            "Follow a top IP on the map, explore Geo Logs and trace server errors from Traffic flow to Access Logs. "
            "Inspect an IP, review error and debug logs, then check Security and Status."
        ),
        cuts=("desktop", "phone"),
        chapters=(
            "Overview", "Flagged traffic", "Map", "Top IPs", "Geo Logs", "Analytics", "Traffic flow",
            "Access Logs", "Search", "IP inspector", "Error Logs", "Debug Logs", "Security", "Status",
        ),
        phone_alt=(
            "On a phone, follow a top IP on the map, open a city in Geo Logs and trace server errors to Access Logs. "
            "Inspect an IP, review error and debug logs, then check Security and Status."
        ),
    ),
    # Last, because its ban and report change the run's state.
    Clip(
        id="attack-clip",
        title="One attack, start to ban",
        alt=(
            "An operator spots a scanner on the live map, checks a request spike in the IP inspector, "
            "bans the IP through CrowdSec, simulates an AbuseIPDB report and finds the ban on the map."
        ),
        cuts=("desktop", "phone"),
        chapters=("Live map", "A scanner", "IP inspector", "Request spike", "Ban", "Its requests", "Report", "Security", "Banned map"),
        phone_alt=(
            "On a phone, an operator spots a scanner in the live tail, checks a request spike in the IP "
            "inspector, bans the IP through CrowdSec and finds the ban on the map."
        ),
    ),
)


@dataclass(frozen=True, slots=True)
class Take:
    clip: Clip
    cut: ClipCut

    @property
    def name(self) -> str:
        return f"{self.clip.id}-{self.cut}"

    @property
    def media_stem(self) -> str:
        return f"{self.clip.id.removesuffix('-clip')}-{self.cut}"


class UnknownSceneError(ValueError):
    """``--only`` named a scene that is not on the shot list."""


class MissingParamError(KeyError):
    """A scene path needs a run parameter that was not supplied."""


def shot_filename(scene_id: str, viewport: Viewport, theme: Theme) -> str:
    return f"{scene_id}-{viewport}-{theme}.webp"


def parse_shot_filename(filename: str) -> tuple[str, Viewport, Theme] | None:
    """Split ``<scene>-<viewport>-<theme>.webp``; None for anything else."""
    stem, dot, extension = filename.rpartition(".")
    if not dot or extension != "webp":
        return None
    parts = stem.rsplit("-", 2)
    if len(parts) != 3:
        return None
    scene_id, raw_viewport, raw_theme = parts
    viewport = next((name for name in VIEWPORT_ORDER if name == raw_viewport), None)
    theme = next((name for name in THEMES if name == raw_theme), None)
    if viewport is None or theme is None or not _SCENE_ID.fullmatch(scene_id):
        return None
    return scene_id, viewport, theme


def build_shots(only: Collection[str] | None = None, scenes: Sequence[Scene] = SCENES) -> list[Shot]:
    """Every shot to take, still scenes before live ones so the feeder runs only at the end."""
    if only is not None:
        unknown = sorted(set(only) - {scene.id for scene in scenes})
        if unknown:
            raise UnknownSceneError(f"unknown scene(s): {', '.join(unknown)}")
    chosen = [scene for scene in scenes if only is None or scene.id in only]
    ordered = [scene for scene in chosen if not scene.live] + [scene for scene in chosen if scene.live]
    return [
        Shot(scene=scene, viewport=viewport, theme=theme)
        for scene in ordered
        for viewport in VIEWPORT_ORDER
        if viewport in scene.viewports
        for theme in THEMES
    ]


def build_takes(only: Collection[str] | None = None, clips: Sequence[Clip] = CLIPS) -> list[Take]:
    """Every clip take to record, in ``clips`` order, each clip's cuts desktop first."""
    if only is not None:
        unknown = sorted(set(only) - {clip.id for clip in clips})
        if unknown:
            raise UnknownSceneError(f"unknown clip(s): {', '.join(unknown)}")
    return [
        Take(clip=clip, cut=cut)
        for clip in clips
        if only is None or clip.id in only
        for cut in CLIP_CUT_ORDER
        if cut in clip.cuts
    ]


def split_only(
    only: Collection[str] | None, scenes: Sequence[Scene] = SCENES, clips: Sequence[Clip] = CLIPS
) -> tuple[set[str] | None, set[str] | None]:
    """``--only`` as (scene ids, clip ids); None for both when everything is taken."""
    if only is None:
        return None, None
    scene_ids = {scene.id for scene in scenes}
    clip_ids = {clip.id for clip in clips}
    unknown = sorted(set(only) - scene_ids - clip_ids)
    if unknown:
        raise UnknownSceneError(f"unknown scene(s) or clip(s): {', '.join(unknown)}")
    return set(only) & scene_ids, set(only) & clip_ids


def resolve_path(scene: Scene, params: Mapping[str, str]) -> str:
    try:
        return scene.path.format_map(params)
    except KeyError as error:
        raise MissingParamError(f"scene {scene.id!r} needs the {error.args[0]!r} parameter") from None


def capture_plan(
    shots: Sequence[Shot],
    params: Mapping[str, str],
    *,
    base_url: str,
    png_dir: Path,
    abuseipdb: Mapping[str, object],
    takes: Sequence[Take] = (),
    clip_params: Mapping[str, object] | None = None,
) -> dict[str, object]:
    """The JSON the Playwright spec reads; camelCase keys are its contract.

    ``abuseipdb`` holds the browser replies for AbuseIPDB status, blacklist, checks and flagged traffic.
    ``clip_params`` is what every clip take reads: the attackers, the live and burst folders, the frames folder.
    """
    return {
        "baseUrl": base_url,
        "pngDir": str(png_dir),
        "abuseipdb": dict(abuseipdb),
        "shots": [
            {
                "name": shot.name,
                "scene": shot.scene.id,
                "title": shot.scene.title,
                "path": resolve_path(shot.scene, params),
                "live": shot.scene.live,
                "theme": shot.theme,
                "viewport": _viewport_json(shot.viewport, shot.scene),
            }
            for shot in shots
        ],
        "clips": [
            {
                "name": take.name,
                "clip": take.clip.id,
                "cut": take.cut,
                "chapters": list(take.clip.chapters),
                "viewport": _clip_viewport_json(take.cut),
                "params": dict(clip_params or {}),
            }
            for take in takes
        ],
    }


def _viewport_json(viewport: Viewport, scene: Scene) -> dict[str, object]:
    spec = VIEWPORTS[viewport]
    size = scene.desktop_size if viewport == "desktop" and scene.desktop_size is not None else None
    return _spec_json(viewport, spec, size)


def _clip_viewport_json(cut: ClipCut) -> dict[str, object]:
    return _spec_json(cut, CLIP_VIEWPORTS[cut], None)


def _spec_json(name: str, spec: ViewportSpec, size: tuple[int, int] | None) -> dict[str, object]:
    width, height = size or (spec.width, spec.height)
    safe_area = None
    if spec.safe_area is not None:
        top, right, bottom, left = spec.safe_area
        safe_area = {"top": top, "right": right, "bottom": bottom, "left": left}
    return {
        "name": name,
        "width": width,
        "height": height,
        "deviceScaleFactor": spec.device_scale_factor,
        "isMobile": spec.mobile,
        "safeArea": safe_area,
    }
