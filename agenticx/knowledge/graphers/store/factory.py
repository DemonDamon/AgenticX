"""Factory for GraphStore backends."""

from __future__ import annotations

from typing import Any, Optional

from agenticx.knowledge.graphers.store.memory import InMemoryGraphStore
from agenticx.knowledge.graphers.store.neo4j_store import (
    Neo4jGraphStore,
    neo4j_env_configured,
    neo4j_settings_from_env,
)


def create_graph_store(
    backend: Optional[str] = None,
    **kwargs: Any,
):
    """Create a GraphStore.

    - ``backend="neo4j"`` / ``"graphdb"`` or ``NEO4J_URI`` set → Neo4jGraphStore
    - ``backend="hydradb"``, or ``HYDRADB_URI`` when Neo4j is unset → HydraDBGraphStore
    - otherwise → InMemoryGraphStore

    ``NEO4J_URI`` wins over ``HYDRADB_URI`` when ``backend`` is omitted.
    File backend is intentionally not the default (non-production).
    """
    choice = (backend or "").strip().lower()
    if not choice:
        if neo4j_env_configured():
            choice = "neo4j"
        else:
            from agenticx.knowledge.graphers.store.hydradb_store import (
                hydradb_env_configured,
            )

            choice = "hydradb" if hydradb_env_configured() else "memory"

    if choice in ("neo4j", "graphdb"):
        settings = neo4j_settings_from_env()
        settings.update({k: v for k, v in kwargs.items() if v is not None})
        return Neo4jGraphStore(**settings)

    if choice == "hydradb":
        from agenticx.knowledge.graphers.store.hydradb_store import (
            HydraDBGraphStore,
            hydradb_settings_from_env,
        )

        settings = hydradb_settings_from_env()
        settings.update({k: v for k, v in kwargs.items() if v is not None})
        return HydraDBGraphStore(**settings)

    if choice == "memory":
        return InMemoryGraphStore()

    if choice == "file":
        from agenticx.knowledge.graphers.store.file import FileGraphStore

        path = kwargs.get("path")
        if not path:
            raise ValueError("FileGraphStore requires path=")
        return FileGraphStore(path)

    raise ValueError(f"Unknown graph store backend: {backend!r}")
