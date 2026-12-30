"""GeoIP providers, editions and the public feed registry."""

from dataclasses import dataclass
from pathlib import Path
from typing import Literal

from geoip2.database import Reader

ALLOWED_GEOIP_LOCALES = ["de", "en", "es", "fr", "ja", "pt-BR", "ru", "zh-CN"]
GEOIP_LOCALES_DEFAULT = ["en"]
CITY_DATABASE_TYPE = "City"
ASN_DATABASE_TYPE = "GeoLite2-ASN"

type Provider = Literal["maxmind", "ip2location"]
type Source = Literal["direct", "local", "releases"]


@dataclass(frozen=True)
class Edition:
    key: Literal["city", "asn"]
    filename: str
    asset: str
    database_type: str


@dataclass(frozen=True)
class ProviderSpec:
    provider: Provider
    label: str
    layout: Literal["zip", "tar.gz"]
    city: Edition
    asn: Edition


MAXMIND = ProviderSpec(
    "maxmind", "MaxMind", "tar.gz",
    Edition("city", "GeoLite2-City.mmdb", "GeoLite2-City.tar.gz", "GeoLite2-City"),
    Edition("asn", "GeoLite2-ASN.mmdb", "GeoLite2-ASN.tar.gz", ASN_DATABASE_TYPE),
)
IP2LOCATION = ProviderSpec(
    "ip2location", "IP2Location", "zip",
    Edition("city", "IP2LOCATION-LITE-DB11.MMDB", "IP2LOCATION-LITE-DB11.MMDB.ZIP", "GeoLite2-City"),
    Edition("asn", "IP2LOCATION-LITE-ASN.MMDB", "IP2LOCATION-LITE-ASN.MMDB.ZIP", ASN_DATABASE_TYPE),
)
PROVIDERS = {spec.provider: spec for spec in (MAXMIND, IP2LOCATION)}
# Enable a feed only after verifying its first public release and notices.
RELEASE_PROVIDERS = {IP2LOCATION.provider: IP2LOCATION}


def same_target(first: Path, second: Path) -> bool:
    """Whether both paths lead to one file, also through a symlink, ".." or a second mount."""
    if first.resolve() == second.resolve():
        return True
    try:
        # The parents too, because neither file has to exist before the first download.
        if first.name == second.name and first.parent.samefile(second.parent):
            return True
        return first.samefile(second)
    except OSError:
        # An inaccessible mount must not block startup or the other edition.
        return False


def matches_edition(database_type: str, expected: str, provider: Provider, ip_version: int | None) -> bool:
    if provider == "ip2location":
        edition = IP2LOCATION.city if expected == CITY_DATABASE_TYPE else IP2LOCATION.asn
        return database_type == edition.database_type and ip_version == 6
    return isinstance(database_type, str) and expected in database_type


def reader_matches(reader: Reader, expected: str, provider: Provider) -> bool:
    metadata = reader.metadata()
    return matches_edition(metadata.database_type, expected, provider, getattr(metadata, "ip_version", None))


def geo_text(value: str | None, width: int) -> str | None:
    if not value or value.strip() in ("", "-"):
        return None
    return value.replace("\x00", "\ufffd")[:width]


def country_code(value: str | None) -> str | None:
    return value if value and len(value) == 2 and value.isascii() and value.isalpha() else None


def valid_point(latitude: float | None, longitude: float | None, provider: Provider) -> bool:
    return (
        latitude is not None and longitude is not None and -90 <= latitude <= 90 and -180 <= longitude <= 180
        and not (provider == "ip2location" and latitude == longitude == 0)
    )
