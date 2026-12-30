"""Generate the configuration page of the docs site from pydantic-settings field metadata.

The settings classes carry description= on every field; this script turns
them into site/content/docs/next/reference/configuration.mdx, so the docs
can't drift from code.

Usage:
    uv run python scripts/generate_config_docs.py          # write the file
    uv run python scripts/generate_config_docs.py --check  # CI freshness gate
"""
from __future__ import annotations

import json
import re
import sys
from pathlib import Path
from typing import Literal

from pydantic.fields import FieldInfo
from pydantic_settings import BaseSettings, NoDecode

# Running this file directly (not via `python -m`) puts scripts/ on sys.path
# instead of the repo root, so the geometrikks package import below would
# fail. Insert the repo root explicitly.
REPO_ROOT = Path(__file__).resolve().parent.parent
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

# Import via the package so nested settings classes resolve.
from geometrikks.config import settings as settings_module

SITE_OUTPUT = REPO_ROOT / "site" / "content" / "docs" / "next" / "reference" / "configuration.mdx"

# (title, class, env prefix); order defines document order.
ESSENTIAL_SECTIONS: list[tuple[str, type[BaseSettings], str]] = [
    ("Application", settings_module.Settings, "APP_"),
    ("Database", settings_module.DatabaseSettings, "DB_"),
    ("Log parser", settings_module.LogParserSettings, "LOGPARSER_"),
    ("GeoIP", settings_module.GeoIPSettings, "GEOIP_"),
]
OPTIONAL_SECTIONS: list[tuple[str, type[BaseSettings], str]] = [
    ("Loki", settings_module.LokiSettings, "LOKI_"),
    ("Map", settings_module.MapSettings, "MAP_"),
    ("CrowdSec", settings_module.CrowdSecSettings, "CROWDSEC_"),
    ("DROP lists", settings_module.DropSettings, "DROP_"),
    ("AbuseIPDB", settings_module.AbuseIpdbSettings, "ABUSEIPDB_"),
    ("OpenID Connect", settings_module.OidcSettings, "OIDC_"),
    ("Instance and notices", settings_module.AppSettings, "APP_"),
    ("Analytics & retention", settings_module.AnalyticsSettings, "ANALYTICS_"),
    ("Logging", settings_module.LogSettings, "LOG_"),
    ("Scheduler", settings_module.SchedulerSettings, "SCHEDULER_"),
]
SECTIONS = ESSENTIAL_SECTIONS + OPTIONAL_SECTIONS
# Every field here is a developer setting, tagged or not.
DEVELOPER_SECTIONS: list[tuple[type[BaseSettings], str]] = [
    (settings_module.ViteSettings, "VITE_"),
]

# Top-level Settings fields that are sub-models, not env vars.
SKIP_FIELDS = {
    "app", "database", "geoip", "log", "logparser", "loki", "analytics", "scheduler",
    "map", "crowdsec", "drop", "abuseipdb", "oidc", "vite",
}
# Defaults that differ per machine, so the page names them instead.
DEFAULT_LABELS: dict[tuple[type[BaseSettings], str], str] = {
    (settings_module.LogParserSettings, "server_name"): "*(the machine's hostname)*",
    (settings_module.LogParserSettings, "error_log_formats"): "`nginx`",
    (settings_module.LogParserSettings, "error_log_timezones"): "`TZ`, else UTC",
    (settings_module.LogParserSettings, "error_log_server_names"): "first server name",
    (settings_module.LokiSettings, "error_log_formats"): "`nginx`",
    (settings_module.LokiSettings, "error_log_timezones"): "`TZ`, else UTC",
    (settings_module.LokiSettings, "error_log_server_names"): "single `LOKI_SERVER_NAMES`, else first server name",
}
# Never document secrets' defaults verbatim.
REDACT = {
    "password", "license_key", "admin_password", "bouncer_api_key", "machine_password",
    "client_secret",
}

# (name, default as rendered, description): read by the image and the shipped
# compose file, not by the settings classes.
CONTAINER_VARIABLES: list[tuple[str, str, str]] = [
    (
        "PUID",
        "`1000`",
        (
            "Set the app's user ID to your host user ID (`id -u`) so host tools can manage `./logs`. "
            "At startup, the entrypoint assigns this ID to the `geometrikks` user. "
            "It sets the owner of `/app`, `/app/logs` and `/app/data/geoip` to `PUID:PGID`, "
            "then drops root privileges. "
            "With `GEOIP_SOURCE=local` in the container environment, it skips the GeoIP directory. "
            "If the `app` service specifies a non-root `user:`, the entrypoint skips all ID and ownership changes. "
            "That user needs write access to `./logs` and to the GeoIP volume for automatic downloads. "
            "UID 1000 owns `/app` in the image. In `full` mode, the app rewrites `/app/.litestar.json` "
            "at startup with a temporary file in `/app`. Without write access to `/app`, "
            "startup fails with PermissionError."
        ),
    ),
    (
        "PGID",
        "`1000`",
        (
            "Set the app's group ID to your host group ID (`id -g`). "
            "At startup, the entrypoint assigns this ID to the `geometrikks` group. "
            "It sets the owner of `/app`, `/app/logs` and `/app/data/geoip` to `PUID:PGID`. "
            "With `GEOIP_SOURCE=local` in the container environment, it skips the GeoIP directory. "
            "If the `app` service specifies a non-root `user:`, the entrypoint skips these changes. "
            "See `PUID` for the permissions that user needs."
        ),
    ),
    (
        "ACCESS_LOG_DIR",
        "`/var/log/nginx`",
        (
            "Set this to the host folder that contains your proxy's access logs. "
            "Compose mounts the folder read-only at `/var/log/access`. "
            "The default `LOGPARSER_LOG_PATHS` points to a file in that folder."
        ),
    ),
    (
        "NGINX_LOG_DIR",
        "-",
        (
            "Older name for `ACCESS_LOG_DIR`. The compose file uses it only when `ACCESS_LOG_DIR` "
            "is unset."
        ),
    ),
    (
        "POSTGRES_USER",
        "`geouser`",
        (
            "Database user the `timescale_db` service creates. The compose file sets it on that "
            "service, so a value in `.env` changes nothing. It must match `DB_USER`. Postgres "
            "reads it only when it creates the data volume."
        ),
    ),
    (
        "POSTGRES_PASSWORD",
        "`DB_PASSWORD`, else `geopass`",
        (
            "Compose uses `${DB_PASSWORD:-geopass}` for both the database user's password "
            "and the app's `DB_PASSWORD`. "
            "If you omit `DB_PASSWORD`, both default to `geopass`. Postgres sets the password only "
            "when it creates the data volume. If you change only `DB_PASSWORD` later, the app loses database access. "
            "To match the new password in Postgres, run `ALTER USER geouser PASSWORD '...'`."
        ),
    ),
    (
        "POSTGRES_DB",
        "`geometrikks`",
        (
            "Database the `timescale_db` service creates. The compose file sets it on that "
            "service, so a value in `.env` changes nothing. It must match `DB_DATABASE`. Postgres "
            "reads it only when it creates the data volume."
        ),
    ),
    (
        "LITESTAR_WEB_CONCURRENCY",
        "`1`",
        (
            "Worker count for `litestar run`. The image passes `--workers 1`, which overrides "
            "this variable, `WEB_CONCURRENCY` and `GRANIAN_WORKERS`. Outside the image, each worker "
            "runs the entire app, tails every log and runs every scheduled job. "
            "Each log line is stored once per worker. Each worker has its own `/ws/crowdsec` "
            "and `/ws/logs` feeds and its own session lock. Logins and logouts on different "
            "workers can race. Two workers can also run migrations at once. "
            "See [Deployment](deployment.md)."
        ),
    ),
    (
        "WEB_CONCURRENCY",
        "`1`",
        "Same as `LITESTAR_WEB_CONCURRENCY`, which wins when both are set.",
    ),
    (
        "GRANIAN_WORKERS",
        "`1`",
        (
            "Same as `LITESTAR_WEB_CONCURRENCY`, read only when neither it nor `WEB_CONCURRENCY` "
            "is set."
        ),
    ),
    (
        "LITESTAR_APP",
        "*(set by the image)*",
        (
            "Tells `litestar` CLI commands where the app is. The image sets it to "
            "`geometrikks.server.core:create_app`, so commands run in the container need no "
            "`--app`. Outside the image, pass `--app geometrikks.server.core:create_app`."
        ),
    ),
]

SECTION_NOTES: dict[str, list[str]] = {
    "OpenID Connect": [
        "To enable OpenID Connect login, set `OIDC_ISSUER`, `OIDC_CLIENT_ID`,",
        "`OIDC_CLIENT_SECRET` and `OIDC_REDIRECT_URI`. If you set only some of these",
        "variables, startup fails. The error lists the missing variables.",
        "",
        "Any of these conditions also prevents startup with OpenID Connect.",
        "",
        "- `OIDC_ISSUER` or `OIDC_REDIRECT_URI` uses plain HTTP on a host other than localhost or a loopback IP address.",
        "- `OIDC_ISSUER` or `OIDC_REDIRECT_URI` carries credentials, a query string or a fragment.",
        "- The path of `OIDC_REDIRECT_URI` is not `/api/v1/auth/oidc/callback`.",
        "- Neither `OIDC_ALLOWED_USERS` nor `OIDC_ALLOWED_GROUPS` is set.",
        "- `OIDC_SCOPES` does not include `openid`.",
        "- `OIDC_CA_BUNDLE` names a file that is missing or unreadable.",
        "- `APP_AUTH_DISABLED=true` is set.",
        "- `OIDC_REDIRECT_URI` uses HTTPS and `APP_SESSION_SECURE` is not `true`.",
    ],
}

# Links in descriptions name the keys below; the site page swaps in their
# targets and drops the link while its page does not exist yet, so the site's
# dead-link check passes. Adding the page makes --check report the file stale.
SITE_LINKS = {"deployment.md": "../operate/deployment.mdx"}


def accepts_single_value(field: FieldInfo) -> bool:
    # NoDecode fields go through the settings' own parser, which takes one bare
    # value; other lists are JSON-decoded, so `en` fails where `["en"]` works.
    return NoDecode in field.metadata


def format_default(default: object, field: FieldInfo) -> str:
    if default is None:
        return "-"
    if default in ("", [], {}):
        return "*(empty)*"
    # These render as env-var values, so use env-native forms: lowercase
    # booleans and JSON arrays/objects rather than Python repr.
    if isinstance(default, bool):
        return f"`{str(default).lower()}`"
    if isinstance(default, list) and len(default) == 1 and accepts_single_value(field):
        return format_default(default[0], field)
    if isinstance(default, (list, dict)):
        return f"`{json.dumps(default, default=str)}`"
    return f"`{default}`"


def default_repr(cls: type[BaseSettings], name: str, field: FieldInfo) -> str:
    if name in REDACT:
        return "-"
    if (cls, name) in DEFAULT_LABELS:
        return DEFAULT_LABELS[(cls, name)]
    if field.default_factory_takes_validated_data:
        raise TypeError(f"{cls.__name__}.{name}: add a DEFAULT_LABELS entry for its default")
    return format_default(field.get_default(call_default_factory=True), field)


def env_name(name: str, field, prefix: str) -> str:
    # A string validation_alias is absolute: it bypasses env_prefix.
    # (GeoIPSettings.account_id/license_key -> MAXMINDDB_USER_ID/MAXMINDDB_LICENSE_KEY.)
    alias = field.validation_alias
    if isinstance(alias, str):
        return alias
    return f"{prefix}{name}".upper()


TABLE_HEADER = ["| Variable | Default | Description |", "|---|---|---|"]


Tier = Literal["regular", "advanced", "developer"]


def field_tier(field) -> Tier:
    if settings_module.is_developer_field(field.json_schema_extra):
        return "developer"
    if settings_module.is_advanced_field(field.json_schema_extra):
        return "advanced"
    return "regular"


def row(name: str, default: str, description: str) -> str:
    escaped = description.replace("|", "\\|")
    return f"| `{name}` | {default} | {escaped} |"


def rows(cls: type[BaseSettings], prefix: str, *, tier: Tier | None) -> list[str]:
    """Table rows for one tier; tier=None keeps every field."""
    lines = []
    for name, field in cls.model_fields.items():
        if cls is settings_module.Settings and name in SKIP_FIELDS:
            continue
        if settings_module.is_legacy_field(field.json_schema_extra):
            continue
        if tier is not None and field_tier(field) != tier:
            continue
        lines.append(row(env_name(name, field, prefix), default_repr(cls, name, field), field.description or ""))
    return lines


def render_group(
    title: str, intro: list[str], sections: list[tuple[str, type[BaseSettings], str]]
) -> str:
    parts = [f"## {title}", "", *intro, ""]
    for section_title, cls, prefix in sections:
        section_rows = rows(cls, prefix, tier="regular")
        if section_rows:
            parts += [f"### {section_title}", ""]
            if note := SECTION_NOTES.get(section_title):
                parts += [*note, ""]
            parts += [*TABLE_HEADER, *section_rows, ""]
    return "\n".join(parts)


def render_tier_table(title: str, intro: list[str], tier: Tier) -> str:
    tier_rows = [tier_row for _title, cls, prefix in SECTIONS for tier_row in rows(cls, prefix, tier=tier)]
    if tier == "developer":
        for cls, prefix in DEVELOPER_SECTIONS:
            tier_rows += rows(cls, prefix, tier=None)
    return "\n".join([f"## {title}", "", *intro, "", *TABLE_HEADER, *tier_rows, ""])


def render_container_variables() -> str:
    container_rows = [row(name, default, description) for name, default, description in CONTAINER_VARIABLES]
    intro = (
        "The image and the supplied `docker-compose.yml` read these variables. "
        "The app does not read them or list them under Settings > Environment."
    )
    return "\n".join(["## Container and compose variables", "", intro, "", *TABLE_HEADER, *container_rows, ""])


def body() -> str:
    parts = [
        "Use environment variables or a `.env` file to configure the server.",
        "For the settings most installations need, see `.env.example`.",
        "GeoMetrikks stores lists you create in the app, such as API keys and",
        "Muted IPs, only in the database. No setting appears in both the database",
        "and the environment.",
        "",
        "This page lists all environment variables in five groups.",
        "",
        "- Essentials cover login, the database, log files and GeoIP.",
        "- Container and compose variables control how the image and the compose file start the services.",
        "- Optional settings are grouped by feature. Skip features you don't use.",
        "- Advanced tuning covers pool sizes, poll intervals, timeouts and log rotation.",
        "  The defaults work for most installations.",
        "- Developer settings apply when you work on GeoMetrikks itself.",
        "",
        "GeoMetrikks reads `GEOMETRIKKS_ENV_FILE` once when it imports the settings module.",
        "By default, it loads `.env` from the working directory.",
        "To load a different file, set `GEOMETRIKKS_ENV_FILE` to its path.",
        "To use only environment variables, set `GEOMETRIKKS_ENV_FILE` to an empty string.",
        "",
        render_group(
            "Essentials",
            ["Most installs set these. The compose file sets `DB_HOST` for you."],
            ESSENTIAL_SECTIONS,
        ),
        render_container_variables(),
        render_group(
            "Optional settings",
            ["Set these only for a feature you use, or to change a default."],
            OPTIONAL_SECTIONS,
        ),
        render_tier_table(
            "Advanced tuning",
            [
                "Change these settings only if you have measured a problem.",
                "For example, the connection pool can run out of connections or a log can rotate too often.",
            ],
            "advanced",
        ),
        render_tier_table(
            "Developer settings",
            [
                "When you deploy GeoMetrikks, keep the defaults for these development settings.",
                "The container image sets `APP_RUNTIME` and `APP_IMAGE_TAG`.",
            ],
            "developer",
        ),
    ]
    return "\n".join(parts) + "\n"


# Code spans stay on one line, and a span opens only at the start of a backtick
# run: otherwise the second tick of an empty `` would open a span that swallows
# the text up to the next code span and leaves that span's braces escaped.
_CODE_SPAN_OR_MDX_SPECIAL = re.compile(r"(?<!`)(`+)[^`\n][^\n]*?(?<!`)\1(?!`)|[{}<]")
_MARKDOWN_LINK = re.compile(r"\[([^\]]+)\]\(([^)\s]+)\)")


def site_links(text: str) -> str:
    """Point docs/ links at their site pages, or keep only the label while a page is missing."""

    def replace(match: re.Match[str]) -> str:
        label, target = match.groups()
        site_target = SITE_LINKS.get(target)
        if site_target is None:
            raise ValueError(f"add a SITE_LINKS entry for {target}")
        if not (SITE_OUTPUT.parent / site_target).is_file():
            return label
        return f"[{label}]({site_target})"

    return _MARKDOWN_LINK.sub(replace, text)


def escape_mdx(text: str) -> str:
    """Backslash-escape `{`, `}` and `<` outside backtick code spans."""
    return _CODE_SPAN_OR_MDX_SPECIAL.sub(
        lambda match: match.group(0) if match.group(1) else "\\" + match.group(0), text
    )


def build_site() -> str:
    return (
        "---\n"
        "title: Configuration\n"
        "description: Every environment variable GeoMetrikks reads, generated from the settings classes.\n"
        "---\n\n"
        "{/* GENERATED by scripts/generate_config_docs.py; do not edit by hand. */}\n\n"
        + escape_mdx(site_links(body()))
    )


def main() -> int:
    content = build_site()
    if "--check" in sys.argv:
        if not SITE_OUTPUT.exists() or SITE_OUTPUT.read_text(encoding="utf-8") != content:
            print(f"{SITE_OUTPUT} is stale; run scripts/generate_config_docs.py", file=sys.stderr)
            return 1
        return 0
    SITE_OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    SITE_OUTPUT.write_text(content, encoding="utf-8")
    print(f"wrote {SITE_OUTPUT}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
