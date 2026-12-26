"""Check configuration page content. CI runs generate_config_docs.py --check for freshness."""
import importlib.util
import re
import sys
from pathlib import Path

import pytest
from litestar_granian.cli import run_command

from geometrikks.config import settings as settings_module

_spec = importlib.util.spec_from_file_location("generate_config_docs", Path("scripts/generate_config_docs.py"))
assert _spec is not None and _spec.loader is not None
gen = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(gen)


def _doc_groups() -> tuple[str, str, str]:
    text = gen.SITE_OUTPUT.read_text(encoding="utf-8")
    regular, rest = text.split("## Advanced tuning", 1)
    advanced, developer = rest.split("## Developer settings", 1)
    return regular, advanced, developer


def test_generator_writes_the_configuration_page(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    pointer = gen.REPO_ROOT / "docs/configuration.md"
    text = pointer.read_text(encoding="utf-8")
    assert "https://geometrikks.dev/docs/reference/configuration/" in text
    # A write to the real page would hide stale docs from the CI freshness check.
    monkeypatch.setattr(gen, "SITE_OUTPUT", tmp_path / "configuration.mdx")
    monkeypatch.setattr(sys, "argv", ["generate_config_docs.py"])
    assert gen.main() == 0
    assert gen.SITE_OUTPUT.read_text(encoding="utf-8") == gen.build_site()
    assert pointer.read_text(encoding="utf-8") == text


def test_developer_settings_are_listed_only_in_their_own_section():
    regular, advanced, developer = _doc_groups()
    for env_var in ("APP_DEBUG", "DB_DROP_ON_STARTUP", "LOGPARSER_SKIP_VALIDATION", "VITE_DEV_MODE"):
        assert f"`{env_var}`" in developer
        assert f"`{env_var}`" not in regular + advanced


def test_advanced_settings_are_listed_only_in_their_own_section():
    regular, advanced, developer = _doc_groups()
    for env_var in ("DB_POOL_SIZE", "LOGPARSER_BATCH_SIZE", "LOG_MAIN_MAX_BYTES", "SCHEDULER_ENABLED"):
        assert f"`{env_var}`" in advanced
        assert f"`{env_var}`" not in regular + developer
    assert "`DB_PASSWORD`" in regular


def test_every_documented_variable_has_one_row():
    text = gen.SITE_OUTPUT.read_text(encoding="utf-8")
    documented = re.findall(r"^\| `([A-Z0-9_]+)` \|", text, flags=re.MULTILINE)
    assert len(documented) == len(set(documented))


def test_no_field_is_both_advanced_and_developer():
    from pydantic_settings import BaseSettings

    for settings_class in vars(settings_module).values():
        if not (isinstance(settings_class, type) and issubclass(settings_class, BaseSettings)):
            continue
        for field_name, field in settings_class.model_fields.items():
            extra = field.json_schema_extra
            assert not (
                settings_module.is_advanced_field(extra) and settings_module.is_developer_field(extra)
            ), f"{settings_class.__name__}.{field_name}"


def test_escape_mdx_escapes_braces_and_angle_brackets_outside_code():
    assert gen.escape_mdx('e.g. {job="traefik"} and `{x}` <b>') == 'e.g. \\{job="traefik"\\} and `{x}` \\<b>'


def test_site_reference_has_frontmatter_and_no_html_comment():
    text = gen.SITE_OUTPUT.read_text(encoding="utf-8")
    assert text.startswith("---\ntitle: Configuration\n")
    assert "<!--" not in text and "# Configuration Reference" not in text
    assert '\\{job="traefik"\\}' in text


def test_escape_mdx_keeps_a_code_span_after_an_empty_one():
    assert gen.escape_mdx("| `FOO` | `` | use `{x}` here |") == "| `FOO` | `` | use `{x}` here |"


def test_container_variables_are_listed():
    text = gen.SITE_OUTPUT.read_text(encoding="utf-8")
    for name in ("PUID", "PGID", "ACCESS_LOG_DIR", "POSTGRES_PASSWORD", "WEB_CONCURRENCY", "LITESTAR_APP"):
        assert f"| `{name}` |" in text


def test_container_variables_exist_in_their_sources():
    workers = next(param for param in run_command.params if "--workers" in param.opts)
    assert workers.envvar == ["LITESTAR_WEB_CONCURRENCY", "WEB_CONCURRENCY", "GRANIAN_WORKERS"]
    sources = [
        Path("docker-compose.yml"),
        Path("docker/entrypoint.sh"),
        Path("Dockerfile"),
        Path(".env.example"),
    ]
    text = "\n".join(source.read_text(encoding="utf-8") for source in sources)
    missing = [
        name
        for name, _, _ in gen.CONTAINER_VARIABLES
        if name not in workers.envvar and not re.search(rf"\b{name}\b", text)
    ]
    assert not missing, missing


def test_defaults_are_readable():
    text = gen.SITE_OUTPUT.read_text(encoding="utf-8")
    assert "*(computed)*" not in text and "| `` |" not in text
    assert re.search(r"^\| `LOKI_QUERIES` \| \*\(empty\)\* \|", text, flags=re.MULTILINE)
    assert re.search(r"^\| `LOGPARSER_LOG_PATHS` \| `/var/log/access/access.log` \|", text, flags=re.MULTILINE)
    assert "| `LOGPARSER_SERVER_NAME` | *(the machine's hostname)* |" in text


def test_names_in_container_rows_and_notes_exist():
    rows = set(re.findall(r"^\| `([A-Z0-9_]+)` \|", gen.build_site(), flags=re.MULTILINE))
    container = {name for name, _, _ in gen.CONTAINER_VARIABLES}
    texts = [desc for _, _, desc in gen.CONTAINER_VARIABLES]
    texts += [line for lines in gen.SECTION_NOTES.values() for line in lines]
    unknown = {tok for text in texts for tok in re.findall(r"[A-Z][A-Z0-9]*_[A-Z0-9_]+", text)} - rows - container
    assert not unknown, sorted(unknown)


def test_list_defaults_stay_json_where_env_needs_json():
    text = gen.SITE_OUTPUT.read_text(encoding="utf-8")
    assert '| `GEOIP_LOCALES` | `["en"]` |' in text


def test_site_links_keep_only_the_label_until_the_page_exists(tmp_path, monkeypatch):
    page = tmp_path / "reference" / "configuration.mdx"
    page.parent.mkdir()
    monkeypatch.setattr(gen, "SITE_OUTPUT", page)
    assert gen.site_links("See [Deployment](deployment.md).") == "See Deployment."
    (tmp_path / "operate").mkdir()
    (tmp_path / "operate" / "deployment.mdx").write_text("", encoding="utf-8")
    assert gen.site_links("See [Deployment](deployment.md).") == "See [Deployment](../operate/deployment.mdx)."
