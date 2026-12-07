"""HydraDB GraphStore — Bolt publish backend keyed by caller-supplied ids."""

from __future__ import annotations

import hashlib
import json
import os
import re
from typing import Any, Dict, List, Optional, Union

from loguru import logger

from agenticx.knowledge.graphers.models import (
    Entity,
    EntityType,
    Relationship,
    RelationType,
)
from agenticx.knowledge.graphers.store.neo4j_store import (
    _jsonable,
    _sanitize_label,
    _sanitize_relationship_type,
)

try:
    from neo4j import GraphDatabase  # type: ignore

    NEO4J_AVAILABLE = True
except ImportError:  # pragma: no cover
    GraphDatabase = None  # type: ignore
    NEO4J_AVAILABLE = False


_ID_MASK = (2**63) - 1
_LABEL_RE = re.compile(r"^[A-Za-z][A-Za-z0-9_]*$")

# Every SET value in an UNWIND write has to come from the row map. A literal
# such as `n.retired = false` is rejected by the server.
_ENTITY_UPSERT = (
    "UNWIND $rows AS row "
    "MERGE (n {id: row.vertex}) "
    "SET n:AgxEntity, "
    "n.key = row.key, "
    "n.tenant_id = row.tenant_id, "
    "n.name = row.name, "
    "n.description = row.description, "
    "n.confidence = row.confidence, "
    "n.entity_type = row.entity_type, "
    "n.source_chunks = row.source_chunks, "
    "n.attributes = row.attributes, "
    "n.created_at = row.created_at, "
    "n.updated_at = row.updated_at, "
    "n.retired = row.retired"
)
_ENTITY_LOOKUP = "MATCH (n {id: $vertex}) RETURN n.key AS key"
_ENTITY_FIELDS = (
    "n.key AS key, n.name AS name, n.description AS description, "
    "n.confidence AS confidence, n.entity_type AS entity_type, "
    "n.source_chunks AS source_chunks, n.attributes AS attributes, "
    "n.created_at AS created_at, n.updated_at AS updated_at, "
    "n.tenant_id AS tenant_id"
)
_ENTITY_GET = (
    "MATCH (n:AgxEntity {id: $vertex}) "
    "WHERE n.retired = false "
    f"RETURN {_ENTITY_FIELDS}"
)
_ENTITY_LIST = (
    "MATCH (n:AgxEntity {tenant_id: $tenant_id}) "
    "WHERE n.retired = false "
    f"RETURN {_ENTITY_FIELDS} "
    "ORDER BY key LIMIT $limit"
)
_ENTITY_COUNT = (
    "MATCH (n:AgxEntity {tenant_id: $tenant_id}) "
    "WHERE n.retired = false "
    "RETURN count(*) AS c"
)
_ENTITY_DELETE_COUNT = (
    "MATCH (n:AgxEntity {id: $vertex}) "
    "WHERE n.retired = false AND n.key = $key "
    "RETURN count(*) AS c"
)
_ENTITY_DELETE = "MATCH (n:AgxEntity {id: $vertex}) WHERE n.key = $key DETACH DELETE n"

_REL_UPSERT = (
    "UNWIND $rows AS row "
    "MATCH (s:AgxEntity {id: row.source_vertex}), "
    "(d:AgxEntity {id: row.target_vertex}) "
    "MERGE (s)-[r:AgxRel {id: row.rel_vertex}]->(d) "
    "SET r.key = row.key, "
    "r.tenant_id = row.tenant_id, "
    "r.type_name = row.type_name, "
    "r.relation_type = row.relation_type, "
    "r.description = row.description, "
    "r.confidence = row.confidence, "
    "r.source_chunks = row.source_chunks, "
    "r.attributes = row.attributes, "
    "r.created_at = row.created_at, "
    "r.updated_at = row.updated_at, "
    "r.retired = row.retired"
)
_REL_LOOKUP = "MATCH ()-[r:AgxRel {id: $rel_vertex}]->() RETURN r.key AS key"
_REL_FIELDS = (
    "r.key AS key, r.type_name AS type_name, r.relation_type AS relation_type, "
    "r.description AS description, r.confidence AS confidence, "
    "r.source_chunks AS source_chunks, r.attributes AS attributes, "
    "r.created_at AS created_at, r.updated_at AS updated_at, "
    "r.tenant_id AS tenant_id, s.key AS source_id, t.key AS target_id"
)
_REL_GET = (
    "MATCH (s:AgxEntity)-[r:AgxRel {id: $rel_vertex}]->(t:AgxEntity) "
    "WHERE r.retired = false "
    f"RETURN {_REL_FIELDS}"
)
_REL_LIST = (
    "MATCH (s:AgxEntity)-[r:AgxRel {tenant_id: $tenant_id}]->(t:AgxEntity) "
    "WHERE r.retired = false "
    f"RETURN {_REL_FIELDS} "
    "ORDER BY key LIMIT $limit"
)
_REL_COUNT = (
    "MATCH ()-[r:AgxRel {tenant_id: $tenant_id}]->() "
    "WHERE r.retired = false "
    "RETURN count(*) AS c"
)
_REL_DELETE_COUNT = (
    "MATCH ()-[r:AgxRel {id: $rel_vertex}]->() "
    "WHERE r.retired = false AND r.key = $key "
    "RETURN count(*) AS c"
)
_REL_DELETE = "MATCH ()-[r:AgxRel {id: $rel_vertex}]->() WHERE r.key = $key DELETE r"


def _vertex_id(tenant_id: str, key: str) -> int:
    """Non-negative int64 id. The original key is stored beside it."""
    raw = f"{tenant_id}\x1f{key}".encode("utf-8")
    digest = hashlib.sha256(raw).digest()
    return int.from_bytes(digest[:8], "big") & _ID_MASK


def _type_label(entity: Entity) -> str:
    raw = (
        entity.entity_type.value
        if isinstance(entity.entity_type, EntityType)
        else str(entity.entity_type)
    )
    label = _sanitize_label(raw)
    if not _LABEL_RE.match(label):
        return "Unknown"
    return label


def _json_text(value: Any) -> str:
    return json.dumps(_jsonable(value), ensure_ascii=False, sort_keys=True)


def _decode_json_list(value: Any) -> List[Any]:
    if value is None or value == "":
        return []
    if isinstance(value, list):
        return list(value)
    if isinstance(value, str):
        try:
            parsed = json.loads(value)
        except json.JSONDecodeError:
            return [value]
        if isinstance(parsed, list):
            return parsed
        return [parsed]
    return [value]


def _decode_json_object(value: Any) -> Dict[str, Any]:
    if isinstance(value, dict):
        return dict(value)
    if not isinstance(value, str) or not value:
        return {}
    try:
        parsed = json.loads(value)
    except json.JSONDecodeError:
        return {}
    if isinstance(parsed, dict):
        return {str(key): item for key, item in parsed.items()}
    return {}


def _relation_value(relationship: Relationship) -> str:
    if isinstance(relationship.relation_type, RelationType):
        return relationship.relation_type.value
    return str(relationship.relation_type)


class HydraDBGraphStore:
    """GraphStore backed by HydraDB over the Bolt driver.

    Vertex and relationship ids are caller-supplied non-negative integers.
    String ids are hashed, and the original id is kept on ``key``. Attributes
    and chunk lists are JSON strings because property values are scalar.
    """

    def __init__(
        self,
        uri: str,
        token: str,
        graph: str = "default",
        *,
        tenant_id: str = "default",
        driver: Any = None,
        auto_connect: bool = True,
    ) -> None:
        if driver is None and not NEO4J_AVAILABLE:
            raise ImportError(
                "Neo4j driver not available. Install with: pip install neo4j"
            )
        self.uri = uri
        self.token = token
        self.graph = graph or "default"
        self.tenant_id = tenant_id or "default"
        self.driver = driver
        if auto_connect and self.driver is None:
            self.connect()

    @property
    def backend_name(self) -> str:
        return "hydradb"

    def connect(self) -> None:
        if self.driver is not None:
            return
        self.driver = GraphDatabase.driver(self.uri, auth=("hydradb", self.token))
        self.driver.verify_connectivity()
        logger.info("HydraDBGraphStore connected: {}", self.uri)

    def close(self) -> None:
        if self.driver is not None:
            self.driver.close()
            self.driver = None

    def _session(self):
        if self.driver is None:
            raise RuntimeError("Not connected to HydraDB. Call connect() first.")
        return self.driver.session(database=self.graph)

    def _write(self, cypher: str, **params: Any) -> None:
        with self._session() as session:
            session.run(cypher, **params).consume()

    def _read_one(self, cypher: str, **params: Any) -> Any:
        with self._session() as session:
            return session.run(cypher, **params).single()

    def _read_all(self, cypher: str, **params: Any) -> List[Any]:
        with self._session() as session:
            return list(session.run(cypher, **params))

    def _require_same_key(
        self,
        *,
        kind: str,
        key: str,
        cypher: str,
        **params: Any,
    ) -> None:
        record = self._read_one(cypher, **params)
        if record is None:
            return
        existing = record["key"]
        if existing != key:
            vertex = params.get("vertex", params.get("rel_vertex"))
            raise ValueError(
                f"HydraDB id collision for {kind} {key!r}: "
                f"vertex {vertex} already stores key {existing!r}"
            )

    def ensure_constraints(self) -> None:
        """No schema indexes on this backend; the integer id is the identity."""
        return None

    def upsert_entity(self, entity: Entity) -> None:
        vertex = _vertex_id(self.tenant_id, entity.id)
        self._require_same_key(
            kind="entity",
            key=entity.id,
            cypher=_ENTITY_LOOKUP,
            vertex=vertex,
        )
        row = self._entity_row(entity, vertex)
        self._write(_ENTITY_UPSERT, rows=[row])
        label = _type_label(entity)
        self._write(f"MATCH (n {{id: $vertex}}) SET n:`{label}`", vertex=vertex)

    def upsert_relationship(self, relationship: Relationship) -> None:
        source_vertex = _vertex_id(self.tenant_id, relationship.source_entity_id)
        target_vertex = _vertex_id(self.tenant_id, relationship.target_entity_id)
        rel_vertex = _vertex_id(self.tenant_id, relationship.id)
        self._require_same_key(
            kind="relationship",
            key=relationship.id,
            cypher=_REL_LOOKUP,
            rel_vertex=rel_vertex,
        )
        self._write(
            _REL_UPSERT,
            rows=[
                self._relationship_row(
                    relationship,
                    source_vertex=source_vertex,
                    target_vertex=target_vertex,
                    rel_vertex=rel_vertex,
                )
            ],
        )

    def delete_entity(self, entity_id: str) -> bool:
        vertex = _vertex_id(self.tenant_id, entity_id)
        record = self._read_one(_ENTITY_DELETE_COUNT, vertex=vertex, key=entity_id)
        if not record or not record["c"]:
            return False
        self._write(_ENTITY_DELETE, vertex=vertex, key=entity_id)
        return True

    def delete_relationship(self, relationship_id: str) -> bool:
        rel_vertex = _vertex_id(self.tenant_id, relationship_id)
        record = self._read_one(
            _REL_DELETE_COUNT,
            rel_vertex=rel_vertex,
            key=relationship_id,
        )
        if not record or not record["c"]:
            return False
        self._write(_REL_DELETE, rel_vertex=rel_vertex, key=relationship_id)
        return True

    def get_entity(self, entity_id: str) -> Optional[Entity]:
        vertex = _vertex_id(self.tenant_id, entity_id)
        record = self._read_one(_ENTITY_GET, vertex=vertex)
        if record is None or record["key"] != entity_id:
            return None
        return self._entity_from_record(record)

    def get_relationship(self, relationship_id: str) -> Optional[Relationship]:
        rel_vertex = _vertex_id(self.tenant_id, relationship_id)
        record = self._read_one(_REL_GET, rel_vertex=rel_vertex)
        if record is None or record["key"] != relationship_id:
            return None
        return self._relationship_from_record(record)

    def stats(self) -> Dict[str, Any]:
        ent = self._read_one(_ENTITY_COUNT, tenant_id=self.tenant_id)
        rel = self._read_one(_REL_COUNT, tenant_id=self.tenant_id)
        return {
            "backend": self.backend_name,
            "entity_count": int(ent["c"]) if ent else 0,
            "relationship_count": int(rel["c"]) if rel else 0,
            "tenant_id": self.tenant_id,
            "uri": self.uri,
            "graph": self.graph,
        }

    def list_entities(self, *, limit: int = 500) -> List[Entity]:
        limit = max(1, int(limit))
        records = self._read_all(
            _ENTITY_LIST,
            tenant_id=self.tenant_id,
            limit=limit,
        )
        return [self._entity_from_record(record) for record in records]

    def list_relationships(self, *, limit: int = 1000) -> List[Relationship]:
        limit = max(1, int(limit))
        records = self._read_all(
            _REL_LIST,
            tenant_id=self.tenant_id,
            limit=limit,
        )
        out: List[Relationship] = []
        for record in records:
            rel = self._relationship_from_record(record)
            if rel is not None:
                out.append(rel)
        return out

    def neighborhood(
        self,
        entity_id: str,
        *,
        depth: int = 1,
        limit: int = 200,
    ) -> Dict[str, Any]:
        from agenticx.knowledge.graphers.store.query import build_neighborhood

        ents = {e.id: e for e in self.list_entities(limit=max(limit * 4, 500))}
        rels = {r.id: r for r in self.list_relationships(limit=max(limit * 8, 1000))}
        return build_neighborhood(
            center_id=entity_id,
            entities=ents,
            relationships=rels,
            depth=depth,
            limit=limit,
        )

    def subgraph(
        self,
        *,
        entity_ids: Optional[List[str]] = None,
        limit_nodes: int = 200,
    ) -> Dict[str, Any]:
        from agenticx.knowledge.graphers.store.query import build_subgraph

        ents = {e.id: e for e in self.list_entities(limit=max(limit_nodes * 2, 500))}
        rels = {
            r.id: r for r in self.list_relationships(limit=max(limit_nodes * 4, 1000))
        }
        out = build_subgraph(
            entities=ents,
            relationships=rels,
            entity_ids=entity_ids,
            limit_nodes=limit_nodes,
            backend=self.backend_name,
        )
        out["stats"]["tenant_id"] = self.tenant_id
        return out

    def _entity_row(self, entity: Entity, vertex: int) -> Dict[str, Any]:
        etype = (
            entity.entity_type.value
            if isinstance(entity.entity_type, EntityType)
            else str(entity.entity_type)
        )
        chunks = sorted(str(chunk) for chunk in (entity.source_chunks or []))
        attributes = {
            str(key): _jsonable(value)
            for key, value in (entity.attributes or {}).items()
        }
        return {
            "vertex": vertex,
            "key": entity.id,
            "tenant_id": self.tenant_id,
            "name": entity.name,
            "description": entity.description or "",
            "confidence": float(entity.confidence),
            "entity_type": etype,
            "source_chunks": json.dumps(chunks, ensure_ascii=False),
            "attributes": json.dumps(attributes, ensure_ascii=False, sort_keys=True),
            "created_at": entity.created_at.isoformat() if entity.created_at else "",
            "updated_at": entity.updated_at.isoformat() if entity.updated_at else "",
            "retired": False,
        }

    def _relationship_row(
        self,
        relationship: Relationship,
        *,
        source_vertex: int,
        target_vertex: int,
        rel_vertex: int,
    ) -> Dict[str, Any]:
        relation = _relation_value(relationship)
        chunks = sorted(str(chunk) for chunk in (relationship.source_chunks or []))
        attributes = {
            str(key): _jsonable(value)
            for key, value in (relationship.attributes or {}).items()
        }
        return {
            "source_vertex": source_vertex,
            "target_vertex": target_vertex,
            "rel_vertex": rel_vertex,
            "key": relationship.id,
            "tenant_id": self.tenant_id,
            "type_name": _sanitize_relationship_type(relation),
            "relation_type": relation,
            "description": relationship.description or "",
            "confidence": float(relationship.confidence),
            "source_chunks": json.dumps(chunks, ensure_ascii=False),
            "attributes": json.dumps(attributes, ensure_ascii=False, sort_keys=True),
            "created_at": (
                relationship.created_at.isoformat() if relationship.created_at else ""
            ),
            "updated_at": (
                relationship.updated_at.isoformat() if relationship.updated_at else ""
            ),
            "retired": False,
        }

    @staticmethod
    def _entity_from_record(record: Any) -> Entity:
        et_raw = str(record["entity_type"] or "unknown")
        try:
            etype = EntityType(et_raw)
        except ValueError:
            etype = EntityType.UNKNOWN
        description = record["description"] or None
        return Entity(
            id=str(record["key"] or ""),
            name=str(record["name"] or record["key"] or "unknown"),
            entity_type=etype,
            description=description,
            attributes=_decode_json_object(record["attributes"]),
            source_chunks=set(
                str(item) for item in _decode_json_list(record["source_chunks"])
            ),
            confidence=float(record["confidence"] or 1.0),
        )

    @staticmethod
    def _relationship_from_record(record: Any) -> Optional[Relationship]:
        source_id = record["source_id"]
        target_id = record["target_id"]
        if not source_id or not target_id:
            return None
        rtype_raw = str(record["relation_type"] or record["type_name"] or "related_to")
        try:
            rtype: Union[RelationType, str] = RelationType(rtype_raw.lower())
        except ValueError:
            rtype = rtype_raw
        return Relationship(
            id=str(record["key"] or ""),
            source_entity_id=str(source_id),
            target_entity_id=str(target_id),
            relation_type=rtype,
            description=record["description"] or None,
            attributes=_decode_json_object(record["attributes"]),
            source_chunks=set(
                str(item) for item in _decode_json_list(record["source_chunks"])
            ),
            confidence=float(record["confidence"] or 1.0),
        )


def hydradb_env_configured() -> bool:
    return bool(os.environ.get("HYDRADB_URI", "").strip())


def hydradb_settings_from_env() -> Dict[str, Any]:
    return {
        "uri": os.environ.get("HYDRADB_URI", "bolt://localhost:7687").strip(),
        "token": os.environ.get("HYDRADB_TOKEN", ""),
        "graph": os.environ.get("HYDRADB_GRAPH", "default").strip() or "default",
        "tenant_id": os.environ.get("HYDRADB_TENANT_ID", "default").strip()
        or "default",
    }
