"""ED-098 personal KB + QA-pair KB offline pin (10 cases).

Plan: 2026-12-16-ed-098-personal-qa-kb (FR-1..FR-8).
Offline only: deterministic fake embedding, tmp Chroma, no network.
Collection name must be >= 3 chars ("ed098") or Chroma rejects it.
Synchronous: no asyncio markers needed.
"""

from __future__ import annotations

import hashlib
from pathlib import Path
from typing import List

import pytest

pytest.importorskip("chromadb")

from agenticx.studio.kb import (  # noqa: E402
    ChunkingSpec,
    EmbeddingSpec,
    FileFilterSpec,
    KBConfig,
    KBDocumentStatus,
    KBError,
    KBRuntime,
    RetrievalSpec,
    VectorStoreSpec,
)


class _DeterministicEmbedding:
    """Hash-based embedding provider (copied shape from test_kb_runtime)."""

    def __init__(self, dim: int = 8) -> None:
        self.dim = dim

    def embed(self, texts: List[str]) -> List[List[float]]:
        vectors: List[List[float]] = []
        for text in texts:
            buckets = [0.0] * self.dim
            for token in (text or "").lower().split():
                digest = hashlib.md5(token.encode("utf-8")).digest()
                for i in range(self.dim):
                    buckets[i] += digest[i] / 255.0
            norm = sum(v * v for v in buckets) ** 0.5
            if norm == 0:
                buckets[0] = 1.0
                norm = 1.0
            vectors.append([v / norm for v in buckets])
        return vectors

    def embed_documents(self, texts: List[str]) -> List[List[float]]:
        return self.embed(texts)


def _make_config(tmp_path: Path, dim: int = 8) -> KBConfig:
    return KBConfig(
        enabled=True,
        vector_store=VectorStoreSpec(
            backend="chroma",
            path=str(tmp_path / "chroma"),
            collection="ed098",
        ),
        embedding=EmbeddingSpec(provider="ollama", model="bge-m3", dim=dim),
        chunking=ChunkingSpec(strategy="recursive", chunk_size=200, chunk_overlap=20),
        file_filters=FileFilterSpec(
            extensions=[".md", ".txt", ".json"], max_file_size_mb=10
        ),
        retrieval=RetrievalSpec(top_k=5),
    )


def _build_runtime(tmp_path: Path, dim: int = 8) -> KBRuntime:
    runtime = KBRuntime(
        config=_make_config(tmp_path, dim=dim), registry_dir=tmp_path / "kb"
    )
    runtime._embedding_provider = _DeterministicEmbedding(dim=dim)  # type: ignore[attr-defined]
    return runtime


# --------------------------------------------------------------------------- #
# FR-1 personal document: three channels hit same chunk with citation shape  #
# --------------------------------------------------------------------------- #


def test_personal_doc_ingest_and_citation_shape(tmp_path):
    runtime = _build_runtime(tmp_path)
    src = tmp_path / "personal_note.md"
    src.write_text(
        "# Personal note\n\nED098PERSONALMARKER refund policy window is thirty days.\n",
        encoding="utf-8",
    )
    doc = runtime.register_document(str(src))
    report = runtime.ingest_document(doc.id)
    assert report.success == 1
    stored = runtime.get_document(doc.id)
    assert stored is not None
    assert stored.status == KBDocumentStatus.DONE
    assert stored.chunks >= 1

    query = "ED098PERSONALMARKER refund policy window"
    top_ids = {}
    for mode in ("vector", "bm25", "hybrid"):
        hits = runtime.search(query, top_k=5, retrieval_mode=mode)
        assert hits, mode
        top = hits[0]
        top_ids[mode] = top.id
        assert "ED098PERSONALMARKER" in top.text
        assert top.source.uri == str(src.resolve()) or top.source.uri == str(src)
        assert top.source.title == "personal_note.md"
        assert top.source.chunk_index == 0
        assert top.metadata.get("document_id") == doc.id
        assert top.metadata.get("kind") is None
    # hybrid included: in this single-chunk fixture all channels agree on top-1
    assert top_ids["vector"] == top_ids["bm25"] == top_ids["hybrid"]


# --------------------------------------------------------------------------- #
# FR-2 private brain mount isolation matrix                                    #
# --------------------------------------------------------------------------- #


def test_private_brain_mount_isolation(tmp_path, monkeypatch):
    from agenticx.avatar.registry import AvatarRegistry
    from agenticx.brain.manager import BrainManager
    from agenticx.brain.mount import brain_visible_to, resolve_mounted_brain_ids
    from agenticx.brain.registry import BrainError, BrainRegistry
    from agenticx.brain.types import BrainScope, BrainType
    from agenticx.studio.kb.manager import KBManager

    brains = tmp_path / "brains"
    avatars = tmp_path / "avatars"
    cfg = tmp_path / "config.yaml"
    cfg.write_text("knowledge_base:\n  enabled: true\n", encoding="utf-8")
    monkeypatch.setattr("agenticx.brain.registry.AGENTICX_HOME", tmp_path)
    monkeypatch.setattr("agenticx.brain.registry.BRAINS_ROOT", brains)
    monkeypatch.setattr(
        "agenticx.brain.registry.REGISTRY_FILE", brains / "registry.json"
    )
    monkeypatch.setattr("agenticx.brain.registry.CONFIG_YAML", cfg)
    monkeypatch.setattr("agenticx.brain.registry.AVATARS_ROOT", avatars)
    monkeypatch.setattr(
        "agenticx.brain.registry.LEGACY_KB_REGISTRY", tmp_path / "storage" / "kb"
    )
    monkeypatch.setattr("agenticx.avatar.registry.AVATARS_ROOT", avatars)
    BrainRegistry.reset_for_tests()
    BrainManager.reset_for_tests()
    KBManager.reset_for_tests()
    try:
        av_reg = AvatarRegistry(avatars)
        owner = av_reg.create_avatar(name="Owner A")
        other = av_reg.create_avatar(name="Other B")
        reg = BrainRegistry.instance()
        reg.bootstrap()
        private = reg.create(
            name="Private Docs",
            brain_type=BrainType.DOCS,
            scope=BrainScope.PRIVATE,
            owner_avatar_id=owner.id,
        )
        glob = reg.create(name="Global Docs", brain_type=BrainType.DOCS)
        assert (avatars / owner.id / "brains" / private.id).exists()

        # brain_visible_to matrix
        assert brain_visible_to(private, owner.id) is True
        assert brain_visible_to(private, other.id) is False
        assert brain_visible_to(private, None) is False
        assert brain_visible_to(private, "") is False
        assert brain_visible_to(glob, owner.id) is True
        assert brain_visible_to(glob, other.id) is True
        assert brain_visible_to(glob, None) is True
        assert brain_visible_to(glob, "") is True

        # default mount (None) is global-only for everyone
        for aid in (owner.id, other.id, None, ""):
            ids = resolve_mounted_brain_ids(
                avatar_id=aid, brains_enabled=None, brain_type=BrainType.DOCS
            )
            assert private.id not in ids
            assert glob.id in ids

        # explicit mount list
        assert resolve_mounted_brain_ids(
            avatar_id=owner.id,
            brains_enabled=[private.id],
            brain_type=BrainType.DOCS,
        ) == [private.id]
        assert resolve_mounted_brain_ids(
            avatar_id=other.id,
            brains_enabled=[private.id],
            brain_type=BrainType.DOCS,
        ) == []
        assert resolve_mounted_brain_ids(
            avatar_id=None,
            brains_enabled=[private.id],
            brain_type=BrainType.DOCS,
        ) == []
        assert resolve_mounted_brain_ids(
            avatar_id="",
            brains_enabled=[private.id],
            brain_type=BrainType.DOCS,
        ) == []

        with pytest.raises(BrainError):
            reg.create(
                name="No Owner",
                brain_type=BrainType.DOCS,
                scope=BrainScope.PRIVATE,
                owner_avatar_id=None,
            )
    finally:
        BrainRegistry.reset_for_tests()
        BrainManager.reset_for_tests()
        KBManager.reset_for_tests()


# --------------------------------------------------------------------------- #
# FR-3 legacy manual mode folds to auto                                        #
# --------------------------------------------------------------------------- #


def test_legacy_manual_mode_folds_to_auto():
    cfg_manual = KBConfig.from_dict({"retrieval": {"mode": "manual"}})
    assert cfg_manual.retrieval.mode == "auto"
    cfg_always = KBConfig.from_dict({"retrieval": {"mode": "always"}})
    assert cfg_always.retrieval.mode == "always"
    cfg_hybrid = KBConfig.from_dict({"retrieval": {"retrieval_mode": "hybrid"}})
    assert cfg_hybrid.retrieval.retrieval_mode == "hybrid"


# --------------------------------------------------------------------------- #
# FR-4 QA upsert + search returns intact pair                                  #
# --------------------------------------------------------------------------- #

_Q = "What is the ED098 refund window?"
_A = "ED098ANSWER refunds close thirty days after purchase date."


def test_qa_pair_upsert_search_returns_intact_pair(tmp_path):
    runtime = _build_runtime(tmp_path)
    pair = runtime.upsert_qa_pair(_Q, _A)
    assert pair.id.startswith("qa_")
    assert pair.question == _Q
    assert pair.answer == _A
    expected_text = f"Q: {_Q}\nA: {_A}"
    expected_id = f"qa_{pair.id}::000000"

    # vector: exact question embedding == chunk embedding -> rank-1 + kind meta
    v_hits = runtime.search(_Q, top_k=5, retrieval_mode="vector")
    assert v_hits and v_hits[0].id == expected_id
    assert v_hits[0].text == expected_text
    assert v_hits[0].metadata.get("kind") == "qa"
    assert v_hits[0].metadata.get("qa_id") == pair.id
    assert v_hits[0].metadata.get("question") == _Q
    assert v_hits[0].metadata.get("document_id") == f"qa_{pair.id}"
    assert v_hits[0].source.uri == f"qa://{pair.id}"
    assert (v_hits[0].source.title or "").startswith("QA: ")
    assert v_hits[0].source.chunk_index == 0

    # bm25: rank-1 intact; FTS metadata carries source_path/title, not kind
    b_hits = runtime.search(_Q, top_k=5, retrieval_mode="bm25")
    assert b_hits and b_hits[0].id == expected_id
    assert b_hits[0].text == expected_text
    assert b_hits[0].source.uri == f"qa://{pair.id}"
    assert (b_hits[0].source.title or "").startswith("QA: ")

    # hybrid under fake embeddings may tie: membership + intact text only
    h_hits = runtime.search(_Q, top_k=5, retrieval_mode="hybrid")
    by_id = {h.id: h for h in h_hits}
    assert expected_id in by_id
    assert by_id[expected_id].text == expected_text

    # no hit may split question/answer for a qa chunk
    for hit in v_hits + b_hits + h_hits:
        if hit.metadata.get("kind") == "qa" or hit.source.uri.startswith("qa://"):
            assert hit.text.startswith("Q: ")
            assert "\nA: " in hit.text

    assert runtime.stats()["qa_pair_count"] == 1


# --------------------------------------------------------------------------- #
# FR-5 bulk import + validation                                                #
# --------------------------------------------------------------------------- #


def test_qa_bulk_import_validation(tmp_path):
    runtime = _build_runtime(tmp_path)
    result = runtime.import_qa_pairs(
        [
            {"question": "ED098 import one?", "answer": "ED098IMPORTONE answer"},
            {"question": "ED098 import two?", "answer": "ED098IMPORTTWO answer"},
            {"question": "ED098 import three?"},
            {"question": "   ", "answer": "orphan answer"},
        ]
    )
    assert result["created"] == 2
    assert len(result["failed"]) == 2
    assert {f["index"] for f in result["failed"]} == {2, 3}
    for f in result["failed"]:
        assert f["error"]
    assert len(runtime.list_qa_pairs()) == 2


def test_qa_pair_requires_question_and_answer(tmp_path):
    runtime = _build_runtime(tmp_path)
    with pytest.raises(KBError, match="QA pair question is required"):
        runtime.upsert_qa_pair("", "x")
    with pytest.raises(KBError, match="QA pair answer is required"):
        runtime.upsert_qa_pair("x", " ")


# --------------------------------------------------------------------------- #
# FR-6 update replaces answer, same id, single chunk                           #
# --------------------------------------------------------------------------- #


def test_qa_pair_update_replaces_answer(tmp_path):
    runtime = _build_runtime(tmp_path)
    pair = runtime.upsert_qa_pair(_Q, "OLDPASSAGE old window text")
    updated = runtime.upsert_qa_pair(
        _Q, "NEWPASSAGE new window text", pair_id=pair.id
    )
    assert updated.id == pair.id
    assert updated.updated_at >= updated.created_at
    assert len(runtime.list_qa_pairs()) == 1

    hits = runtime.search(_Q, top_k=5, retrieval_mode="bm25")
    assert hits
    assert hits[0].text == f"Q: {_Q}\nA: NEWPASSAGE new window text"
    assert all("OLD PASSAGE" not in h.text and "OLDPASSAGE" not in h.text for h in hits)
    assert any("NEWPASSAGE" in h.text for h in hits)


# --------------------------------------------------------------------------- #
# FR-7 delete removes vector + FTS + registry                                  #
# --------------------------------------------------------------------------- #


def test_qa_pair_delete_removes_index(tmp_path):
    runtime = _build_runtime(tmp_path)
    pair = runtime.upsert_qa_pair(_Q, _A)
    assert runtime.stats()["qa_pair_count"] == 1
    chunk_id = f"qa_{pair.id}::000000"

    assert runtime.delete_qa_pair(pair.id) is True
    assert runtime.get_qa_pair(pair.id) is None
    assert runtime.stats()["qa_pair_count"] == 0
    for mode in ("vector", "bm25", "hybrid"):
        hits = runtime.search(_Q, top_k=5, retrieval_mode=mode)
        assert all(h.id != chunk_id for h in hits), mode
        assert all(h.metadata.get("qa_id") != pair.id for h in hits), mode
        assert all(h.source.uri != f"qa://{pair.id}" for h in hits), mode
    assert runtime.delete_qa_pair(pair.id) is False


# --------------------------------------------------------------------------- #
# FR-8 brain routes round-trip + code-brain gating                             #
# --------------------------------------------------------------------------- #


@pytest.fixture()
def isolated_brain_routes(tmp_path, monkeypatch):
    from agenticx.brain.manager import BrainManager
    from agenticx.brain.registry import BrainRegistry
    from agenticx.studio.kb.manager import KBManager

    brains = tmp_path / "brains"
    avatars = tmp_path / "avatars"
    cfg = tmp_path / "config.yaml"
    cfg.write_text("knowledge_base:\n  enabled: true\n", encoding="utf-8")
    monkeypatch.setattr("agenticx.brain.registry.AGENTICX_HOME", tmp_path)
    monkeypatch.setattr("agenticx.brain.registry.BRAINS_ROOT", brains)
    monkeypatch.setattr(
        "agenticx.brain.registry.REGISTRY_FILE", brains / "registry.json"
    )
    monkeypatch.setattr("agenticx.brain.registry.CONFIG_YAML", cfg)
    monkeypatch.setattr("agenticx.brain.registry.AVATARS_ROOT", avatars)
    monkeypatch.setattr(
        "agenticx.brain.registry.LEGACY_KB_REGISTRY", tmp_path / "storage" / "kb"
    )
    monkeypatch.setattr("agenticx.avatar.registry.AVATARS_ROOT", avatars)
    monkeypatch.setattr(
        "agenticx.studio.kb.runtime._build_embedding_provider",
        lambda spec: _DeterministicEmbedding(dim=8),
    )
    BrainRegistry.reset_for_tests()
    BrainManager.reset_for_tests()
    KBManager.reset_for_tests()
    yield tmp_path
    BrainRegistry.reset_for_tests()
    BrainManager.reset_for_tests()
    KBManager.reset_for_tests()


def _make_client():
    from fastapi import FastAPI
    from fastapi.testclient import TestClient

    from agenticx.brain.routes import register_brain_routes

    app = FastAPI()
    register_brain_routes(app)
    return TestClient(app)


def test_qa_routes_roundtrip(isolated_brain_routes):
    client = _make_client()
    created = client.post(
        "/api/brains",
        json={
            "name": "QA Docs",
            "type": "docs",
            "scope": "global",
            "enabled": True,
            "config": {
                "enabled": True,
                "embedding": {"provider": "ollama", "model": "bge-m3", "dim": 8},
                "vector_store": {
                    "backend": "chroma",
                    "collection": "ed098",
                    "path": str(isolated_brain_routes / "ignored-chroma"),
                },
                "chunking": {
                    "strategy": "recursive",
                    "chunk_size": 200,
                    "chunk_overlap": 20,
                },
                "file_filters": {
                    "extensions": [".md", ".txt", ".json"],
                    "max_file_size_mb": 10,
                },
                "retrieval": {"top_k": 5, "retrieval_mode": "vector"},
            },
        },
    )
    assert created.status_code == 200, created.text
    brain_id = created.json()["brain"]["id"]

    added = client.post(
        f"/api/brains/{brain_id}/qa-pairs", json={"question": _Q, "answer": _A}
    )
    assert added.status_code == 200, added.text
    pair = added.json()["pair"]
    assert pair["question"] == _Q
    pair_id = pair["id"]

    listed = client.get(f"/api/brains/{brain_id}/qa-pairs")
    assert listed.status_code == 200, listed.text
    assert listed.json()["count"] == 1

    imported = client.post(
        f"/api/brains/{brain_id}/qa-pairs/import",
        json={
            "pairs": [
                {"question": "ED098 shipping time?", "answer": "ED098SHIP ships in two days."}
            ]
        },
    )
    assert imported.status_code == 200, imported.text
    assert imported.json()["created"] == 1
    listed2 = client.get(f"/api/brains/{brain_id}/qa-pairs")
    assert listed2.json()["count"] == 2

    searched = client.post(
        f"/api/brains/{brain_id}/search", json={"query": _Q, "top_k": 5}
    )
    assert searched.status_code == 200, searched.text
    hits = searched.json()["hits"]
    assert hits, searched.text
    assert hits[0]["text"] == f"Q: {_Q}\nA: {_A}"
    assert hits[0]["metadata"].get("kind") == "qa"
    assert hits[0]["metadata"].get("qa_id") == pair_id

    deleted = client.request(
        "DELETE", f"/api/brains/{brain_id}/qa-pairs/{pair_id}"
    )
    assert deleted.status_code == 200, deleted.text
    searched2 = client.post(
        f"/api/brains/{brain_id}/search", json={"query": _Q, "top_k": 5}
    )
    assert searched2.status_code == 200, searched2.text
    assert all(
        h["metadata"].get("qa_id") != pair_id for h in searched2.json()["hits"]
    )


def test_qa_route_rejects_code_brain(isolated_brain_routes):
    client = _make_client()
    created = client.post(
        "/api/brains",
        json={
            "name": "Code Brain",
            "type": "code",
            "scope": "global",
            "enabled": True,
            "config": {"codebase_path": "", "enabled": True},
        },
    )
    assert created.status_code == 200, created.text
    brain_id = created.json()["brain"]["id"]
    resp = client.post(
        f"/api/brains/{brain_id}/qa-pairs", json={"question": _Q, "answer": _A}
    )
    assert resp.status_code == 400, resp.text
    assert resp.json().get("detail") == "not a docs brain"
