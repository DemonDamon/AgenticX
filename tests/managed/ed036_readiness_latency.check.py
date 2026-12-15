"""ED-036 readiness latency: offline statistic self-check + timing harness.

This file proves only offline correctness: the frozen nearest-rank
statistic, failure retention, group isolation, the deadline-bounded
session measurement driver, and small-sample record emission. It
makes no delivery-environment readiness claim; proxy-only samples
never enter target statistics.

Run explicitly by path only; not part of default collection.
"""

from __future__ import annotations

import asyncio
import json
import math
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host import tasks as managed_tasks
from agenticx.managed.host.app import create_ma_app
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from agenticx.sandbox import Sandbox, SandboxType
from tests.managed.conftest import make_config

PROBE_MARKER = "ed036-probe-ok"
PROBE_COMMAND = f"sleep 0.2; echo {PROBE_MARKER}"
POLL_INTERVAL_S = 0.02


# --- frozen statistic (nearest-rank P95), no product code involved ---


def _require_valid_duration(value: float | None) -> float:
    # Reject missing / negative / non-finite durations loudly; never
    # silently drop or coerce them to zero.
    if value is None or not math.isfinite(value) or value < 0:
        raise ValueError(f"illegal duration_ms: {value!r}")
    return float(value)


def p95_nearest_rank_ms(values_ms: list[float]) -> float | None:
    if not values_ms:
        return None
    ordered = sorted(_require_valid_duration(v) for v in values_ms)
    rank = math.ceil(0.95 * len(ordered))  # 1-based nearest rank
    return ordered[rank - 1]


@dataclass(frozen=True)
class Sample:
    group_key: str  # machine|backend|image_ref|cold|hot
    outcome: str  # success | timeout | error
    duration_ms: float | None
    proxy_only: bool = False


def summarize_group(attempts: list[Sample]) -> dict[str, Any]:
    # Layered counts: actual outcomes first (attempts = actual
    # successes + actual failures), proxy-only is a subset flag on
    # actual successes, and only non-proxy successes form the target
    # series that sufficiency and the threshold judge.
    for attempt in attempts:
        if attempt.outcome == "success":
            _require_valid_duration(attempt.duration_ms)
    actual_successes = [a for a in attempts if a.outcome == "success"]
    failures = [a for a in attempts if a.outcome != "success"]
    proxy_count = sum(1 for a in attempts if a.proxy_only)
    target_successes = [
        _require_valid_duration(a.duration_ms)
        for a in actual_successes
        if not a.proxy_only
    ]
    p95 = p95_nearest_rank_ms(target_successes)
    return {
        "attempts": len(attempts),
        "actual_successes": len(actual_successes),
        "failures": len(failures),
        "proxy_only": proxy_count,
        "target_successes": len(target_successes),
        "p95_ms": p95,
        "sufficient": len(target_successes) >= 20,  # assumption A1 (internal only)
        "below_threshold": p95 is not None and p95 < 1000,  # strict, A3
    }


def _group_attempts(
    attempts: list[Sample],
) -> dict[str, list[Sample]]:
    groups: dict[str, list[Sample]] = {}
    for attempt in attempts:
        groups.setdefault(attempt.group_key, []).append(attempt)
    return groups


def test_p95_nearest_rank_boundaries():
    assert p95_nearest_rank_ms([]) is None
    assert p95_nearest_rank_ms([42.0]) == 42.0
    # 20 ascending values 1..20: rank ceil(0.95*20)=19 -> value 19.
    assert p95_nearest_rank_ms([float(i) for i in range(1, 21)]) == 19.0
    hot = [Sample("g-hot", "success", 999.0)]
    assert summarize_group(hot)["below_threshold"] is True
    at = [Sample("g-hot", "success", 1000.0)]
    assert summarize_group(at)["below_threshold"] is False  # strict <
    over = [Sample("g-hot", "success", 1001.0)]
    assert summarize_group(over)["below_threshold"] is False


def test_group_summary_retains_failures_and_isolates_groups():
    hot_key = "m1|subprocess|tpl|hot"
    cold_key = "m1|subprocess|tpl|cold"
    hot = [Sample(hot_key, "success", float(100 + i)) for i in range(20)]
    hot += [
        Sample(hot_key, "error", None),
        Sample(hot_key, "timeout", 60000.0),
    ]
    cold = [Sample(cold_key, "success", float(200 + i)) for i in range(3)]
    groups = _group_attempts(hot + cold)
    assert set(groups) == {hot_key, cold_key}

    hot_sum = summarize_group(groups[hot_key])
    assert hot_sum["attempts"] == 22
    assert hot_sum["actual_successes"] == 20
    assert hot_sum["target_successes"] == 20
    assert hot_sum["failures"] == 2
    assert hot_sum["proxy_only"] == 0
    assert (
        hot_sum["attempts"]
        == hot_sum["actual_successes"] + hot_sum["failures"]
    )
    assert hot_sum["p95_ms"] == 118.0
    assert hot_sum["sufficient"] is True

    cold_sum = summarize_group(groups[cold_key])
    assert cold_sum["attempts"] == 3
    assert cold_sum["actual_successes"] == 3
    assert cold_sum["target_successes"] == 3
    assert cold_sum["failures"] == 0
    assert cold_sum["sufficient"] is False

    # Exactly one failure alongside twenty successes.
    one_fail = [Sample(hot_key, "success", float(10 + i)) for i in range(20)]
    one_fail.append(Sample(hot_key, "error", None))
    one_fail_sum = summarize_group(one_fail)
    assert one_fail_sum["actual_successes"] == 20
    assert one_fail_sum["target_successes"] == 20
    assert one_fail_sum["failures"] == 1
    assert one_fail_sum["p95_ms"] == 28.0

    # Proxy-only successes are actual successes but never enter the
    # target series: attempts split by actual outcome, sufficiency
    # and P95 judge only target successes.
    with_proxy = [Sample(hot_key, "success", 5.0, proxy_only=True)] + [
        Sample(hot_key, "success", float(10 + i)) for i in range(20)
    ]
    proxy_sum = summarize_group(with_proxy)
    assert proxy_sum["attempts"] == 21
    assert proxy_sum["actual_successes"] == 21
    assert proxy_sum["target_successes"] == 20
    assert proxy_sum["proxy_only"] == 1
    assert proxy_sum["failures"] == 0
    assert (
        proxy_sum["attempts"]
        == proxy_sum["actual_successes"] + proxy_sum["failures"]
    )
    assert proxy_sum["p95_ms"] == 28.0

    # Nineteen target successes plus one proxy success are not
    # sufficient, even though twenty attempts actually succeeded.
    short = [Sample(hot_key, "success", 5.0, proxy_only=True)] + [
        Sample(hot_key, "success", float(10 + i)) for i in range(19)
    ]
    short_sum = summarize_group(short)
    assert short_sum["actual_successes"] == 20
    assert short_sum["target_successes"] == 19
    assert short_sum["sufficient"] is False


def test_rejects_illegal_durations():
    for bad in (None, -1.0, float("nan"), float("inf"), float("-inf")):
        with pytest.raises(ValueError):
            summarize_group([Sample("g", "success", bad)])
        with pytest.raises(ValueError):
            p95_nearest_rank_ms([bad])  # type: ignore[arg-type]
    all_failed = [
        Sample("g", "error", None),
        Sample("g", "timeout", 60000.0),
        Sample("g", "timeout", None),
    ]
    summary = summarize_group(all_failed)
    assert summary["attempts"] == 3
    assert summary["actual_successes"] == 0
    assert summary["target_successes"] == 0
    assert summary["failures"] == 3
    assert summary["p95_ms"] is None
    assert summary["sufficient"] is False


# --- component diagnostic (subprocess, tiny sample, no verdict) ---


@pytest.mark.asyncio
async def test_subprocess_component_readiness_samples_recorded(request):
    records: list[dict[str, Any]] = []
    for index in range(3):
        # Assumption A4 applied literally: first sample in this fresh
        # process context is cold, the following ones are hot. The
        # backend segment distinguishes the component backend from
        # the OS command-sandbox backend used on the session path.
        group_label = "cold" if index == 0 else "hot"
        group_key = f"local|subprocess|default-code-interpreter|{group_label}"
        t0 = time.monotonic()
        outcome = "success"
        detail: str | None = None
        working_dir: Path | None = None
        try:
            sandbox = Sandbox.create(
                type=SandboxType.CODE_INTERPRETER, backend="subprocess"
            )
            async with sandbox:
                working_dir = Path(sandbox.working_dir)
                result = await sandbox.execute(f"print('{PROBE_MARKER}')")
                if not (result.success and PROBE_MARKER in result.stdout):
                    outcome = "error"
                    detail = "probe_mismatch"
            duration_ms = (time.monotonic() - t0) * 1000
            if working_dir is not None:
                assert not working_dir.exists()
        except Exception as exc:  # retain exactly one record per instance
            outcome = "error"
            detail = type(exc).__name__
            duration_ms = (time.monotonic() - t0) * 1000
        records.append(
            {
                "group_key": group_key,
                "outcome": outcome,
                "duration_ms": duration_ms,
                "detail": detail,
                "proxy_only": True,
            }
        )

    assert len(records) == 3
    assert records[0]["group_key"].endswith("|cold")
    assert all(r["group_key"].endswith("|hot") for r in records[1:])
    samples = [
        Sample(r["group_key"], r["outcome"], r["duration_ms"], r["proxy_only"])
        for r in records
    ]
    total = summarize_group(samples)
    assert total["attempts"] == 3
    assert total["proxy_only"] == 3
    assert total["target_successes"] == 0
    assert (
        total["attempts"]
        == total["actual_successes"] + total["failures"]
    )
    for group_samples in _group_attempts(samples).values():
        group_summary = summarize_group(group_samples)
        assert group_summary["target_successes"] == 0
        assert (
            group_summary["attempts"]
            == group_summary["actual_successes"] + group_summary["failures"]
        )

    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        for record in records:
            reporter.write_line(
                "ED036_SAMPLE_RECORD " + json.dumps(record, sort_keys=True)
            )


# --- session-level measurement driver ---


def _remaining_s(deadline: float) -> float:
    return max(0.0, deadline - time.monotonic())


def _sample(
    group_key: str,
    outcome: str,
    stage: str,
    *,
    session_id: str | None = None,
    task_id: str | None = None,
    candidate_ms: float | None = None,
    detail: str | None = None,
    event_exit_code: Any = None,
    environment_id: str | None = None,
    prepare_sandbox_backend: str | None = None,
    argv0: str | None = None,
    delivery_evidence: bool = False,
) -> dict[str, Any]:
    # This round every local record is proxy-only: no delivery
    # same-machine/same-image evidence exists, so provenance fields
    # alone never promote a sample into the target series.
    proxy_only = True if not delivery_evidence else not (
        environment_id
        and prepare_sandbox_backend
        and prepare_sandbox_backend != "none"
        and argv0
    )
    return {
        "group_key": group_key,
        "outcome": outcome,
        "stage": stage,
        "duration_ms": candidate_ms,
        "candidate_ms": candidate_ms,
        "session_id": session_id,
        "task_id": task_id,
        "detail": detail,
        "event_exit_code": event_exit_code,
        "environment_id": environment_id,
        "prepare_sandbox_backend": prepare_sandbox_backend,
        "argv0": argv0,
        "proxy_only": proxy_only,
    }


async def _events(client: Any, session_id: str) -> list[dict[str, Any]]:
    response = await client.get(
        f"/ma/v1/sessions/{session_id}/events", params={"limit": 500}
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _post_message(client: Any, session_id: str) -> None:
    posted = await client.post(
        f"/ma/v1/sessions/{session_id}/events",
        json={
            "events": [
                {
                    "type": "user.message",
                    "content": [{"type": "text", "text": "go"}],
                }
            ]
        },
    )
    assert posted.status_code == 200, posted.text


def _actual_group_key(
    machine_key: str,
    backend: str | None,
    environment_id: str | None,
    group_label: str,
) -> str:
    return (
        f"{machine_key}|{backend or 'unknown'}"
        f"|{environment_id or 'unknown'}|{group_label}"
    )


async def measure_session_ready_ms(
    client: Any,
    *,
    machine_key: str = "local",
    group_label: str = "cold",
    deadline_s: float = 60.0,
    captured: list[dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """Measure one attempt; always returns exactly one Sample-shaped dict.

    The group key is built from the backend and environment actually
    observed for this attempt, never from expectation; every local
    sample this round is proxy-only (see _sample).
    """
    t0 = time.monotonic()
    deadline = t0 + deadline_s  # assumption A5, internal self-check only
    session_id: str | None = None
    environment_id: str | None = None
    stage = "create_session"

    def group_now() -> str:
        backend = captured[0].get("sandbox_backend") if captured else None
        return _actual_group_key(machine_key, backend, environment_id, group_label)

    try:
        created = await asyncio.wait_for(
            client.post("/ma/v1/sessions", json={"agent_id": "demo"}),
            timeout=_remaining_s(deadline),
        )
        if created.status_code != 201:
            return _sample(
                group_now(),
                "error",
                stage,
                session_id=None,
                task_id=None,
                candidate_ms=None,
                detail="create_status",
            )
        payload = created.json()
        session_id = payload["id"]
        environment_id = payload.get("environment_id")
        if time.monotonic() > deadline:
            return _sample(
                group_now(),
                "timeout",
                stage,
                session_id=session_id,
                task_id=None,
                candidate_ms=None,
            )
        stage = "post_message"
        await asyncio.wait_for(
            _post_message(client, session_id), timeout=_remaining_s(deadline)
        )
        if time.monotonic() > deadline:
            return _sample(
                group_now(),
                "timeout",
                stage,
                session_id=session_id,
                task_id=None,
                candidate_ms=None,
            )
        stage = "await_task_created"
        candidate_ms: float | None = None
        task_id: str | None = None
        while _remaining_s(deadline) > 0:
            events = await asyncio.wait_for(
                _events(client, session_id), timeout=_remaining_s(deadline)
            )
            hit = next(
                (r for r in events if r["type"] == "session.task_created"), None
            )
            if hit is not None:
                # Explicit post-return deadline judgement: a slow or
                # cancellation-swallowing await may return after the
                # deadline; a late candidate never passes.
                candidate_ms = (time.monotonic() - t0) * 1000
                task_id = hit["task_id"]
                if time.monotonic() > deadline:
                    return _sample(
                        group_now(),
                        "timeout",
                        stage,
                        session_id=session_id,
                        task_id=task_id,
                        candidate_ms=candidate_ms,
                    )
                break
            await asyncio.sleep(min(POLL_INTERVAL_S, _remaining_s(deadline)))
        if candidate_ms is None:
            return _sample(
                group_now(),
                "timeout",
                stage,
                session_id=session_id,
                task_id=None,
                candidate_ms=None,
            )
        stage = "await_probe_terminal"
        while _remaining_s(deadline) > 0:
            events = await asyncio.wait_for(
                _events(client, session_id), timeout=_remaining_s(deadline)
            )
            done = next(
                (
                    r
                    for r in events
                    if r["type"] == "session.task_completed"
                    and r.get("task_id") == task_id
                ),
                None,
            )
            if done is not None and time.monotonic() > deadline:
                # Late but otherwise valid terminal: explicit deadline
                # judgement rejects it; late arrival never passes.
                return _sample(
                    group_now(),
                    "timeout",
                    stage,
                    session_id=session_id,
                    task_id=task_id,
                    candidate_ms=candidate_ms,
                    event_exit_code=done["result"].get("exit_code"),
                )
            if done is not None:
                ok = (
                    done["state"] == "succeeded"
                    and done["result"]["exit_code"] == 0
                    and PROBE_MARKER in done["result"].get("output", "")
                )
                created_pos = next(
                    i
                    for i, r in enumerate(events)
                    if r["type"] == "session.task_created"
                    and r.get("task_id") == task_id
                )
                done_pos = next(i for i, r in enumerate(events) if r is done)
                ok = ok and created_pos < done_pos
                capture = captured[0] if captured else {}
                return _sample(
                    group_now(),
                    "success" if ok else "error",
                    stage,
                    session_id=session_id,
                    task_id=task_id,
                    candidate_ms=candidate_ms,
                    detail=None if ok else "probe_terminal_mismatch",
                    event_exit_code=done["result"].get("exit_code"),
                    environment_id=environment_id,
                    prepare_sandbox_backend=capture.get("sandbox_backend"),
                    argv0=capture.get("argv0"),
                )
            await asyncio.sleep(min(POLL_INTERVAL_S, _remaining_s(deadline)))
        # Candidate arrived in time but probe completion is late/absent:
        # late arrival never passes.
        return _sample(
            group_now(),
            "timeout",
            stage,
            session_id=session_id,
            task_id=task_id,
            candidate_ms=candidate_ms,
        )
    except asyncio.TimeoutError:
        return _sample(
            group_now(),
            "timeout",
            stage,
            session_id=session_id,
            task_id=None,
            candidate_ms=None,
        )
    except Exception as exc:  # every other failure: exactly one record
        return _sample(
            group_now(),
            "error",
            stage,
            session_id=session_id,
            task_id=None,
            candidate_ms=None,
            detail=type(exc).__name__,
        )


def _capture_prepares(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, Any]]:
    """Wrap-through observation of the prepare step each real task uses."""
    captured: list[dict[str, Any]] = []
    real_prepare = managed_tasks._bash_exec_prepare

    async def wrapped(*args: Any, **kwargs: Any):
        prepared = await real_prepare(*args, **kwargs)
        if not isinstance(prepared, str):
            captured.append(
                {
                    "sandbox_backend": prepared.sandbox_backend,
                    "argv0": prepared.argv[0] if prepared.argv else "",
                }
            )
        return prepared

    monkeypatch.setattr(managed_tasks, "_bash_exec_prepare", wrapped)
    return captured


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
        "runtime": {"max_tool_rounds": 8},
    }


async def test_session_ready_measurement_ends_at_task_created(
    tmp_path, monkeypatch, request
):
    captured = _capture_prepares(monkeypatch)
    factory = PerSessionScriptFactory(
        [
            ScriptStep(
                "",
                [
                    tool_call(
                        "bash_exec",
                        {"command": PROBE_COMMAND, "run_in_background": True},
                        "c1",
                    )
                ],
            ),
            ScriptStep("done"),
        ]
    )
    config = make_config(tmp_path, manifest=_manifest())
    config.tasks_enabled = True
    config.task_foreground_seconds = 0.3
    app = create_ma_app(config, llm_factory=factory)
    await app.state.ma.startup()
    sample: dict[str, Any] = {}
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://ma",
            headers={"Authorization": "Bearer test-token"},
            timeout=30,
            trust_env=False,
        ) as client:
            sample = await measure_session_ready_ms(
                client,
                machine_key="local",
                group_label="cold",
                deadline_s=15,
                captured=captured,
            )
            assert sample["outcome"] == "success", sample
            assert sample["stage"] == "await_probe_terminal"
            assert sample["candidate_ms"] is not None
            assert sample["candidate_ms"] >= 0
            assert sample["duration_ms"] == sample["candidate_ms"]
            assert sample["event_exit_code"] == 0
            assert sample["environment_id"] == "local"
            assert sample["prepare_sandbox_backend"] not in (None, "", "none")
            assert sample["argv0"]
            # First sample of a fresh app process is cold; this local
            # record is forced proxy-only (no same-machine/image or
            # config-snapshot delivery evidence this round), so it
            # can never enter target statistics.
            assert sample["proxy_only"] is True
            assert sample["group_key"].split("|") == [
                "local",
                sample["prepare_sandbox_backend"],
                "local",
                "cold",
            ]
            as_sample = Sample(
                sample["group_key"],
                sample["outcome"],
                sample["duration_ms"],
                sample["proxy_only"],
            )
            local_summary = summarize_group([as_sample])
            assert local_summary["actual_successes"] == 1
            assert local_summary["target_successes"] == 0
            assert local_summary["proxy_only"] == 1

            events = await _events(client, sample["session_id"])
            listed = await client.get(
                f"/ma/v1/sessions/{sample['session_id']}/tasks"
            )
            assert listed.status_code == 200, listed.text
            listed_ids = [row["task_id"] for row in listed.json()["data"]]
            assert listed_ids == [sample["task_id"]]
            created_pos = next(
                i
                for i, r in enumerate(events)
                if r["type"] == "session.task_created"
                and r.get("task_id") == sample["task_id"]
            )
            completed_pos = next(
                i
                for i, r in enumerate(events)
                if r["type"] == "session.task_completed"
                and r.get("task_id") == sample["task_id"]
            )
            assert created_pos < completed_pos
    finally:
        await app.state.ma.shutdown()

    reporter = request.config.pluginmanager.get_plugin("terminalreporter")
    if reporter is not None:
        reporter.write_line(
            "ED036_SAMPLE_RECORD " + json.dumps(sample, sort_keys=True)
        )


class _StubResponse:
    def __init__(self, status_code: int = 200, payload: Any = None, text: str = ""):
        self.status_code = status_code
        self._payload = payload if payload is not None else {}
        self.text = text

    def json(self) -> Any:
        return self._payload


class _StubClient:
    """Deterministic stage-failure double for the measurement driver."""

    def __init__(
        self,
        *,
        create_status: int = 201,
        create_delay: float = 0.0,
        post_exc: Exception | None = None,
        event_pages: list[list[dict[str, Any]]] | None = None,
        event_delay: float = 0.0,
        sync_delay_pages: dict[int, float] | None = None,
    ):
        self._create_status = create_status
        self._create_delay = create_delay
        self._post_exc = post_exc
        self._event_pages = event_pages or [[]]
        self._event_delay = event_delay
        self._sync_delay_pages = sync_delay_pages or {}
        self._page_index = 0

    async def post(self, url: str, json: Any = None) -> _StubResponse:
        if url.endswith("/ma/v1/sessions"):
            if self._create_delay:
                await asyncio.sleep(self._create_delay)
            payload = (
                {"id": "sess-stub", "environment_id": "local"}
                if self._create_status == 201
                else {}
            )
            return _StubResponse(self._create_status, payload)
        if self._post_exc is not None:
            raise self._post_exc
        return _StubResponse(200, {})

    async def get(self, url: str, params: Any = None) -> _StubResponse:
        index = min(self._page_index, len(self._event_pages) - 1)
        self._page_index += 1
        if self._event_delay:
            await asyncio.sleep(self._event_delay)
        sync_delay = self._sync_delay_pages.get(index, 0.0)
        if sync_delay:
            # Synchronous block: cancellation cannot interrupt it, so
            # wait_for returns late — the driver must judge the clock.
            time.sleep(sync_delay)
        return _StubResponse(200, {"data": self._event_pages[index]})


def _created_row(task_id: str = "task-stub") -> dict[str, Any]:
    return {
        "type": "session.task_created",
        "task_id": task_id,
        "tool": {"name": "bash_exec", "tool_use_id": "use-stub"},
        "summary": PROBE_COMMAND,
        "log_path": f".ma/tasks/{task_id}.log",
    }


def _completed_row(
    task_id: str = "task-stub", *, state: str = "succeeded", exit_code: int = 0
) -> dict[str, Any]:
    return {
        "type": "session.task_completed",
        "task_id": task_id,
        "state": state,
        "result": {
            "status": "ok" if exit_code == 0 else "error",
            "exit_code": exit_code,
            "output": f"{PROBE_MARKER}\n" if exit_code == 0 else "boom",
        },
    }


@pytest.mark.parametrize(
    "client_kwargs,expected_outcome,expected_stage",
    [
        ({"create_delay": 5.0}, "timeout", "create_session"),
        ({"create_status": 500}, "error", "create_session"),
        (
            {"post_exc": RuntimeError("boom")},
            "error",
            "post_message",
        ),
        ({"event_pages": [[]]}, "timeout", "await_task_created"),
        (
            {"event_pages": [[_created_row()]]},
            "timeout",
            "await_probe_terminal",
        ),
        (
            {
                "event_pages": [
                    [_created_row()],
                    [_created_row(), _completed_row(exit_code=3)],
                ]
            },
            "error",
            "await_probe_terminal",
        ),
        (
            {"event_pages": [[_created_row(), _completed_row()]], "event_delay": 5.0},
            "timeout",
            "await_task_created",
        ),
        # Late but otherwise valid terminal: the terminal poll returns
        # a successful completed row only after a synchronous delay
        # past the deadline (cancellation cannot interrupt it); the
        # explicit post-return clock judgement must still time out.
        (
            {
                "event_pages": [
                    [_created_row()],
                    [_created_row(), _completed_row()],
                ],
                "sync_delay_pages": {1: 0.4},
            },
            "timeout",
            "await_probe_terminal",
        ),
    ],
)
async def test_measure_session_ready_deadline_stages(
    client_kwargs, expected_outcome, expected_stage
):
    client = _StubClient(**client_kwargs)
    sample = await measure_session_ready_ms(
        client, machine_key="stub", group_label="cold", deadline_s=0.25
    )
    assert sample["outcome"] == expected_outcome, sample
    assert sample["stage"] == expected_stage, sample
    assert sample["proxy_only"] is True, sample
    if sample["outcome"] == "success":
        raise AssertionError("late or failed stages must never pass")
    # Late completion never passes: delayed polls past the deadline
    # are judged by the monotonic clock after wait_for returns.
