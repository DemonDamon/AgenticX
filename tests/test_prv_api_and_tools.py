"""Tests for the Studio PRV REST routes and Meta-Agent PRV tools.

Author: Damon Li
"""

from __future__ import annotations

import base64
import shutil
import struct
import zlib
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from agenticx.studio.prv_routes import register_prv_routes
from agenticx.tools.prv.tools import (
    PRV_TOOL_NAMES,
    dispatch_prv_tool,
    merge_prv_tools_into,
    prv_tools_enabled,
)

TOKEN_HEADERS = {"x-agx-desktop-token": "test-token"}


def make_png(width: int, height: int, rgb: tuple[int, int, int]) -> bytes:
    """Build a valid solid-color PNG using only the standard library."""
    scanlines = b"".join(b"\x00" + bytes(rgb) * width for _ in range(height))
    compressed = zlib.compress(scanlines)

    def chunk(tag: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return (
        b"\x89PNG\r\n\x1a\n"
        + chunk(b"IHDR", ihdr)
        + chunk(b"IDAT", compressed)
        + chunk(b"IEND", b"")
    )


def _frame_b64(rgb: tuple[int, int, int]) -> str:
    return base64.b64encode(make_png(16, 12, rgb)).decode("ascii")


def _make_client(tmp_path: Path) -> TestClient:
    app = FastAPI()

    def _check_token(token: str | None) -> None:
        if token != "test-token":
            raise HTTPException(status_code=401, detail="invalid desktop token")

    register_prv_routes(app, _check_token, store_root=tmp_path / "prv")
    return TestClient(app)


def _step_payload(action: str, label: str, frame_b64: str, **extra: Any) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "action": action,
        "target_label": label,
        "selector_hint": "idx:4",
        "bbox": {"x": 2, "y": 1, "width": 6, "height": 4},
        "narration": f"Do {action} on {label}",
        "caption": f"Step: {label}",
        "verify_status": "confirmed",
        "generation_id": 1,
        "duration_ms": 1000,
        "frame_b64": frame_b64,
    }
    payload.update(extra)
    return payload


def test_prv_routes_create_step_stop_and_compose(tmp_path: Path) -> None:
    client = _make_client(tmp_path)

    created = client.post(
        "/api/prv/runs",
        json={
            "session_id": "sess_a",
            "kind": "prv",
            "title": "Approval flow",
            "run_id": "prv_001",
        },
        headers=TOKEN_HEADERS,
    )
    assert created.status_code == 200, created.text
    assert created.json()["ok"] is True
    assert created.json()["manifest"]["status"] == "recording"
    assert created.json()["manifest"]["step_count"] == 0

    first = client.post(
        "/api/prv/runs/prv_001/steps",
        json=_step_payload("click", "Submit", _frame_b64((220, 40, 40))),
        headers=TOKEN_HEADERS,
    )
    assert first.status_code == 200, first.text
    assert first.json()["step"]["step_index"] == 1
    assert first.json()["step"]["frame_relpath"] == "frames/step_0001.png"
    assert first.json()["manifest"]["step_count"] == 1

    # Data-URI prefixed frames must be accepted as well.
    second = client.post(
        "/api/prv/runs/prv_001/steps",
        json=_step_payload(
            "click",
            "Approve",
            "data:image/png;base64," + _frame_b64((40, 220, 40)),
        ),
        headers=TOKEN_HEADERS,
    )
    assert second.status_code == 200, second.text
    assert second.json()["step"]["step_index"] == 2
    assert second.json()["manifest"]["step_count"] == 2

    detail = client.get(
        "/api/prv/runs/prv_001", params={"session_id": "sess_a"}, headers=TOKEN_HEADERS
    )
    assert detail.status_code == 200, detail.text
    assert len(detail.json()["steps"]) == 2
    # Cross-session lookup without session_id must also succeed.
    detail_no_session = client.get("/api/prv/runs/prv_001", headers=TOKEN_HEADERS)
    assert detail_no_session.status_code == 200, detail_no_session.text

    listing = client.get(
        "/api/prv/runs", params={"session_id": "sess_a"}, headers=TOKEN_HEADERS
    )
    assert listing.status_code == 200, listing.text
    assert listing.json()["count"] == 1
    assert listing.json()["runs"][0]["run_id"] == "prv_001"

    stopped = client.post(
        "/api/prv/runs/prv_001/stop", json={}, headers=TOKEN_HEADERS
    )
    assert stopped.status_code == 200, stopped.text
    assert stopped.json()["manifest"]["status"] == "stopped"

    composed = client.post(
        "/api/prv/runs/prv_001/compose", json={}, headers=TOKEN_HEADERS
    )
    assert composed.status_code == 200, composed.text
    assert composed.json()["ok"] is True
    assert composed.json()["result"]["ok"] is True

    run_dir = tmp_path / "prv" / "sess_a" / "prv_001"
    if shutil.which("ffmpeg") is not None:
        assert composed.json()["manifest"]["status"] == "composed"
        assert (run_dir / "output.mp4").exists()
        assert (run_dir / "output.mp4").stat().st_size > 1024
    else:
        assert composed.json()["manifest"]["status"] == "degraded"
        assert composed.json()["result"]["degraded"] is True
    assert (run_dir / "replay.html").exists()


def test_prv_routes_enforce_auth_and_reject_invalid_ids(tmp_path: Path) -> None:
    client = _make_client(tmp_path)

    missing = client.post(
        "/api/prv/runs",
        json={"session_id": "sess_a", "kind": "prv", "run_id": "prv_001"},
    )
    assert missing.status_code in (401, 403)

    wrong = client.get(
        "/api/prv/runs", headers={"x-agx-desktop-token": "wrong-token"}
    )
    assert wrong.status_code in (401, 403)

    traversal = client.post(
        "/api/prv/runs",
        json={"session_id": "../bad", "kind": "prv", "run_id": "prv_001"},
        headers=TOKEN_HEADERS,
    )
    assert traversal.status_code == 400, traversal.text

    bad_kind = client.post(
        "/api/prv/runs",
        json={"session_id": "sess_a", "kind": "movie", "run_id": "prv_001"},
        headers=TOKEN_HEADERS,
    )
    assert bad_kind.status_code == 400, bad_kind.text

    bad_run_id = client.post(
        "/api/prv/runs",
        json={"session_id": "sess_a", "kind": "prv", "run_id": "../bad"},
        headers=TOKEN_HEADERS,
    )
    assert bad_run_id.status_code == 400, bad_run_id.text

    not_found = client.get(
        "/api/prv/runs/prv_missing", headers=TOKEN_HEADERS
    )
    assert not_found.status_code == 404, not_found.text

    bad_query_session = client.get(
        "/api/prv/runs/prv_001",
        params={"session_id": "../bad"},
        headers=TOKEN_HEADERS,
    )
    assert bad_query_session.status_code == 400, bad_query_session.text


def test_prv_routes_compare_and_download_artifacts(tmp_path: Path) -> None:
    client = _make_client(tmp_path)
    frames = [_frame_b64((220, 40, 40)), _frame_b64((40, 220, 40))]
    labels = ["Submit", "Approve"]

    for run_id, kind in (("prv_001", "prv"), ("acc_001", "acceptance")):
        created = client.post(
            "/api/prv/runs",
            json={
                "session_id": "sess_a",
                "kind": kind,
                "title": run_id,
                "run_id": run_id,
            },
            headers=TOKEN_HEADERS,
        )
        assert created.status_code == 200, created.text
        for label, frame in zip(labels, frames, strict=True):
            added = client.post(
                f"/api/prv/runs/{run_id}/steps",
                json=_step_payload("click", label, frame),
                headers=TOKEN_HEADERS,
            )
            assert added.status_code == 200, added.text

    composed = client.post(
        "/api/prv/runs/prv_001/compose", json={}, headers=TOKEN_HEADERS
    )
    assert composed.status_code == 200, composed.text

    compared = client.post(
        "/api/prv/compare",
        json={
            "prv_run_id": "prv_001",
            "acceptance_run_id": "acc_001",
            "session_id": "sess_a",
        },
        headers=TOKEN_HEADERS,
    )
    assert compared.status_code == 200, compared.text
    body = compared.json()
    assert body["ok"] is True
    assert body["report"]["overall_status"] == "passed"
    assert body["report"]["matched_count"] == 2
    assert Path(body["compare_json_path"]).exists()
    assert Path(body["compare_html_path"]).exists()

    replay = client.get(
        "/api/prv/runs/prv_001/artifact/replay", headers=TOKEN_HEADERS
    )
    assert replay.status_code == 200, replay.text
    assert "text/html" in replay.headers["content-type"]

    compare_html = client.get(
        "/api/prv/runs/prv_001/artifact/compare_html", headers=TOKEN_HEADERS
    )
    assert compare_html.status_code == 200, compare_html.text
    assert "text/html" in compare_html.headers["content-type"]

    compare_json = client.get(
        "/api/prv/runs/prv_001/artifact/compare_json", headers=TOKEN_HEADERS
    )
    assert compare_json.status_code == 200, compare_json.text
    assert compare_json.json()["overall_status"] == "passed"

    unknown_kind = client.get(
        "/api/prv/runs/prv_001/artifact/bogus", headers=TOKEN_HEADERS
    )
    assert unknown_kind.status_code == 400, unknown_kind.text

    missing_artifact = client.get(
        "/api/prv/runs/acc_001/artifact/compare_html", headers=TOKEN_HEADERS
    )
    assert missing_artifact.status_code == 404, missing_artifact.text


def test_prv_tools_merge_and_end_to_end_dispatch(tmp_path: Path) -> None:
    root = tmp_path / "prv"
    tools: list[dict[str, Any]] = []
    merged = merge_prv_tools_into(tools)
    names = [
        str(t.get("function", {}).get("name", ""))
        for t in merged
        if isinstance(t, dict)
    ]
    assert set(names) == set(PRV_TOOL_NAMES)
    assert len(names) == len(set(names)) == 4

    # Merging again must not duplicate tools.
    remerged = merge_prv_tools_into(merged)
    remerged_names = [
        str(t.get("function", {}).get("name", ""))
        for t in remerged
        if isinstance(t, dict)
    ]
    assert len(remerged_names) == 4

    started = dispatch_prv_tool(
        "prv_start_recording",
        {
            "session_id": "sess_tools",
            "run_id": "prv_tool_001",
            "kind": "prv",
            "title": "Tool flow",
        },
        None,
        store_root=root,
    )
    assert started["ok"] is True, started
    assert started["manifest"]["run_id"] == "prv_tool_001"

    for label, rgb in (("Submit", (220, 40, 40)), ("Approve", (40, 220, 40))):
        recorded = dispatch_prv_tool(
            "prv_record_step",
            {
                "session_id": "sess_tools",
                "run_id": "prv_tool_001",
                **_step_payload("click", label, _frame_b64(rgb)),
            },
            None,
            store_root=root,
        )
        assert recorded["ok"] is True, recorded

    composed = dispatch_prv_tool(
        "prv_compose_video",
        {"session_id": "sess_tools", "run_id": "prv_tool_001"},
        None,
        store_root=root,
    )
    assert composed["ok"] is True, composed

    acc_started = dispatch_prv_tool(
        "prv_start_recording",
        {
            "session_id": "sess_tools",
            "run_id": "acc_tool_001",
            "kind": "acceptance",
            "title": "Tool acceptance",
            "baseline_run_id": "prv_tool_001",
        },
        None,
        store_root=root,
    )
    assert acc_started["ok"] is True, acc_started
    for label, rgb in (("Submit", (220, 40, 40)), ("Approve", (40, 220, 40))):
        recorded = dispatch_prv_tool(
            "prv_record_step",
            {
                "session_id": "sess_tools",
                "run_id": "acc_tool_001",
                **_step_payload("click", label, _frame_b64(rgb)),
            },
            None,
            store_root=root,
        )
        assert recorded["ok"] is True, recorded

    compared = dispatch_prv_tool(
        "prv_compare_acceptance",
        {
            "session_id": "sess_tools",
            "prv_run_id": "prv_tool_001",
            "acceptance_run_id": "acc_tool_001",
        },
        None,
        store_root=root,
    )
    assert compared["ok"] is True, compared
    assert compared["report"]["overall_status"] == "passed"
    assert Path(compared["compare_html_path"]).exists()


def test_prv_tools_respect_env_disable_switch(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("AGX_PRV_ENABLED", "0")
    assert prv_tools_enabled() is False

    tools: list[dict[str, Any]] = [{"type": "function", "function": {"name": "keep_me"}}]
    merged = merge_prv_tools_into(tools)
    assert merged == tools
    assert len(merged) == 1

    result = dispatch_prv_tool("prv_start_recording", {"session_id": "s"}, None)
    assert result["ok"] is False
    assert result["error"] == "prv_disabled"


def test_prv_routes_version_numbering_rename_and_delete(tmp_path: Path) -> None:
    client = _make_client(tmp_path)
    for rid in ("prv_v1", "prv_v2"):
        resp = client.post(
            "/api/prv/runs",
            json={"session_id": "sess_ver", "run_id": rid, "kind": "prv", "title": "登录流程"},
            headers=TOKEN_HEADERS,
        )
        assert resp.status_code == 200, resp.text

    listed = client.get("/api/prv/runs", headers=TOKEN_HEADERS)
    assert listed.status_code == 200
    versions = {row["run_id"]: row["version"] for row in listed.json()["runs"]}
    assert versions["prv_v1"] == 1
    assert versions["prv_v2"] == 2

    patched = client.patch(
        "/api/prv/runs/prv_v2",
        json={"session_id": "sess_ver", "title": "登录流程优化版"},
        headers=TOKEN_HEADERS,
    )
    assert patched.status_code == 200
    assert patched.json()["manifest"]["title"] == "登录流程优化版"

    deleted = client.delete("/api/prv/runs/prv_v1?session_id=sess_ver", headers=TOKEN_HEADERS)
    assert deleted.status_code == 200
    assert deleted.json()["ok"] is True
    assert deleted.json()["deleted"] == "prv_v1"

    remaining = client.get("/api/prv/runs?session_id=sess_ver", headers=TOKEN_HEADERS).json()["runs"]
    assert [row["run_id"] for row in remaining] == ["prv_v2"]
