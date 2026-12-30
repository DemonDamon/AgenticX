"""HybridRetriever keeps the order of the BM25 hits when it combines scores."""

from __future__ import annotations

import pytest

from agenticx.retrieval import BM25Retriever, HybridRetriever
from agenticx.retrieval.base import RetrievalResult

DOCS = [
    "Restart the billing service",
    "Restart the billing service after a failed invoice export",
    "Lunch menu for the office",
    "Travel policy for the sales team",
    "How to book a meeting room",
    "Security badge replacement form",
]
QUERY = "billing service invoice export"


class _FixedVectorRetriever:
    """Returns preset vector hits; only the score combination is under test."""

    tenant_id = "tenant-test"

    def __init__(self, hits: list[tuple[str, float]]) -> None:
        self.hits = hits

    async def initialize(self) -> None:
        return None

    async def add_documents(self, documents: list[dict], **kwargs) -> list[str]:
        return []

    async def retrieve(self, query, **kwargs) -> list[RetrievalResult]:
        return [
            RetrievalResult(content=content, score=score, metadata={}, vector_score=score)
            for content, score in self.hits
        ]


async def _hybrid(hits: list[tuple[str, float]], docs: list[str]) -> HybridRetriever:
    retriever = HybridRetriever(_FixedVectorRetriever(hits), BM25Retriever(tenant_id="tenant-test"))
    await retriever.add_documents([{"id": str(i), "content": text} for i, text in enumerate(docs)])
    return retriever


@pytest.mark.asyncio
async def test_better_keyword_hit_wins_when_vector_scores_are_close() -> None:
    retriever = await _hybrid([(DOCS[0], 0.62), (DOCS[1], 0.60)], DOCS)

    raw = {r.content: r.score for r in await retriever.bm25_retriever.retrieve(QUERY)}
    assert raw[DOCS[1]] > raw[DOCS[0]] > 1.0

    results = await retriever.retrieve(QUERY)
    assert results[0].content == DOCS[1]
    assert results[0].metadata["bm25_score"] == raw[DOCS[1]]


@pytest.mark.asyncio
async def test_best_keyword_hit_keeps_the_full_bm25_weight() -> None:
    retriever = await _hybrid([], DOCS)

    results = await retriever.retrieve(QUERY)
    assert results[0].content == DOCS[1]
    assert results[0].score == pytest.approx(retriever.config.bm25_weight)
    assert 0 < results[1].score < results[0].score


@pytest.mark.asyncio
async def test_bm25_scores_below_one_are_not_scaled_up() -> None:
    retriever = await _hybrid([], ["Restart the billing service"])

    raw = (await retriever.bm25_retriever.retrieve("billing"))[0].score
    assert 0 < raw < 1

    results = await retriever.retrieve("billing")
    assert results[0].score == pytest.approx(retriever.config.bm25_weight * raw)


@pytest.mark.asyncio
async def test_vector_hits_alone_are_unchanged() -> None:
    retriever = await _hybrid([(DOCS[2], 0.5)], [])

    results = await retriever.retrieve("lunch")
    assert [r.content for r in results] == [DOCS[2]]
    assert results[0].score == pytest.approx(retriever.config.vector_weight * 0.5)
