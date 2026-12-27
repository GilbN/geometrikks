"""GeoLocation API endpoints."""
from __future__ import annotations

from ipaddress import IPv4Network, IPv6Network
from typing import Annotated, Literal, cast

from advanced_alchemy.extensions.litestar.providers import create_service_dependencies
from advanced_alchemy.filters import FilterTypes
from advanced_alchemy.service import OffsetPagination
from litestar import Controller, Request, delete, get
from litestar.di import NamedDependency, Provide
from litestar.openapi.datastructures import ResponseSpec
from litestar.params import PathParameter, QueryParameter, SkipValidation
from litestar.status_codes import HTTP_404_NOT_FOUND, HTTP_409_CONFLICT
from sqlalchemy.ext.asyncio import AsyncSession

from geometrikks.config.settings import Settings
from geometrikks.domain.geo.dtos import (
    DefaultServerLocationView,
    EmbeddedLocationDTO,
    GeoJSONFeature,
    GeoJSONFeatureCollection,
    GeoJSONFeatureProperties,
    GeoJSONFeatureStats,
    GeoJSONPointGeometry,
    GeoLocationDTO,
    GlobalTopIPsResponse,
    LocationTopIPsResponse,
    ServerLocationsResponse,
    ServerLocationView,
    TopCountriesResponse,
    TopCountryDTO,
    TopIPDTO,
    TrafficOriginsResponse,
)
from geometrikks.domain.geo.models import GeoLocation
from geometrikks.domain.geo.services import GeoLocationService
from geometrikks.domain.muted_ips.dependencies import provide_muted_networks
from geometrikks.lib.ip_filters import validate_ip_filter
from geometrikks.lib.pagination import LIMIT_OFFSET_KEY, limit_offset_provider
from geometrikks.lib.parameters import (
    GEO_WHOLE_BUCKETS_NOTE,
    AsnIn,
    AsnNotIn,
    CityFilter,
    CityNotIn,
    CountryCodeFilter,
    CountryCodeNotIn,
    FromTimestamp,
    IpAddressIn,
    IpAddressNotIn,
    ServerIn,
    ServerNotIn,
    ToTimestamp,
)
from geometrikks.lib.time import ensure_utc
from geometrikks.server import runtime
from geometrikks.server.exceptions import ErrorEnvelope
from geometrikks.server.logging import get_logger
from geometrikks.services.geoip.self_location import SelfLocation
from geometrikks.services.geoip.server_locations import (
    fetch_last_event_days,
    fetch_server_locations,
    remove_server_location,
)

logger = get_logger(__name__)

class GeoLocationController(Controller):
    """Geo-location endpoints for managing location data."""

    path = "/geo-locations"
    tags = ["Geo Locations"]
    return_dto = GeoLocationDTO

    dependencies = create_service_dependencies(
        GeoLocationService,
        key="geo_location_service",
        # No config here: constructing it needs Settings(), which must not run
        # at import time. The service provider falls back to the request-scoped
        # ``db_session`` dependency registered by SQLAlchemyInitPlugin.
        # Kept so the aggregate ``filters`` asks for the provider replaced
        # below, which caps pageSize.
        filters={"pagination_type": "limit_offset"},
    ) | {
        LIMIT_OFFSET_KEY: limit_offset_provider(default_size=10),
        "muted_networks": Provide(provide_muted_networks),
    }

    @get(
        "/",
        summary="List the stored locations",
        description=(
            "Returns every location GeoMetrikks has resolved, paged with `currentPage` and `pageSize`. It takes "
            "no time range or filters. Pass an item's `id` to "
            "`/api/v1/geo-locations/{location_id}/top-ips`."
        ),
    )
    async def list_geo_locations(
        self,
        geo_location_service: NamedDependency[GeoLocationService],
        filters: NamedDependency[SkipValidation[list[FilterTypes]]],
    ) -> OffsetPagination[GeoLocation]:
        """List all geo-locations with pagination."""
        results, total = await geo_location_service.get_many_and_count(*filters)
        return geo_location_service.to_schema(results, total, filters=filters)

    @get(
        "/traffic-origins",
        return_dto=None,
        summary="Preview the busiest traffic origins",
        description=(
            "Returns up to 16 map points and four countries by geo event count. The totals cover every "
            "location, including those outside the preview. Divide each country's event count by `events` "
            "for its share. With a nonempty mute filter, it counts retained raw events. "
            "Otherwise, ranges over 24 hours read the location aggregates, which "
            f"{GEO_WHOLE_BUCKETS_NOTE}."
        ),
    )
    async def get_traffic_origins(
        self,
        muted_networks: NamedDependency[SkipValidation[list[IPv4Network | IPv6Network] | None]],
        geo_location_service: NamedDependency[GeoLocationService],
        from_timestamp: FromTimestamp,
        to_timestamp: ToTimestamp,
    ) -> TrafficOriginsResponse:
        """Return one snapshot for the map preview and its country list."""
        origins = await geo_location_service.get_traffic_origins(
            ensure_utc(from_timestamp), ensure_utc(to_timestamp), muted_networks=muted_networks
        )
        return TrafficOriginsResponse(
            events=origins.events,
            countries=origins.countries,
            points=origins.points,
            top_countries=[TopCountryDTO(*country) for country in origins.top_countries],
        )

    @get(
        "/geojson",
        return_dto=None,
        summary="Get the locations with events as GeoJSON",
        description=(
            "Returns a GeoJSON FeatureCollection with one point per location that had events in the range, "
            "busiest first, and totals in `stats`. Ranges over 24 hours read the location aggregates, which "
            f"{GEO_WHOLE_BUCKETS_NOTE}. An IP or ASN filter reads the raw "
            "rows instead, which go back only ANALYTICS_RAW_RETENTION_DAYS days, 180 by default. A server "
            "filter does the same on a database whose location aggregates predate server tracking. "
            "`serverNotIn` routes the same way as `serverIn`."
        ),
    )
    async def get_geojson(
        self,
        geo_location_service: NamedDependency[GeoLocationService],
        muted_networks: NamedDependency[SkipValidation[list[IPv4Network | IPv6Network] | None]],
        from_timestamp: FromTimestamp,
        to_timestamp: ToTimestamp,
        country_code: CountryCodeFilter = None,
        city: CityFilter = None,
        ip_address_in: IpAddressIn = None,
        ip_address_not_in: IpAddressNotIn = None,
        server_in: ServerIn = None,
        asn_in: AsnIn = None,
        asn_not_in: AsnNotIn = None,
        country_code_not_in: CountryCodeNotIn = None,
        city_not_in: CityNotIn = None,
        server_not_in: ServerNotIn = None,
    ) -> GeoJSONFeatureCollection:
        """Get all locations with event counts as GeoJSON FeatureCollection.

        Returns a GeoJSON FeatureCollection where each feature represents a
        location with its coordinates and properties including the event count.
        An IP or ASN filter always forces a raw geo_events scan, bounded by
        raw retention. A server filter forces the raw scan only until the
        location CAGGs carry the server dimension (pre-upgrade or
        pollution-skipped installs); once they do, it reads the CAGGs.
        Args:
            from_datetime: Start datetime for filtering events.
            to_datetime: End datetime for filtering events.
        Returns:
            GeoJSONFeatureCollection containing locations and their event counts.
        """
        from_timestamp = ensure_utc(from_timestamp)
        to_timestamp = ensure_utc(to_timestamp)
        validate_ip_filter(ip_address_in)
        validate_ip_filter(ip_address_not_in)

        locations_with_counts = await geo_location_service.get_all_with_event_counts(
            from_timestamp, to_timestamp, country_codes=country_code, cities=city,
            ip_addresses=ip_address_in, ip_addresses_exclude=ip_address_not_in,
            servers=server_in, asns=asn_in, asns_exclude=asn_not_in,
            muted_networks=None if ip_address_in else muted_networks,
            country_codes_exclude=country_code_not_in, cities_exclude=city_not_in,
            servers_exclude=server_not_in,
        )
        
        events: int = sum(loc.event_count for loc in locations_with_counts)
        countries: int = len({loc.location.country_code for loc in locations_with_counts if loc.location.country_code})
        cities: int = len({loc.location.city for loc in locations_with_counts if loc.location.city})
        unique_locations: int = len(locations_with_counts)

        stats = GeoJSONFeatureStats(
            events=events,
            countries=countries,
            cities=cities,
            locations=unique_locations,
        )
        features = [
            GeoJSONFeature(
                type="Feature",
                geometry=GeoJSONPointGeometry(
                    type="Point",
                    coordinates=(loc.location.longitude, loc.location.latitude),
                ),
                properties=GeoJSONFeatureProperties(
                    id=loc.location.id,
                    geohash=loc.location.geohash,
                    country_code=loc.location.country_code,
                    country_name=loc.location.country_name,
                    state=loc.location.state,
                    state_code=loc.location.state_code,
                    city=loc.location.city,
                    postal_code=loc.location.postal_code,
                    timezone=loc.location.timezone,
                    event_count=loc.event_count,
                    last_hit=loc.location.last_hit,
                ),
            )
            for loc in locations_with_counts
        ]
        return GeoJSONFeatureCollection(type="FeatureCollection", features=features, stats=stats)

    @get(
        "/server-locations",
        return_dto=None,
        summary="Get the map location of every server",
        description=(
            "Returns the location recorded for each server, and this instance's own location in `default`. The "
            "map puts a server without a recorded location at `default`."
        ),
    )
    async def server_locations(
        self,
        request: Request,
        db_session: NamedDependency[AsyncSession],
        settings: NamedDependency[SkipValidation[Settings]],
    ) -> ServerLocationsResponse:
        """Merged server_locations rows plus this instance's own location as the default.

        The default mirrors read_settings's fallback. It is the self location
        resolved at startup, or the configured coordinates if resolution
        found nothing (geo-degraded or auto-detect disabled).
        """
        rows = await fetch_server_locations(db_session)
        last_days = await fetch_last_event_days(db_session) if rows else {}
        self_location: SelfLocation | None = runtime.get_self_location(request.app)
        if self_location is None and settings.map.server_latitude is not None and settings.map.server_longitude is not None:
            self_location = SelfLocation(
                latitude=settings.map.server_latitude,
                longitude=settings.map.server_longitude,
                source="configured",
            )
        return ServerLocationsResponse(
            locations=[
                ServerLocationView(
                    server=server_location.server,
                    latitude=server_location.latitude,
                    longitude=server_location.longitude,
                    source=cast(Literal["auto", "override"], server_location.source),
                    detected_at=server_location.detected_at.isoformat() if server_location.detected_at else None,
                    last_event_day=(
                        last_days[server_location.server].date().isoformat()
                        if server_location.server in last_days
                        else None
                    ),
                )
                for server_location in rows
            ],
            default=(
                DefaultServerLocationView(latitude=self_location.latitude, longitude=self_location.longitude)
                if self_location
                else None
            ),
        )

    @delete(
        "/server-locations/{server:str}",
        return_dto=None,
        summary="Remove a retired server's location",
        description=(
            "Deletes the auto-detected location of a server you no longer run and answers 204. If the server's "
            "instance still runs, it records the location again at its next location refresh. A location that "
            "MAP_SERVER_LOCATIONS pins gets a 409. Needs a Read/write API key or a browser session."
        ),
        responses={
            HTTP_404_NOT_FOUND: ResponseSpec(
                data_container=ErrorEnvelope, description="No location is recorded for this server."
            ),
            HTTP_409_CONFLICT: ResponseSpec(
                data_container=ErrorEnvelope,
                description="MAP_SERVER_LOCATIONS pins this location. Edit the setting instead.",
            ),
        },
    )
    async def delete_server_location(
        self,
        request: Request,
        db_session: NamedDependency[AsyncSession],
        server: Annotated[
            str,
            PathParameter(description="The server name, as `/api/v1/geo-locations/server-locations` lists it."),
        ],
    ) -> None:
        user = request.scope.get("user")
        await remove_server_location(db_session, server, actor=str(user) if user else "unknown")

    @get(
        "/top-ips",
        return_dto=None,
        summary="List the busiest IPs with their main location",
        description=(
            "Returns client IPs, each with the location where it had the most events in the range. The ranking "
            "and `eventCount` use that one location's events only, so an IP spread over several locations "
            "ranks lower than its total suggests. The server ranks `limit` times 10 location and IP pairs "
            "before it drops repeated IPs, so the list can hold fewer than `limit` IPs while more exist."
        ),
    )
    async def get_global_top_ips(
        self,
        geo_location_service: NamedDependency[GeoLocationService],
        from_timestamp: FromTimestamp,
        to_timestamp: ToTimestamp,
        limit: Annotated[
            int,
            QueryParameter(description="How many IPs to return, from 1 to 20. Defaults to 5.", ge=1, le=20),
        ] = 5,
    ) -> GlobalTopIPsResponse:
        """Get global top IPs by event count with their primary locations.

        Returns the top N IPs globally with the highest event counts,
        along with the location where each IP has the most events.
        """
        from_timestamp = ensure_utc(from_timestamp)
        to_timestamp = ensure_utc(to_timestamp)

        global_top_ips_data = await geo_location_service.get_global_top_ips(
            from_timestamp, to_timestamp, limit=limit
        )
        top_ips = [
            TopIPDTO(
                ip_address=ip,
                event_count=count,
                location=EmbeddedLocationDTO(
                    id=loc.id,
                    latitude=loc.latitude,
                    longitude=loc.longitude,
                    city=loc.city,
                    country_code=loc.country_code,
                    country_name=loc.country_name,
                ),
            )
            for ip, count, loc in global_top_ips_data
        ]
        return GlobalTopIPsResponse(top_ips=top_ips)

    @get(
        "/{location_id:int}/top-ips",
        return_dto=None,
        summary="List the busiest IPs at one location",
        description=(
            "Returns the client IPs with the most events at the location in the range, most first. The items "
            "carry no `location`. An unknown `location_id` gets an empty list."
        ),
    )
    async def get_location_top_ips(
        self,
        geo_location_service: NamedDependency[GeoLocationService],
        location_id: Annotated[
            int,
            PathParameter(
                description="The location's `id`, from `/api/v1/geo-locations` or a GeoJSON feature's `properties.id`."
            ),
        ],
        from_timestamp: FromTimestamp,
        to_timestamp: ToTimestamp,
        limit: Annotated[
            int,
            QueryParameter(description="How many IPs to return, from 1 to 20. Defaults to 5.", ge=1, le=20),
        ] = 5,
    ) -> LocationTopIPsResponse:
        """Get top IPs for a specific location.

        Returns the top N IPs with the highest event counts for the given location.
        """
        from_timestamp = ensure_utc(from_timestamp)
        to_timestamp = ensure_utc(to_timestamp)

        result = await geo_location_service.get_location_top_ips(
            location_id, from_timestamp, to_timestamp, limit=limit
        )
        top_ips = [
            TopIPDTO(
                ip_address=ip.ip_address,
                event_count=ip.event_count,
                asn=ip.asn,
                as_organization=ip.as_organization,
                min_accuracy_radius_km=ip.min_accuracy_radius_km,
                max_accuracy_radius_km=ip.max_accuracy_radius_km,
            )
            for ip in result.top_ips
        ]
        return LocationTopIPsResponse(location_id=location_id, unique_ips=result.unique_ips, top_ips=top_ips)

    @get(
        "/top-countries",
        # Analytics also defines get_top_countries. Keep the existing client key unique.
        name="get_top_countries_api_v1_geo_locations_top_countries",
        return_dto=None,
        summary="List the countries with the most events, unfiltered",
        description=(
            "Returns countries ordered by event count. Ranges over 24 hours read the location aggregates, which "
            f"{GEO_WHOLE_BUCKETS_NOTE}. `/api/v1/geo-events/top-countries` also counts unique IPs and takes "
            "filters."
        ),
    )
    async def get_top_countries(
        self,
        geo_location_service: NamedDependency[GeoLocationService],
        from_timestamp: FromTimestamp,
        to_timestamp: ToTimestamp,
        limit: Annotated[
            int,
            QueryParameter(description="How many countries to return, from 1 to 50. Defaults to 10.", ge=1, le=50),
        ] = 10,
    ) -> TopCountriesResponse:
        """Get top countries by event count.

        Returns the top N countries with the highest event counts.
        """
        from_timestamp = ensure_utc(from_timestamp)
        to_timestamp = ensure_utc(to_timestamp)

        top_countries_data = await geo_location_service.get_top_countries(
            from_timestamp, to_timestamp, limit=limit
        )
        top_countries = [
            TopCountryDTO(
                country_code=country_code,
                country_name=country_name,
                event_count=event_count,
            )
            for country_code, country_name, event_count in top_countries_data
        ]
        return TopCountriesResponse(top_countries=top_countries)
