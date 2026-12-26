"""Geo rows for integration tests."""

from datetime import timedelta

from sqlalchemy import text


async def insert_location(
    session, *, geohash: str, latitude: float, longitude: float,
    country_code: str, country_name: str, city: str | None,
    state: str | None = None, state_code: str | None = None,
    postal_code: str | None = None, tz: str | None = None,
) -> int:
    result = await session.execute(
        text(
            "INSERT INTO geo_locations "
            "(geohash, latitude, longitude, geographic_point, country_code, "
            " country_name, state, state_code, city, postal_code, timezone, "
            " last_hit, created_at, updated_at) "
            "VALUES (:geohash, :latitude, :longitude, "
            " ST_SetSRID(ST_MakePoint(:longitude, :latitude), 4326)::geography, "
            " :country_code, :country_name, :state, :state_code, :city, "
            " :postal_code, :tz, now(), now(), now()) "
            "RETURNING id"
        ),
        {
            "geohash": geohash, "latitude": latitude, "longitude": longitude,
            "country_code": country_code, "country_name": country_name,
            "state": state, "state_code": state_code, "city": city,
            "postal_code": postal_code, "tz": tz,
        },
    )
    return result.scalar_one()


async def insert_events(
    session, *, ts, ip: str, location_id: int, server: str | None = "web1",
    n: int = 1, asn: int | None = None, org: str | None = None, minute_step: int = 0,
) -> None:
    for index in range(n):
        await session.execute(text(
            "INSERT INTO geo_events (timestamp, ip_address, server, location_id, "
            " autonomous_system_number, autonomous_system_organization) "
            "VALUES (:ts, :ip, :server, :loc, :asn, :org)"
        ), {
            "ts": ts + timedelta(minutes=index * minute_step), "ip": ip, "server": server,
            "loc": location_id, "asn": asn, "org": org,
        })


async def insert_oslo(session) -> int:
    return await insert_location(
        session, geohash="asnloc", latitude=59.91, longitude=10.75,
        country_code="NO", country_name="Norway", city="Oslo",
    )
