"""KBRuntime — single-instance knowledge base backing Machi Stage-1 MVP.

Plan-Id: machi-kb-stage1-local-mvp
Plan-File: .cursor/plans/2026-04-14-machi-kb-stage1-local-mvp.plan.md

Design rationale (per plan §2.1):
- Reuses ``agenticx.knowledge.readers`` and ``agenticx.knowledge.chunkers``.
- Uses ``chromadb.PersistentClient`` **directly**. Rationale: the existing
  ``agenticx.storage.vectordb_storages.chroma.ChromaStorage`` is a stub
  (pure print statements, plan v2.1 §7 already flags this layer as optional),
  and fixing the full BaseVectorStorage surface is out of scope for Stage 1.
- Embedding is resolved through a provider factory here instead of
  ``agenticx.embeddings.router`` because MVP only needs a single primary
  provider, not a multi-provider fail-over chain.

Everything exposed here is synchronous and thread-friendly so the FastAPI
route handlers can ``await asyncio.to_thread(...)`` and so the background
ingest queue (``kb_jobs.py``) can call these methods from worker threads.
"""

from __future__ import annotations

import asyncio
import json
import logging
import math
import os
import platform
import threading
import traceback
import uuid
from dataclasses import replace
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

from .contracts import (
    ChunkingSpec,
    EmbeddingSpec,
    IngestReport,
    KBConfig,
    KBCancelled,
    KBDocument,
    KBDocumentStatus,
    KBError,
    QAPair,
    RetrievalHit,
    RetrievalHitSource,
    SUPPORTED_EXTENSIONS,
    VectorStoreSpec,
)
from .fts_index import ChunkFtsIndex
from .ingest_cache import (
    IngestCacheStore,
    chunking_fingerprint,
    compute_source_content_hash,
)
from .rrf import reciprocal_rank_fusion

logger = logging.getLogger(__name__)

_PROXY_ENV_KEYS = (
    "ALL_PROXY",
    "all_proxy",
    "HTTPS_PROXY",
    "https_proxy",
    "HTTP_PROXY",
    "http_proxy",
)


def _check_socks_proxy_deps() -> None:
    """Fail fast with a clear KBError when SOCKS proxy env is set but socksio is missing."""

    blob = "".join(str(os.environ.get(k, "")) for k in _PROXY_ENV_KEYS).lower()
    if "socks" not in blob:
        return
    try:
        import importlib

        importlib.import_module("socksio")
    except Exception as exc:
        raise KBError(
            "检测到本机 SOCKS 代理（ALL_PROXY/HTTPS_PROXY 等），但后端 Python 缺少 socksio，"
            "向量化无法发起 HTTPS 请求。请在 Near「设置 → 知识库」使用「一键修复」安装 "
            "agenticx[desktop-runtime] 后完全退出并重启，或执行："
            "pip install 'agenticx[desktop-runtime]'"
        ) from exc


def _format_traceback_tail(exc: BaseException, *, limit: int = 3) -> str:
    """Return the last ``limit`` traceback frames as a short string.

    The UI only has one line per job to show the reason, so this is rendered
    after the exception class + message to give operators enough context
    (file:line + calling function) to tell ``KeyError('_type')`` inside
    chromadb apart from the same exception thrown by our own code.
    """

    tb = exc.__traceback__
    if tb is None:
        return ""
    frames = traceback.extract_tb(tb)
    if not frames:
        return ""
    tail = frames[-limit:]
    return " -> ".join(f"{Path(fr.filename).name}:{fr.lineno} in {fr.name}" for fr in tail)


# --------------------------------------------------------------------------- #
# Embedding provider factory                                                  #
# --------------------------------------------------------------------------- #


def _build_embedding_provider(spec: EmbeddingSpec):
    """Resolve an ``agenticx.embeddings`` provider from an ``EmbeddingSpec``.

    The default path is ``ollama`` routed through LiteLLM (``ollama/<model>``).
    Online providers (OpenAI / SiliconFlow / Bailian) go through their native
    classes so that ``api_base`` and dimension hints land in the right kwargs.
    """

    # Prefer the literal api_key in config; fall back to env-var name; finally
    # the well-known vendor default env vars (OPENAI_API_KEY / DASHSCOPE_API_KEY /…).
    literal_key = (spec.api_key or "").strip() or None
    env_key = os.environ.get(spec.api_key_env) if spec.api_key_env else None
    api_key = literal_key or env_key
    provider = (spec.provider or "").lower().strip()

    if provider in {"ollama", "litellm"}:
        from agenticx.embeddings.litellm import LiteLLMEmbeddingProvider

        model = spec.model if spec.model.startswith("ollama/") or provider == "litellm" else f"ollama/{spec.model}"
        base_url = spec.base_url or os.environ.get("OLLAMA_BASE_URL", "http://localhost:11434")
        return LiteLLMEmbeddingProvider(model=model, api_key=api_key, api_base=base_url)

    if provider == "openai":
        from agenticx.embeddings.openai import OpenAIEmbeddingProvider

        return OpenAIEmbeddingProvider(
            api_key=api_key or os.environ.get("OPENAI_API_KEY", ""),
            model=spec.model,
            api_base=spec.base_url,
            dimensions=spec.dim if spec.dim else None,
        )

    if provider == "siliconflow":
        from agenticx.embeddings.siliconflow import SiliconFlowEmbeddingProvider

        return SiliconFlowEmbeddingProvider(
            api_key=api_key or os.environ.get("SILICONFLOW_API_KEY", ""),
            model=spec.model,
            dimensions=spec.dim if spec.dim else None,
            **({"api_url": spec.base_url} if spec.base_url else {}),
        )

    if provider == "bailian":
        from agenticx.embeddings.bailian import BailianEmbeddingProvider

        return BailianEmbeddingProvider(
            api_key=api_key or os.environ.get("DASHSCOPE_API_KEY", ""),
            model=spec.model,
            # Bailian v4 supports 2048/1536/1024(默认)/768/512/256/128/64 —
            # forward the user-chosen dim so the HTTP request carries
            # `dimensions=<dim>` and the returned vectors match KBConfig.dim.
            dimensions=spec.dim if spec.dim else None,
            # Bailian's text-embedding API caps each request at 10 inputs
            # ("batch size is invalid, it should not be larger than 10").
            # The provider default (100) silently fails on the first call
            # with any KB above ~10 chunks.
            batch_size=10,
            **({"api_url": spec.base_url} if spec.base_url else {}),
        )

    raise KBError(f"Unsupported embedding provider: {spec.provider!r}")


# --------------------------------------------------------------------------- #
# Chroma adapter                                                              #
# --------------------------------------------------------------------------- #


class _ChromaBackend:
    """Minimal PersistentClient wrapper sized to MVP needs.

    A full ``agenticx.storage.vectordb_storages`` integration is deferred: the
    existing ChromaStorage is a stub (plan §7) and Stage-1 only needs add/
    delete/query over a single collection.
    """

    def __init__(self, spec: VectorStoreSpec, *, expected_dim: int) -> None:
        self._spec = spec
        self._expected_dim = int(expected_dim)
        self._lock = threading.RLock()
        self._client = None
        self._collection = None
        self._path = Path(os.path.expanduser(spec.path))
        self._path.mkdir(parents=True, exist_ok=True)

    # ----------------------- legacy-sysdb recovery ------------------------- #
    #
    # User-reported failure modes (all caused by on-disk chromadb state written
    # by an older chromadb build that the DMG's newer chromadb can't read):
    #
    #   (A) "KeyError: '_type'"
    #       sysdb.py:_load_config_from_json_str_and_migrate
    #         -> configuration.py:from_json_str
    #         -> configuration.py:from_json        <-- `config["_type"]`
    #       Legacy collection / segment configs lack the discriminator key
    #       that newer `ConfigurationInternal.from_json` unconditionally reads.
    #
    #   (B) "ValueError: Could not connect to tenant default_tenant..."
    #       chromadb/__init__.py:PersistentClient
    #         -> api/client.py:Client.__init__
    #         -> api/client.py:_validate_tenant_database
    #       sqlite predates chromadb's multi-tenant rollout and has no
    #       default_tenant / default_database row, so the client itself
    #       refuses to initialise.
    #
    # The persistent dir at `~/.agenticx/storage/vector_db/` SURVIVES app
    # reinstalls (lives in the user's home, not the app bundle), so a fresh
    # DMG on top of a pre-existing vector_db/ trips every single operation.
    # chromadb loads its state lazily:
    #   * client init (tenant / database validation)   -> at PersistentClient()
    #   * collection-level config                      -> get_or_create_collection
    #   * segment-level config                         -> upsert / query / delete
    # So the safest strategy is to wrap *every* public method with a recovery
    # that nukes the on-disk dir and retries once. Vectors are reproducible
    # from the source documents that `_DocumentRegistry` persists separately
    # in `documents.json` (sibling directory, unaffected by the rmtree).

    @staticmethod
    def _is_type_key_error(exc: BaseException) -> bool:
        """True iff `exc` (or anything in its chain) is ``KeyError('_type')``.
        Kept as a narrow, single-purpose helper so ``_open_or_reset_collection``
        only engages its lightweight "drop+recreate collection" path for the
        config-only failure mode, never for broader client-level corruption."""

        return _ChromaBackend._walk_chain(
            exc,
            match=lambda e: isinstance(e, KeyError) and str(e).strip("'\"") == "_type",
        )

    @staticmethod
    def _is_chromadb_incompat_error(exc: BaseException) -> bool:
        """True iff `exc` (or anything in its chain) looks like chromadb
        choking on on-disk state written by an incompatible build.

        Covers both documented flavours:
          * ``KeyError('_type')`` from config migration.
          * ``ValueError("Could not connect to tenant ...")`` and the
            database-level equivalent from ``_validate_tenant_database``.

        Substring matching is intentionally loose so chromadb version drift
        on the exact wording doesn't silently regress detection — the cost
        of a false positive is a vector-store rebuild (cheap, always
        reproducible from the document registry), the cost of a false
        negative is the user sees every operation fail."""

        def _match(e: BaseException) -> bool:
            if isinstance(e, KeyError) and str(e).strip("'\"") == "_type":
                return True
            if isinstance(e, ValueError):
                msg = str(e).lower()
                if (
                    "connect to tenant" in msg
                    or "default_tenant" in msg
                    or "connect to database" in msg
                    or "default_database" in msg
                ):
                    return True
            return False

        return _ChromaBackend._walk_chain(exc, match=_match)

    @staticmethod
    def _walk_chain(exc: BaseException, *, match) -> bool:
        """Shared exception-chain walker for the detectors above.  Follows
        ``__cause__`` / ``__context__`` (chromadb sometimes wraps the raw
        exception in its own RuntimeError via ``raise ... from ke``) and
        ``ExceptionGroup.exceptions`` on 3.11+."""

        seen: set = set()
        stack: List[BaseException] = [exc]
        while stack:
            cur = stack.pop()
            if cur is None or id(cur) in seen:
                continue
            seen.add(id(cur))
            if match(cur):
                return True
            if cur.__cause__ is not None:
                stack.append(cur.__cause__)
            if cur.__context__ is not None:
                stack.append(cur.__context__)
            inner = getattr(cur, "exceptions", None)
            if isinstance(inner, (list, tuple)):
                stack.extend(inner)
        return False

    def _reset_persistent_dir(self, *, reason: str) -> None:
        """Drop all in-memory chromadb state and wipe the on-disk persistent
        directory, then recreate the empty dir.  Caller is expected to call
        ``_ensure()`` again to rebuild the client + collection.

        Only the vector store is affected; ``~/.agenticx/storage/kb/documents
        .json`` (the KB document registry) is in a sibling directory and
        keeps the list of files the user added, so re-ingesting is just a
        matter of embedding them again."""

        import shutil

        logger.warning(
            "Resetting chromadb persistent directory %s due to: %s",
            self._path,
            reason,
        )
        with self._lock:
            self._collection = None
            # `chromadb.PersistentClient` has no public ``close()``; dropping
            # the reference releases the sqlite file handle once GC runs.
            # macOS WAL mode can leave `-wal` / `-shm` sidecars — rmtree
            # below picks them up alongside the main .sqlite3 file.
            self._client = None
        try:
            shutil.rmtree(self._path, ignore_errors=True)
        except Exception as exc:  # pragma: no cover - best-effort cleanup
            logger.warning("rmtree(%s) partial failure: %s", self._path, exc)
        self._path.mkdir(parents=True, exist_ok=True)

    def _with_sysdb_recovery(self, op_label: str, op):
        """Execute ``op()``; if it fails with a chromadb on-disk incompat
        signal (``KeyError('_type')`` from config migration OR
        ``ValueError("Could not connect to tenant ...")`` from tenant
        validation), nuke the persistent dir and retry exactly once.

        One retry is enough: after ``_reset_persistent_dir`` the on-disk
        state is empty, so the second attempt cannot trip the legacy
        migration path.  If it somehow still does, we re-raise rather
        than loop forever."""

        try:
            return op()
        except Exception as exc:
            if not self._is_chromadb_incompat_error(exc):
                raise
            self._reset_persistent_dir(reason=f"{op_label}: {type(exc).__name__}: {exc}")
            # ``op`` implementations below all call ``_ensure()`` up front, so
            # the retry rebuilds both client and collection from scratch.
            return op()

    def _ensure(self) -> None:
        if self._collection is not None:
            return
        try:
            import chromadb
        except ImportError as exc:  # pragma: no cover - exercised via install docs
            raise KBError(
                "chromadb is required for the knowledge base. "
                "For source installs, run `pip install chromadb`. "
                "For packaged desktop builds, this indicates a broken bundle and requires reinstalling the app."
            ) from exc

        with self._lock:
            if self._collection is not None:
                return
            self._client = chromadb.PersistentClient(path=str(self._path))
            # embedding_function=None is intentional:
            #   * KB computes embeddings itself in `_embed_texts_with_progress`
            #     and feeds them to `collection.upsert(embeddings=...)`, so the
            #     default MiniLM / onnxruntime model is pure dead weight.
            #   * Letting chromadb instantiate DefaultEmbeddingFunction serialises
            #     a config dict. When we reopen a collection written by a slightly
            #     different chromadb build, the stored config is missing the
            #     `_type` key, and `ConfigurationInternal.from_json` then crashes
            #     with `KeyError: '_type'` inside its own error-message f-string
            #     (line 209 of chromadb/api/configuration.py). That's the
            #     mysterious `'_type'` shown on every failed ingest in the UI.
            self._collection = self._open_or_reset_collection()

    def _open_or_reset_collection(self):
        """Open the target collection; if chromadb's config deserialisation
        chokes on a legacy on-disk layout (``KeyError('_type')``), rebuild the
        collection from scratch.  Vectors are the only thing lost and they're
        always reproducible from the source documents on the next ingest.

        Note this only covers the *collection-level* config path. Segment-level
        configs are loaded lazily from inside ``upsert`` / ``query`` / ``delete``
        and cannot be healed here — those paths go through
        ``_with_sysdb_recovery`` instead."""

        assert self._client is not None

        def _open():
            return self._client.get_or_create_collection(
                name=self._spec.collection,
                metadata={"expected_dim": self._expected_dim},
                embedding_function=None,
            )

        try:
            return _open()
        except Exception as exc:
            if not self._is_type_key_error(exc):
                raise
            logger.warning(
                "Chroma collection %s has incompatible stored config (%s); "
                "dropping and recreating — existing vectors will be rebuilt on next ingest.",
                self._spec.collection,
                exc,
            )
            try:
                self._client.delete_collection(self._spec.collection)
            except Exception as del_exc:  # pragma: no cover - best effort cleanup
                logger.warning("delete_collection(%s) failed: %s", self._spec.collection, del_exc)
            return _open()

    # ------------------------------- writes -------------------------------- #

    def upsert(
        self,
        *,
        ids: List[str],
        texts: List[str],
        embeddings: List[List[float]],
        metadatas: List[Dict[str, Any]],
    ) -> None:
        if not ids:
            return

        def _do():
            self._ensure()
            with self._lock:
                self._collection.upsert(
                    ids=ids,
                    documents=texts,
                    embeddings=embeddings,
                    metadatas=metadatas,
                )

        self._with_sysdb_recovery("upsert", _do)

    def delete_by_document(self, document_id: str) -> int:
        def _do() -> int:
            self._ensure()
            with self._lock:
                try:
                    result = self._collection.get(where={"document_id": document_id})
                    ids = result.get("ids") or []
                    if not ids:
                        return 0
                    self._collection.delete(ids=ids)
                    return len(ids)
                except Exception as exc:
                    # Let chromadb on-disk incompat errors escape so
                    # `_with_sysdb_recovery` can trigger a reset; swallow
                    # everything else (per-delete failures are usually benign —
                    # the surrounding `delete_document` already removed the
                    # registry entry, which is the user-visible source of truth).
                    if self._is_chromadb_incompat_error(exc):
                        raise
                    logger.warning("Chroma delete_by_document failed for %s: %s", document_id, exc)
                    return 0

        return self._with_sysdb_recovery("delete_by_document", _do)

    def clear(self) -> None:
        def _do():
            self._ensure()
            with self._lock:
                try:
                    self._client.delete_collection(self._spec.collection)
                except Exception:
                    pass
                self._collection = self._client.get_or_create_collection(
                    name=self._spec.collection,
                    metadata={"expected_dim": self._expected_dim},
                    embedding_function=None,
                )

        self._with_sysdb_recovery("clear", _do)

    # ------------------------------- reads --------------------------------- #

    def query(
        self,
        *,
        query_embedding: List[float],
        top_k: int,
    ) -> List[Tuple[str, float, str, Dict[str, Any]]]:
        def _do() -> List[Tuple[str, float, str, Dict[str, Any]]]:
            self._ensure()
            with self._lock:
                result = self._collection.query(
                    query_embeddings=[query_embedding],
                    n_results=max(1, int(top_k)),
                )
            ids = (result.get("ids") or [[]])[0]
            docs = (result.get("documents") or [[]])[0]
            metas = (result.get("metadatas") or [[]])[0]
            dists = (result.get("distances") or [[]])[0]
            hits: List[Tuple[str, float, str, Dict[str, Any]]] = []
            for idx, cid in enumerate(ids):
                distance = float(dists[idx]) if idx < len(dists) else 0.0
                # chroma returns squared-L2 by default; convert to a similarity-ish score
                score = 1.0 / (1.0 + distance) if distance >= 0 else 0.0
                hits.append((
                    str(cid),
                    score,
                    str(docs[idx]) if idx < len(docs) else "",
                    dict(metas[idx]) if idx < len(metas) else {},
                ))
            return hits

        return self._with_sysdb_recovery("query", _do)

    def count(self) -> int:
        def _do() -> int:
            self._ensure()
            with self._lock:
                try:
                    return int(self._collection.count())
                except Exception as exc:
                    if self._is_chromadb_incompat_error(exc):
                        raise
                    return 0

        return self._with_sysdb_recovery("count", _do)


# --------------------------------------------------------------------------- #
# Document registry (persisted metadata outside chromadb)                     #
# --------------------------------------------------------------------------- #


class _DocumentRegistry:
    """Tiny JSON-backed map: document_id -> KBDocument metadata."""

    def __init__(self, store_path: Path) -> None:
        self._path = store_path
        self._lock = threading.RLock()
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._cache: Dict[str, KBDocument] = {}
        self._load()

    def _load(self) -> None:
        if not self._path.exists():
            return
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
        except Exception as exc:
            logger.warning("KB registry %s unreadable, starting fresh: %s", self._path, exc)
            return
        if not isinstance(raw, dict):
            return
        for doc_id, data in raw.items():
            if not isinstance(data, dict):
                continue
            try:
                self._cache[str(doc_id)] = KBDocument(
                    id=str(data.get("id") or doc_id),
                    source_path=str(data.get("source_path", "")),
                    source_name=str(data.get("source_name", "")),
                    size_bytes=int(data.get("size_bytes", 0)),
                    mtime_iso=str(data.get("mtime_iso", "")),
                    status=KBDocumentStatus(str(data.get("status", "queued"))),
                    chunks=int(data.get("chunks", 0)),
                    error=data.get("error"),
                    added_at=str(data.get("added_at", "")),
                    embedding_fingerprint=data.get("embedding_fingerprint"),
                )
            except Exception as exc:
                logger.warning("KB registry row %s invalid: %s", doc_id, exc)

    def _flush_locked(self) -> None:
        payload = {doc_id: doc.to_dict() for doc_id, doc in self._cache.items()}
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self._path)

    # API --------------------------------------------------------------------

    def upsert(self, doc: KBDocument) -> None:
        with self._lock:
            self._cache[doc.id] = doc
            self._flush_locked()

    def get(self, doc_id: str) -> Optional[KBDocument]:
        with self._lock:
            return self._cache.get(doc_id)

    def remove(self, doc_id: str) -> Optional[KBDocument]:
        with self._lock:
            doc = self._cache.pop(doc_id, None)
            if doc is not None:
                self._flush_locked()
            return doc

    def list(self) -> List[KBDocument]:
        with self._lock:
            return sorted(self._cache.values(), key=lambda d: d.added_at, reverse=True)

    def clear(self) -> None:
        with self._lock:
            self._cache.clear()
            self._flush_locked()


class _QAPairRegistry:
    """Tiny JSON-backed map: pair_id -> QAPair metadata (mirrors _DocumentRegistry)."""

    def __init__(self, store_path: Path) -> None:
        self._path = store_path
        self._lock = threading.RLock()
        self._path.parent.mkdir(parents=True, exist_ok=True)
        self._cache: Dict[str, QAPair] = {}
        self._load()

    def _load(self) -> None:
        if not self._path.exists():
            return
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
        except Exception as exc:
            logger.warning("QA pair registry %s unreadable, starting fresh: %s", self._path, exc)
            return
        if not isinstance(raw, dict):
            return
        for pair_id, data in raw.items():
            if not isinstance(data, dict):
                continue
            try:
                self._cache[str(pair_id)] = QAPair(
                    id=str(data.get("id") or pair_id),
                    question=str(data.get("question", "")),
                    answer=str(data.get("answer", "")),
                    created_at=str(data.get("created_at", "")),
                    updated_at=str(data.get("updated_at", "")),
                )
            except Exception as exc:
                logger.warning("QA pair registry row %s invalid: %s", pair_id, exc)

    def _flush_locked(self) -> None:
        payload = {pair_id: pair.to_dict() for pair_id, pair in self._cache.items()}
        tmp = self._path.with_suffix(".tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")
        tmp.replace(self._path)

    def upsert(self, pair: QAPair) -> None:
        with self._lock:
            self._cache[pair.id] = pair
            self._flush_locked()

    def get(self, pair_id: str) -> Optional[QAPair]:
        with self._lock:
            return self._cache.get(pair_id)

    def remove(self, pair_id: str) -> Optional[QAPair]:
        with self._lock:
            pair = self._cache.pop(pair_id, None)
            if pair is not None:
                self._flush_locked()
            return pair

    def list(self) -> List[QAPair]:
        with self._lock:
            return list(self._cache.values())


# --------------------------------------------------------------------------- #
# KBRuntime                                                                   #
# --------------------------------------------------------------------------- #


class KBRuntime:
    """Singleton-friendly runtime wiring config → embedding → vector store → registry.

    Usage::

        runtime = KBRuntime(config=KBConfig.from_dict(yaml_node))
        doc = runtime.register_document("/abs/path/to/file.md")
        runtime.ingest_document(doc.id)             # sync, called from worker thread
        hits = runtime.search("how do I build?", top_k=5)
    """

    def __init__(
        self,
        config: KBConfig,
        *,
        registry_dir: Optional[Path] = None,
        brain_storage_root: Optional[Path] = None,
    ) -> None:
        self._config = config
        base = registry_dir or Path(os.path.expanduser("~/.agenticx/storage/kb"))
        base.mkdir(parents=True, exist_ok=True)
        self._registry_dir = base
        self._brain_storage_root = brain_storage_root or base.parent
        self._registry = _DocumentRegistry(base / "documents.json")
        self._qa_registry = _QAPairRegistry(base / "qa_pairs.json")
        self._state_path = base / "state.json"
        self._lock = threading.RLock()
        self._embedding_provider = None
        self._backend: Optional[_ChromaBackend] = None
        self._fts_index: Optional[ChunkFtsIndex] = None
        self._ingest_cache: Optional[IngestCacheStore] = None
        self._indexed_fingerprint: Optional[str] = None
        self._load_state()

    # ---------------------------- config -------------------------------- #

    @property
    def config(self) -> KBConfig:
        return self._config

    def update_config(self, new_config: KBConfig) -> Dict[str, Any]:
        """Persist in-memory config. Returns ``{rebuild_required, previous_fingerprint}``."""

        with self._lock:
            previous = self._config.embedding_fingerprint()
            self._config = new_config
            # Reset lazy-initialised components; they will be recreated on next use.
            self._embedding_provider = None
            self._backend = None
            current = new_config.embedding_fingerprint()
            rebuild_required = bool(self._indexed_fingerprint and self._indexed_fingerprint != current)
            return {
                "rebuild_required": rebuild_required,
                "previous_fingerprint": previous,
                "current_fingerprint": current,
                "indexed_fingerprint": self._indexed_fingerprint,
            }

    def rebuild_required(self) -> bool:
        if not self._indexed_fingerprint:
            return False
        return self._indexed_fingerprint != self._config.embedding_fingerprint()

    # --------------------- lazy component accessors --------------------- #

    def _embedding(self):
        with self._lock:
            if self._embedding_provider is None:
                self._embedding_provider = _build_embedding_provider(self._config.embedding)
            return self._embedding_provider

    def _store(self) -> _ChromaBackend:
        with self._lock:
            if self._backend is None:
                self._backend = _ChromaBackend(
                    self._config.vector_store,
                    expected_dim=self._config.embedding.dim,
                )
            return self._backend

    def _fts(self) -> ChunkFtsIndex:
        with self._lock:
            if self._fts_index is None:
                self._fts_index = ChunkFtsIndex(self._registry_dir / "kb_chunks_fts.sqlite")
            return self._fts_index

    def _ingest_cache_store(self) -> IngestCacheStore:
        with self._lock:
            if self._ingest_cache is None:
                self._ingest_cache = IngestCacheStore(self._registry_dir / ".ingest_cache.json")
            return self._ingest_cache

    # ------------------------------ state ------------------------------- #

    def _load_state(self) -> None:
        if not self._state_path.exists():
            return
        try:
            raw = json.loads(self._state_path.read_text(encoding="utf-8"))
            fp = raw.get("indexed_fingerprint")
            if isinstance(fp, str) and fp:
                self._indexed_fingerprint = fp
        except Exception as exc:
            logger.warning("KB state %s unreadable: %s", self._state_path, exc)

    def _save_state(self) -> None:
        payload = {"indexed_fingerprint": self._indexed_fingerprint}
        self._state_path.write_text(json.dumps(payload), encoding="utf-8")

    # --------------------------- documents ------------------------------ #

    def list_documents(self) -> List[KBDocument]:
        return self._registry.list()

    def get_document(self, doc_id: str) -> Optional[KBDocument]:
        return self._registry.get(doc_id)

    def register_document(self, source_path: str) -> KBDocument:
        """Create a fresh ``KBDocument`` entry in the registry (status=QUEUED)."""

        path = Path(source_path).expanduser().resolve()
        if not path.exists() or not path.is_file():
            raise KBError(f"Not a file: {path}")
        ext = path.suffix.lower()
        allowed = {e.lower() for e in (self._config.file_filters.extensions or SUPPORTED_EXTENSIONS)}
        if ext not in allowed:
            raise KBError(f"Unsupported file extension {ext!r}. Allowed: {sorted(allowed)}")
        size = path.stat().st_size
        max_bytes = max(1, self._config.file_filters.max_file_size_mb) * 1024 * 1024
        if size > max_bytes:
            raise KBError(
                f"File too large: {size} bytes (limit {self._config.file_filters.max_file_size_mb}MB)"
            )
        mtime_iso = datetime.fromtimestamp(path.stat().st_mtime, tz=timezone.utc).isoformat()
        doc = KBDocument(
            id=f"doc_{abs(hash((str(path), size, mtime_iso))) :x}",
            source_path=str(path),
            source_name=path.name,
            size_bytes=size,
            mtime_iso=mtime_iso,
            status=KBDocumentStatus.QUEUED,
            chunks=0,
            embedding_fingerprint=self._config.embedding_fingerprint(),
        )
        self._registry.upsert(doc)
        return doc

    def delete_document(self, doc_id: str) -> bool:
        doc = self._registry.remove(doc_id)
        if doc is None:
            return False
        # Registry removal is the user-visible source of truth and already
        # succeeded — never let a vector-store cleanup failure turn the whole
        # HTTP DELETE into a 500 (the UI then sees "button does nothing",
        # reloads the panel, and finds the row gone anyway because the
        # registry write committed). Catch *any* exception from the vector
        # store, log it, and return success. `_with_sysdb_recovery` inside
        # `delete_by_document` still tries to self-heal the on-disk chromadb
        # state the next time an op runs; if it can't, the user-visible
        # outcome (document removed from the list) is still correct.
        try:
            self._store().delete_by_document(doc_id)
        except Exception as exc:
            logger.warning(
                "Failed to purge vectors for %s after registry delete: %s: %s",
                doc_id,
                type(exc).__name__,
                exc,
            )
        try:
            self._fts().delete_document(doc_id)
        except Exception as exc:
            logger.warning("Failed to purge FTS rows for %s: %s", doc_id, exc)
        try:
            self._ingest_cache_store().remove(doc_id)
        except Exception as exc:
            logger.warning("Failed to purge ingest cache for %s: %s", doc_id, exc)
        parent_path = self._parent_store_path(doc_id)
        if parent_path.is_file():
            parent_path.unlink()
        return True

    def mark_document_cancelled(self, doc_id: str, message: str = "已取消") -> None:
        """Mark a registered document as cancelled without treating it as a failure."""

        doc = self._registry.get(doc_id)
        if doc is None:
            return
        updated = replace(
            doc,
            status=KBDocumentStatus.CANCELLED,
            error=message,
        )
        self._registry.upsert(updated)

    def clear_all(self) -> None:
        self._registry.clear()
        with self._lock:
            try:
                self._store().clear()
            except KBError as exc:
                logger.warning("Failed to clear vector store: %s", exc)
            try:
                self._fts().clear()
            except Exception as exc:
                logger.warning("Failed to clear FTS index: %s", exc)
            try:
                self._ingest_cache_store().clear()
            except Exception as exc:
                logger.warning("Failed to clear ingest cache: %s", exc)
            self._indexed_fingerprint = None
            self._save_state()

    # ---------------------------- ingest -------------------------------- #

    def ingest_document(
        self,
        doc_id: str,
        *,
        progress_cb=None,
        cancel_event=None,
    ) -> IngestReport:
        """Full synchronous ingest pipeline for one registered document.

        ``progress_cb`` receives stage updates so worker threads can relay
        progress to the job registry without reaching back into runtime
        internals.

        Preferred callback signature is::

            progress_cb(status: KBDocumentStatus, message: str, stage_progress: float | None)

        ``stage_progress`` is a 0~1 value within the current stage (currently
        used by EMBEDDING). For backward compatibility, two-arg callbacks are
        also supported.
        """

        doc = self._registry.get(doc_id)
        if doc is None:
            raise KBError(f"Unknown document: {doc_id}")

        report = IngestReport()

        def _report(
            status: KBDocumentStatus,
            message: str = "",
            *,
            stage_progress: Optional[float] = None,
        ) -> None:
            if progress_cb:
                try:
                    progress_cb(status, message, stage_progress)
                except TypeError:
                    # Backward compatibility for legacy two-arg callbacks.
                    progress_cb(status, message)
                except Exception as exc:  # pragma: no cover - purely informational
                    logger.debug("progress callback failed: %s", exc)

        try:
            _raise_if_cancelled(cancel_event)

            # Incremental cache: skip re-embed when source + chunking + embedding unchanged.
            if (
                doc.status == KBDocumentStatus.DONE
                and doc.chunks > 0
                and self._ingest_cache_store().is_hit(doc.id, self._config, doc.source_path)
            ):
                _report(KBDocumentStatus.DONE, f"skipped unchanged source ({doc.chunks} chunks cached)")
                report.success = 1
                return report

            _report(KBDocumentStatus.PARSING, "reading document")
            _raise_if_cancelled(cancel_event)
            text = _read_document_text(doc.source_path, cancel_event=cancel_event)
            if not text.strip():
                raise KBError("Document produced empty text after parsing")

            _raise_if_cancelled(cancel_event)
            _report(KBDocumentStatus.CHUNKING, "splitting into chunks")
            chunks = _chunk_text(
                text=text,
                spec=self._config.chunking,
                source_path=doc.source_path,
                document_id=doc.id,
            )
            if not chunks:
                raise KBError("No chunks produced")

            parents = [c for c in chunks if c.get("chunk_role") == "parent"]
            index_chunks = [c for c in chunks if c.get("chunk_role") != "parent"]
            if not index_chunks:
                raise KBError("No chunks produced")
            self._write_parent_store(doc.id, parents)

            chunk_texts = [str(c.get("embed_text") or c["text"]) for c in index_chunks]
            _raise_if_cancelled(cancel_event)
            _report(
                KBDocumentStatus.EMBEDDING,
                f"embedding 0/{len(chunk_texts)} chunks",
                stage_progress=0.0,
            )
            embeddings = _embed_texts_with_progress(
                self._embedding(),
                chunk_texts,
                progress_cb=lambda done, total: _report(
                    KBDocumentStatus.EMBEDDING,
                    f"embedding {done}/{total} chunks",
                    stage_progress=(done / total) if total > 0 else 1.0,
                ),
                cancel_event=cancel_event,
            )
            if any(len(v) != self._config.embedding.dim for v in embeddings):
                actual = {len(v) for v in embeddings}
                raise KBError(
                    f"Embedding dim mismatch: expected {self._config.embedding.dim}, got {sorted(actual)}"
                )

            _raise_if_cancelled(cancel_event)
            _report(KBDocumentStatus.WRITING, "writing to vector store")
            self._store().delete_by_document(doc.id)  # rebuild-safe replace
            ids = [f"{doc.id}::{c['chunk_index']:06d}" for c in index_chunks]
            # Chroma rejects `None` metadata values with
            # "Expected metadata value to be a str, int, float or bool, got None".
            # PDF / DOCX / PPTX chunks frequently lack `start_index` / `end_index`
            # (non-text sources don't produce char offsets), so drop any None-valued
            # keys rather than letting ingestion blow up at the final write step.
            metadatas = [
                {
                    key: value
                    for key, value in {
                        "document_id": doc.id,
                        "source_path": doc.source_path,
                        "source_name": doc.source_name,
                        "chunk_index": c["chunk_index"],
                        "start_index": c.get("start_index"),
                        "end_index": c.get("end_index"),
                        "parent_id": c.get("parent_id"),
                        "chunk_role": c.get("chunk_role"),
                    }.items()
                    if value is not None
                }
                for c in index_chunks
            ]
            self._store().upsert(
                ids=ids,
                texts=chunk_texts,
                embeddings=embeddings,
                metadatas=metadatas,
            )
            fts_rows = [
                {
                    "chunk_id": ids[i],
                    "source_path": doc.source_path,
                    "source_name": doc.source_name,
                    "chunk_index": c["chunk_index"],
                    "text": chunk_texts[i],
                }
                for i, c in enumerate(index_chunks)
            ]
            self._fts().upsert_chunks(document_id=doc.id, rows=fts_rows)

            updated = replace(
                doc,
                status=KBDocumentStatus.DONE,
                chunks=len(index_chunks),
                error=None,
                embedding_fingerprint=self._config.embedding_fingerprint(),
            )
            self._registry.upsert(updated)
            try:
                source_hash = compute_source_content_hash(doc.source_path)
                self._ingest_cache_store().put(
                    doc.id,
                    source_hash=source_hash,
                    chunking_fp=chunking_fingerprint(self._config.chunking),
                    embedding_fp=self._config.embedding_fingerprint(),
                    chunks=len(index_chunks),
                )
            except Exception as exc:
                logger.warning("ingest cache write failed for %s: %s", doc.id, exc)
            with self._lock:
                self._indexed_fingerprint = self._config.embedding_fingerprint()
                self._save_state()
            report.success = 1
            _report(KBDocumentStatus.DONE, f"indexed {len(index_chunks)} chunks")
            return report

        except KBCancelled as exc:
            logger.info("ingest cancelled for %s", doc_id)
            cancelled = replace(
                doc,
                status=KBDocumentStatus.CANCELLED,
                error=str(exc) or "已取消",
            )
            self._registry.upsert(cancelled)
            report.cancelled = 1
            _report(KBDocumentStatus.CANCELLED, "已取消")
            return report

        except Exception as exc:
            logger.exception("ingest failed for %s", doc_id)
            # `str(exc)` alone is frequently useless in the UI:
            #   * KeyError('_type')       -> "'_type'"  (just the missing key)
            #   * ModuleNotFoundError(...) -> "No module named 'x'"
            #   * FileNotFoundError         -> "[Errno 2] ..."
            # Prefix with the exception class so operators can distinguish a
            # KBError (our own, already explanatory) from a bare KeyError
            # bubbling up from a third-party library, and append a short tail
            # of the traceback to make support tickets actionable.
            if isinstance(exc, KBError):
                friendly = str(exc)
            else:
                msg = str(exc) or repr(exc)
                friendly = f"{type(exc).__name__}: {msg}"
                tb_tail = _format_traceback_tail(exc, limit=3)
                if tb_tail:
                    friendly = f"{friendly}\n{tb_tail}"
            failed = replace(
                doc,
                status=KBDocumentStatus.FAILED,
                error=friendly,
            )
            self._registry.upsert(failed)
            report.failed = 1
            report.reasons.append(friendly)
            _report(KBDocumentStatus.FAILED, friendly)
            return report

    # ---------------------------- search -------------------------------- #

    def search(
        self,
        query: str,
        *,
        top_k: Optional[int] = None,
        retrieval_mode: Optional[str] = None,
    ) -> List[RetrievalHit]:
        q = (query or "").strip()
        if not q:
            return []
        k = max(1, min(20, int(top_k or self._config.retrieval.top_k)))
        mode = (retrieval_mode or self._config.retrieval.retrieval_mode or "vector").strip().lower()
        if mode == "vector":
            hits = self._search_vector(q, k)
        elif mode == "bm25":
            hits = self._search_bm25(q, k)
        elif mode in {"hybrid", "hybrid_graph"}:
            hits = self._search_hybrid(q, k)
        else:
            hits = self._search_vector(q, k)
        hits = self._apply_graph_expansion(q, hits, k)
        return self._expand_parent_hits(hits)

    def _search_vector(self, query: str, k: int) -> List[RetrievalHit]:
        query_vec = _embed_texts(self._embedding(), [query])[0]
        raw = self._store().query(query_embedding=query_vec, top_k=k)
        hits: List[RetrievalHit] = []
        for cid, score, text, meta in raw:
            if score < float(self._config.retrieval.score_floor or 0.0):
                continue
            meta_out = dict(meta)
            meta_out["vector_score"] = float(score)
            meta_out["bm25_score"] = 0.0
            meta_out["fused_score"] = float(score)
            meta_out["retrieval_mode"] = "vector"
            hits.append(self._hit_from_raw(cid, float(score), text, meta_out))
        return hits

    def _search_bm25(self, query: str, k: int) -> List[RetrievalHit]:
        raw = self._fts().search(query, top_k=k)
        rows = [(cid, float(score), text, dict(meta)) for cid, score, text, meta in raw]
        scaled = _rescale_unbounded_scores([score for _cid, score, _text, _meta in rows])
        floor = float(self._config.retrieval.score_floor or 0.0)
        hits: List[RetrievalHit] = []
        for (cid, _raw_score, text, meta), score in zip(rows, scaled):
            if score < floor:
                continue
            meta_out = dict(meta)
            meta_out["vector_score"] = 0.0
            meta_out["bm25_score"] = float(score)
            meta_out["fused_score"] = float(score)
            meta_out["retrieval_mode"] = "bm25"
            hits.append(self._hit_from_raw(cid, float(score), text, meta_out))
        return hits

    def _search_hybrid(self, query: str, k: int) -> List[RetrievalHit]:
        fetch_k = min(20, max(k * 2, k))
        vector_raw = _sort_hits_by_score(self._search_vector(query, fetch_k))
        bm25_raw = _sort_hits_by_score(self._search_bm25(query, fetch_k))
        vector_list = [
            (h.id, float(h.metadata.get("vector_score") or h.score), h.text, dict(h.metadata))
            for h in vector_raw
        ]
        bm25_list = [
            (h.id, float(h.metadata.get("bm25_score") or h.score), h.text, dict(h.metadata))
            for h in bm25_raw
        ]
        spec = self._config.retrieval
        fused = reciprocal_rank_fusion(
            [vector_list, bm25_list],
            k=int(spec.rrf_k or 60),
            weights=[float(spec.vector_weight or 1.0), float(spec.bm25_weight or 1.0)],
        )
        hits: List[RetrievalHit] = []
        for cid, fused_score, text, meta, parts in fused[:k]:
            if fused_score < float(spec.score_floor or 0.0):
                continue
            meta_out = dict(meta)
            meta_out.update(parts)
            meta_out["retrieval_mode"] = "hybrid"
            hits.append(self._hit_from_raw(cid, fused_score, text, meta_out))
        if spec.rerank_enabled:
            hits = self._maybe_rerank(query, hits)
        return hits

    def _apply_graph_expansion(
        self,
        query: str,
        hits: List[RetrievalHit],
        k: int,
    ) -> List[RetrievalHit]:
        """Optional wiki-graph boost (Phase 5). Falls back to hybrid when wiki absent."""
        try:
            from agenticx.brain.wiki_graph import expand_hits_with_wiki_graph
        except ImportError:
            return hits
        try:
            return expand_hits_with_wiki_graph(
                self._brain_storage_root,
                query=query,
                hits=hits,
                top_k=k,
            )
        except Exception as exc:
            logger.debug("wiki graph expansion skipped: %s", exc)
            return hits

    def _maybe_rerank(self, query: str, hits: List[RetrievalHit]) -> List[RetrievalHit]:
        """P1 optional rerank — no-op unless provider exposes rerank API."""
        provider = self._embedding()
        rerank_fn = getattr(provider, "rerank", None)
        if not callable(rerank_fn):
            return hits
        try:
            docs = [h.text for h in hits]
            scores = rerank_fn(query, docs)
            if not scores or len(scores) != len(hits):
                return hits
            paired = list(zip(hits, scores))
            paired.sort(key=lambda x: float(x[1]), reverse=True)
            out: List[RetrievalHit] = []
            for hit, rerank_score in paired:
                meta = dict(hit.metadata)
                meta["rerank_score"] = float(rerank_score)
                out.append(
                    RetrievalHit(
                        id=hit.id,
                        score=float(rerank_score),
                        text=hit.text,
                        source=hit.source,
                        metadata=meta,
                    )
                )
            return out
        except Exception as exc:
            logger.debug("rerank skipped: %s", exc)
            return hits

    @staticmethod
    def _hit_from_raw(
        cid: str,
        score: float,
        text: str,
        meta: Dict[str, Any],
    ) -> RetrievalHit:
        src = RetrievalHitSource(
            kind="local",
            uri=str(meta.get("source_path", "")),
            title=meta.get("source_name"),
            chunk_index=int(meta["chunk_index"]) if meta.get("chunk_index") is not None else None,
        )
        return RetrievalHit(
            id=cid,
            score=float(score),
            text=text,
            source=src,
            metadata=meta,
        )

    def _parent_store_path(self, document_id: str) -> Path:
        return self._registry_dir / "parents" / f"{document_id}.json"

    def _write_parent_store(self, document_id: str, parents: List[Dict[str, Any]]) -> None:
        path = self._parent_store_path(document_id)
        if not parents:
            if path.is_file():
                path.unlink()
            return
        path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            str(parent.get("parent_id")): {
                "text": str(parent.get("text") or ""),
                "child_texts": list(parent.get("child_texts") or []),
            }
            for parent in parents
            if parent.get("parent_id")
        }
        path.write_text(json.dumps(payload), encoding="utf-8")

    def _load_parent_store(self, document_id: str) -> Dict[str, Any]:
        path = self._parent_store_path(document_id)
        if not path.is_file():
            return {}
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}
        return data if isinstance(data, dict) else {}

    def _expand_parent_hits(self, hits: List[RetrievalHit]) -> List[RetrievalHit]:
        if not hits:
            return hits
        window = int(self._config.chunking.child_chunk_size or 384)
        expanded: List[RetrievalHit] = []
        for hit in hits:
            parent_id = str(hit.metadata.get("parent_id") or "")
            document_id = str(hit.metadata.get("document_id") or "")
            if not parent_id or not document_id:
                expanded.append(hit)
                continue
            record = self._load_parent_store(document_id).get(parent_id) or {}
            parent_text = str(record.get("text") or "")
            if not parent_text:
                expanded.append(hit)
                continue
            text = parent_text
            if len(parent_text) < window:
                children = [str(item) for item in record.get("child_texts") or []]
                neighbors = [child for child in children if child and child not in parent_text]
                if neighbors:
                    text = parent_text + "\n\n" + "\n\n".join(neighbors)
            meta = dict(hit.metadata)
            meta["parent_expanded"] = True
            expanded.append(
                RetrievalHit(
                    id=hit.id,
                    score=hit.score,
                    text=text,
                    source=hit.source,
                    metadata=meta,
                )
            )
        return expanded

    # ------------------------------ qa pairs ------------------------------ #

    def upsert_qa_pair(
        self, question: str, answer: str, *, pair_id: Optional[str] = None
    ) -> QAPair:
        q = str(question or "").strip()
        a = str(answer or "").strip()
        if not q:
            raise KBError("QA pair question is required")
        if not a:
            raise KBError("QA pair answer is required")
        with self._lock:
            existing = self._qa_registry.get(pair_id) if pair_id else None
            pid = existing.id if existing else f"qa_{uuid.uuid4().hex[:12]}"
            now = datetime.now(timezone.utc).isoformat()
            pair = QAPair(
                id=pid,
                question=q,
                answer=a,
                created_at=existing.created_at if existing else now,
                updated_at=now,
            )
            self._qa_registry.upsert(pair)
            self._index_qa_pair(pair)
            return pair

    def _index_qa_pair(self, pair: QAPair) -> None:
        document_id = f"qa_{pair.id}"
        chunk_id = f"{document_id}::000000"
        text = f"Q: {pair.question}\nA: {pair.answer}"
        source_path = f"qa://{pair.id}"
        source_name = f"QA: {pair.question[:32]}"
        embeddings = _embed_texts(self._embedding(), [pair.question])
        if any(len(v) != self._config.embedding.dim for v in embeddings):
            actual = {len(v) for v in embeddings}
            raise KBError(
                f"Embedding dim mismatch: expected {self._config.embedding.dim}, got {sorted(actual)}"
            )
        self._store().upsert(
            ids=[chunk_id],
            texts=[text],
            embeddings=embeddings,
            metadatas=[
                {
                    "document_id": document_id,
                    "source_path": source_path,
                    "source_name": source_name,
                    "chunk_index": 0,
                    "kind": "qa",
                    "qa_id": pair.id,
                    "question": pair.question[:512],
                }
            ],
        )
        self._fts().upsert_chunks(
            document_id=document_id,
            rows=[
                {
                    "chunk_id": chunk_id,
                    "source_path": source_path,
                    "source_name": source_name,
                    "chunk_index": 0,
                    "text": text,
                }
            ],
        )

    def import_qa_pairs(self, pairs: List[Dict[str, Any]]) -> Dict[str, Any]:
        created: List[QAPair] = []
        failed: List[Dict[str, Any]] = []
        for index, raw in enumerate(pairs or []):
            if not isinstance(raw, dict):
                failed.append({"index": index, "error": "qa pair must be an object"})
                continue
            try:
                created.append(
                    self.upsert_qa_pair(
                        str(raw.get("question") or ""), str(raw.get("answer") or "")
                    )
                )
            except KBError as exc:
                failed.append({"index": index, "error": str(exc)})
        return {
            "created": len(created),
            "failed": failed,
            "pairs": [p.to_dict() for p in created],
        }

    def list_qa_pairs(self) -> List[Dict[str, Any]]:
        return [p.to_dict() for p in self._qa_registry.list()]

    def get_qa_pair(self, pair_id: str) -> Optional[QAPair]:
        return self._qa_registry.get(pair_id)

    def delete_qa_pair(self, pair_id: str) -> bool:
        removed = self._qa_registry.remove(pair_id)
        if removed is None:
            return False
        document_id = f"qa_{pair_id}"
        try:
            self._store().delete_by_document(document_id)
        except Exception as exc:
            logger.warning(
                "Failed to purge vectors for QA pair %s after registry delete: %s: %s",
                pair_id,
                type(exc).__name__,
                exc,
            )
        try:
            self._fts().delete_document(document_id)
        except Exception as exc:
            logger.warning("Failed to purge FTS rows for QA pair %s: %s", pair_id, exc)
        return True

    # ------------------------- chunking preview ------------------------- #

    def preview_chunks(
        self,
        source_path: str,
        *,
        chunking: Optional[ChunkingSpec] = None,
    ) -> List[Dict[str, Any]]:
        """Reader + chunker, without embedding/writing — powers the debug panel."""

        text = _read_document_text(source_path)
        spec = chunking or self._config.chunking
        chunks = _chunk_text(
            text=text,
            spec=spec,
            source_path=source_path,
            document_id="__preview__",
        )
        return chunks

    # ------------------------------ stats ------------------------------- #

    def stats(self) -> Dict[str, Any]:
        docs = self._registry.list()
        return {
            "enabled": self._config.enabled,
            "doc_count": len(docs),
            "indexed_doc_count": sum(1 for d in docs if d.status == KBDocumentStatus.DONE),
            "failed_doc_count": sum(1 for d in docs if d.status == KBDocumentStatus.FAILED),
            "embedding_fingerprint": self._config.embedding_fingerprint(),
            "indexed_fingerprint": self._indexed_fingerprint,
            "rebuild_required": self.rebuild_required(),
            "qa_pair_count": len(self._qa_registry.list()),
        }


# --------------------------------------------------------------------------- #
# helpers (reader / chunker / embed)                                          #
# --------------------------------------------------------------------------- #


# Formats that agenticx's native readers can't handle (old-format Office,
# Excel, images) but LiteParse can. Kept for callers/tests that still inspect
# the historical KB routing constants.
_LITEPARSE_ONLY_EXTS: set[str] = {
    ".doc",
    ".ppt",
    ".xls",
    ".xlsx",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".bmp",
}


_LIBREOFFICE_REQUIRED_EXTS: set[str] = {".doc", ".ppt", ".xls", ".xlsx"}


def _libreoffice_install_hint() -> str:
    """Compatibility wrapper around shared LibreOffice install hint."""
    from agenticx.tools.document_text import libreoffice_install_hint

    return libreoffice_install_hint()


def _libreoffice_available() -> bool:
    """Compatibility wrapper around shared LibreOffice probe."""
    from agenticx.tools.document_text import libreoffice_available

    return libreoffice_available()


def _read_with_liteparse(path: Path, *, cancel_event=None) -> str:
    """Run LiteParse via the shared extractor and translate errors to KBError."""
    from agenticx.tools.document_text import (
        DocumentTextError,
        LIBREOFFICE_REQUIRED_EXTS,
        _read_with_liteparse as shared_read_with_liteparse,
    )

    async def _run() -> str:
        kwargs = {
            "require_libreoffice": path.suffix.lower() in LIBREOFFICE_REQUIRED_EXTS,
        }
        if cancel_event is not None:
            kwargs["cancel_event"] = cancel_event
        return await shared_read_with_liteparse(path, **kwargs)

    try:
        text = asyncio.run(_run())
    except DocumentTextError as exc:
        if exc.code == "cancelled":
            raise KBCancelled("已取消") from exc
        message = exc.user_message
        if exc.code == "libreoffice_missing" and "重建该条索引" not in message:
            message = (
                f"{message}\n"
                "安装完成后在资料列表重建该条索引即可，无需重启 Near。"
            )
        raise KBError(message) from exc
    except Exception as exc:  # pragma: no cover - packaging issue
        raise KBError(
            f"LiteParse adapter unavailable: {exc}. "
            "Install with `npm i -g @llamaindex/liteparse`."
        ) from exc
    return text


def _raise_if_cancelled(cancel_event) -> None:
    if cancel_event is not None and cancel_event.is_set():
        raise KBCancelled("已取消")


def _read_document_text(source_path: str, *, cancel_event=None) -> str:
    """Read a file into plain text via the shared document extractor."""
    from agenticx.tools.document_text import DocumentTextError, read_document_text_sync

    try:
        return read_document_text_sync(
            Path(source_path).expanduser(),
            cancel_event=cancel_event,
        )
    except DocumentTextError as exc:
        if exc.code == "cancelled":
            raise KBCancelled("已取消") from exc
        message = exc.user_message
        if exc.code == "libreoffice_missing" and "重建该条索引" not in message:
            message = (
                f"{message}\n"
                "安装完成后在资料列表重建该条索引即可，无需重启 Near。"
            )
        raise KBError(message) from exc


def _document_context_prefix(source_path: str, text: str) -> str:
    """Build a short title/section prefix for contextual chunking."""
    path = Path(source_path)
    title = path.stem or path.name
    for line in text.splitlines()[:30]:
        stripped = line.strip()
        if stripped.startswith("# "):
            title = stripped[2:].strip() or title
            break
    return f"[Document: {title}]\n"


def _chunk_text(
    *,
    text: str,
    spec: ChunkingSpec,
    source_path: str,
    document_id: str,
) -> List[Dict[str, Any]]:
    """Run an agenticx chunker, falling back to a naive splitter.

    The fallback exists because some chunker implementations in the repo need
    an LLM handle to operate (e.g. ``SemanticChunker``), but Stage-1 promises
    ``recursive`` which is LLM-free.

    ``contextual`` uses recursive splitting then prefixes each chunk with a
    document title line to improve keyword/semantic recall.
    """

    strategy = (spec.strategy or "recursive").strip().lower()
    if strategy in {"auto", "heading"} or spec.parent_child:
        from .chunk_strategy import split_document

        return split_document(text, spec, document_id=document_id)
    chunker_strategy = "recursive" if strategy == "contextual" else (spec.strategy or "recursive")
    context_prefix = _document_context_prefix(source_path, text) if strategy == "contextual" else ""

    try:
        from agenticx.knowledge.base import ChunkingConfig
        from agenticx.knowledge.chunkers import get_chunker

        config = ChunkingConfig(
            chunk_size=int(spec.chunk_size),
            chunk_overlap=int(spec.chunk_overlap),
        )
        chunker = get_chunker(chunker_strategy, config=config)
        raw_chunks = chunker.chunk_text(text, metadata={"source_path": source_path})
    except Exception as exc:
        logger.warning("agenticx chunker failed (%s) — falling back to naive splitter", exc)
        raw_chunks = _naive_split(text, spec)

    out: List[Dict[str, Any]] = []
    for idx, ch in enumerate(raw_chunks):
        content = ""
        if isinstance(ch, dict):
            content = str(ch.get("content") or ch.get("text") or "")
            start = ch.get("start_index") or ch.get("start")
            end = ch.get("end_index") or ch.get("end")
        elif hasattr(ch, "content"):
            content = str(getattr(ch, "content"))
            start = getattr(ch, "start_index", None)
            end = getattr(ch, "end_index", None)
        else:
            content = str(ch)
            start = None
            end = None
        content = content.strip()
        if not content:
            continue
        if context_prefix and not content.startswith(context_prefix):
            content = f"{context_prefix}{content}"
        out.append(
            {
                "text": content,
                "chunk_index": idx,
                "start_index": int(start) if isinstance(start, int) else None,
                "end_index": int(end) if isinstance(end, int) else None,
            }
        )
    return out


def _rescale_unbounded_scores(scores: List[float]) -> List[float]:
    """Map a keyword-only score list onto ``[0, 1]`` when the max exceeds 1.

    Scores already inside ``[0, 1]`` stay unchanged so a floor comparison keeps
    its meaning. Non-finite values are only rewritten on the rescale path.
    """

    max_score = 0.0
    for score in scores:
        if math.isfinite(score) and score > max_score:
            max_score = score
    if max_score <= 1:
        return list(scores)
    scaled: List[float] = []
    for score in scores:
        if math.isnan(score) or math.isinf(score) and score < 0 or score <= 0:
            scaled.append(0.0)
        elif math.isinf(score):
            scaled.append(1.0)
        else:
            scaled.append(score / max_score)
    return scaled


def _sort_hits_by_score(hits: List[RetrievalHit]) -> List[RetrievalHit]:
    """Return hits in descending score order before rank fusion."""

    return sorted(hits, key=lambda hit: float(hit.score), reverse=True)


def _naive_split(text: str, spec: ChunkingSpec) -> List[Dict[str, Any]]:
    size = max(64, int(spec.chunk_size))
    overlap = max(0, min(size - 1, int(spec.chunk_overlap)))
    step = max(1, size - overlap)
    chunks: List[Dict[str, Any]] = []
    i = 0
    while i < len(text):
        piece = text[i : i + size]
        chunks.append({"content": piece, "start_index": i, "end_index": min(len(text), i + size)})
        if i + size >= len(text):
            break
        i += step
    return chunks


def _embed_texts(provider, texts: List[str]) -> List[List[float]]:
    """Call an embedding provider safely and guarantee a list-of-lists shape."""

    if not texts:
        return []

    _check_socks_proxy_deps()

    # aiohttp-based online providers (Bailian / SiliconFlow) cache a
    # ``ClientSession`` on ``self._session`` bound to the asyncio loop that
    # created it. Their sync ``embed()`` does ``asyncio.run(...)``, which
    # destroys that loop after each call. A second ingest reuses the same
    # provider instance, finds ``_session`` still set (not yet garbage
    # collected), and hits "Event loop is closed" inside aiohttp. Reset the
    # attribute so ``_get_session()`` rebuilds a fresh session bound to the
    # new loop. No-op for providers without this attribute (e.g. LiteLLM /
    # OpenAIEmbeddingProvider).
    if getattr(provider, "_session", None) is not None:
        try:
            provider._session = None  # type: ignore[attr-defined]
        except Exception:  # pragma: no cover - defensive
            pass

    if hasattr(provider, "embed_documents"):
        result = provider.embed_documents(texts)
    elif hasattr(provider, "embed"):
        result = provider.embed(texts)
    else:
        raise KBError(f"Embedding provider {type(provider).__name__} lacks an embed method")
    return [list(map(float, v)) for v in result]


def _embed_texts_with_progress(
    provider,
    texts: List[str],
    *,
    progress_cb=None,
    cancel_event=None,
) -> List[List[float]]:
    """Embed texts in batches and report incremental progress.

    Large documents may spend a long time in EMBEDDING. Batching allows the UI
    to display concrete progress (e.g. 37%) instead of a static stage label.
    """

    if not texts:
        if progress_cb:
            try:
                progress_cb(0, 0)
            except Exception:  # pragma: no cover - progress only
                pass
        return []

    configured = int(getattr(provider, "batch_size", 0) or 0)
    batch_size = max(1, min(32, configured if configured > 0 else 16))
    total = len(texts)
    done = 0
    vectors: List[List[float]] = []
    for i in range(0, total, batch_size):
        _raise_if_cancelled(cancel_event)
        batch = texts[i : i + batch_size]
        vectors.extend(_embed_texts(provider, batch))
        done += len(batch)
        if progress_cb:
            try:
                progress_cb(done, total)
            except Exception:  # pragma: no cover - progress only
                pass
    return vectors
