"""Collect the integration inventory or run one shard with pytest."""

import json
import sys
from pathlib import Path
from time import perf_counter

import pytest
from integration_shards import TIMINGS, attempt, check_results, plan, run_key


class Reporter:
    def __init__(self, shard, total):
        self.shard = shard
        self.total = total
        self.ids = []
        self.phases = []
        self.session_seconds = 0.0
        self.setup_seconds = 0.0
        self.timing_session = False

    def pytest_collectreport(self, report):
        if report.skipped:
            raise pytest.UsageError(f"Collection skipped {report.nodeid}")

    @pytest.hookimpl(tryfirst=True)
    def pytest_collection_modifyitems(self, config, items):
        self.ids = [test.nodeid for test in items]
        if not 1 <= self.shard <= self.total:
            raise pytest.UsageError("Invalid integration shard")
        selected = set(self.selection())
        config.hook.pytest_deselected(items=[test for test in items if test.nodeid not in selected])
        items[:] = [test for test in items if test.nodeid in selected]

    def selection(self):
        return plan(self.ids, json.loads(TIMINGS.read_text()), self.total)[self.shard - 1]

    @pytest.hookimpl(wrapper=True)
    def pytest_fixture_setup(self, fixturedef):
        # A session fixture can request another one. Count their time only once.
        if fixturedef.scope != "session" or self.timing_session:
            return (yield)
        self.timing_session = True
        start = perf_counter()
        try:
            return (yield)
        finally:
            self.setup_seconds += perf_counter() - start
            self.timing_session = False

    def pytest_runtest_logreport(self, report):
        # Migrations run once per shard. Their time would inflate the first file's weight.
        seconds = max(0.0, report.duration - self.setup_seconds)
        self.session_seconds += self.setup_seconds
        self.setup_seconds = 0.0
        reason = report.longrepr[2] if report.skipped and isinstance(report.longrepr, tuple) else None
        self.phases.append([report.nodeid, report.when, report.outcome, seconds, reason])


def main(command, *args):
    if command == "run":
        shard, total = map(int, args)
        reporter = Reporter(shard, total)
        status = pytest.main(["-v", "tests/integration"], plugins=[reporter])
        run, sha = run_key()
        report = {
            "shard": shard, "total": total, "run": run, "sha": sha, "attempt": attempt(),
            "status": int(status), "ids": reporter.ids, "phases": reporter.phases,
            "session_seconds": reporter.session_seconds,
        }
        Path(f"integration-{shard}.json").write_text(json.dumps(report))
        if status:
            return status
        check_results(report, reporter.selection())
    elif command == "collect" and not args:
        inventory = Reporter(1, 1)
        status = pytest.main(["--collect-only", "-qq", "tests/integration"], plugins=[inventory])
        if status:
            return status
        run, sha = run_key()
        Path("inventory.json").write_text(json.dumps({
            "run": run, "sha": sha, "attempt": attempt(), "ids": inventory.ids,
        }))
    else:
        raise SystemExit("Use run SHARD TOTAL or collect")


if __name__ == "__main__":
    sys.exit(main(*sys.argv[1:]))
