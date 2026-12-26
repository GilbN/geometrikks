from copy import deepcopy

import integration_shards as shards
import pytest

IDS = ["a.py::second", "a.py::first[param::1]", "b.py::test", shards.TOOLKIT]
KEY = ("1234", "abc")


def test_new_files_get_the_median_and_keep_collection_order():
    ids = ["z.py::2", "a.py::1", "new.py::1", "z.py::1", "b.py::1"]
    weights = {"z.py": 2, "a.py": 8, "b.py": 4}
    assert shards.plan(ids, weights, 2) == [
        ["z.py::2", "a.py::1", "z.py::1"],
        ["new.py::1", "b.py::1"],
    ]


@pytest.mark.parametrize("total", [1, 2, 3])
def test_all_shards_preserve_order_and_run_each_id_once(total):
    groups = shards.plan(IDS, {}, total)
    assert len(groups) == total
    assert sorted(test for group in groups for test in group) == sorted(IDS)
    for group in groups:
        assert group and group == [test for test in IDS if test in group]
    assert any(group[:2] == IDS[:2] for group in groups)


@pytest.mark.parametrize("ids,total", [(IDS * 2, 2), (IDS, 0), (IDS, 4), ([], 1)])
def test_rejects_duplicate_ids_and_empty_shards(ids, total):
    with pytest.raises(ValueError):
        shards.plan(ids, {}, total)


@pytest.fixture
def reports(tmp_path, monkeypatch):
    timings = tmp_path / "weights.json"
    timings.write_text("{}")
    monkeypatch.setattr(shards, "TIMINGS", timings)
    return [
        {
            "run": KEY[0], "sha": KEY[1], "attempt": 1, "shard": shard, "total": 2,
            "ids": IDS.copy(), "status": 0, "session_seconds": 5,
            "phases": [
                [nodeid, phase, "passed", 1, None]
                for nodeid in group for phase in ("setup", "call", "teardown")
            ],
        }
        for shard, group in enumerate(shards.plan(IDS, {}, 2), 1)
    ]


@pytest.mark.parametrize("field,value", [
    ("run", "123"), ("sha", "def"), ("shard", 2), ("total", 3), ("attempt", 3),
    ("status", 1), ("status", "skipped"), ("ids", IDS[1:]), ("phases", []),
    ("session_seconds", -1), ("status", False), ("attempt", 1.5),
])
def test_rejects_wrong_or_failed_reports(reports, field, value):
    reports[0][field] = value
    with pytest.raises(ValueError):
        shards.verify(reports, IDS, 2, KEY, latest_attempt=2)


@pytest.mark.parametrize("indices", [(0,), (0, 1, 1), (0, 0)], ids=["missing", "extra", "duplicate"])
def test_rejects_incomplete_or_duplicate_shards(reports, indices):
    with pytest.raises(ValueError):
        shards.verify([reports[i] for i in indices], IDS, 2, KEY)


def test_duplicate_replacing_a_missing_test_fails_even_when_counts_match(reports):
    phases = reports[0]["phases"]
    phases[:3] = phases[3:6]
    with pytest.raises(ValueError):
        shards.verify(reports, IDS, 2, KEY)


@pytest.mark.parametrize("field,value", [(0, "extra.py::test"), (1, "teardown"), (3, float("nan"))])
def test_rejects_invalid_phase_data(reports, field, value):
    reports[0]["phases"][0][field] = value
    with pytest.raises(ValueError):
        shards.verify(reports, IDS, 2, KEY)


@pytest.mark.parametrize("stage,outcome,reason", [
    (0, "skipped", "Skipped: TimescaleDB not reachable (docker compose up -d timescale_db)"),
    (1, "skipped", shards.TOOLKIT_SKIP),
    (1, "failed", None),
    (2, "failed", None),
])
def test_rejects_unexpected_skips_and_failures(reports, stage, outcome, reason):
    reports[0]["phases"][stage][2:] = [outcome, 1, reason]
    with pytest.raises(ValueError):
        shards.verify(reports, IDS, 2, KEY)


def test_partial_rerun_accepts_only_the_known_toolkit_skip(reports):
    reports[1]["attempt"] = 2
    call = reports[0]["phases"][-2]
    assert call[:2] == [shards.TOOLKIT, "call"]
    call[2:] = ["skipped", 1, shards.TOOLKIT_SKIP]
    shards.verify(reports[::-1], IDS, 2, KEY, latest_attempt=2)
    call[-1] = "Skipped: another reason"
    with pytest.raises(ValueError):
        shards.verify(reports, IDS, 2, KEY, latest_attempt=2)


def test_durations_take_file_medians_only_from_complete_runs(reports):
    rerun = deepcopy(reports)
    for report in rerun:
        report["run"] = "5678"
    rerun[0]["phases"][0][3] = 5
    assert shards.durations(reports + rerun)["a.py"] == 8
    with pytest.raises(ValueError):
        shards.durations(reports + rerun[:1])
