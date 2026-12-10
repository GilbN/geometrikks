import json
import os
import socket
import unicodedata
from collections.abc import Sequence
from functools import lru_cache
from importlib.metadata import PackageNotFoundError
from importlib.metadata import version as distribution_version
from ipaddress import ip_network
from pathlib import Path
from typing import Annotated, Literal
from urllib.parse import quote, urlsplit
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import msgspec
from pydantic import (
    Field,
    PrivateAttr,
    SecretStr,
    ValidationInfo,
    field_validator,
    model_validator,
)
from pydantic.json_schema import JsonDict
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict

from geometrikks.lib.geoip import ALLOWED_GEOIP_LOCALES
from geometrikks.lib.urls import validate_https_url


def _env_file() -> str | None:
    """Resolve the dotenv path used by every settings section.

    GEOMETRIKKS_ENV_FILE overrides the default ``.env``; an empty value
    disables dotenv loading entirely. The test suite sets it empty before
    this module is imported so results never depend on a developer's local
    ``.env``. Evaluated at class-creation time, like the rest of
    ``model_config``.
    """
    return os.environ.get("GEOMETRIKKS_ENV_FILE", ".env") or None


def get_installed_version() -> str:
    """Return the version of the installed GeoMetrikks distribution.

    The application is packaged during normal ``uv sync`` and image builds, so
    distribution metadata is the single source of truth for the running
    version. The fallback keeps direct source execution usable before install.
    """
    try:
        return distribution_version("geometrikks")
    except PackageNotFoundError:
        return "unknown"


OIDC_CALLBACK_PATH = "/api/v1/auth/oidc/callback"


LEGACY_FIELD_MARKER = "replaced_by"

# json_schema_extra for settings that only matter when working on GeoMetrikks
# itself; the configuration reference lists them in a section of their own.
DEVELOPER_FIELD_MARKER = "developer"
DEVELOPER_FIELD: JsonDict = {DEVELOPER_FIELD_MARKER: True}

# json_schema_extra for tuning knobs that almost no deployment changes. The
# configuration reference lists them in an Advanced tuning section near the end.
ADVANCED_FIELD_MARKER = "advanced"
ADVANCED_FIELD: JsonDict = {ADVANCED_FIELD_MARKER: True}


class LegacyEnvName(msgspec.Struct, frozen=True):
    """An old env var name in use, with the name that replaced it."""

    old: str
    new: str


def _env_var_name(model: type[BaseSettings], field_name: str) -> str:
    prefix = model.model_config.get("env_prefix") or ""
    return f"{prefix}{field_name}".upper()


def _legacy_replacement(json_schema_extra: object) -> str | None:
    """The new field name a legacy field points to, or None for a regular field."""
    if isinstance(json_schema_extra, dict):
        replaced_by = json_schema_extra.get(LEGACY_FIELD_MARKER)
        if isinstance(replaced_by, str):
            return replaced_by
    return None


def is_legacy_field(json_schema_extra: object) -> bool:
    """True for a field kept only so an old env var name keeps working."""
    return _legacy_replacement(json_schema_extra) is not None


def is_developer_field(json_schema_extra: object) -> bool:
    """True for a field tagged with DEVELOPER_FIELD."""
    return isinstance(json_schema_extra, dict) and json_schema_extra.get(DEVELOPER_FIELD_MARKER) is True


def is_advanced_field(json_schema_extra: object) -> bool:
    """True for a field tagged with ADVANCED_FIELD."""
    return isinstance(json_schema_extra, dict) and json_schema_extra.get(ADVANCED_FIELD_MARKER) is True


class LegacyEnvNamesSettings(BaseSettings):
    """Base for sections whose renamed fields still accept their old env names.

    Each old name is a field of its own with ``default=None``, so the env
    prefix maps it with no alias, and its ``json_schema_extra`` names the
    replacement under ``LEGACY_FIELD_MARKER``. Pydantic's ``AliasChoices``
    can't replace this. It reports which value won, not which name supplied
    it, and it drops a conflicting second name without an error.
    """

    _legacy_env_names: list[LegacyEnvName] = PrivateAttr(default_factory=list)

    def _merge_legacy_fields(self) -> None:
        """Copy each set legacy value onto its replacement field.

        An empty ``MAP_HOME_LOCATIONS={}`` counts as unset, but ``false`` and
        ``0`` are set. Call this first in the section's after-validator, so
        checks that read the new fields see the merged values. Setting both
        names to different parsed values raises ValueError, because preferring
        one would make an edit to the other do nothing.
        """
        model = type(self)
        legacy_env_names: list[LegacyEnvName] = []
        for legacy_field_name, field_info in model.model_fields.items():
            new_field_name = _legacy_replacement(field_info.json_schema_extra)
            if new_field_name is None:
                continue
            legacy_value = getattr(self, legacy_field_name)
            if legacy_value is None or legacy_value == {}:
                continue
            legacy_env_name = LegacyEnvName(
                old=_env_var_name(model, legacy_field_name),
                new=_env_var_name(model, new_field_name),
            )
            if (
                new_field_name in self.model_fields_set
                and getattr(self, new_field_name) != legacy_value
            ):
                raise ValueError(
                    f"{legacy_env_name.new} and {legacy_env_name.old} are set to "
                    f"different values; remove {legacy_env_name.old}"
                )
            setattr(self, new_field_name, legacy_value)
            legacy_env_names.append(legacy_env_name)
        self._legacy_env_names = legacy_env_names

    def legacy_env_names_in_use(self) -> list[LegacyEnvName]:
        """Old env var names this section read, in field order."""
        return list(self._legacy_env_names)


def _parse_list(value: object) -> object:
    """Accept one value, comma-separated values, or a JSON list."""
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return []
        if stripped.startswith("["):
            return json.loads(stripped)
        return [part.strip() for part in stripped.split(",") if part.strip()]
    return value


class DatabaseSettings(BaseSettings):
    """Database configuration settings.
    
    PostgreSQL with PostGIS is required for this application due to
    GeoAlchemy2 spatial features and high-volume log ingestion.
    """

    model_config = SettingsConfigDict(env_prefix="DB_", env_file=_env_file(), extra="ignore")

    echo: bool = Field(
        default=False, description="Log every SQL statement", json_schema_extra=DEVELOPER_FIELD
    )
    echo_pool: bool = Field(
        default=False,
        description="Log connection pool checkouts and returns",
        json_schema_extra=DEVELOPER_FIELD,
    )
    max_overflow: int = Field(
        default=10,
        description="Max connections above pool_size",
        json_schema_extra=ADVANCED_FIELD,
    )
    pool_size: int = Field(
        default=5,
        description="Database connection pool size",
        json_schema_extra=ADVANCED_FIELD,
    )
    pool_timeout: int = Field(
        default=30,
        description="Connection pool timeout in seconds",
        json_schema_extra=ADVANCED_FIELD,
    )
    pool_recycle: int = Field(
        default=3600,
        description="Connection recycle time in seconds",
        json_schema_extra=ADVANCED_FIELD,
    )
    pool_disabled: bool = Field(
        default=False,
        description="Open a new connection for every session instead of pooling",
        json_schema_extra=DEVELOPER_FIELD,
    )
    pool_pre_ping: bool = Field(
        default=True,
        description="Enable pool pre-ping to check connections",
        json_schema_extra=ADVANCED_FIELD,
    )
    user: str = Field(default="geouser", description="Database user")
    password: SecretStr = Field(default=SecretStr("geopass"), description="Database password")
    host: str = Field(default="localhost", description="Database host")
    port: int = Field(default=5432, description="Database port")
    database: str = Field(default="geometrikks", description="Database name")
    drop_on_startup: bool = Field(
        default=False,
        description=(
            "Drop every table and TimescaleDB object at startup, then migrate "
            "from scratch. Only runs when APP_ENVIRONMENT=development."
        ),
        json_schema_extra=DEVELOPER_FIELD,
    )
    migrate_on_startup: bool = Field(
        default=True,
        description=(
            "Run alembic migrations at app startup. Set to false when migrations "
            "run as a separate deployment step (`litestar database upgrade`). "
            "Startup then doesn't check the schema revision, so run the migration "
            "before the new version starts, or startup and later requests fail "
            "where the code expects tables the old schema lacks."
        ),
        json_schema_extra=ADVANCED_FIELD,
    )
    startup_wait_seconds: int = Field(
        default=30,
        ge=0,
        description=(
            "How long startup waits for the database before serving in degraded "
            "mode. 0 probes once. The app keeps re-probing in the background after "
            "this window and recovers on its own when the database answers."
        ),
        json_schema_extra=ADVANCED_FIELD,
    )
    
    @property
    def url(self) -> str:
        """Construct the database URL from components.

        Credentials are percent-encoded: reserved URL characters in the
        user or password (@, :, /, %) would otherwise break the URL.
        """
        return (
            f"postgresql+asyncpg://{quote(self.user, safe='')}:"
            f"{quote(self.password.get_secret_value(), safe='')}"
            f"@{self.host}:{self.port}/{self.database}"
        )

    @property
    def asyncpg_dsn(self) -> str:
        """The connection URL as a plain postgresql:// DSN.

        AsyncPgChannelsBackend hands the DSN straight to asyncpg, which does
        not understand SQLAlchemy's +asyncpg driver suffix.
        """
        return self.url.replace("postgresql+asyncpg://", "postgresql://", 1)

    @model_validator(mode="after")
    def validate_db_url(self) -> "DatabaseSettings":
        """Ensure database URL is a valid PostgreSQL connection string."""
        if not self.url.startswith(("postgresql", "postgresql+asyncpg")):
            raise ValueError(
                "Database URL must be PostgreSQL with asyncpg driver. "
                "Example: postgresql+asyncpg://user:pass@localhost/geometrikks"
            )
        return self


class GeoIPSettings(BaseSettings):
    """GeoIP database configuration settings."""

    # populate_by_name: account_id/license_key use MAXMINDDB_* validation
    # aliases for the env vars but must stay constructible by field name.
    model_config = SettingsConfigDict(
        env_prefix="GEOIP_", env_file=_env_file(), extra="ignore", populate_by_name=True
    )

    db_path: Path = Field(
        default=Path("data/geoip/GeoLite2-City.mmdb"),
        description="Path to GeoIP2/GeoLite2 database file",
    )
    locales: list[str] = Field(
        default=["en"],
        description="List of GeoIP locales to use",
    )
    account_id: str | None = Field(
        default=None,
        validation_alias="MAXMINDDB_USER_ID",
        description="MaxMind account ID for GeoLite2 auto-download",
    )
    license_key: SecretStr | None = Field(
        default=None,
        validation_alias="MAXMINDDB_LICENSE_KEY",
        description="MaxMind license key for GeoLite2 auto-download",
    )
    refresh_days: int = Field(
        default=7,
        description="Re-download the GeoLite2 database when older than this many days",
        json_schema_extra=ADVANCED_FIELD,
    )
    asn_db_path: Path = Field(
        default=Path("data/geoip/GeoLite2-ASN.mmdb"),
        description="Path to the GeoLite2 ASN database file",
    )
    asn_enabled: bool = Field(
        default=True,
        description=(
            "Download and use the GeoLite2 ASN database for per-request "
            "ASN/organization enrichment. Uses the same MaxMind credentials as "
            "the City database; without credentials or a database file the app "
            "simply ingests without ASN data."
        ),
    )

    @model_validator(mode="after")
    def resolve_db_paths(self) -> "GeoIPSettings":
        """Resolve relative database paths from the project root.

        No existence check: the downloader and degraded mode handle a
        missing file.
        """
        project_root = Path(__file__).parent.parent.parent
        if not self.db_path.is_absolute():
            self.db_path = project_root / self.db_path
        if not self.asn_db_path.is_absolute():
            self.asn_db_path = project_root / self.asn_db_path
        return self

    @model_validator(mode="after")
    def validate_geoip_locales(self) -> "GeoIPSettings":
        """Reject locales the GeoLite2 databases do not carry."""
        invalid_locales = [loc for loc in self.locales if loc not in ALLOWED_GEOIP_LOCALES]
        if invalid_locales:
            raise ValueError(f"Invalid GeoIP locales: {invalid_locales}. Allowed locales are: {ALLOWED_GEOIP_LOCALES}")
        return self


class LogSettings(BaseSettings):
    """Application logging configuration (files, rotation, level)."""

    model_config = SettingsConfigDict(env_prefix="LOG_", env_file=_env_file(), extra="ignore")

    dir: Path = Field(
        default=Path("logs"),
        description="Directory for application log files",
        json_schema_extra=ADVANCED_FIELD,
    )
    level: Literal["DEBUG", "INFO", "SUCCESS", "WARNING", "ERROR", "CRITICAL"] = Field(
        default="INFO",
        description="Root log level",
    )
    main_max_bytes: int = Field(
        default=10 * 1024 * 1024,
        description="Rotate the main JSONL log when it exceeds this size (bytes)",
        json_schema_extra=ADVANCED_FIELD,
    )
    main_backup_count: int = Field(
        default=5,
        description="Number of gzipped main-log archives to keep",
        json_schema_extra=ADVANCED_FIELD,
    )
    login_max_bytes: int = Field(
        default=10 * 1024 * 1024,
        description="Rotate the login log when it exceeds this size (bytes)",
        json_schema_extra=ADVANCED_FIELD,
    )
    login_backup_count: int = Field(
        default=5,
        description="Number of gzipped login-log archives to keep",
        json_schema_extra=ADVANCED_FIELD,
    )


ERROR_LOG_FORMATS: tuple[str, ...] = ("nginx", "traefik-json", "caddy-json")
LOCAL_TIME_ERROR_LOG_FORMATS: frozenset[str] = frozenset({"nginx"})
ERROR_LOG_SERVER_NAME_MAX_LENGTH = 255


class ErrorLogSourceConfig(msgspec.Struct, frozen=True):
    """One configured error log source, independent of file or remote transport."""

    name: str
    log_format: str
    zone_name: str
    server_name: str
    kind: Literal["file", "loki"] = "file"


def _validate_error_log_server_name_lengths(
    server_names: Sequence[str],
    env_var: str,
) -> None:
    """Reject server names longer than the error_logs.server column."""
    for server_name in server_names:
        if len(server_name) > ERROR_LOG_SERVER_NAME_MAX_LENGTH:
            raise ValueError(
                f"{env_var} has a name of {len(server_name)} characters; "
                f"error logs store at most {ERROR_LOG_SERVER_NAME_MAX_LENGTH}"
            )


def _validate_error_log_option_lists(
    *,
    source_env: str,
    source_count: int,
    formats_env: str,
    formats: list[str],
    timezones_env: str,
    timezones: list[str],
    server_names_env: str,
    server_names: list[str],
) -> tuple[list[str], list[str]]:
    """Validate error-log format, time zone and length rules; return stripped formats and timezones."""
    stripped_formats = [log_format.strip() for log_format in formats]
    stripped_timezones = [zone.strip() for zone in timezones]
    unknown_formats = [f for f in stripped_formats if f not in ERROR_LOG_FORMATS]
    if unknown_formats:
        raise ValueError(
            f"{formats_env} has unknown format(s) {unknown_formats}; "
            f"allowed: {list(ERROR_LOG_FORMATS)}"
        )
    for zone_name in stripped_timezones:
        try:
            ZoneInfo(zone_name)
        except (ZoneInfoNotFoundError, ValueError, OSError) as exc:
            raise ValueError(
                f"{timezones_env} entry {zone_name!r} is not an IANA time zone"
            ) from exc
    if source_count > 0:
        for env_var, values in (
            (formats_env, stripped_formats),
            (timezones_env, stripped_timezones),
            (server_names_env, server_names),
        ):
            if values and len(values) not in (1, source_count):
                raise ValueError(
                    f"{env_var} must be one value or match {source_env} in length ({source_count})"
                )
        if server_names:
            _validate_error_log_server_name_lengths(server_names, server_names_env)
    return stripped_formats, stripped_timezones


def _fan_out_values(values: list[str], count: int, default: str) -> list[str]:
    if count <= 0:
        return []
    if not values:
        return [default] * count
    if len(values) == 1:
        return values * count
    return list(values)


def needs_error_log_timezone(formats: Sequence[str], explicit_zones: Sequence[str]) -> bool:
    """True when at least one local-time format relies on ``TZ`` instead of explicit zones."""
    return (
        bool(formats)
        and not explicit_zones
        and any(log_format in LOCAL_TIME_ERROR_LOG_FORMATS for log_format in formats)
    )


# /health calls this on every request, and ZoneInfo only caches names it can load.
@lru_cache(maxsize=8)
def default_error_log_timezone(tz_env: str | None) -> tuple[str, str | None]:
    """The zone error logs default to: ``TZ`` when it names an IANA zone, else UTC.

    Args:
        tz_env: The ``TZ`` environment variable, or None when unset.

    Returns:
        The zone name, and a warning when ``TZ`` is set but not usable.
    """
    if tz_env is None or not tz_env.strip():
        return "UTC", None
    zone_name = tz_env.strip().removeprefix(":")
    try:
        ZoneInfo(zone_name)
    except (ZoneInfoNotFoundError, ValueError, OSError):
        # POSIX rules such as "CET-1CEST" and file paths such as
        # "/etc/localtime" are valid TZ values but not IANA names. A name
        # longer than the OS allows raises OSError.
        return "UTC", f"TZ={tz_env!r} is not an IANA time zone name; error logs default to UTC"
    return zone_name, None


def _error_log_timezone_default(needs_tz: bool) -> tuple[str, str | None]:
    default_zone, tz_warning = default_error_log_timezone(os.environ.get("TZ"))
    if not needs_tz:
        tz_warning = None
    return default_zone, tz_warning


def _error_log_timezone_unset(needs_tz: bool) -> bool:
    tz_env = os.environ.get("TZ")
    tz_missing = tz_env is None or not tz_env.strip()
    return tz_missing and needs_tz


def _parse_error_log_list(value: object) -> object:
    """Accept a single value or a JSON list; a blank string is an empty list."""
    if isinstance(value, str):
        stripped = value.strip()
        if not stripped:
            return []
        if stripped.startswith("["):
            return json.loads(stripped)
        return [stripped]
    return value


class LogParserSettings(LegacyEnvNamesSettings):
    """Log parser configuration settings."""

    model_config = SettingsConfigDict(env_prefix="LOGPARSER_", env_file=_env_file(), extra="ignore")

    enabled: bool = Field(
        default=True,
        description="Enable log parser ingestion service",
        json_schema_extra=ADVANCED_FIELD,
    )
    log_paths: Annotated[list[Path], NoDecode] = Field(
        default_factory=lambda: [Path("/var/log/access/access.log")],
        min_length=1,
        description=(
            "Access log files to tail. Env accepts a single path or a JSON "
            "list of paths. Default: /var/log/access/access.log"
        ),
    )
    log_formats: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["auto"],
        description=(
            "Log format per tailed file: 'auto' (default, detected from the "
            "file's content), 'geometrikks-json', 'nginx', 'traefik-json', "
            "or 'caddy-json'. Env accepts a single value applied to every "
            "path, or a JSON list matching LOGPARSER_LOG_PATHS by position."
        ),
    )
    poll_interval: float = Field(
        default=1.0,
        description="Interval in seconds to poll the log file for new entries",
        json_schema_extra=ADVANCED_FIELD,
    )
    send_logs: bool = Field(
        default=True,
        description="Send parsed logs to the database",
        json_schema_extra=ADVANCED_FIELD,
    )
    server_name: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: [socket.gethostname()],
        min_length=1,
        description=(
            "Name recorded on every request this server ingests. It is a name "
            "you choose for this server, not your nginx `server_name`. Env "
            "accepts one value for every tailed file, or a JSON list matching "
            "LOGPARSER_LOG_PATHS by position. Default: this machine's "
            "hostname. Formerly `LOGPARSER_HOST_NAME`, which still works until 1.0."
        ),
    )
    batch_size: int = Field(
        default=100,
        description="Max records before forced commit.",
        json_schema_extra=ADVANCED_FIELD,
    )
    commit_interval: float = Field(
        default=5.0,
        description="Maximum time interval in seconds between database commits. This will commit even if batch_size is not reached.",
        json_schema_extra=ADVANCED_FIELD,
    )
    skip_validation: bool = Field(
        default=False,
        description=(
            "Start parsing without first waiting for a line in a known format. "
            "Auto-detection still picks the format from the first parseable line."
        ),
        json_schema_extra=DEVELOPER_FIELD,
    )
    store_debug_lines: bool = Field(
        default=False,
        description="Store all raw log lines in AccessLogDebug table. When False, only malformed requests are stored.",
    )
    ignore_ips: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            "IPs/CIDRs the parser drops entirely (no geo event, access log, "
            "or debug row). Use for your own traffic hitting the reverse "
            "proxy. Env accepts one value, comma-separated values, or a "
            "JSON list. Empty (default): nothing is ignored."
        ),
    )
    error_log_paths: Annotated[list[Path], NoDecode] = Field(
        default_factory=list,
        description=(
            "Error log files to tail. Env accepts a single path or a JSON list "
            "of paths. Empty (default), or a blank string, turns error logs off "
            "on this instance."
        ),
    )
    error_log_formats: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            "Format per error log path: `nginx` (default), `traefik-json`, or "
            "`caddy-json`. Env accepts one value for every path, or a JSON list "
            "matching LOGPARSER_ERROR_LOG_PATHS by position."
        ),
    )
    error_log_timezones: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            "IANA time zone per error log path, used by local-time formats "
            "(`nginx`) and ignored by `traefik-json` and `caddy-json`. Env "
            "accepts one value for every path, or a JSON list matching "
            "LOGPARSER_ERROR_LOG_PATHS by position. Default: the zone named by "
            "the `TZ` environment variable when it is a valid IANA name (a "
            "leading `:` is dropped), else UTC."
        ),
    )
    error_log_server_names: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            "Server name recorded per error log path. Env accepts one value for "
            "every path, or a JSON list matching LOGPARSER_ERROR_LOG_PATHS by "
            "position. Default: the first LOGPARSER_SERVER_NAME."
        ),
    )
    host_name: Annotated[list[str] | None, NoDecode] = Field(
        default=None,
        min_length=1,
        description="Replaced by `LOGPARSER_SERVER_NAME`.",
        json_schema_extra={LEGACY_FIELD_MARKER: "server_name"},
    )

    @field_validator("log_paths", mode="before")
    @classmethod
    def parse_log_paths(cls, value: object) -> object:
        """Accept a single path (str/Path) or a JSON list of paths."""
        if isinstance(value, Path):
            return [value]
        if isinstance(value, str):
            stripped = value.strip()
            if stripped.startswith("["):
                return json.loads(stripped)
            return [stripped]
        return value

    @field_validator("log_formats", mode="before")
    @classmethod
    def parse_log_formats(cls, value: object) -> object:
        """Accept a single format name or a JSON list of names."""
        if isinstance(value, str):
            stripped = value.strip()
            if stripped.startswith("["):
                return json.loads(stripped)
            return [stripped]
        return value

    @model_validator(mode="after")
    def validate_log_formats(self) -> "LogParserSettings":
        """Reject unknown format names and lengths that cannot map to log_paths."""
        from geometrikks.services.logparser.formats import FORMATS, IMPORT_ONLY_FORMATS

        for log_format in self.log_formats:
            if log_format in IMPORT_ONLY_FORMATS:
                raise ValueError(IMPORT_ONLY_FORMATS[log_format].live_tailing_message)
        allowed = {"auto", *FORMATS}
        unknown = [f for f in self.log_formats if f not in allowed]
        if unknown:
            raise ValueError(f"Unknown log format(s) {unknown}; allowed: {sorted(allowed)}")
        if len(self.log_formats) not in (1, len(self.log_paths)):
            raise ValueError(
                "LOGPARSER_LOG_FORMATS must be one value or match "
                f"LOGPARSER_LOG_PATHS in length ({len(self.log_paths)})"
            )
        return self

    def resolved_formats(self) -> list[str]:
        """Return one format per log path.

        Returns:
            The configured formats, fanning a single value out across all
            log paths when only one value was provided.
        """
        if len(self.log_formats) == 1:
            return self.log_formats * len(self.log_paths)
        return list(self.log_formats)

    @field_validator("server_name", "host_name", mode="before")
    @classmethod
    def parse_server_name(cls, value: object) -> object:
        """Accept a single server name or a JSON list of names."""
        if isinstance(value, str):
            stripped = value.strip()
            if stripped.startswith("["):
                return json.loads(stripped)
            return [stripped]
        return value

    @field_validator("server_name", "host_name", "error_log_server_names")
    @classmethod
    def validate_server_name_entries(
        cls, value: list[str] | None, info: ValidationInfo
    ) -> list[str] | None:
        """Fail at startup on empty entries; '' would silently un-stamp records."""
        if value is None:
            return None
        if any(not server_name.strip() for server_name in value):
            env_var = _env_var_name(cls, info.field_name or "server_name")
            raise ValueError(f"{env_var} entries must be non-empty")
        return [server_name.strip() for server_name in value]

    @model_validator(mode="after")
    def merge_legacy_server_name(self) -> "LogParserSettings":
        """Take LOGPARSER_HOST_NAME, then check the list fits log_paths."""
        self._merge_legacy_fields()
        if len(self.server_name) not in (1, len(self.log_paths)):
            raise ValueError(
                "LOGPARSER_SERVER_NAME must be one value or match "
                f"LOGPARSER_LOG_PATHS in length ({len(self.log_paths)})"
            )
        return self

    def resolved_server_names(self) -> list[str]:
        """Return one server name per log path.

        Returns:
            The configured server names, fanning a single value out across
            all log paths when only one value was provided.
        """
        if len(self.server_name) == 1:
            return self.server_name * len(self.log_paths)
        return list(self.server_name)

    @field_validator("ignore_ips", mode="before")
    @classmethod
    def parse_ignore_ips(cls, value: object) -> object:
        """Accept one value, comma-separated values, or a JSON list."""
        if isinstance(value, str):
            stripped = value.strip()
            if not stripped:
                return []
            if stripped.startswith("["):
                return json.loads(stripped)
            return [part.strip() for part in stripped.split(",") if part.strip()]
        return value

    @field_validator("ignore_ips")
    @classmethod
    def validate_ignore_ips(cls, value: list[str]) -> list[str]:
        """Fail at startup on entries that are not an IP or CIDR."""
        for entry in value:
            try:
                ip_network(entry, strict=False)
            except ValueError as exc:
                raise ValueError(
                    f"LOGPARSER_IGNORE_IPS entry {entry!r} is not an IP address or CIDR"
                ) from exc
        return value

    @field_validator("error_log_paths", mode="before")
    @classmethod
    def parse_error_log_paths(cls, value: object) -> object:
        """Accept a single path or a JSON list; reject blank entries.

        Checked before Path coercion: Path("") is ".", which would tail a directory.
        """
        if isinstance(value, Path):
            return [value]
        parsed = _parse_error_log_list(value)
        if isinstance(parsed, list) and any(
            isinstance(entry, str) and not entry.strip() for entry in parsed
        ):
            raise ValueError("LOGPARSER_ERROR_LOG_PATHS entries must be non-empty")
        return parsed

    @field_validator(
        "error_log_formats", "error_log_timezones", "error_log_server_names", mode="before"
    )
    @classmethod
    def parse_error_log_options(cls, value: object) -> object:
        """Accept a single value or a JSON list; a blank string means the default."""
        return _parse_error_log_list(value)

    @model_validator(mode="after")
    def validate_error_log_options(self) -> "LogParserSettings":
        """Reject unknown formats and zones, and lists that cannot map to the paths."""
        self.error_log_formats, self.error_log_timezones = _validate_error_log_option_lists(
            source_env="LOGPARSER_ERROR_LOG_PATHS",
            source_count=len(self.error_log_paths),
            formats_env="LOGPARSER_ERROR_LOG_FORMATS",
            formats=self.error_log_formats,
            timezones_env="LOGPARSER_ERROR_LOG_TIMEZONES",
            timezones=self.error_log_timezones,
            server_names_env="LOGPARSER_ERROR_LOG_SERVER_NAMES",
            server_names=self.error_log_server_names,
        )
        if not self.error_log_paths:
            return self
        seen_paths: set[Path] = set()
        for error_log_path in self.error_log_paths:
            # No expanduser: the tail opens the path as written, as the access log tail does.
            resolved_path = error_log_path.resolve()
            if resolved_path in seen_paths:
                raise ValueError(
                    f"LOGPARSER_ERROR_LOG_PATHS lists {str(resolved_path)!r} more than once"
                )
            seen_paths.add(resolved_path)
        if not self.error_log_server_names:
            _validate_error_log_server_name_lengths(
                [self.server_name[0]], "LOGPARSER_SERVER_NAME"
            )
        return self

    @property
    def error_logs_enabled(self) -> bool:
        """True when this instance tails at least one error log."""
        return bool(self.error_log_paths)

    def _fan_out_error_log_values(self, values: list[str], default: str) -> list[str]:
        return _fan_out_values(values, len(self.error_log_paths), default)

    def resolved_error_log_formats(self) -> list[str]:
        """Return one format per error log path; none configured means ``nginx``."""
        return self._fan_out_error_log_values(self.error_log_formats, ERROR_LOG_FORMATS[0])

    def _needs_error_log_timezone(self) -> bool:
        return needs_error_log_timezone(self.resolved_error_log_formats(), self.error_log_timezones)

    def error_log_timezone_default(self) -> tuple[str, str | None]:
        """The zone error logs without a configured zone use, from ``TZ``, else UTC.

        Returns:
            The zone name, and a warning when ``TZ`` is set but not usable and
            some local-time error log path has no zone of its own.
        """
        return _error_log_timezone_default(self._needs_error_log_timezone())

    def error_log_timezone_unset(self) -> bool:
        """Whether some local-time error log path falls back to UTC only because ``TZ`` is unset."""
        return _error_log_timezone_unset(self._needs_error_log_timezone())

    def resolved_error_log_timezones(self, default: str | None = None) -> list[str]:
        """Return one IANA zone per error log path, defaulting to ``TZ``, else UTC."""
        default_zone = default if default is not None else self.error_log_timezone_default()[0]
        return self._fan_out_error_log_values(self.error_log_timezones, default_zone)

    def resolved_error_log_server_names(self) -> list[str]:
        """Return one server name per error log path.

        The default is ``server_name[0]``, read after the LOGPARSER_HOST_NAME
        merge, and not ``resolved_server_names()``, which is empty on a
        Loki-only install.
        """
        return self._fan_out_error_log_values(self.error_log_server_names, self.server_name[0])


class LokiSettings(BaseSettings):
    """Reading access-log and error-log lines from Grafana Loki instead of a file.

    Active when ``url`` and at least one entry in ``queries`` or
    ``error_log_queries`` are set. Each selector is one log source, parsed like
    a tailed file.
    """

    model_config = SettingsConfigDict(env_prefix="LOKI_", env_file=_env_file(), extra="ignore")

    url: str | None = Field(
        default=None,
        description=(
            "Base URL of the Loki server, e.g. http://loki:3100. http or "
            "https. Unset (default): no Loki source."
        ),
    )
    queries: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            'LogQL stream selectors, one source each, e.g. {job="traefik"}. '
            "Env accepts a single selector or a JSON list. Empty (default): "
            "no Loki source."
        ),
    )
    formats: Annotated[list[str], NoDecode] = Field(
        default_factory=lambda: ["auto"],
        description=(
            "Log format per query, same values as LOGPARSER_LOG_FORMATS. Env "
            "accepts one value for every query, or a JSON list matching "
            "LOKI_QUERIES by position."
        ),
    )
    server_names: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            "Server name per query. Env accepts one value or a JSON list "
            "matching LOKI_QUERIES by position. Empty (default): the first "
            "LOGPARSER_SERVER_NAME."
        ),
    )
    error_log_queries: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            'LogQL queries (stream selector plus optional line filters) for proxy error logs, one source each, e.g. `{job="nginx", stream="stderr"}`. '
            "Env accepts a single query or a JSON list. Empty (default): no Loki error log source. "
            "Reads live from startup; `import-loki` does not import error queries."
        ),
    )
    error_log_formats: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            "Format per Loki error log query: `nginx` (default), `traefik-json`, or `caddy-json`. "
            "Env accepts one value for every query, or a JSON list matching LOKI_ERROR_LOG_QUERIES by position."
        ),
    )
    error_log_timezones: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            "IANA time zone per Loki error log query, used by local-time formats (`nginx`) and ignored "
            "by `traefik-json` and `caddy-json`. Env accepts one value for every query, or a JSON list "
            "matching LOKI_ERROR_LOG_QUERIES by position. Default: the zone named by the `TZ` environment "
            "variable when it is a valid IANA name (a leading `:` is dropped), else UTC."
        ),
    )
    error_log_server_names: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            "Server name recorded per Loki error log query. Env accepts one value for every query, or a "
            "JSON list matching LOKI_ERROR_LOG_QUERIES by position. Default: the single LOKI_SERVER_NAMES "
            "entry when LOKI_QUERIES is set with one server name, else the first LOGPARSER_SERVER_NAME."
        ),
    )
    tenant_id: str | None = Field(
        default=None,
        description="Sent as X-Scope-OrgID, for a multi-tenant Loki. Unset (default): no header.",
    )
    username: str | None = Field(
        default=None,
        description="Basic auth username, with LOKI_PASSWORD.",
    )
    password: SecretStr | None = Field(
        default=None,
        description="Basic auth password, with LOKI_USERNAME.",
    )
    poll_interval: float = Field(
        default=5.0,
        gt=0,
        description="Seconds between reads of each query. LOGPARSER_POLL_INTERVAL paces the file tail separately.",
        json_schema_extra=ADVANCED_FIELD,
    )
    lookback: float = Field(
        default=60.0,
        ge=0,
        description=(
            "Seconds each read looks back for lines that reached Loki late. "
            "Every poll re-reads this whole window. The window never reaches back "
            "more than an hour, so values above 3600 behave as 3600."
        ),
        json_schema_extra=ADVANCED_FIELD,
    )

    @field_validator(
        "queries",
        "formats",
        "server_names",
        "error_log_queries",
        "error_log_formats",
        "error_log_timezones",
        "error_log_server_names",
        mode="before",
    )
    @classmethod
    def parse_single_or_json_list(cls, value: object) -> object:
        """Accept a single value or a JSON list.

        Not comma-split: a selector such as {job="a", env="b"} contains commas.
        """
        if isinstance(value, str):
            stripped = value.strip()
            if not stripped:
                return []
            if stripped.startswith("["):
                return json.loads(stripped)
            return [stripped]
        return value

    @field_validator("url")
    @classmethod
    def validate_url(cls, value: str | None) -> str | None:
        """Require an absolute http(s) URL; keep it without a trailing slash."""
        if value is None:
            return None
        try:
            parts = urlsplit(value)
        except ValueError as exc:
            raise ValueError(f"LOKI_URL is not a valid URL: {value!r}") from exc
        if parts.scheme not in ("http", "https") or not parts.hostname:
            raise ValueError(f"LOKI_URL must be an absolute http(s) URL, got {value!r}")
        if parts.username is not None or parts.password is not None:
            raise ValueError("LOKI_URL must not contain credentials; set LOKI_USERNAME and LOKI_PASSWORD")
        # urlsplit checks the port only when it is read, and httpx2 would then
        # raise InvalidURL at the first request.
        try:
            _ = parts.port
        except ValueError as exc:
            raise ValueError("LOKI_URL has an invalid port") from exc
        return value.rstrip("/")

    @field_validator("tenant_id")
    @classmethod
    def validate_tenant_id(cls, value: str | None) -> str | None:
        """Treat a blank value as unset; reject what cannot be sent as an HTTP header value."""
        if value is None or value.strip() == "":
            return None
        if not value.isascii():
            raise ValueError("LOKI_TENANT_ID must be ASCII")
        return value.strip()

    @field_validator("queries", "error_log_queries")
    @classmethod
    def validate_query_entries(cls, value: list[str], info: ValidationInfo) -> list[str]:
        """Fail at startup on blank selectors, which would turn Loki on with nothing to read."""
        if any(not entry.strip() for entry in value):
            env_var = _env_var_name(cls, info.field_name or "queries")
            raise ValueError(f"{env_var} entries must be non-empty")
        return [entry.strip() for entry in value]

    @field_validator("server_names", "error_log_server_names")
    @classmethod
    def validate_server_name_entries(cls, value: list[str], info: ValidationInfo) -> list[str]:
        """Fail at startup on blank entries; '' would silently un-stamp records."""
        if any(not server_name.strip() for server_name in value):
            env_var = _env_var_name(cls, info.field_name or "server_names")
            raise ValueError(f"{env_var} entries must be non-empty")
        return [server_name.strip() for server_name in value]

    @model_validator(mode="after")
    def validate_sources(self) -> "LokiSettings":
        """Check the URL, queries and per-query lists agree."""
        from geometrikks.services.logparser.formats import FORMATS

        if self.queries and not self.url:
            raise ValueError("LOKI_QUERIES needs LOKI_URL")
        if self.error_log_queries and not self.url:
            raise ValueError("LOKI_ERROR_LOG_QUERIES needs LOKI_URL")
        if self.url and not self.queries and not self.error_log_queries:
            raise ValueError(
                "LOKI_URL needs at least one LOKI_QUERIES or LOKI_ERROR_LOG_QUERIES entry"
            )
        if (self.username is None) != (self.password is None):
            raise ValueError("LOKI_USERNAME and LOKI_PASSWORD must be set together")
        allowed = {"auto", *FORMATS}
        unknown = [f for f in self.formats if f not in allowed]
        if unknown:
            raise ValueError(f"Unknown Loki log format(s) {unknown}; allowed: {sorted(allowed)}")
        count = len(self.queries)
        if self.queries and len(self.formats) not in (1, count):
            raise ValueError(
                f"LOKI_FORMATS must be one value or match LOKI_QUERIES in length ({count})"
            )
        if self.queries and self.server_names and len(self.server_names) not in (1, count):
            raise ValueError(
                f"LOKI_SERVER_NAMES must be one value or match LOKI_QUERIES in length ({count})"
            )
        seen_error_queries: set[str] = set()
        for query in self.error_log_queries:
            if query in seen_error_queries:
                raise ValueError(f"LOKI_ERROR_LOG_QUERIES lists {query!r} more than once")
            seen_error_queries.add(query)
        self.error_log_formats, self.error_log_timezones = _validate_error_log_option_lists(
            source_env="LOKI_ERROR_LOG_QUERIES",
            source_count=len(self.error_log_queries),
            formats_env="LOKI_ERROR_LOG_FORMATS",
            formats=self.error_log_formats,
            timezones_env="LOKI_ERROR_LOG_TIMEZONES",
            timezones=self.error_log_timezones,
            server_names_env="LOKI_ERROR_LOG_SERVER_NAMES",
            server_names=self.error_log_server_names,
        )
        return self

    @property
    def error_logs_enabled(self) -> bool:
        """True when this instance reads at least one error log selector from Loki."""
        return bool(self.error_log_queries)

    def resolved_formats(self) -> list[str]:
        """One format per query, fanning a single value out."""
        if not self.queries:
            return []
        if len(self.formats) == 1:
            return self.formats * len(self.queries)
        return list(self.formats)

    def resolved_server_names(self, default: str) -> list[str]:
        """One server name per query; ``default`` when none are configured."""
        return _fan_out_values(self.server_names, len(self.queries), default)

    def resolved_error_log_formats(self) -> list[str]:
        """One format per Loki error query; none configured means ``nginx``."""
        return _fan_out_values(self.error_log_formats, len(self.error_log_queries), ERROR_LOG_FORMATS[0])

    def _needs_error_log_timezone(self) -> bool:
        return needs_error_log_timezone(self.resolved_error_log_formats(), self.error_log_timezones)

    def resolved_error_log_timezones(self, default: str) -> list[str]:
        """One IANA zone per Loki error query; ``default`` when none are configured."""
        return _fan_out_values(self.error_log_timezones, len(self.error_log_queries), default)

    def resolved_error_log_server_names(self, default: str) -> list[str]:
        """One server name per Loki error query; ``default`` when none are configured."""
        return _fan_out_values(self.error_log_server_names, len(self.error_log_queries), default)


class AnalyticsSettings(BaseSettings):
    """Analytics and aggregation configuration settings.

    TimescaleDB handles retention via policies configured in lifecycle.py.
    These settings define the default retention periods.
    """

    model_config = SettingsConfigDict(env_prefix="ANALYTICS_", env_file=_env_file(), extra="ignore")

    # Retention periods for TimescaleDB policies
    raw_retention_days: int = Field(
        default=180,
        description=(
            "Days to keep raw geo_events, access_logs and error_logs data. At least 4: the "
            "daily aggregates refresh their last 3 days from raw rows, and a "
            "shorter retention makes each refresh erase those buckets. Startup "
            "refuses lower values."
        ),
    )
    debug_retention_days: int = Field(
        default=30,
        description="Days to keep access_log_debug data",
    )
    hourly_retention_days: int = Field(
        default=60,
        description="Days to keep hourly continuous aggregate data",
    )
    # Daily aggregates are permanent (no retention), except the error-log facet CAGGs
    # (error_log_facets_daily_stats and error_log_client_facets_daily_stats), which use raw_retention_days.

    # Continuous aggregate refresh settings
    cagg_refresh_interval_minutes: int = Field(
        default=5,
        description="Minutes between continuous aggregate refreshes",
        json_schema_extra=ADVANCED_FIELD,
    )

    # Compression settings
    compression_after_days: int = Field(
        default=7,
        description="Days after which to compress hypertable chunks",
        json_schema_extra=ADVANCED_FIELD,
    )



class SchedulerSettings(BaseSettings):
    """APScheduler configuration for periodic background tasks."""

    model_config = SettingsConfigDict(env_prefix="SCHEDULER_", env_file=_env_file(), extra="ignore")

    enabled: bool = Field(
        default=True,
        description="Enable scheduled background tasks",
        json_schema_extra=ADVANCED_FIELD,
    )
    location_refresh_interval_minutes: int = Field(
        default=10,
        description="Minutes between GeoLocation.last_hit refresh jobs",
        json_schema_extra=DEVELOPER_FIELD,
    )


# Zoom for MAP_DEFAULT_VIEW when only latitude,longitude is given.
DEFAULT_VIEW_ZOOM = 3.0


class MapSettings(LegacyEnvNamesSettings):
    """Map presentation settings shared with the web client."""

    model_config = SettingsConfigDict(env_prefix="MAP_", env_file=_env_file(), extra="ignore")

    server_latitude: float | None = Field(
        default=None,
        ge=-90,
        le=90,
        description=(
            "Latitude of this server on the map, where live request routes end. "
            "Set it with MAP_SERVER_LONGITUDE to skip public-IP detection. "
            "Formerly `MAP_HOME_LATITUDE`, which still works until 1.0."
        ),
    )
    server_longitude: float | None = Field(
        default=None,
        ge=-180,
        le=180,
        description=(
            "Longitude of this server on the map, where live request routes end. "
            "Set it with MAP_SERVER_LATITUDE to skip public-IP detection. "
            "Formerly `MAP_HOME_LONGITUDE`, which still works until 1.0."
        ),
    )
    auto_detect_server_location: bool = Field(
        default=True,
        description=(
            "Look up this server's public IP at startup and geolocate it when "
            "MAP_SERVER_LATITUDE and MAP_SERVER_LONGITUDE are unset. Formerly "
            "`MAP_AUTO_DETECT_HOME`, which still works until 1.0."
        ),
    )
    public_ip_url: str = Field(
        default="https://api64.ipify.org?format=json",
        description=(
            "JSON endpoint used for public-IP discovery; the response must "
            "contain an 'ip' field."
        ),
        json_schema_extra=ADVANCED_FIELD,
    )
    public_ip_timeout: float = Field(
        default=3.0,
        gt=0,
        le=30,
        description="Timeout in seconds for public-IP discovery.",
        json_schema_extra=ADVANCED_FIELD,
    )
    server_locations: dict[str, tuple[float, float]] = Field(
        default_factory=dict,
        description=(
            "Fixed map locations per server name, as a JSON object of "
            '{"server": [latitude, longitude]}. An entry here wins over the '
            "location that server detects for itself. Removing an entry "
            "deletes its row at the next startup. Use it for a server whose "
            "public IP geolocates wrong (CGNAT, VPN), or whose logs are "
            "shipped from another machine. Formerly `MAP_HOME_LOCATIONS`, "
            "which still works until 1.0."
        ),
    )

    server_location_refresh_hours: int = Field(
        default=24,
        ge=1,
        le=24 * 30,
        description=(
            "Hours between re-detecting this server's public-IP location and "
            "updating its stored server locations. Formerly "
            "`MAP_HOME_REFRESH_HOURS`, which still works until 1.0."
        ),
        json_schema_extra=ADVANCED_FIELD,
    )
    default_view: Annotated[tuple[float, float, float] | None, NoDecode] = Field(
        default=None,
        description=(
            "Where the map opens, as latitude,longitude or "
            "latitude,longitude,zoom (zoom 0-22, default 3). Example: "
            "71.129982,27.653369,15 opens on northern Norway at zoom 15. When "
            "unset, the map opens on the server locations, or on the whole "
            "world if there are none."
        ),
    )
    carto_api_key: str = Field(
        default="",
        description=(
            "CARTO basemaps API key, sent as ?key= on every basemap request "
            "the browser makes. CARTO's terms require one per deployment; "
            "keys are free at https://carto.com/basemaps/apikey. Not a "
            "secret: it is visible to anyone who can open the map."
        ),
    )
    esri_api_key: str = Field(
        default="",
        description=(
            "ArcGIS Location Platform API key for the map's Satellite view, "
            "which draws Esri World Imagery. Keys are free at "
            "https://location.arcgis.com. Without one the Satellite switch "
            "stays off. It is not a secret, since anyone who can open the "
            "map can see it."
        ),
    )
    home_locations: dict[str, tuple[float, float]] | None = Field(
        default=None,
        description="Replaced by `MAP_SERVER_LOCATIONS`.",
        json_schema_extra={LEGACY_FIELD_MARKER: "server_locations"},
    )
    home_latitude: float | None = Field(
        default=None,
        ge=-90,
        le=90,
        description="Replaced by `MAP_SERVER_LATITUDE`.",
        json_schema_extra={LEGACY_FIELD_MARKER: "server_latitude"},
    )
    home_longitude: float | None = Field(
        default=None,
        ge=-180,
        le=180,
        description="Replaced by `MAP_SERVER_LONGITUDE`.",
        json_schema_extra={LEGACY_FIELD_MARKER: "server_longitude"},
    )
    auto_detect_home: bool | None = Field(
        default=None,
        description="Replaced by `MAP_AUTO_DETECT_SERVER_LOCATION`.",
        json_schema_extra={LEGACY_FIELD_MARKER: "auto_detect_server_location"},
    )
    home_refresh_hours: int | None = Field(
        default=None,
        ge=1,
        le=24 * 30,
        description="Replaced by `MAP_SERVER_LOCATION_REFRESH_HOURS`.",
        json_schema_extra={LEGACY_FIELD_MARKER: "server_location_refresh_hours"},
    )

    @field_validator("server_locations", "home_locations")
    @classmethod
    def validate_server_locations(
        cls, value: dict[str, tuple[float, float]] | None, info: ValidationInfo
    ) -> dict[str, tuple[float, float]] | None:
        """Coordinate ranges; pydantic already enforced the two-float arity."""
        if value is None:
            return None
        env_var = _env_var_name(cls, info.field_name or "server_locations")
        for server_name, (lat, lng) in value.items():
            if not (-90 <= lat <= 90) or not (-180 <= lng <= 180):
                raise ValueError(
                    f"{env_var}[{server_name!r}]: latitude must be in "
                    "[-90, 90] and longitude in [-180, 180]"
                )
        return value

    @field_validator("default_view", mode="before")
    @classmethod
    def parse_default_view(cls, value: object) -> object:
        """Split the lat,lng[,zoom] env string. Tuples pass through unchanged."""
        if not isinstance(value, str):
            return value
        if not value.strip():
            return None
        parts = [part.strip() for part in value.split(",")]
        if len(parts) not in (2, 3):
            raise ValueError("MAP_DEFAULT_VIEW must be latitude,longitude or latitude,longitude,zoom")
        try:
            numbers = [float(part) for part in parts]
        except ValueError:
            raise ValueError("MAP_DEFAULT_VIEW values must be numbers") from None
        if len(numbers) == 2:
            numbers.append(DEFAULT_VIEW_ZOOM)
        return tuple(numbers)

    @field_validator("default_view")
    @classmethod
    def validate_default_view(
        cls, value: tuple[float, float, float] | None
    ) -> tuple[float, float, float] | None:
        """Coordinate and zoom ranges MapLibre accepts."""
        if value is None:
            return None
        lat, lng, zoom = value
        if not (-90 <= lat <= 90) or not (-180 <= lng <= 180) or not (0 <= zoom <= 22):
            raise ValueError(
                "MAP_DEFAULT_VIEW: latitude must be in [-90, 90], longitude in "
                "[-180, 180] and zoom in [0, 22]"
            )
        return value

    @model_validator(mode="after")
    def merge_legacy_map_fields(self) -> "MapSettings":
        """Take the MAP_HOME_* names, then require both coordinates or neither."""
        self._merge_legacy_fields()
        if (self.server_latitude is None) != (self.server_longitude is None):
            raise ValueError("MAP_SERVER_LATITUDE and MAP_SERVER_LONGITUDE must be set together")
        return self


class CrowdSecSettings(BaseSettings):
    """CrowdSec Local API integration settings.

    The integration is enabled when ``lapi_url`` and ``bouncer_api_key`` are
    set. The bouncer API key enables read-only decision access; machine
    credentials additionally enable ban/unban actions.
    """

    model_config = SettingsConfigDict(env_prefix="CROWDSEC_", env_file=_env_file(), extra="ignore")

    lapi_url: str | None = Field(
        default=None,
        description="CrowdSec Local API base URL, e.g. http://crowdsec:8080",
    )
    bouncer_api_key: SecretStr | None = Field(
        default=None,
        description="Bouncer API key (cscli bouncers add geometrikks) - read access",
    )
    machine_id: str | None = Field(
        default=None,
        description="Machine ID (cscli machines add) - enables ban/unban",
    )
    machine_password: SecretStr | None = Field(
        default=None,
        description="Machine password - enables ban/unban",
    )
    default_ban_duration: str = Field(
        default="4h",
        description="Default duration for manual bans (Go duration string)",
    )
    request_timeout: float = Field(
        default=10.0,
        description="LAPI request timeout in seconds",
        json_schema_extra=ADVANCED_FIELD,
    )
    verify_tls: bool = Field(default=True, description="Verify TLS when LAPI uses https")
    stream_poll_interval: float = Field(
        default=15.0,
        gt=0,
        description="Seconds between decision-stream polls, which keep the banned-IP list and the live ban/unban updates current",
        json_schema_extra=ADVANCED_FIELD,
    )

    @property
    def enabled(self) -> bool:
        """Read access is available: LAPI URL and bouncer key are both set."""
        return self.lapi_url is not None and self.bouncer_api_key is not None

    @property
    def write_enabled(self) -> bool:
        """Ban/unban is available: read access plus machine credentials."""
        return self.enabled and self.machine_id is not None and self.machine_password is not None

    @model_validator(mode="after")
    def validate_machine_credential_pair(self) -> "CrowdSecSettings":
        """Require both machine credentials or neither.

        Half-configured write credentials should fail at startup, not at the
        first ban attempt.
        """
        if (self.machine_id is None) != (self.machine_password is None):
            raise ValueError(
                "CROWDSEC_MACHINE_ID and CROWDSEC_MACHINE_PASSWORD must be set together"
            )
        return self


class DropSettings(BaseSettings):
    """Spamhaus DROP lists: networks and ASNs that only carry abuse."""

    model_config = SettingsConfigDict(env_prefix="DROP_", env_file=_env_file(), extra="ignore")

    enabled: bool = Field(
        default=True,
        description=(
            "Download the Spamhaus DROP lists from www.spamhaus.org every "
            "DROP_REFRESH_HOURS and mark traffic from listed networks in the UI. "
            "Needs the scheduler. Set to false to stop the downloads and hide "
            "every DROP element."
        ),
    )
    refresh_hours: int = Field(
        default=24,
        ge=1,
        description=(
            "Hours between DROP list downloads. A list is never fetched "
            "again within an hour of its last attempt, whatever this is set to."
        ),
        json_schema_extra=ADVANCED_FIELD,
    )


class AbuseIpdbSettings(BaseSettings):
    """AbuseIPDB integration: IP checks and, separately, abuse reports."""

    model_config = SettingsConfigDict(env_prefix="ABUSEIPDB_", env_file=_env_file(), extra="ignore")

    api_key: SecretStr | None = Field(
        default=None,
        description=(
            "AbuseIPDB API key. Setting it lets GeoMetrikks check IPs against "
            "api.abuseipdb.com. Opening a public IP in the inspector sends it to AbuseIPDB "
            "and uses one daily check. Opening the same IP again within 15 minutes spends "
            "none, unless the server restarted or checked 512 other IPs in between."
        ),
    )
    reporting_enabled: bool = Field(
        default=False,
        description=(
            "Allow reporting IPs to AbuseIPDB from the UI. A report sends the IP, "
            "your comment, the categories and the attack time to AbuseIPDB, where "
            "they are public. Needs ABUSEIPDB_API_KEY."
        ),
    )
    blacklist_enabled: bool = Field(
        default=False,
        description=(
            "Download AbuseIPDB's blacklist from api.abuseipdb.com every "
            "ABUSEIPDB_BLACKLIST_REFRESH_HOURS, or read ABUSEIPDB_BLACKLIST_FILE, and mark listed IPs in the UI. "
            "The request sends your key and no IPs. Needs the scheduler and either ABUSEIPDB_API_KEY "
            "or ABUSEIPDB_BLACKLIST_FILE. The list is for your own use. AbuseIPDB forbids republishing "
            "it, and free plans can't be used commercially."
        ),
    )
    blacklist_file: Path | None = Field(
        default=None,
        description=(
            "Read the blacklist from this file instead of downloading it, for a list you "
            "already download some other way. It takes AbuseIPDB's JSON answer as saved, "
            "or one IP per line. GeoMetrikks checks the file every 5 minutes and needs no "
            "API key for it. Needs ABUSEIPDB_BLACKLIST_ENABLED=true."
        ),
    )
    blacklist_refresh_hours: int = Field(
        default=24,
        ge=6,
        le=36,
        description=(
            "Hours between blacklist downloads, from 6 to 36. The list is never fetched "
            "again within 5 hours of the last attempt, since free plans get 5 calls a day. "
            "If downloads keep failing, a list more than 72 hours old is no longer shown. "
            "Not used with ABUSEIPDB_BLACKLIST_FILE."
        ),
        json_schema_extra=ADVANCED_FIELD,
    )
    request_timeout: float = Field(
        default=10.0,
        gt=0,
        description="AbuseIPDB request timeout in seconds",
        json_schema_extra=ADVANCED_FIELD,
    )

    @field_validator("api_key", "blacklist_file", mode="before")
    @classmethod
    def blank_reads_as_unset(cls, value: object) -> object:
        """Strip the value, so ``ABUSEIPDB_API_KEY=`` in a compose file reads as unset."""
        if isinstance(value, str):
            value = value.strip()
            return value or None
        return value

    @property
    def enabled(self) -> bool:
        """IP checks are available: an API key is set."""
        return self.api_key is not None

    @model_validator(mode="after")
    def validate_reporting_has_key(self) -> "AbuseIpdbSettings":
        """Fail at startup, not at the first report."""
        if self.reporting_enabled and self.api_key is None:
            raise ValueError("ABUSEIPDB_REPORTING_ENABLED requires ABUSEIPDB_API_KEY")
        return self

    @model_validator(mode="after")
    def validate_blacklist_has_key(self) -> "AbuseIpdbSettings":
        """Fail at startup, not at the first download."""
        if self.blacklist_enabled and self.api_key is None and self.blacklist_file is None:
            raise ValueError("ABUSEIPDB_BLACKLIST_ENABLED requires ABUSEIPDB_API_KEY or ABUSEIPDB_BLACKLIST_FILE")
        return self


class OidcSettings(BaseSettings):
    """OpenID Connect login against one identity provider.

    Enabled when issuer, client id, client secret and redirect URI are all
    set. Rules that also involve the APP_ auth fields live on Settings.
    """

    model_config = SettingsConfigDict(env_prefix="OIDC_", env_file=_env_file(), extra="ignore")

    issuer: str | None = Field(
        default=None,
        description=(
            "Issuer URL of the identity provider, e.g. https://auth.example.com. "
            "Discovery is read from {issuer}/.well-known/openid-configuration "
            "and the issuer it names must match this value apart from a trailing "
            "slash. The ID token's iss claim must equal that discovered issuer. "
            "Must be https unless the host is localhost or a loopback IP address, "
            "and must not carry credentials, a query string or a fragment, or "
            "startup fails."
        ),
    )
    client_id: str | None = Field(
        default=None, description="Client id registered at the identity provider."
    )
    client_secret: SecretStr | None = Field(
        default=None, description="Client secret registered at the identity provider."
    )
    redirect_uri: str | None = Field(
        default=None,
        description=(
            "The exact callback URL registered at the identity provider: the "
            f"public https address of this app plus {OIDC_CALLBACK_PATH}. "
            "Plain http works only on localhost or a loopback IP address, and "
            "credentials, a query string or a fragment in the URI stop startup. "
            "An https URI also needs APP_SESSION_SECURE=true, or startup fails."
        ),
    )
    allowed_users: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            "People allowed to sign in, each a verified email address or a "
            "subject identifier. One value, comma-separated values, or a JSON "
            "list. At least one of OIDC_ALLOWED_USERS and OIDC_ALLOWED_GROUPS "
            "is required."
        ),
    )
    allowed_groups: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            "Groups allowed to sign in; membership in any one is enough. Same "
            "formats as OIDC_ALLOWED_USERS."
        ),
    )
    groups_claim: str = Field(
        default="groups",
        description=(
            "Claim that carries group membership, read from the ID token and "
            "the userinfo endpoint."
        ),
    )
    scopes: str = Field(
        default="openid profile email groups",
        description="Space-separated scopes requested at login. Must include openid.",
    )
    provider_name: str = Field(
        default="SSO", description='Label on the login button: "Sign in with {name}".'
    )
    logout_idp: bool = Field(
        default=False,
        description=(
            "On logout, also end the identity provider session when discovery "
            "advertises an end_session_endpoint. Register {app origin}/signed-out "
            "as the post-logout redirect URI before enabling it. When the endpoint "
            "is absent, logout still clears the GeoMetrikks session but cannot end "
            "the provider session."
        ),
    )
    ca_bundle: Path | None = Field(
        default=None,
        description=(
            "PEM file with the CA that signed the identity provider's "
            "certificate, for providers behind an internal CA. There is no "
            "switch to turn verification off."
        ),
    )

    @field_validator("allowed_users", "allowed_groups", mode="before")
    @classmethod
    def parse_lists(cls, value: object) -> object:
        """Accept one value, comma-separated values, or a JSON list."""
        return _parse_list(value)

    def _present(self) -> dict[str, bool]:
        return {
            "OIDC_ISSUER": bool(self.issuer),
            "OIDC_CLIENT_ID": bool(self.client_id),
            "OIDC_CLIENT_SECRET": (
                self.client_secret is not None and bool(self.client_secret.get_secret_value())
            ),
            "OIDC_REDIRECT_URI": bool(self.redirect_uri),
        }

    @property
    def enabled(self) -> bool:
        """Issuer, client id, client secret and redirect URI are all set."""
        return all(self._present().values())

    @property
    def scope_list(self) -> list[str]:
        return self.scopes.split()

    @property
    def redirect_origin(self) -> str:
        parts = urlsplit(self.redirect_uri or "")
        return f"{parts.scheme}://{parts.netloc}"

    @property
    def signed_out_url(self) -> str:
        """Where the identity provider sends the browser after ending its session."""
        return f"{self.redirect_origin}/signed-out"

    @property
    def redirect_is_http(self) -> bool:
        """True only for a loopback redirect: validation rejects http anywhere else."""
        return urlsplit(self.redirect_uri or "").scheme == "http"

    @model_validator(mode="after")
    def validate_configuration(self) -> "OidcSettings":
        """Fail at startup on partial or unsafe configuration."""
        present = self._present()
        if not any(present.values()):
            return self
        missing = [name for name, ok in present.items() if not ok]
        if missing:
            raise ValueError(
                "OIDC login needs OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET "
                "and OIDC_REDIRECT_URI; missing: " + ", ".join(missing)
            )
        issuer, redirect_uri = self.issuer or "", self.redirect_uri or ""
        validate_https_url(issuer, name="OIDC_ISSUER")
        parts = validate_https_url(redirect_uri, name="OIDC_REDIRECT_URI")
        if parts.path != OIDC_CALLBACK_PATH:
            raise ValueError(
                f"OIDC_REDIRECT_URI must end in {OIDC_CALLBACK_PATH}, e.g. "
                f"https://geo.example.com{OIDC_CALLBACK_PATH}; got {redirect_uri!r}"
            )
        if not self.allowed_users and not self.allowed_groups:
            raise ValueError(
                "Set OIDC_ALLOWED_USERS and/or OIDC_ALLOWED_GROUPS: without an allow "
                "list anyone the identity provider authenticates could sign in"
            )
        if "openid" not in self.scope_list:
            raise ValueError("OIDC_SCOPES must include openid")
        if self.ca_bundle is not None:
            if not self.ca_bundle.is_file():
                raise ValueError(f"OIDC_CA_BUNDLE does not exist or is not a file: {self.ca_bundle}")
            try:
                with open(self.ca_bundle, "rb"):
                    pass
            except OSError as exc:
                # Otherwise an unreadable file fails later in create_app as an
                # ssl error that does not name the setting.
                raise ValueError(f"OIDC_CA_BUNDLE is not readable: {self.ca_bundle}: {exc}") from exc
        return self


class ViteSettings(BaseSettings):
    """Vite server configuration settings."""

    model_config = SettingsConfigDict(env_prefix="VITE_", env_file=_env_file(), extra="ignore")

    dev_mode: bool = Field(
        default=False,
        description="Start vite development server."
    )
    use_server_lifespan: bool = Field(
        default=True,
        description="Auto start and stop vite processes when running in development mode."
    )
    host: str = Field(
        default="0.0.0.0",
        description="The host the vite process will listen on. Defaults to 0.0.0.0."
    )
    port: int = Field(
        default=5173,
        description="The port to start vite on. Default is 5173."
    )
    http2: bool = Field(
        default=True,
        description="Enable HTTP/2 for the Vite development server."
    )


class AppSettings(BaseSettings):
    """Application-level settings."""

    model_config = SettingsConfigDict(env_prefix="APP_", env_file=_env_file(), extra="ignore")

    mode: Literal["full", "agent"] = Field(
        default="full",
        description=(
            "Either full, which runs everything, or agent, which only tails logs "
            "into the head's database and serves the two health routes, /health "
            "and /health/ready."
        ),
    )
    proxy_advisory: bool = Field(
        default=True,
        description=(
            "Warn on Settings > Status when most recent traffic for a tailed "
            "file comes from CDN or private peer addresses, meaning the proxy "
            "logs its upstream instead of the visitor. CDN findings for "
            "agent-tailed sources are scanned from the database on the head "
            "every 5 minutes. Set to false when the traffic mix is deliberate "
            "(Tailscale-only access, a CDN you front on purpose)."
        ),
    )
    update_check: bool = Field(
        default=True,
        description=(
            "Check GitHub Releases every 12 hours for a newer GeoMetrikks "
            "release and mention it on the About page. The request goes to "
            "api.github.com and carries no information about this instance. "
            "Set to false for an offline install or if you don't want the "
            "app to contact GitHub."
        ),
    )
    instance_name: str | None = Field(
        default=None,
        description=(
            "Name this instance goes by on Settings > Agents, where the head "
            "lists every instance that reports in. Unset, agents show as "
            '"agent" and the head as "head". Set it on every agent. Two '
            "unnamed agents share one name and overwrite each other's status. "
            "Up to 255 characters, no slashes, no control characters, and "
            'not "." or "..".'
        ),
    )

    @field_validator("instance_name")
    @classmethod
    def validate_instance_name(cls, value: str | None) -> str | None:
        """Strip whitespace; blank means unset; reject names the API cannot route."""
        if value is None:
            return None
        stripped = value.strip()
        if not stripped:
            return None
        if "/" in stripped:
            raise ValueError("APP_INSTANCE_NAME must not contain '/'")
        if stripped in {".", ".."}:
            raise ValueError("APP_INSTANCE_NAME must not be '.' or '..'")
        if any(unicodedata.category(character) == "Cc" for character in stripped):
            raise ValueError("APP_INSTANCE_NAME must not contain control characters")
        if len(stripped) > 255:
            raise ValueError("APP_INSTANCE_NAME must be at most 255 characters")
        return stripped


class Settings(BaseSettings):
    """Main application settings.
    
    This class aggregates all configuration sections and provides
    a single point of access for application configuration.
    
    Configuration precedence (highest to lowest):
    1. Environment variables
    2. .env file
    3. Default values
    
    Example .env file:
        APP_ADMIN_PASSWORD=change-me
        GEOIP_DB_PATH=data/GeoLite2-City.mmdb
    """

    model_config = SettingsConfigDict(
        env_prefix="APP_",
        env_file=_env_file(),
        env_file_encoding="utf-8",
        case_sensitive=False,
        extra="ignore",
    )

    debug: bool = Field(
        default=False,
        description=(
            "Puts the traceback in error responses and logs 401, 404 and 503 "
            "errors with one. Never in production."
        ),
        json_schema_extra=DEVELOPER_FIELD,
    )
    environment: Literal["development", "staging", "production"] = Field(
        default="production",
        description=(
            "Shown on Settings > About. DB_DROP_ON_STARTUP runs only when this "
            "is development."
        ),
        json_schema_extra=DEVELOPER_FIELD,
    )
    runtime: Literal["host", "container"] = Field(
        default="host",
        description="Execution runtime; container images set this to container.",
        json_schema_extra=DEVELOPER_FIELD,
    )
    image_tag: str | None = Field(
        default=None,
        description="Container image tag, set at image build time.",
        json_schema_extra=DEVELOPER_FIELD,
    )

    # Authentication (single admin user; see Phase 1c design)
    auth_disabled: bool = Field(
        default=False,
        description=(
            "Disable the built-in login and sessions. Anyone who reaches the port "
            "can then use every API action, so set true only behind a reverse proxy "
            "that authenticates every request, such as one guarded by Authelia. "
            "Setting it together with OIDC_ISSUER, OIDC_CLIENT_ID, OIDC_CLIENT_SECRET "
            "and OIDC_REDIRECT_URI stops startup."
        ),
    )
    admin_user: str = Field(default="admin", description="Admin login username")
    admin_password: SecretStr | None = Field(
        default=None,
        description=(
            "Admin login password (required unless APP_AUTH_DISABLED=true or "
            "OpenID Connect (OIDC_*) is configured)"
        ),
    )
    session_secure: bool = Field(
        default=False,
        description=(
            "Mark the session cookie Secure so browsers only send it over "
            "HTTPS. OpenID Connect with an https OIDC_REDIRECT_URI needs it, or "
            "startup fails. Recommended behind any TLS reverse proxy."
        ),
    )
    session_max_age_days: int = Field(
        default=7,
        ge=1,
        le=400,
        description=(
            "How many days a login lasts before the user has to sign in again. "
            "Each login keeps the lifetime it started with, so a change only "
            "applies to logins made after it. Raise it for an unattended wall "
            "screen. 400 is the longest cookie lifetime browsers accept."
        ),
    )
    trusted_proxies: Annotated[list[str], NoDecode] = Field(
        default_factory=list,
        description=(
            "Reverse-proxy IPs/CIDRs allowed to supply X-Forwarded-For. The "
            "login log, the OIDC login lines, an API key's last-used-from IP and "
            "the api_key_rejected, api_key_created and api_key_revoked log lines "
            "record the client IP resolved through it, and the Exclude your IP "
            "filter on the log pages looks up your address through it. The list "
            "must cover the proxy that connects to the app. With Docker, that is "
            "the subnet of the network the proxy and GeoMetrikks share, and CDN "
            "ranges go next to it, not instead of it. Env accepts one value, "
            "comma-separated values, or a JSON list. Default is empty. When it is "
            "empty or misses the connecting proxy, forwarded headers are ignored, "
            "the app records the proxy's address, and the filter shows Needs "
            "APP_TRUSTED_PROXIES."
        ),
    )

    @property
    def name(self) -> str:
        return "GeoMetrikks API"

    @property
    def description(self) -> str:
        return "Real-time GeoIP lookups and traffic analytics API"

    @property
    def version(self) -> str:
        """The installed package version."""
        return get_installed_version()

    @field_validator("trusted_proxies", mode="before")
    @classmethod
    def parse_trusted_proxies(cls, value: object) -> object:
        """Accept one value, comma-separated values, or a JSON list."""
        return _parse_list(value)

    @field_validator("trusted_proxies")
    @classmethod
    def validate_trusted_proxies(cls, value: list[str]) -> list[str]:
        """Fail at startup on entries that are not an IP or CIDR."""
        for entry in value:
            try:
                ip_network(entry, strict=False)
            except ValueError as exc:
                raise ValueError(
                    f"APP_TRUSTED_PROXIES entry {entry!r} is not an IP address or CIDR"
                ) from exc
        return value

    # Sub-configurations
    app: AppSettings = Field(default_factory=AppSettings)
    database: DatabaseSettings = Field(default_factory=DatabaseSettings)
    geoip: GeoIPSettings = Field(default_factory=GeoIPSettings)
    log: LogSettings = Field(default_factory=LogSettings)
    logparser: LogParserSettings = Field(default_factory=LogParserSettings)
    loki: LokiSettings = Field(default_factory=LokiSettings)
    analytics: AnalyticsSettings = Field(default_factory=AnalyticsSettings)
    scheduler: SchedulerSettings = Field(default_factory=SchedulerSettings)
    map: MapSettings = Field(default_factory=MapSettings)
    crowdsec: CrowdSecSettings = Field(default_factory=CrowdSecSettings)
    drop: DropSettings = Field(default_factory=DropSettings)
    abuseipdb: AbuseIpdbSettings = Field(default_factory=AbuseIpdbSettings)
    oidc: OidcSettings = Field(default_factory=OidcSettings)
    vite: ViteSettings = Field(default_factory=ViteSettings)

    @model_validator(mode="after")
    def validate_agent_tails_something(self) -> "Settings":
        """An agent with access tailing off and no error logs is a no-op process."""
        if (
            self.app.mode == "agent"
            and not self.logparser.enabled
            and not self.error_logs_enabled
        ):
            raise ValueError(
                "APP_MODE=agent requires LOGPARSER_ENABLED=true, "
                "LOGPARSER_ERROR_LOG_PATHS or LOKI_ERROR_LOG_QUERIES: "
                "an agent that tails nothing does nothing"
            )
        return self

    def _loki_error_log_default_server_name(self) -> tuple[str, str]:
        """Default server name for Loki error queries and the env var that supplied it."""
        if self.loki.queries and len(self.loki.server_names) == 1:
            return self.loki.server_names[0], "LOKI_SERVER_NAMES"
        return self.logparser.server_name[0], "LOGPARSER_SERVER_NAME"

    @model_validator(mode="after")
    def validate_loki_error_log_server_names(self) -> "Settings":
        """Reject resolved Loki error server names longer than the error_logs.server column."""
        if not self.loki.error_log_queries or self.loki.error_log_server_names:
            return self
        default_server, default_env = self._loki_error_log_default_server_name()
        _validate_error_log_server_name_lengths([default_server], default_env)
        return self

    def error_log_source_configs(self) -> list[ErrorLogSourceConfig]:
        """Every configured error log source across file and remote transports."""
        if not self.error_logs_enabled:
            return []
        logparser = self.logparser
        loki = self.loki
        default_zone, _ = self.error_log_timezone_default()
        configs = [
            ErrorLogSourceConfig(
                kind="file",
                name=str(path),
                log_format=log_format,
                zone_name=zone_name,
                server_name=server_name,
            )
            for path, log_format, zone_name, server_name in zip(
                logparser.error_log_paths,
                logparser.resolved_error_log_formats(),
                logparser.resolved_error_log_timezones(default_zone),
                logparser.resolved_error_log_server_names(),
                strict=True,
            )
        ]
        if loki.error_log_queries:
            default_server, _ = self._loki_error_log_default_server_name()
            configs.extend(
                ErrorLogSourceConfig(
                    kind="loki",
                    name=query,
                    log_format=log_format,
                    zone_name=zone_name,
                    server_name=server_name,
                )
                for query, log_format, zone_name, server_name in zip(
                    loki.error_log_queries,
                    loki.resolved_error_log_formats(),
                    loki.resolved_error_log_timezones(default_zone),
                    loki.resolved_error_log_server_names(default_server),
                    strict=True,
                )
            )
        return configs

    @property
    def error_logs_enabled(self) -> bool:
        """True when this instance reads at least one error log source."""
        return self.logparser.error_logs_enabled or self.loki.error_logs_enabled

    def _needs_error_log_timezone(self) -> bool:
        return (
            self.logparser._needs_error_log_timezone()
            or self.loki._needs_error_log_timezone()
        )

    def error_log_timezone_default(self) -> tuple[str, str | None]:
        """Default IANA zone and invalid-TZ warning across all configured error log sources."""
        return _error_log_timezone_default(self._needs_error_log_timezone())

    def error_log_timezone_unset(self) -> bool:
        """Whether any configured local-time error log falls back to UTC because ``TZ`` is unset."""
        return _error_log_timezone_unset(self._needs_error_log_timezone())

    @model_validator(mode="after")
    def validate_loki_replaces_the_default_file(self) -> "Settings":
        """With Loki configured and LOGPARSER_LOG_PATHS untouched, tail no file.

        Without this a Loki-only install waits on /var/log/access/access.log
        forever and reports "log file missing". Setting both reads files and
        Loki side by side.
        """
        if self.loki.queries and "log_paths" not in self.logparser.model_fields_set:
            self.logparser.log_paths = []
        return self

    def access_server_names(self) -> list[str]:
        """Every server name configured for access sources: files first, then Loki, no duplicates."""
        default = self.logparser.server_name[0]
        server_names = (
            self.logparser.resolved_server_names()
            + self.loki.resolved_server_names(default)
        )
        return list(dict.fromkeys(server_names))

    def ingest_server_names(self) -> list[str]:
        """Every server name an active source stamps: access files, Loki, then error logs, no duplicates."""
        server_names = self.access_server_names() if self.logparser.enabled else []
        server_names.extend(source.server_name for source in self.error_log_source_configs())
        return list(dict.fromkeys(server_names))

    def legacy_env_names_in_use(self) -> list[LegacyEnvName]:
        """Old env var names this process read, each with its replacement."""
        return (
            self.logparser.legacy_env_names_in_use()
            + self.map.legacy_env_names_in_use()
        )

    @property
    def session_max_age_seconds(self) -> int:
        return self.session_max_age_days * 86400

    @property
    def password_login_enabled(self) -> bool:
        """APP_ADMIN_PASSWORD is set and non-empty."""
        return self.admin_password is not None and bool(self.admin_password.get_secret_value())

    @model_validator(mode="after")
    def validate_oidc_against_app_auth(self) -> "Settings":
        """OIDC contradicts APP_AUTH_DISABLED and needs a Secure cookie over https."""
        if not self.oidc.enabled:
            return self
        if self.auth_disabled:
            raise ValueError(
                "APP_AUTH_DISABLED=true and OIDC_* settings contradict each other: remove one"
            )
        if not self.session_secure and not self.oidc.redirect_is_http:
            raise ValueError(
                "OIDC_REDIRECT_URI is served over https; set APP_SESSION_SECURE=true so "
                "the session cookie is only ever sent over https"
            )
        return self

    @property
    def is_agent(self) -> bool:
        """Check if running in agent mode."""
        return self.app.mode == "agent"

    @property
    def resolved_instance_name(self) -> str:
        """The configured APP_INSTANCE_NAME, else agent or head by mode."""
        if self.app.instance_name is not None:
            return self.app.instance_name
        return "agent" if self.is_agent else "head"

    @property
    def instance_name_source(self) -> Literal["configured", "fallback"]:
        """Whether resolved_instance_name came from APP_INSTANCE_NAME."""
        return "configured" if self.app.instance_name is not None else "fallback"

    @property
    def is_production(self) -> bool:
        """Check if running in production environment."""
        return self.environment == "production"

    @property
    def is_development(self) -> bool:
        """Check if running in development environment."""
        return self.environment == "development"


@lru_cache
def get_settings() -> Settings:
    """Get cached settings instance.
    
    This function is cached to ensure we only parse configuration once.
    Use this function throughout the application to access settings.
    
    Returns:
        Settings: Application settings instance
    """
    return Settings()
