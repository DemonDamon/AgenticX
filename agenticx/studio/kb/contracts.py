"""Frozen contracts for the Machi KB MVP.

Plan-Id: machi-kb-stage1-local-mvp
Plan-File: .cursor/plans/2026-04-14-machi-kb-stage1-local-mvp.plan.md

Any change to shapes here requires a plan bump (v2.x) because the frontend
TypeScript mirrors these field names verbatim.
"""

from __future__ import annotations

import uuid
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from enum import Enum
from typing import Any, Dict, List, Literal, Optional


class KBError(Exception):
    """Base exception for KB subsystem errors."""


class KBCancelled(KBError):
    """Ingest aborted by user cancel. Not a parse/embed failure."""


_LEGACY_DEFAULT_EXTENSIONS: frozenset = frozenset({".md", ".txt", ".pdf", ".docx"})
"""The pre-LiteParse default allowlist.

Kept here (and only here) so ``KBConfig.from_dict`` can auto-upgrade configs
written by earlier builds without asking the user to edit YAML by hand.
"""


SUPPORTED_EXTENSIONS: List[str] = [
    # 纯文本与标记
    ".md",
    ".markdown",
    ".txt",
    ".rst",
    ".log",
    # 富文档（原生 reader：PDF/DOCX/PPTX 直读；旧版 Office 走 LiteParse）
    ".pdf",
    ".docx",
    ".pptx",
    ".doc",
    ".ppt",
    # Excel / 表格（走 LiteParse）
    ".xls",
    ".xlsx",
    # 图片（LiteParse OCR）
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".bmp",
    # Web / 标记文本
    ".html",
    ".htm",
    ".xml",
    # 结构化数据
    ".json",
    ".csv",
    ".tsv",
    ".yaml",
    ".yml",
]
"""Default allowlist for KB ingestion.

Two parsing paths:

* 原生 reader（``agenticx/knowledge/readers/``）：文本 / PDF / DOCX / PPTX /
  HTML / JSON / CSV / YAML 等开箱即用，不依赖外部 CLI。
* LiteParse fallback（``agenticx.tools.adapters.LiteParseAdapter``）：旧版
  Office（.doc/.ppt）、表格（.xls/.xlsx）、图片（PNG/JPG/… 带 OCR）。需本机
  安装 ``@llamaindex/liteparse``；未安装时对这些扩展名 ingest 会给出明确提示。
"""


@dataclass
class VectorStoreSpec:
    backend: Literal["chroma"] = "chroma"
    path: str = "~/.agenticx/storage/vector_db/default"
    collection: str = "default"


@dataclass
class EmbeddingSpec:
    provider: str = "ollama"
    model: str = "bge-m3"
    dim: int = 1024
    base_url: Optional[str] = None
    # Literal API key — written to config.yaml; preferred over api_key_env.
    api_key: Optional[str] = None
    # Optional environment variable NAME (e.g. "DASHSCOPE_API_KEY") used as fallback
    # when api_key is empty. Keeps plaintext secret out of config.yaml for users
    # who prefer env-var storage.
    api_key_env: Optional[str] = None


@dataclass
class ChunkingSpec:
    strategy: str = "recursive"
    chunk_size: int = 800
    chunk_overlap: int = 80
    parent_child: bool = False
    parent_chunk_size: int = 4096
    child_chunk_size: int = 384


@dataclass
class FileFilterSpec:
    extensions: List[str] = field(default_factory=lambda: list(SUPPORTED_EXTENSIONS))
    max_file_size_mb: int = 100


@dataclass
class WikiCompilerSpec:
    enabled: bool = False
    provider: str = ""
    model: str = ""


@dataclass
class SynthesisSpec:
    enabled: bool = False


@dataclass
class RetrievalSpec:
    top_k: int = 5
    score_floor: float = 0.0
    # Retrieval trigger policy for model-side knowledge_search usage.
    # auto:   let the LLM judge when to call knowledge_search (covers both
    #         "only when the user intent implies document grounding" and
    #         "only when the user explicitly asks" — the latter used to be a
    #         separate ``manual`` mode but was merged into ``auto`` because
    #         the decision is ultimately LLM-driven either way.
    # always: proactively search before most factual answers.
    mode: Literal["auto", "always"] = "auto"
    # Search channel: vector-only (legacy default), bm25-only, or RRF hybrid.
    retrieval_mode: Literal["vector", "bm25", "hybrid", "hybrid_graph"] = "vector"
    rrf_k: int = 60
    bm25_weight: float = 1.0
    vector_weight: float = 1.0
    rerank_enabled: bool = False


@dataclass
class KBConfig:
    """Full KB node persisted under ``~/.agenticx/config.yaml : knowledge_base``."""

    enabled: bool = False
    vector_store: VectorStoreSpec = field(default_factory=VectorStoreSpec)
    embedding: EmbeddingSpec = field(default_factory=EmbeddingSpec)
    chunking: ChunkingSpec = field(default_factory=ChunkingSpec)
    file_filters: FileFilterSpec = field(default_factory=FileFilterSpec)
    retrieval: RetrievalSpec = field(default_factory=RetrievalSpec)
    wiki_compiler: WikiCompilerSpec = field(default_factory=WikiCompilerSpec)
    synthesis: SynthesisSpec = field(default_factory=SynthesisSpec)

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Optional[Dict[str, Any]]) -> "KBConfig":
        if not data:
            return cls()
        merged = cls()
        if "enabled" in data:
            merged.enabled = bool(data.get("enabled"))
        if isinstance(data.get("vector_store"), dict):
            merged.vector_store = VectorStoreSpec(
                backend=str(data["vector_store"].get("backend", "chroma")),
                path=str(data["vector_store"].get("path", merged.vector_store.path)),
                collection=str(data["vector_store"].get("collection", merged.vector_store.collection)),
            )
        if isinstance(data.get("embedding"), dict):
            e = data["embedding"]
            api_key = e.get("api_key")
            api_key_env = e.get("api_key_env")
            # Back-compat: a previous UI mislabeled the only input as
            # "API Key 环境变量名" so users pasted real secrets (sk-…) into it.
            # Detect that shape and migrate to the literal api_key field.
            if api_key_env and not api_key:
                ev = str(api_key_env)
                import re as _re
                if not _re.fullmatch(r"[A-Z][A-Z0-9_]*", ev):
                    api_key = ev
                    api_key_env = None
            merged.embedding = EmbeddingSpec(
                provider=str(e.get("provider", "ollama")),
                model=str(e.get("model", "bge-m3")),
                dim=int(e.get("dim", 1024)),
                base_url=e.get("base_url"),
                api_key=(str(api_key).strip() or None) if api_key else None,
                api_key_env=(str(api_key_env).strip() or None) if api_key_env else None,
            )
        if isinstance(data.get("chunking"), dict):
            c = data["chunking"]
            merged.chunking = ChunkingSpec(
                strategy=str(c.get("strategy", "recursive")),
                chunk_size=int(c.get("chunk_size", 800)),
                chunk_overlap=int(c.get("chunk_overlap", 80)),
                parent_child=bool(c.get("parent_child", False)),
                parent_chunk_size=int(c.get("parent_chunk_size", 4096)),
                child_chunk_size=int(c.get("child_chunk_size", 384)),
            )
        if isinstance(data.get("file_filters"), dict):
            f = data["file_filters"]
            exts = f.get("extensions")
            if isinstance(exts, list):
                extensions = list(exts)
                # Auto-migrate the pre-0.2 default (MD/TXT/PDF/DOCX) to the
                # new full allowlist so existing users immediately gain
                # LiteParse-backed formats (.doc/.ppt/.xls*/.png/…) without
                # editing YAML. Users who intentionally customized are left
                # untouched because their set won't match exactly.
                if {e.lower() for e in extensions} == _LEGACY_DEFAULT_EXTENSIONS:
                    extensions = list(SUPPORTED_EXTENSIONS)
            else:
                extensions = list(SUPPORTED_EXTENSIONS)
            merged.file_filters = FileFilterSpec(
                extensions=extensions,
                max_file_size_mb=int(f.get("max_file_size_mb", 100)),
            )
        if isinstance(data.get("retrieval"), dict):
            r = data["retrieval"]
            mode_raw = str(r.get("mode", "auto")).strip().lower()
            # ``manual`` was an earlier third mode that has since been folded
            # into ``auto`` (LLM decides when to search in both cases), so
            # legacy configs are silently migrated instead of erroring.
            mode = mode_raw if mode_raw in {"auto", "always"} else "auto"
            # Legacy split field (removed from UI): fold into ``mode`` when only
            # ``new_session_default`` was written.
            nsd_raw = str(r.get("new_session_default", "")).strip().lower()
            if nsd_raw in {"auto", "always"} and "mode" not in r:
                mode = nsd_raw
            mode_raw_retrieval = str(r.get("retrieval_mode", "vector")).strip().lower()
            retrieval_mode = (
                mode_raw_retrieval
                if mode_raw_retrieval in {"vector", "bm25", "hybrid", "hybrid_graph"}
                else "vector"
            )
            merged.retrieval = RetrievalSpec(
                top_k=int(r.get("top_k", 5)),
                score_floor=float(r.get("score_floor", 0.0)),
                mode=mode,
                retrieval_mode=retrieval_mode,  # type: ignore[arg-type]
                rrf_k=max(1, int(r.get("rrf_k", 60))),
                bm25_weight=float(r.get("bm25_weight", 1.0)),
                vector_weight=float(r.get("vector_weight", 1.0)),
                rerank_enabled=bool(r.get("rerank_enabled", False)),
            )
        if isinstance(data.get("wiki_compiler"), dict):
            wc = data["wiki_compiler"]
            merged.wiki_compiler = WikiCompilerSpec(
                enabled=bool(wc.get("enabled", False)),
                provider=str(wc.get("provider") or "").strip(),
                model=str(wc.get("model") or "").strip(),
            )
        if isinstance(data.get("synthesis"), dict):
            syn = data["synthesis"]
            merged.synthesis = SynthesisSpec(enabled=bool(syn.get("enabled", False)))
        return merged

    def embedding_fingerprint(self) -> str:
        """Stable identifier used to detect "rebuild required" after config change."""
        return f"{self.embedding.provider}:{self.embedding.model}:{self.embedding.dim}"


# ----------------------------- documents & jobs -----------------------------


class KBDocumentStatus(str, Enum):
    QUEUED = "queued"
    PARSING = "parsing"
    CHUNKING = "chunking"
    EMBEDDING = "embedding"
    WRITING = "writing"
    DONE = "done"
    FAILED = "failed"
    CANCELLED = "cancelled"


@dataclass
class KBDocument:
    id: str
    source_path: str
    source_name: str
    size_bytes: int
    mtime_iso: str
    status: KBDocumentStatus = KBDocumentStatus.QUEUED
    chunks: int = 0
    error: Optional[str] = None
    added_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    embedding_fingerprint: Optional[str] = None

    def to_dict(self) -> Dict[str, Any]:
        data = asdict(self)
        data["status"] = self.status.value
        return data


@dataclass
class QAPair:
    """One curated question/answer entry, indexed as exactly one chunk."""

    id: str
    question: str
    answer: str
    created_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())
    updated_at: str = field(default_factory=lambda: datetime.now(timezone.utc).isoformat())

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


class IngestJobStatus(str, Enum):
    QUEUED = "queued"
    PARSING = "parsing"
    CHUNKING = "chunking"
    EMBEDDING = "embedding"
    WRITING = "writing"
    DONE = "done"
    FAILED = "failed"
    CANCELLED = "cancelled"


@dataclass
class IngestReport:
    success: int = 0
    failed: int = 0
    cancelled: int = 0
    reasons: List[str] = field(default_factory=list)


@dataclass
class IngestJob:
    id: str = field(default_factory=lambda: f"job_{uuid.uuid4().hex[:12]}")
    document_id: Optional[str] = None
    status: IngestJobStatus = IngestJobStatus.QUEUED
    progress: float = 0.0
    message: str = ""
    report: IngestReport = field(default_factory=IngestReport)
    started_at: Optional[str] = None
    finished_at: Optional[str] = None
    generation: int = 1

    def to_dict(self) -> Dict[str, Any]:
        return {
            "id": self.id,
            "document_id": self.document_id,
            "status": self.status.value,
            "progress": self.progress,
            "message": self.message,
            "report": asdict(self.report),
            "started_at": self.started_at,
            "finished_at": self.finished_at,
            "generation": self.generation,
        }


# --------------------------- retrieval --------------------------------------


@dataclass
class RetrievalHitSource:
    kind: Literal["local", "remote"] = "local"
    uri: str = ""
    title: Optional[str] = None
    chunk_index: Optional[int] = None
    page: Optional[int] = None

    def to_dict(self) -> Dict[str, Any]:
        return {
            "kind": self.kind,
            "uri": self.uri,
            "title": self.title,
            "chunk_index": self.chunk_index,
            "page": self.page,
        }


@dataclass
class RetrievalHit:
    id: str
    score: float
    text: str
    source: RetrievalHitSource
    metadata: Dict[str, Any] = field(default_factory=dict)

    def to_dict(self) -> Dict[str, Any]:
        out: Dict[str, Any] = {
            "id": self.id,
            "score": self.score,
            "text": self.text,
            "source": self.source.to_dict(),
            "metadata": self.metadata,
        }
        for key in ("vector_score", "bm25_score", "fused_score", "retrieval_mode"):
            if key in self.metadata:
                out[key] = self.metadata[key]
        return out


@dataclass
class KBSearchResponse:
    hits: List[RetrievalHit] = field(default_factory=list)
    used_top_k: int = 0
    source: Literal["local"] = "local"

    def to_dict(self) -> Dict[str, Any]:
        return {
            "hits": [h.to_dict() for h in self.hits],
            "used_top_k": self.used_top_k,
            "source": self.source,
        }
