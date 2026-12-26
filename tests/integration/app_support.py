"""App settings for the scratch database."""

from litestar.testing import AsyncTestClient
from sqlalchemy.engine import make_url

from geometrikks.config.settings import (
    DatabaseSettings,
    DropSettings,
    MapSettings,
    SchedulerSettings,
    Settings,
)


def build_settings(migrated_database_url: str, *, drop_enabled: bool = True) -> Settings:
    url = make_url(migrated_database_url)
    assert url.host is not None and url.username is not None
    assert url.password is not None and url.database is not None
    return Settings(
        auth_disabled=True,
        database=DatabaseSettings(
            host=url.host, port=url.port or 5432, user=url.username, password=url.password, database=url.database
        ),
        scheduler=SchedulerSettings(enabled=False),
        # Fixed coordinates keep startup from geolocating over the network.
        map=MapSettings(server_latitude=59.91, server_longitude=10.75),
        drop=DropSettings(enabled=drop_enabled),
    )


async def clear_mutes(client: AsyncTestClient) -> None:
    response = await client.get("/api/v1/muted-ips/")
    assert response.status_code == 200, response.text
    for entry in response.json():
        response = await client.delete(f"/api/v1/muted-ips/{entry['id']}")
        assert response.status_code == 204, response.text
