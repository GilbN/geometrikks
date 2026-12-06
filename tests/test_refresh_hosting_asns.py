"""scripts/refresh_hosting_asns.py: filtering, validation and the write, all offline."""
from __future__ import annotations

import importlib.util
import os
from pathlib import Path

import pytest

from geometrikks.domain.analytics.asn_classification import hosting_asn_entries

REPO_ROOT = Path(__file__).resolve().parents[1]
VENDORED_CSV = REPO_ROOT / "geometrikks" / "domain" / "analytics" / "data" / "hosting_asns.csv"

_spec = importlib.util.spec_from_file_location("refresh_hosting_asns", REPO_ROOT / "scripts" / "refresh_hosting_asns.py")
assert _spec is not None and _spec.loader is not None
refresh = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(refresh)

UPSTREAM_8100_LINE = '8100,"Asn-Quadranet-Global - Quadranet, Inc, Us"\n'
REMOVE_8100 = {8100: "test reason"}


def filler(count: int = 501, start: int = 100_000) -> str:
    return "".join(f"{start + index},Filler {index}\n" for index in range(count))


def upstream(*rows: str, filler_count: int = 501) -> str:
    return "ASN,Entity\n" + "".join(rows) + filler(filler_count)


def test_live_vendored_file_rebuilds_from_upstream_with_8100() -> None:
    vendored = VENDORED_CSV.read_text(encoding="utf-8")
    result = refresh.build_csv(vendored + UPSTREAM_8100_LINE, REMOVE_8100)
    assert result.text == vendored
    assert result.unused_removals == []


def test_clean_rows_produce_no_warnings() -> None:
    body = upstream('1442,"Surehosting Internet Solutions, Inc."\n', '15497,"Colocall ""Colocall"", Ua"\n')
    result = refresh.build_csv(body, {})
    assert result.warnings == []
    assert result.text == body


def test_removal_upstream_no_longer_lists_is_returned() -> None:
    result = refresh.build_csv(upstream(), {8100: "gone", 9999: "also gone"})
    assert result.unused_removals == [8100, 9999]


@pytest.mark.parametrize(
    "removed_row",
    [
        '"8100","Asn-Quadranet-Global"\n',
        "8100\n",
        "8100,Foo,Bar\n",
        "8100,Name\n8100,Other spelling\n",
        ' " 8100 ",Spaced\n',
    ],
)
def test_removed_asn_is_dropped_in_every_shape_without_a_warning(removed_row: str) -> None:
    result = refresh.build_csv(upstream(removed_row), REMOVE_8100)
    assert result.text == upstream()
    assert result.warnings == []
    assert result.unused_removals == []


def test_removed_row_with_a_line_break_still_warns() -> None:
    result = refresh.build_csv(upstream('8100,"Broken\nquote"\n'), REMOVE_8100)
    assert result.text == upstream()
    assert result.unused_removals == []
    assert len(result.warnings) == 1
    assert "line break" in result.warnings[0]


def test_over_quoted_row_is_normalised() -> None:
    result = refresh.build_csv(upstream('12345,"Plain"\n'), {})
    assert result.text.splitlines()[1] == "12345,Plain"


@pytest.mark.parametrize("line_break", ["\n", "\r"])
def test_embedded_line_break_stays_one_field_and_warns(line_break: str) -> None:
    row = f'12345,"Broken{line_break}quote"\n'
    result = refresh.build_csv(upstream(row), {})
    assert row in result.text
    assert len(result.warnings) == 1
    assert "line break" in result.warnings[0]
    assert "Broken" not in result.warnings[0]
    assert result.warnings[0].startswith("line 2:")


def test_extra_fields_are_kept_with_a_warning() -> None:
    result = refresh.build_csv(upstream('51447, "RootLayer Web Services Ltd, NL"\n'), {})
    assert result.text.splitlines()[1] == '51447," ""RootLayer Web Services Ltd"," NL"""'
    assert "RootLayer" not in result.warnings[0]
    assert len(result.warnings) == 1
    assert "AS51447" in result.warnings[0]


@pytest.mark.parametrize(
    "bad_row",
    [
        "\n",
        "12345\n",
        "x,Name\n",
        "0,Name\n",
        "4294967296,Name\n",
        "²,Name\n",
        "١٢٣,Name\n",
        "８１００,Name\n",
        "8_100,Name\n",
        "+8100,Name\n",
        "8_100,Name,Extra\n",
        "AS8100;rm,Name\n",
    ],
)
def test_bad_rows_are_skipped_with_a_warning_that_holds_no_upstream_text(bad_row: str) -> None:
    result = refresh.build_csv(upstream(bad_row), {})
    assert result.text == upstream()
    assert len(result.warnings) == 1
    assert "Name" not in result.warnings[0]
    assert ";rm" not in result.warnings[0]


@pytest.mark.parametrize("asn", ["1", "4294967295"])
def test_boundary_asns_are_kept(asn: str) -> None:
    body = upstream(f"{asn},Edge\n")
    result = refresh.build_csv(body, {})
    assert result.text == body
    assert result.warnings == []


def test_bom_before_the_header_is_accepted() -> None:
    assert refresh.build_csv("\ufeff" + upstream(), {}).text == upstream()


def test_duplicates_of_a_kept_asn_pass() -> None:
    body = upstream("16509,Amazon\n16509,Amazon Again\n")
    assert refresh.build_csv(body, {}).text == body


@pytest.mark.parametrize("body", ["", "Asn,Entity\n" + filler(), '"ASN","Name"\n' + filler(), "Entity,ASN\n" + filler()])
def test_empty_input_or_a_wrong_header_fails(body: str) -> None:
    with pytest.raises(ValueError) as raised:
        refresh.build_csv(body, {})
    assert "Name" not in str(raised.value)


def test_floor_failure_carries_the_warnings() -> None:
    swallowing = 'ASN,Entity\n12345,"Stray quote\n' + filler(501)
    with pytest.raises(ValueError, match="line 2: a field holds a line break") as raised:
        refresh.build_csv(swallowing, {})
    assert "Stray" not in str(raised.value)


def test_floor_failure_puts_the_line_break_first_and_counts_the_rest() -> None:
    blank_rows = "\n" * 25
    swallowing = "ASN,Entity\n" + blank_rows + '12345,"Stray quote\n' + filler(501)
    with pytest.raises(ValueError, match="and 6 more") as raised:
        refresh.build_csv(swallowing, {})
    assert "line 27: a field holds a line break" in str(raised.value)


def test_floor_counts_distinct_asns_after_removals() -> None:
    # 501 distinct ASNs with one removed, plus duplicates. Counting before the
    # removal, or counting rows, would accept this list.
    at_floor = "ASN,Entity\n8100,Removed\n" + filler(500) + filler(10)
    with pytest.raises(ValueError):
        refresh.build_csv(at_floor, REMOVE_8100)
    above_floor = "ASN,Entity\n8100,Removed\n" + filler(501)
    assert refresh.build_csv(above_floor, REMOVE_8100).text == "ASN,Entity\n" + filler(501)


def test_vendored_list_holds_no_locally_removed_asn() -> None:
    vendored_asns = {asn for asn, _ in hosting_asn_entries()}
    assert not vendored_asns & set(refresh.LOCAL_REMOVALS)


@pytest.fixture
def offline_paths(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Path]:
    paths = {
        "csv": tmp_path / "hosting_asns.csv",
        "license": tmp_path / "hosting_asns.LICENSE",
        "summary": tmp_path / "summary.md",
    }
    paths["csv"].write_text("old\n", encoding="utf-8")
    paths["license"].write_bytes(b"MIT License\n")
    monkeypatch.setattr(refresh, "OUTPUT_PATH", paths["csv"])
    monkeypatch.setattr(refresh, "LICENSE_PATH", paths["license"])
    monkeypatch.setattr(refresh, "LOCAL_REMOVALS", REMOVE_8100)
    monkeypatch.setenv("GITHUB_STEP_SUMMARY", str(paths["summary"]))
    return paths


def serve(monkeypatch: pytest.MonkeyPatch, csv_body: str, license_body: bytes = b"MIT License\n") -> None:
    pages = {refresh.CSV_URL: csv_body.encode("utf-8"), refresh.LICENSE_URL: license_body}
    monkeypatch.setattr(refresh, "fetch", pages.__getitem__)


def test_main_writes_the_filtered_list(
    offline_paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    offline_paths["summary"].write_text("earlier step\n", encoding="utf-8")
    serve(monkeypatch, upstream("8100,Removed\n", "12345\n"))
    assert refresh.main() == 0
    assert offline_paths["csv"].read_bytes() == upstream().encode("utf-8")
    assert oct(os.stat(offline_paths["csv"]).st_mode & 0o777) == "0o644"
    assert sorted(path.name for path in offline_paths["csv"].parent.iterdir()) == [
        "hosting_asns.LICENSE",
        "hosting_asns.csv",
        "summary.md",
    ]
    out = capsys.readouterr().out
    assert "::notice::Dropped AS8100." in out
    assert "no longer lists" not in out
    assert "::warning::" in out
    summary = offline_paths["summary"].read_text(encoding="utf-8")
    assert summary.startswith("earlier step\n- ")
    assert summary.count("\n- ") == 2
    assert "::" not in summary


def test_main_notices_a_removal_upstream_dropped(
    offline_paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    serve(monkeypatch, upstream())
    assert refresh.main() == 0
    assert "::notice::Upstream no longer lists AS8100" in capsys.readouterr().out


def test_main_refuses_a_changed_license(
    offline_paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    serve(monkeypatch, upstream(), license_body=b"GPL\n")
    assert refresh.main() == 1
    assert offline_paths["csv"].read_text(encoding="utf-8") == "old\n"
    assert capsys.readouterr().out.startswith("::error::")


def test_main_cleans_up_when_the_replace_fails(
    offline_paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    serve(monkeypatch, upstream())

    def fail_replace(*_args: object) -> None:
        raise OSError("disk full")

    monkeypatch.setattr(refresh.os, "replace", fail_replace)
    with pytest.raises(OSError, match="disk full"):
        refresh.main()
    assert offline_paths["csv"].read_text(encoding="utf-8") == "old\n"
    assert "::notice::" not in capsys.readouterr().out
    assert not offline_paths["summary"].exists()
    assert not list(offline_paths["csv"].parent.glob("*.tmp"))


def test_main_runs_without_a_step_summary(
    offline_paths: dict[str, Path], monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.delenv("GITHUB_STEP_SUMMARY")
    serve(monkeypatch, upstream("8100,Removed\n"))
    assert refresh.main() == 0
    assert not offline_paths["summary"].exists()
