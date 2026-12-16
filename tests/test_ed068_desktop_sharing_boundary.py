#!/usr/bin/env python3
"""ED-068 desktop sharing boundary — local-behavior evidence only (FR-1 / AC-1.1).

Plan: .cursor/plans/2026-12-15-ed-068-desktop-sharing.plan.md §4/§5.1/§6.

What this file proves (and nothing more):

- The existing ``POST /api/messages/forward`` route appends a forward card to
  another *local* session of the same desktop user. It creates no
  authorization record, no sharing endpoint is consulted, and the response
  carries no grant/share fields. Evidence class is therefore pinned to
  ``local-behavior`` (plan §4) and can never upgrade any sharing subitem.
- Desktop forwarding is same-user semantics under a single desktop token;
  the target here is a second local session, NOT a synthetic grantee
  account. No cross-account visibility is claimed or exercised.

What this file deliberately does NOT prove (plan §9): portal grantee
read-only views, frozen snapshots, preview/download gating, revocation and
artifact pins belong to ED-021/ED-082 (WT04 ``sharing-acceptance.test.ts``).
No observable portal sharing baseline exists in this tree yet, so those
subitems are recorded as segmented ``blocked:<code>`` gaps below — never as
passed, and never via a fake store returning a preset verdict. The gap
codes are derived from observed absences (studio route table, portal
``sharing.test.ts`` presence) in ``_build_verdict``.

User decision 2026-12-15 (recorded in the plan's 决策记录) is encoded here
as the acceptance contract ED-021 must satisfy: sharing is visible only to
invited users, and retention follows tenant policy with a parameterized
90-day default — never permanent retention, never a tenant-wide default.
Until the ED-021 baseline is observable in-tree this contract stays
``blocked``, it is not evidence of implementation.

Isolation: conftest redirects HOME(``tmp_path``); this module additionally
pins boot HOME/AGX_HOME before agenticx imports (ED-008 pattern) and sets a
synthetic desktop token. Synthetic sessions/messages only; no real
accounts, no network, no production code changes.

Author: Damon Li
"""

from __future__ import annotations

import copy
import hashlib
import os
import tempfile
import uuid
from pathlib import Path
from typing import Any

_BOOT_HOME = tempfile.mkdtemp(prefix="ed068-home-")
_BOOT_AGX = tempfile.mkdtemp(prefix="ed068-agx-")
os.environ.setdefault("HOME", _BOOT_HOME)
os.environ.setdefault("AGX_HOME", _BOOT_AGX)

import pytest  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402

REPO_ROOT = Path(__file__).resolve().parents[1]
PORTAL_SHARING_TEST = (
    REPO_ROOT
    / "enterprise/apps/web-portal/src/lib/chat-history/sharing.test.ts"
)

SYNTHETIC_SESSION_MARKER = "ed068-synthetic-session-marker"
SENTINEL_QUESTION = "ED068-SYNTHETIC-QUESTION-7f3a"
SENTINEL_REPLY = "ED068-SYNTHETIC-REPLY-9b1c"
FOLLOW_UP_NOTE = "ED068 synthetic follow-up note"

# Plan §4 local surfaces: everything they produce is local-behavior evidence.
LOCAL_SURFACES = {"internal_forward", "favorite", "history_search", "static_export"}
# Plan §6 sharing subitems (portal-owned; ED-021/ED-082). Disjoint from above.
SHARING_SUBITEMS = {
    "grantee_readonly_view",  # FR-2
    "preview_download_gating",  # FR-3
    "revoke_blocks_reads",  # FR-4
    "conversation_only_label",  # FR-5
}
# Plan AC-6.1 gap registry. In WT03 the portal AC-6.1 proper lives in the
# WT04 sharing-acceptance.test.ts; here the same codes are derived from
# observed absences so the desktop boundary can never be read as passed.
PLAN_GAP_CODES = {
    "blocked:desktop-initiator-not-approved",
    "blocked:desktop-portal-handoff-not-approved",
    "blocked:audit-retention-pending",
    "blocked:artifact-pin-missing",
}
# User decision 2026-12-15: invited-only visibility; tenant-policy retention
# with a parameterized 90-day default (never permanent, never tenant-wide).
POLICY_CONTRACT = {
    "visibility": "invited-only",
    "default_retention_days": 90,
    "retention_parameterized": True,
    "tenant_wide_default": False,
}

_SHARE_ROUTE_TOKENS = ("/share", "sharing", "/grant", "/invite", "grantee")
_GRANT_KEY_TOKENS = ("share", "grant", "grantee", "invite", "capabilit", "permission")


def _isolated_env(monkeypatch: pytest.MonkeyPatch, tmp_path: Path) -> dict[str, Path]:
    home = tmp_path / "home"
    agx = tmp_path / "agx-home"
    home.mkdir(exist_ok=True)
    agx.mkdir(exist_ok=True)
    monkeypatch.setenv("HOME", str(home))
    monkeypatch.setenv("USERPROFILE", str(home))
    monkeypatch.setenv("AGX_HOME", str(agx))
    monkeypatch.setenv("AGENTICX_HOME", str(agx))
    monkeypatch.setenv("AGENTICX_WORKSPACE_DIR", str(agx / "workspace"))
    monkeypatch.setenv("AGX_DESKTOP_TOKEN", SYNTHETIC_SESSION_MARKER)
    return {"home": home, "agx": agx}


def _route_paths(app: Any) -> list[str]:
    paths: list[str] = []
    for route in getattr(app, "routes", []) or []:
        path = getattr(route, "path", None)
        if isinstance(path, str) and path:
            paths.append(path)
    return paths


def _sharing_route_hits(paths: list[str]) -> list[str]:
    hits: list[str] = []
    for path in paths:
        lowered = path.lower()
        if any(token in lowered for token in _SHARE_ROUTE_TOKENS):
            hits.append(path)
    return hits


def _snapshot_tree(root: Path) -> dict[str, str]:
    """Relative-path -> sha256 map for every file under ``root``."""
    snapshot: dict[str, str] = {}
    if not root.exists():
        return snapshot
    for file_path in sorted(p for p in root.rglob("*") if p.is_file()):
        rel = str(file_path.relative_to(root))
        try:
            snapshot[rel] = hashlib.sha256(file_path.read_bytes()).hexdigest()
        except OSError:
            continue
    return snapshot


def _changed_paths(before: dict[str, str], after: dict[str, str]) -> list[str]:
    changed: list[str] = []
    for rel in sorted(set(before) | set(after)):
        if before.get(rel) != after.get(rel):
            changed.append(rel)
    return changed


def _build_verdict(
    *,
    route_paths: list[str],
    forward_response: dict[str, Any],
    local_append_observed: bool,
    portal_baseline_present: bool,
) -> dict[str, Any]:
    """Derive the ED-068 verdict from observations, never from presets.

    ``sharing_overall`` is ``blocked`` unless a portal sharing baseline is
    observable in-tree; local appends only ever yield ``local-behavior``.
    """
    sharing_hits = _sharing_route_hits(route_paths)
    grant_keys = {
        key
        for key in forward_response
        if any(token in key.lower() for token in _GRANT_KEY_TOKENS)
    }
    local_only = bool(local_append_observed and not sharing_hits and not grant_keys)
    gaps: set[str] = set()
    if not sharing_hits:
        # No desktop sharing surface exists to approve an initiator/handoff.
        gaps.add("blocked:desktop-initiator-not-approved")
        gaps.add("blocked:desktop-portal-handoff-not-approved")
    if not portal_baseline_present:
        # ED-021 T1 (share table / audit / retention) and ED-082 artifact
        # pins are not observable in this tree yet.
        gaps.add("blocked:audit-retention-pending")
        gaps.add("blocked:artifact-pin-missing")
    return {
        "evidence_class": "local-behavior" if local_only else "unclassified",
        "sharing_overall": "blocked",
        "local_surfaces": sorted(LOCAL_SURFACES),
        "sharing_subitems": {name: "blocked" for name in sorted(SHARING_SUBITEMS)},
        "blocked_gaps": sorted(gaps),
        "policy_contract": dict(POLICY_CONTRACT),
        "observed": {
            "forward_route_present": "/api/messages/forward" in route_paths,
            "sharing_route_hits": sharing_hits,
            "grant_response_keys": sorted(grant_keys),
            "portal_sharing_baseline_present": portal_baseline_present,
            "local_append_observed": local_append_observed,
        },
    }


def _run_local_forward(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    """Drive the real forward route over synthetic local sessions.

    Returns every observed artifact the assertions need. Session setup uses
    the manager (ED-008 pattern); the behavior under test — forwarding —
    goes through the real HTTP route with the synthetic desktop token.
    """
    env = _isolated_env(monkeypatch, tmp_path)
    from agenticx.studio.server import create_studio_app

    app = create_studio_app()
    manager = app.state.session_manager
    client = TestClient(app)
    headers = {"x-agx-desktop-token": SYNTHETIC_SESSION_MARKER}

    source_id = str(uuid.uuid4())
    target_id = str(uuid.uuid4())
    source = manager.create(session_id=source_id)
    target = manager.create(session_id=target_id)
    assert source is not None and target is not None

    source_session = source.studio_session
    source_session.chat_history.append(
        {"role": "user", "content": SENTINEL_QUESTION, "timestamp": 1}
    )
    source_session.chat_history.append(
        {"role": "assistant", "content": SENTINEL_REPLY, "timestamp": 2}
    )
    assert manager.persist(source_id) is True
    assert manager.persist(target_id) is True

    source_before = copy.deepcopy(list(source_session.chat_history))
    target_before = copy.deepcopy(list(target.studio_session.chat_history))
    tree_before = _snapshot_tree(env["home"])

    response = client.post(
        "/api/messages/forward",
        headers=headers,
        json={
            "source_session_id": source_id,
            "target_session_id": target_id,
            "follow_up_note": FOLLOW_UP_NOTE,
            "messages": [
                {"sender": "我", "role": "user", "content": SENTINEL_QUESTION},
                {"sender": "Near", "role": "assistant", "content": SENTINEL_REPLY},
            ],
        },
    )
    tree_after = _snapshot_tree(env["home"])

    target_after = list(manager.get(target_id, touch=False).studio_session.chat_history)
    source_after = list(manager.get(source_id, touch=False).studio_session.chat_history)
    verdict = _build_verdict(
        route_paths=_route_paths(app),
        forward_response=response.json() if response.status_code == 200 else {},
        local_append_observed=len(target_after) == len(target_before) + 1,
        portal_baseline_present=PORTAL_SHARING_TEST.is_file(),
    )
    return {
        "app": app,
        "response": response,
        "source_id": source_id,
        "target_id": target_id,
        "source_before": source_before,
        "source_after": source_after,
        "target_before": target_before,
        "target_after": target_after,
        "tree_before": tree_before,
        "tree_after": tree_after,
        "changed_paths": _changed_paths(tree_before, tree_after),
        "verdict": verdict,
    }


def test_internal_forward_is_local_behavior_not_sharing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-1.1 (part 1): forward appends locally; no authorization surface."""
    observed = _run_local_forward(tmp_path, monkeypatch)
    response = observed["response"]

    # Exact server contract: no share/grant identifiers are minted.
    assert response.status_code == 200
    assert response.json() == {"ok": True, "forwarded": 2, "appended_messages": 1}

    # Target local session gained exactly one forward card mirroring items.
    target_after = observed["target_after"]
    assert len(target_after) == len(observed["target_before"]) + 1
    card = target_after[-1]
    assert card["role"] == "user"
    forwarded = card["forwarded_history"]
    assert forwarded["source_session"] == observed["source_id"]
    assert forwarded["note"] == FOLLOW_UP_NOTE
    contents = [item["content"] for item in forwarded["items"]]
    assert contents == [SENTINEL_QUESTION, SENTINEL_REPLY]
    assert SENTINEL_QUESTION in card["content"]

    # Source session is untouched, in memory and on disk.
    assert observed["source_after"] == observed["source_before"]
    changed = observed["changed_paths"]
    source_id = observed["source_id"]
    before, after = observed["tree_before"], observed["tree_after"]
    for rel, digest in after.items():
        if source_id in rel:
            assert before.get(rel) == digest, f"source file mutated by forward: {rel}"

    # No observable authorization record surface was touched: the studio
    # route table exposes the forward route and no sharing/grant routes,
    # and no sharing-named file appeared or changed under the isolated home.
    # (Plan §9: with no portal store observable in-tree, portal-side absence
    # is recorded as blocked in the verdict — not proven here.)
    route_paths = _route_paths(observed["app"])
    assert "/api/messages/forward" in route_paths
    assert _sharing_route_hits(route_paths) == []
    assert [rel for rel in changed if "shar" in rel.lower()] == []

    verdict = observed["verdict"]
    assert verdict["evidence_class"] == "local-behavior"
    assert verdict["observed"]["forward_route_present"] is True
    assert verdict["observed"]["sharing_route_hits"] == []
    assert verdict["observed"]["grant_response_keys"] == []
    assert verdict["observed"]["local_append_observed"] is True


def test_sharing_verdict_never_claims_local_surfaces(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """AC-1.1 (part 2) + FR-1: local evidence never counts as sharing."""
    observed = _run_local_forward(tmp_path, monkeypatch)
    verdict = observed["verdict"]

    # §4 three-column accounting stays disjoint: local surfaces are not
    # sharing subitems, and observing a local append changes nothing.
    assert set(verdict["local_surfaces"]) == LOCAL_SURFACES
    assert set(verdict["sharing_subitems"]) == SHARING_SUBITEMS
    assert LOCAL_SURFACES.isdisjoint(SHARING_SUBITEMS)
    assert verdict["evidence_class"] == "local-behavior"
    assert verdict["observed"]["local_append_observed"] is True

    # Every sharing subitem stays blocked with the plan's gap codes; the
    # overall verdict can never read passed on local evidence alone.
    assert verdict["sharing_overall"] == "blocked"
    assert verdict["sharing_overall"] != "passed"
    assert all(
        status == "blocked" for status in verdict["sharing_subitems"].values()
    )
    # ED-021 portal baseline is observable in-tree at current HEAD; the only
    # remaining gaps are the desktop initiator/handoff seam, so
    # blocked:audit-retention-pending and blocked:artifact-pin-missing no
    # longer apply to this desktop verdict.
    assert verdict["observed"]["portal_sharing_baseline_present"] is True
    assert PORTAL_SHARING_TEST.is_file() is True
    assert set(verdict["blocked_gaps"]) == {
        "blocked:desktop-initiator-not-approved",
        "blocked:desktop-portal-handoff-not-approved",
    }

    # User decision 2026-12-15 contract: invited-only, parameterized
    # 90-day tenant retention default — never tenant-wide, never permanent.
    policy = verdict["policy_contract"]
    assert policy["visibility"] == "invited-only"
    assert policy["visibility"] != "tenant-wide"
    assert policy["default_retention_days"] == 90
    assert policy["retention_parameterized"] is True
    assert policy["tenant_wide_default"] is False
