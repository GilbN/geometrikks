"""Plan integration shards and verify their results without loading pytest.

To refresh file times, use reports from complete runs with the same timings file.
uv run python .github/scripts/integration_shards.py durations reports/*/integration-*.json
"""

import json
import math
import os
import sys
from collections import defaultdict
from itertools import product
from pathlib import Path
from statistics import median

TIMINGS = Path("tests/integration/integration-durations.json")
TOOLKIT = "tests/integration/test_timescale_extensions_pg.py::test_an_older_toolkit_is_reported"
TOOLKIT_SKIP = "Skipped: no older timescaledb_toolkit version installs on this server"


def file_of(nodeid):
    return nodeid.partition("::")[0]


def plan(ids, weights, total):
    files = sorted({file_of(nodeid) for nodeid in ids})
    if not 1 <= total <= len(files) or len(set(ids)) != len(ids):
        raise ValueError("Each shard needs a file and each test needs a unique ID")
    fallback = median(weights.values()) if weights else 1
    seconds = {path: weights.get(path, fallback) for path in files}
    loads = [0.0] * total
    owner = {}
    for path in sorted(files, key=seconds.get, reverse=True):
        if not math.isfinite(seconds[path]) or seconds[path] <= 0:
            raise ValueError(f"Invalid duration for {path}")
        index = loads.index(min(loads))
        owner[path] = index
        loads[index] += seconds[path]
    # Sorting tests by duration would change fixture order within each shard.
    shards = [[] for _ in loads]
    for nodeid in ids:
        shards[owner[file_of(nodeid)]].append(nodeid)
    return shards


def valid_seconds(seconds):
    return type(seconds) in (float, int) and math.isfinite(seconds) and seconds >= 0


def check_results(report, expected):
    if report["status"] != 0 or not expected:
        raise ValueError(f"Shard {report['shard']} failed or has no tests")
    if not valid_seconds(report["session_seconds"]):
        raise ValueError(f"Invalid session duration for shard {report['shard']}")
    times = defaultdict(float)
    # Pytest can group tests by fixture after collection. Keep phase order within each ID.
    phases = product(sorted(expected), ("setup", "call", "teardown"))
    actual = sorted(report["phases"], key=lambda row: row[0])
    for (test, stage), (nodeid, phase, outcome, seconds, reason) in zip(phases, actual, strict=True):
        if (nodeid, phase) != (test, stage):
            raise ValueError(f"Unexpected {phase} for {nodeid}, expected {stage} for {test}")
        if (outcome, reason) != ("passed", None) and (
            nodeid, phase, outcome, reason
        ) != (TOOLKIT, "call", "skipped", TOOLKIT_SKIP):
            raise ValueError(f"{nodeid} {phase} {outcome} {reason}")
        if not valid_seconds(seconds):
            raise ValueError(f"Invalid duration for {nodeid}")
        times[file_of(nodeid)] += seconds
    return times


def run_key():
    return os.getenv("GITHUB_RUN_ID", "local"), os.getenv("GITHUB_SHA", "local")


def attempt():
    return int(os.getenv("GITHUB_RUN_ATTEMPT", "1"))


def verify(reports, ids, total, key, latest_attempt=None):
    if len(reports) != total:
        raise ValueError(f"Expected {total} integration reports, received {len(reports)}")
    selections = plan(ids, json.loads(TIMINGS.read_text()), total)
    times = {}
    for report in reports:
        if any(type(report[field]) is not int for field in ("shard", "total", "attempt", "status")):
            raise ValueError("Invalid shard metadata")
    ordered = sorted(reports, key=lambda report: report["shard"])
    for shard, (report, expected) in enumerate(zip(ordered, selections, strict=True), 1):
        if (report["run"], report["sha"]) != key or report["ids"] != ids:
            raise ValueError(f"Shard {shard} belongs to a different run or collection")
        if (report["shard"], report["total"]) != (shard, total):
            raise ValueError(f"Expected shard {shard} of {total}")
        if report["attempt"] < 1 or (latest_attempt and report["attempt"] > latest_attempt):
            raise ValueError(f"Invalid attempt for shard {shard}")
        times.update(check_results(report, expected))
    return times


def durations(reports):
    runs = defaultdict(list)
    for report in reports:
        runs[report["run"], report["sha"]].append(report)
    samples = defaultdict(list)
    for key, batch in runs.items():
        for path, seconds in verify(batch, batch[0]["ids"], batch[0]["total"], key).items():
            samples[path].append(seconds)
    return {path: max(0.001, round(median(values), 3)) for path, values in samples.items()}


def main(command, *args):
    if command == "verify":
        total, inventory_path, *paths = args
        inventory = json.loads(Path(inventory_path).read_text())
        if (inventory["run"], inventory["sha"]) != run_key():
            raise ValueError("Integration inventory belongs to a different run or commit")
        if type(inventory["attempt"]) is not int or not 1 <= inventory["attempt"] <= attempt():
            raise ValueError("Invalid integration inventory attempt")
        reports = [json.loads(Path(path).read_text()) for path in paths]
        ids = inventory["ids"]
        verify(reports, ids, int(total), run_key(), attempt())
        print(f"Verified {len(ids)} integration tests across {total} shards")
    elif command == "durations" and args:
        reports = [json.loads(Path(path).read_text()) for path in args]
        print(json.dumps(durations(reports), indent=2, sort_keys=True))
    else:
        raise SystemExit("Use verify TOTAL INVENTORY REPORTS... or durations REPORTS...")


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
