"""The shared icon API against PostgreSQL."""

import asyncio
import base64
from io import BytesIO

import pytest
from litestar.testing import AsyncTestClient
from PIL import Image
from sqlalchemy import text

from geometrikks.server.core import create_app
from tests.integration.test_drop_snapshot_pg import build_settings

pytestmark = pytest.mark.anyio
URL = "/api/v1/host-icons"


@pytest.fixture(autouse=True)
async def clean_host_icons(pg_engine, _reset_structlog_after_app):
    async with pg_engine.begin() as connection:
        await connection.execute(text("DELETE FROM host_icons"))


def png(size: int) -> str:
    output = BytesIO()
    Image.new("RGBA", (size, size), "red").save(output, format="PNG")
    return "data:image/png;base64," + base64.b64encode(output.getvalue()).decode()


async def test_upload_replace_undo_and_reset(migrated_database_url):
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as client:
        first = await client.put(URL, json={"host": " Media.EXAMPLE:80 ", "choice": png(96), "expectedRevision": None})
        assert first.status_code == 200, first.text
        uploaded = first.json()["current"]
        assert uploaded["host"] == "media.example:80"
        assert uploaded["uploaded"] and uploaded["slug"] is None
        assert (await client.get(URL)).json() == [uploaded]
        image = f"{URL}/{uploaded['revision']}"
        response = await client.get(image)
        assert response.headers["content-type"] == "image/png"
        assert Image.open(BytesIO(response.content)).size == (96, 96)

        async def change(previous, choice):
            return await client.put(URL, json={
                "host": uploaded["host"], "choice": choice, "expectedRevision": previous["revision"]
            })

        saved = (await change(uploaded, "jellyfin")).json()
        assert saved["current"]["slug"] == "jellyfin"
        assert (await client.get(image)).status_code == 404
        assert (await change(uploaded, None)).status_code == 409
        undo = (await change(saved["current"], saved["previous"])).json()["current"]
        assert undo["uploaded"] and undo["revision"] != uploaded["revision"]
        reset = (await change(undo, None)).json()["current"]
        assert not reset["uploaded"] and reset["slug"] is None
        assert (await change(uploaded, "plex")).status_code == 409
        assert (await change(reset, None)).status_code == 400
        assert (await change(reset, "plex")).status_code == 200


async def test_malformed_writes_leave_no_assignment(migrated_database_url):
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as client:
        assert (await client.put(URL, content="{}",
                                 headers={"content-type": "text/plain"})).status_code == 415
        for choice in (None, "../logo", "https://example.com", "data:image/png;base64,AAAA", png(97)):
            response = await client.put(URL, json={"host": "other.example", "choice": choice, "expectedRevision": None})
            assert response.status_code == 400
        assert all(row["host"] != "other.example" for row in (await client.get(URL)).json())


async def test_only_one_first_write_succeeds(migrated_database_url):
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as client:
        responses = await asyncio.gather(*(
            client.put(URL, json={"host": "one.example", "choice": slug, "expectedRevision": None})
            for slug in ("jellyfin", "immich")
        ))
        assert sorted(response.status_code for response in responses) == [200, 409]
        winner = next(response.json()["current"] for response in responses if response.status_code == 200)
        assert (await client.get(URL)).json() == [winner]
