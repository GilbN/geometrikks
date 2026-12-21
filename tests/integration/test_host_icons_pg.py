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
        await connection.execute(text("DELETE FROM host_icon_uploads"))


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
        assert saved["previous"] == f"upload:{uploaded['uploadId']}"
        assert (await client.get(image)).status_code == 404
        assert (await change(uploaded, None)).status_code == 409
        undo = (await change(saved["current"], saved["previous"])).json()["current"]
        assert undo["uploaded"] and undo["revision"] != uploaded["revision"]
        reset = (await change(undo, None)).json()["current"]
        assert not reset["uploaded"] and reset["slug"] is None
        assert (await change(uploaded, "plex")).status_code == 409
        assert (await change(reset, None)).status_code == 400
        assert (await change(reset, "plex")).status_code == 200
        path = f"{URL}/uploads/{uploaded['uploadId']}"
        assert (await client.get(path)).status_code == 200
        assert (await client.post(f"{path}/delete", json={"expectedRevisions": []})).json() == []


async def test_custom_initial_round_trip_and_undo(migrated_database_url):
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as client:
        host = "media.example"

        async def assign(choice, revision=None, **extra):
            return await client.put(URL, json={"host": host, "choice": choice, "expectedRevision": revision, **extra})

        assert (await assign("initial:M", filename="m.png")).status_code == 400
        revision = None
        for character in "MÆØÅ":
            choice = f"initial:{character}"
            letter = (await assign(choice, revision)).json()["current"]
            assert letter["slug"] == choice
            revision = letter["revision"]
        assert letter["uploadId"] is None and not letter["uploaded"]
        assert (await client.get(URL)).json() == [letter]
        assert (await assign("initial:0")).status_code == 409
        digit = (await assign("initial:0", letter["revision"])).json()
        assert digit["previous"] == "initial:Å"
        reset = (await assign(None, digit["current"]["revision"])).json()
        assert reset["current"]["slug"] is None and reset["previous"] == "initial:0"
        restored = (await assign(reset["previous"], reset["current"]["revision"])).json()
        assert restored["current"]["slug"] == "initial:0"
        assert (await client.get(f"{URL}/uploads")).json() == []


async def test_malformed_writes_leave_no_assignment(migrated_database_url):
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as client:
        assert (await client.put(URL, content="{}",
                                 headers={"content-type": "text/plain"})).status_code == 415
        for choice in (
            None, "../logo", "https://example.com", "data:image/png;base64,AAAA", png(97),
            "initial:", "initial:a", "initial:AB", "initial:!", "initial:æ", "initial:Ä", "initial:1\n",
        ):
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


async def test_named_upload_reuse_delete_and_stale_confirmation(migrated_database_url):
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as client:
        async def assign(host, choice, revision=None, **extra):
            return await client.put(URL, json={
                "host": host, "choice": choice, "expectedRevision": revision, **extra,
            })

        first = await assign("one.example", png(64), filename="My Icon.png")
        assert first.status_code == 200, first.text
        one = first.json()["current"]
        upload_id = one["uploadId"]
        library = f"{URL}/uploads"
        image = f"{library}/{upload_id}"
        delete = f"{image}/delete"
        assert (await client.get(library)).json() == [{"id": upload_id, "filename": "My Icon.png"}]
        assert (await client.get(image)).headers["content-type"] == "image/png"
        ref = f"upload:{upload_id}"
        two = (await assign("two.example", ref)).json()["current"]
        assert two["uploadId"] == upload_id
        assert (await client.post(delete, json={"expectedRevisions": [one["revision"]]})).status_code == 409
        assert (await client.post(delete, json={"expectedRevisions": [one["revision"]] * 2})).status_code == 400
        assert (await client.get(URL)).json() == [one, two]
        other = (await assign("other.example", png(32), filename="My Icon.png")).json()["current"]
        assert other["uploadId"] != upload_id
        assert (await client.post(delete, content="{}", headers={"content-type": "text/plain"})).status_code == 415
        response = await client.post(delete, json={"expectedRevisions": [two["revision"], one["revision"]]})
        assert response.status_code == 200, response.text
        reset = response.json()
        assert [row["host"] for row in reset] == ["one.example", "two.example"]
        assert all(row["uploadId"] is None and not row["uploaded"] for row in reset)
        assert (await assign("one.example", "jellyfin", one["revision"])).status_code == 409
        assert (await assign("one.example", ref, reset[0]["revision"])).status_code == 404
        assert (await client.get(image)).status_code == 404
        assert (await client.get(library)).json() == [{"id": other["uploadId"], "filename": "My Icon.png"}]


async def test_rejected_filenames_and_conflicts_leave_no_uploads(migrated_database_url):
    async with AsyncTestClient(app=create_app(settings=build_settings(migrated_database_url))) as client:
        body = {"host": "one.example", "choice": png(32), "expectedRevision": None}
        for name in ("", "a/b.png", "a\\b.png", "a" * 256, "bad\nname.png"):
            assert (await client.put(URL, json={**body, "filename": name})).status_code == 400
        assert (await client.put(URL, json={**body, "choice": "plex", "filename": "a.png"})).status_code == 400
        assert (await client.put(URL, json={**body, "choice": "plex"})).status_code == 200
        assert (await client.put(URL, json={**body, "filename": "valid.png"})).status_code == 409
        assert (await client.get(f"{URL}/uploads")).json() == []
        name = "Screenshot at 3.04.05\u202fPM.png"
        response = await client.put(URL, json={**body, "host": "two.example", "filename": name})
        assert response.status_code == 200
        assert (await client.get(f"{URL}/uploads")).json()[0]["filename"] == name
