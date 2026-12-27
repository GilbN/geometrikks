from datetime import UTC, datetime

from advanced_alchemy import base
from advanced_alchemy.types import DateTimeUTC
from geoalchemy2 import Geography
from litestar.dto import dto_field
from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    Float,
    ForeignKey,
    Index,
    Integer,
    String,
    UniqueConstraint,
)
from sqlalchemy.dialects import postgresql
from sqlalchemy.orm import Mapped, mapped_column, relationship

from geometrikks.domain.geo.utils import WGS84_SRID


class GeoLocation(base.BigIntAuditBase):
    """Normalized geo-location data to avoid duplication.

    Stores unique combinations of geographic coordinates and location metadata.
    Referenced by GeoEvent to minimize data redundancy.
    """

    __tablename__ = "geo_locations"

    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)

    # Geohash for spatial queries (unique constraint provides the index)
    geohash: Mapped[str] = mapped_column(String(12), nullable=False)

    # PostGIS geography for spatial queries
    geographic_point: Mapped[str] = mapped_column(
        Geography(geometry_type="POINT", srid=WGS84_SRID), nullable=False
    )

    country_code: Mapped[str] = mapped_column(String(2), nullable=False, index=True)
    country_name: Mapped[str] = mapped_column(String(100), nullable=False)

    state: Mapped[str | None] = mapped_column(String(100))
    state_code: Mapped[str | None] = mapped_column(String(10))

    city: Mapped[str | None] = mapped_column(String(100))
    postal_code: Mapped[str | None] = mapped_column(String(20))

    timezone: Mapped[str | None] = mapped_column(String(50))

    # Track when this location was last accessed
    last_hit: Mapped[datetime | None] = mapped_column(
        DateTimeUTC(timezone=True),
        nullable=True,
        index=True,
        comment="Timestamp of the most recent access to this location"
    )

    geo_events: Mapped[list["GeoEvent"]] = relationship(
        "GeoEvent", back_populates="location"
    )

    # Unique constraint on geohash to prevent duplicates
    # Note: geographic_point already has a GiST spatial index via Geography(spatial_index=True) default
    __table_args__ = (
        UniqueConstraint("geohash", name="uq_geohash"),
        Index("ix_geo_locations_country_city", "country_code", "city"),
        Index("ix_geo_locations_coordinates", "latitude", "longitude"),
    )

    def __repr__(self) -> str:
        return f"<GeoLocation(id={self.id}, geohash={self.geohash}, country={self.country_code}, city={self.city})>"


class GeoEvent(base.BigIntBase):
    """Geo-location tracking events.

    High-volume time-series data tracking IP addresses and their geographic locations.
    """

    __tablename__ = "geo_events"

    timestamp: Mapped[datetime] = mapped_column(
        DateTimeUTC(timezone=True),
        nullable=False,
        default=lambda: datetime.now(UTC),
        index=True,
        info=dto_field("read-only")
    )

    # IP address that triggered the event
    ip_address: Mapped[str] = mapped_column(postgresql.INET, nullable=False, index=True, info=dto_field("read-only"))

    # The GeoMetrikks server that recorded the event, never the request's Host header
    server: Mapped[str] = mapped_column(String(255), nullable=False, index=True, info=dto_field("read-only"))

    # Foreign key to normalized geo location
    location_id: Mapped[int] = mapped_column(
        BigInteger,
        ForeignKey(GeoLocation.id, ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    accuracy_radius_km: Mapped[int | None] = mapped_column(Integer, info=dto_field("read-only"))

    # Optional enrichment from GeoLite2-ASN; NULL when the database is
    # missing or the IP is not in it. Same types as access_logs.
    autonomous_system_number: Mapped[int | None] = mapped_column(
        BigInteger, nullable=True, info=dto_field("read-only")
    )
    autonomous_system_organization: Mapped[str | None] = mapped_column(
        String(255), nullable=True, info=dto_field("read-only")
    )

    # Relationships
    location: Mapped["GeoLocation"] = relationship(
        "GeoLocation", back_populates="geo_events", lazy="selectin"
    )

    # Indexes optimized for TimescaleDB hypertable
    # Note: Aggregation queries (count by location/ip) use continuous aggregate instead of indexes
    __table_args__ = (
        Index("ix_geo_events_timestamp_desc", "timestamp", postgresql_using="brin"),
        Index("ix_geo_events_location_timestamp", "location_id", timestamp.desc()),
        Index("ix_geo_events_ip_timestamp", "ip_address", timestamp.desc()),
        Index("ix_geo_events_asn", "autonomous_system_number"),
    )

    def __repr__(self) -> str:
        return f"<GeoEvent(id={self.id}, ip={self.ip_address}, timestamp={self.timestamp})>"


class ServerLocation(base.BigIntAuditBase):
    """Current location of one server.

    Agents upsert source="auto" rows from their own public-IP detection;
    the head reconciles MAP_SERVER_LOCATIONS into source="override" rows.
    Current state only, no history (a moved server just gets new
    coordinates)."""

    __tablename__ = "server_locations"
    # Renders as ck_server_locations_source via the naming convention; backs
    # the auto/override Literal on the wire with DB-level enforcement.
    __table_args__ = (CheckConstraint("source IN ('auto', 'override')", name="source"),)

    server: Mapped[str] = mapped_column(String(255), nullable=False, unique=True)
    latitude: Mapped[float] = mapped_column(Float, nullable=False)
    longitude: Mapped[float] = mapped_column(Float, nullable=False)
    source: Mapped[str] = mapped_column(String(16), nullable=False)
    detected_at: Mapped[datetime | None] = mapped_column(DateTimeUTC(timezone=True), nullable=True)

    def __repr__(self) -> str:
        return f"<ServerLocation {self.server} ({self.latitude}, {self.longitude}) {self.source}>"
