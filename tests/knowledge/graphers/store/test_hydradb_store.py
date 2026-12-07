"""HydraDBGraphStore — fake session unit tests plus an optional live server."""

from __future__ import annotations

import json
import os
import re
import uuid
from typing import Any, Dict, List, Optional

import pytest

from agenticx.knowledge.graphers.models import (
    Entity,
    EntityType,
    Relationship,
    RelationType,
)
from agenticx.knowledge.graphers.store import hydradb_store as hd
from agenticx.knowledge.graphers.store.factory import create_graph_store
from agenticx.knowledge.graphers.store.hydradb_store import (
    HydraDBGraphStore,
    hydradb_env_configured,
    hydradb_settings_from_env,
)
from agenticx.knowledge.graphers.store.memory import InMemoryGraphStore
from agenticx.knowledge.graphers.store.protocol import GraphStore

_BANNED = (
    " += ",
    "coalesce",
    "IS NULL",
    "CONTAINS",
    "RETURN *",
    "RETURN e",
    "MERGE (e:AgxEntity",
    "MERGE (n:AgxEntity",
)
_LABEL_RE = re.compile(r"SET n:`([^`]+)`")


def _norm(cypher: str) -> str:
    return " ".join(cypher.split())


class _FakeResult:
    def __init__(self, records: List[Dict[str, Any]]) -> None:
        self._records = records

    def single(self) -> Optional[Dict[str, Any]]:
        if not self._records:
            return None
        return self._records[0]

    def __iter__(self):
        return iter(self._records)

    def consume(self) -> None:
        return None


class _FakeSession:
    def __init__(self) -> None:
        self.calls: List[tuple] = []
        self.nodes: Dict[int, Dict[str, Any]] = {}
        self.rels: Dict[int, Dict[str, Any]] = {}

    def __enter__(self) -> "_FakeSession":
        return self

    def __exit__(self, *args: Any) -> None:
        return None

    def run(self, cypher: str, **params: Any) -> _FakeResult:
        self.calls.append((cypher, params))
        kind = _norm(cypher)
        if kind == _norm(hd._ENTITY_LOOKUP):
            return self._node_key(params["vertex"])
        if kind == _norm(hd._REL_LOOKUP):
            return self._rel_key(params["rel_vertex"])
        if kind == _norm(hd._ENTITY_UPSERT):
            return self._upsert_nodes(params["rows"])
        if kind == _norm(hd._REL_UPSERT):
            return self._upsert_rels(params["rows"])
        if kind.startswith("MATCH (n {id: $vertex}) SET n:"):
            return self._add_label(cypher, params["vertex"])
        if kind == _norm(hd._ENTITY_GET):
            return self._get_node(params["vertex"])
        if kind == _norm(hd._REL_GET):
            return self._get_rel(params["rel_vertex"])
        if kind == _norm(hd._ENTITY_LIST):
            return self._list_nodes(params["tenant_id"], params["limit"])
        if kind == _norm(hd._REL_LIST):
            return self._list_rels(params["tenant_id"], params["limit"])
        if kind == _norm(hd._ENTITY_COUNT):
            return self._count_nodes(params["tenant_id"])
        if kind == _norm(hd._REL_COUNT):
            return self._count_rels(params["tenant_id"])
        if kind == _norm(hd._ENTITY_DELETE_COUNT):
            return self._count_node_key(params["vertex"], params["key"])
        if kind == _norm(hd._REL_DELETE_COUNT):
            return self._count_rel_key(params["rel_vertex"], params["key"])
        if kind == _norm(hd._ENTITY_DELETE):
            return self._delete_node(params["vertex"], params["key"])
        if kind == _norm(hd._REL_DELETE):
            return self._delete_rel(params["rel_vertex"], params["key"])
        raise AssertionError(f"unexpected cypher: {kind}")

    def _node_key(self, vertex: int) -> _FakeResult:
        node = self.nodes.get(vertex)
        if node is None:
            return _FakeResult([])
        return _FakeResult([{"key": node.get("key")}])

    def _rel_key(self, rel_vertex: int) -> _FakeResult:
        rel = self.rels.get(rel_vertex)
        if rel is None:
            return _FakeResult([])
        return _FakeResult([{"key": rel.get("key")}])

    def _upsert_nodes(self, rows: List[Dict[str, Any]]) -> _FakeResult:
        for row in rows:
            previous = self.nodes.get(row["vertex"], {})
            labels = set(previous.get("labels") or [])
            labels.add("AgxEntity")
            node = dict(row)
            node["labels"] = labels
            self.nodes[row["vertex"]] = node
        return _FakeResult([])

    def _add_label(self, cypher: str, vertex: int) -> _FakeResult:
        node = self.nodes.get(vertex)
        match = _LABEL_RE.search(cypher)
        if node is not None and match:
            node.setdefault("labels", set()).add(match.group(1))
        return _FakeResult([])

    def _upsert_rels(self, rows: List[Dict[str, Any]]) -> _FakeResult:
        for row in rows:
            if (
                row["source_vertex"] not in self.nodes
                or row["target_vertex"] not in self.nodes
            ):
                continue
            self.rels[row["rel_vertex"]] = dict(row)
        return _FakeResult([])

    def _node_record(self, node: Dict[str, Any]) -> Dict[str, Any]:
        return {
            "key": node.get("key"),
            "name": node.get("name"),
            "description": node.get("description"),
            "confidence": node.get("confidence"),
            "entity_type": node.get("entity_type"),
            "source_chunks": node.get("source_chunks"),
            "attributes": node.get("attributes"),
            "created_at": node.get("created_at"),
            "updated_at": node.get("updated_at"),
            "tenant_id": node.get("tenant_id"),
        }

    def _get_node(self, vertex: int) -> _FakeResult:
        node = self.nodes.get(vertex)
        if node is None or node.get("retired") is not False:
            return _FakeResult([])
        return _FakeResult([self._node_record(node)])

    def _active_nodes(self, tenant_id: str) -> List[Dict[str, Any]]:
        return [
            node
            for node in self.nodes.values()
            if node.get("tenant_id") == tenant_id and node.get("retired") is False
        ]

    def _list_nodes(self, tenant_id: str, limit: int) -> _FakeResult:
        chosen = sorted(self._active_nodes(tenant_id), key=lambda node: node["key"])[
            :limit
        ]
        return _FakeResult([self._node_record(node) for node in chosen])

    def _count_nodes(self, tenant_id: str) -> _FakeResult:
        return _FakeResult([{"c": len(self._active_nodes(tenant_id))}])

    def _count_node_key(self, vertex: int, key: str) -> _FakeResult:
        node = self.nodes.get(vertex)
        found = (
            node is not None and node.get("retired") is False and node.get("key") == key
        )
        return _FakeResult([{"c": 1 if found else 0}])

    def _delete_node(self, vertex: int, key: str) -> _FakeResult:
        node = self.nodes.get(vertex)
        if node is not None and node.get("key") == key:
            del self.nodes[vertex]
            drop = [
                rid
                for rid, rel in self.rels.items()
                if rel["source_vertex"] == vertex or rel["target_vertex"] == vertex
            ]
            for rid in drop:
                del self.rels[rid]
        return _FakeResult([])

    def _rel_record(self, rel: Dict[str, Any]) -> Dict[str, Any]:
        source = self.nodes.get(rel["source_vertex"], {})
        target = self.nodes.get(rel["target_vertex"], {})
        return {
            "key": rel.get("key"),
            "type_name": rel.get("type_name"),
            "relation_type": rel.get("relation_type"),
            "description": rel.get("description"),
            "confidence": rel.get("confidence"),
            "source_chunks": rel.get("source_chunks"),
            "attributes": rel.get("attributes"),
            "created_at": rel.get("created_at"),
            "updated_at": rel.get("updated_at"),
            "tenant_id": rel.get("tenant_id"),
            "source_id": source.get("key"),
            "target_id": target.get("key"),
        }

    def _get_rel(self, rel_vertex: int) -> _FakeResult:
        rel = self.rels.get(rel_vertex)
        if rel is None or rel.get("retired") is not False:
            return _FakeResult([])
        return _FakeResult([self._rel_record(rel)])

    def _active_rels(self, tenant_id: str) -> List[Dict[str, Any]]:
        return [
            rel
            for rel in self.rels.values()
            if rel.get("tenant_id") == tenant_id and rel.get("retired") is False
        ]

    def _list_rels(self, tenant_id: str, limit: int) -> _FakeResult:
        chosen = sorted(self._active_rels(tenant_id), key=lambda rel: rel["key"])[
            :limit
        ]
        return _FakeResult([self._rel_record(rel) for rel in chosen])

    def _count_rels(self, tenant_id: str) -> _FakeResult:
        return _FakeResult([{"c": len(self._active_rels(tenant_id))}])

    def _count_rel_key(self, rel_vertex: int, key: str) -> _FakeResult:
        rel = self.rels.get(rel_vertex)
        found = (
            rel is not None and rel.get("retired") is False and rel.get("key") == key
        )
        return _FakeResult([{"c": 1 if found else 0}])

    def _delete_rel(self, rel_vertex: int, key: str) -> _FakeResult:
        rel = self.rels.get(rel_vertex)
        if rel is not None and rel.get("key") == key:
            del self.rels[rel_vertex]
        return _FakeResult([])


class _FakeDriver:
    def __init__(self) -> None:
        self.session_obj = _FakeSession()

    def session(self, database: str = "default") -> _FakeSession:
        self.database = database
        return self.session_obj

    def close(self) -> None:
        return None


def _store(driver: _FakeDriver, tenant_id: str = "brand-a") -> HydraDBGraphStore:
    return HydraDBGraphStore(
        "bolt://127.0.0.1:7687",
        "token",
        "default",
        tenant_id=tenant_id,
        driver=driver,
        auto_connect=False,
    )


def _assert_shapes(calls: List[tuple]) -> None:
    assert calls
    for cypher, params in calls:
        for banned in _BANNED:
            assert banned not in cypher, banned
        assert " IN " not in cypher
        if "UNWIND" in cypher:
            assert "retired = false" not in cypher
            assert "row.retired" in cypher
            for row in params["rows"]:
                if "vertex" in row:
                    assert isinstance(row["vertex"], int)
                    assert 0 <= row["vertex"] < 2**63
                    assert isinstance(row["source_chunks"], str)
                    assert isinstance(row["attributes"], str)
                if "rel_vertex" in row:
                    assert isinstance(row["rel_vertex"], int)
                    assert 0 <= row["rel_vertex"] < 2**63


def test_factory_memory_when_neither_uri_is_set(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.delenv("NEO4J_URI", raising=False)
    monkeypatch.delenv("HYDRADB_URI", raising=False)
    store = create_graph_store()
    assert isinstance(store, InMemoryGraphStore)
    assert store.backend_name == "memory"


def test_factory_explicit_hydradb_and_protocol() -> None:
    driver = _FakeDriver()
    store = create_graph_store(
        backend="hydradb",
        driver=driver,
        token="t",
        tenant_id="brand-a",
    )
    assert isinstance(store, HydraDBGraphStore)
    assert isinstance(store, GraphStore)
    assert store.backend_name == "hydradb"
    assert store.tenant_id == "brand-a"


def test_factory_autodetect_hydradb(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NEO4J_URI", raising=False)
    monkeypatch.setenv("HYDRADB_URI", "bolt://hydra.example:7687")
    monkeypatch.setenv("HYDRADB_TOKEN", "sekrit")
    monkeypatch.setenv("HYDRADB_GRAPH", "graphs")
    monkeypatch.setenv("HYDRADB_TENANT_ID", "brand")
    seen: Dict[str, Any] = {}

    class Dummy:
        def __init__(self, **kwargs: Any) -> None:
            seen.update(kwargs)
            self.backend_name = "hydradb"

    monkeypatch.setattr(hd, "HydraDBGraphStore", Dummy)
    store = create_graph_store()
    assert isinstance(store, Dummy)
    assert seen["uri"] == "bolt://hydra.example:7687"
    assert seen["token"] == "sekrit"
    assert seen["graph"] == "graphs"
    assert seen["tenant_id"] == "brand"


def test_factory_neo4j_uri_wins(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NEO4J_URI", "bolt://neo4j.example:7687")
    monkeypatch.setenv("NEO4J_PASSWORD", "pw")
    monkeypatch.setenv("HYDRADB_URI", "bolt://hydra.example:7687")
    monkeypatch.setenv("HYDRADB_TOKEN", "tok")
    seen: Dict[str, Any] = {}

    class Neo:
        def __init__(self, **kwargs: Any) -> None:
            seen.update(kwargs)
            self.backend_name = "neo4j"

    monkeypatch.setattr(
        "agenticx.knowledge.graphers.store.factory.Neo4jGraphStore",
        Neo,
    )
    store = create_graph_store()
    assert store.backend_name == "neo4j"
    assert seen["uri"] == "bolt://neo4j.example:7687"


def test_settings_from_env_defaults(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("HYDRADB_URI", raising=False)
    monkeypatch.delenv("HYDRADB_TOKEN", raising=False)
    monkeypatch.delenv("HYDRADB_GRAPH", raising=False)
    monkeypatch.delenv("HYDRADB_TENANT_ID", raising=False)
    assert hydradb_env_configured() is False
    settings = hydradb_settings_from_env()
    assert settings["uri"] == "bolt://localhost:7687"
    assert settings["token"] == ""
    assert settings["graph"] == "default"
    assert settings["tenant_id"] == "default"


def test_round_trip_shapes_and_json() -> None:
    driver = _FakeDriver()
    store = _store(driver)
    assert isinstance(store, GraphStore)
    store.ensure_constraints()
    assert driver.session_obj.calls == []

    entity = Entity(
        id="pump-1",
        name="循环泵",
        entity_type=EntityType.OBJECT,
        description="cooling",
        attributes={"site": "一车间", "n": 2, "ok": True, "tags": ["a", "b"]},
        source_chunks={"c2", "c1"},
        confidence=0.8,
    )
    other = Entity(id="zone-1", name="冷却区", entity_type=EntityType.LOCATION)
    third = Entity(id="valve-1", name="切断阀", entity_type=EntityType.OBJECT)
    store.upsert_entity(entity)
    store.upsert_entity(other)
    store.upsert_entity(third)
    store.upsert_entity(entity)

    got = store.get_entity("pump-1")
    assert got is not None
    assert got.name == "循环泵"
    assert got.entity_type == EntityType.OBJECT
    assert got.description == "cooling"
    assert got.attributes == {"site": "一车间", "n": 2, "ok": True, "tags": ["a", "b"]}
    assert got.source_chunks == {"c1", "c2"}
    assert got.confidence == 0.8
    assert store.get_entity("missing") is None

    rel_ab = Relationship(
        id="rel-ab",
        source_entity_id="pump-1",
        target_entity_id="zone-1",
        relation_type=RelationType.LOCATED_IN,
        description="位于",
        attributes={"since": 2024},
        source_chunks={"c1"},
        confidence=0.5,
    )
    rel_bc = Relationship(
        id="rel-bc",
        source_entity_id="zone-1",
        target_entity_id="valve-1",
        relation_type=RelationType.RELATED_TO,
    )
    store.upsert_relationship(rel_ab)
    store.upsert_relationship(rel_bc)
    store.upsert_relationship(rel_ab)
    stored = store.get_relationship("rel-ab")
    assert stored is not None
    assert stored.source_entity_id == "pump-1"
    assert stored.target_entity_id == "zone-1"
    assert stored.relation_type == RelationType.LOCATED_IN
    assert stored.description == "位于"
    assert stored.attributes == {"since": 2024}
    assert stored.source_chunks == {"c1"}

    dangling = Relationship(
        id="rel-missing",
        source_entity_id="nope",
        target_entity_id="also",
        relation_type=RelationType.RELATED_TO,
    )
    store.upsert_relationship(dangling)
    assert store.get_relationship("rel-missing") is None

    stats = store.stats()
    assert stats["backend"] == "hydradb"
    assert stats["entity_count"] == 3
    assert stats["relationship_count"] == 2
    assert stats["tenant_id"] == "brand-a"
    listed = [item.id for item in store.list_entities()]
    assert listed == ["pump-1", "valve-1", "zone-1"]

    near = store.neighborhood("pump-1", depth=1)
    assert {node["id"] for node in near["nodes"]} == {"pump-1", "zone-1"}
    far = store.neighborhood("pump-1", depth=2)
    assert {node["id"] for node in far["nodes"]} == {"pump-1", "valve-1", "zone-1"}
    sub = store.subgraph(entity_ids=["pump-1", "zone-1", "valve-1"])
    assert sub["stats"]["backend"] == "hydradb"
    assert len(sub["edges"]) == 2

    _assert_shapes(driver.session_obj.calls)
    upserts = [
        params for cypher, params in driver.session_obj.calls if "row.vertex" in cypher
    ]
    first = upserts[0]["rows"][0]
    assert json.loads(first["source_chunks"]) == ["c1", "c2"]
    assert json.loads(first["attributes"])["site"] == "一车间"
    assert any(
        "SET n:`Object`" in cypher for cypher, _params in driver.session_obj.calls
    )
    assert any(
        "SET n:`Location`" in cypher for cypher, _params in driver.session_obj.calls
    )

    assert store.delete_relationship("rel-ab") is True
    assert store.delete_relationship("rel-ab") is False
    assert store.delete_relationship("rel-missing") is False
    assert store.get_relationship("rel-ab") is None
    assert store.delete_entity("pump-1") is True
    assert store.delete_entity("pump-1") is False
    assert store.get_entity("pump-1") is None


def test_tenants_do_not_share_vertices() -> None:
    driver = _FakeDriver()
    left = _store(driver, tenant_id="left")
    right = _store(driver, tenant_id="right")
    left.upsert_entity(Entity(id="same", name="Left", entity_type=EntityType.CONCEPT))
    right.upsert_entity(Entity(id="same", name="Right", entity_type=EntityType.CONCEPT))
    assert left.get_entity("same") is not None
    assert left.get_entity("same").name == "Left"
    assert right.get_entity("same").name == "Right"
    assert left.stats()["entity_count"] == 1
    assert right.stats()["entity_count"] == 1
    left_vertex = hd._vertex_id("left", "same")
    right_vertex = hd._vertex_id("right", "same")
    assert left_vertex != right_vertex
    assert 0 <= left_vertex < 2**63


def test_collision_refuses_to_overwrite() -> None:
    driver = _FakeDriver()
    store = _store(driver, tenant_id="brand-a")
    vertex = hd._vertex_id("brand-a", "pump-1")
    driver.session_obj.nodes[vertex] = {"key": "other-id", "retired": False}
    with pytest.raises(ValueError, match="collision"):
        store.upsert_entity(
            Entity(id="pump-1", name="Pump", entity_type=EntityType.OBJECT)
        )
    assert driver.session_obj.nodes[vertex]["key"] == "other-id"
    assert not any(
        "MERGE (n {id: row.vertex})" in cypher
        for cypher, _p in driver.session_obj.calls
    )

    rel_vertex = hd._vertex_id("brand-a", "rel-1")
    driver.session_obj.rels[rel_vertex] = {"key": "other-rel", "retired": False}
    with pytest.raises(ValueError, match="collision"):
        store.upsert_relationship(
            Relationship(
                id="rel-1",
                source_entity_id="pump-1",
                target_entity_id="zone-1",
                relation_type=RelationType.RELATED_TO,
            )
        )
    assert driver.session_obj.rels[rel_vertex]["key"] == "other-rel"


@pytest.mark.skipif(
    not os.environ.get("HYDRADB_URI", "").strip(),
    reason="HYDRADB_URI not set; skip live HydraDB",
)
def test_live_hydradb_roundtrip() -> None:
    settings = hydradb_settings_from_env()
    suffix = uuid.uuid4().hex[:8]
    tenant_a = f"live-a-{suffix}"
    tenant_b = f"live-b-{suffix}"
    store = HydraDBGraphStore(**{**settings, "tenant_id": tenant_a})
    other = HydraDBGraphStore(**{**settings, "tenant_id": tenant_b})
    pump_id = f"{suffix}-pump"
    zone_id = f"{suffix}-zone"
    valve_id = f"{suffix}-valve"
    rel_ab = f"{suffix}-rel-ab"
    rel_bc = f"{suffix}-rel-bc"
    try:
        pump = Entity(
            id=pump_id,
            name="循环泵",
            entity_type=EntityType.OBJECT,
            description="cooling loop",
            attributes={"site": "一车间", "n": 2, "tags": ["a", "b"]},
            source_chunks={"chunk-2", "chunk-1"},
            confidence=0.8,
        )
        zone = Entity(id=zone_id, name="冷却区", entity_type=EntityType.LOCATION)
        valve = Entity(id=valve_id, name="切断阀", entity_type=EntityType.OBJECT)
        store.upsert_entity(pump)
        store.upsert_entity(zone)
        store.upsert_entity(valve)
        store.upsert_entity(pump)
        store.upsert_relationship(
            Relationship(
                id=rel_ab,
                source_entity_id=pump_id,
                target_entity_id=zone_id,
                relation_type=RelationType.LOCATED_IN,
                description="位于",
                attributes={"since": 2024},
                source_chunks={"chunk-1"},
            )
        )
        store.upsert_relationship(
            Relationship(
                id=rel_bc,
                source_entity_id=zone_id,
                target_entity_id=valve_id,
                relation_type=RelationType.RELATED_TO,
            )
        )
        store.upsert_relationship(
            Relationship(
                id=rel_ab,
                source_entity_id=pump_id,
                target_entity_id=zone_id,
                relation_type=RelationType.LOCATED_IN,
                description="位于",
                attributes={"since": 2024},
                source_chunks={"chunk-1"},
            )
        )

        got = store.get_entity(pump_id)
        assert got is not None
        assert got.name == "循环泵"
        assert got.attributes == {"site": "一车间", "n": 2, "tags": ["a", "b"]}
        assert got.source_chunks == {"chunk-1", "chunk-2"}
        assert got.confidence == 0.8
        stored_rel = store.get_relationship(rel_ab)
        assert stored_rel is not None
        assert stored_rel.target_entity_id == zone_id
        assert stored_rel.attributes == {"since": 2024}
        assert stored_rel.source_chunks == {"chunk-1"}

        stats = store.stats()
        assert stats["backend"] == "hydradb"
        assert stats["entity_count"] == 3
        assert stats["relationship_count"] == 2
        assert [item.id for item in store.list_entities()] == sorted(
            [pump_id, zone_id, valve_id]
        )
        assert {item.id for item in store.list_relationships()} == {rel_ab, rel_bc}

        depth1 = {node["id"] for node in store.neighborhood(pump_id, depth=1)["nodes"]}
        assert depth1 == {pump_id, zone_id}
        depth2 = {node["id"] for node in store.neighborhood(pump_id, depth=2)["nodes"]}
        assert depth2 == {pump_id, zone_id, valve_id}
        sub = store.subgraph(entity_ids=[pump_id, zone_id, valve_id])
        assert {node["id"] for node in sub["nodes"]} == {pump_id, zone_id, valve_id}
        assert len(sub["edges"]) == 2
        assert sub["stats"]["backend"] == "hydradb"

        other.upsert_entity(
            Entity(id=f"{suffix}-only-b", name="Other", entity_type=EntityType.CONCEPT)
        )
        assert store.get_entity(f"{suffix}-only-b") is None
        assert other.get_entity(f"{suffix}-only-b") is not None
        assert store.stats()["entity_count"] == 3
        assert other.stats()["entity_count"] == 1
        assert other.stats()["relationship_count"] == 0

        assert store.delete_relationship(rel_ab) is True
        assert store.delete_relationship(rel_bc) is True
        assert store.get_relationship(rel_ab) is None
        assert store.delete_entity(pump_id) is True
        assert store.delete_entity(zone_id) is True
        assert store.delete_entity(valve_id) is True
        assert store.get_entity(pump_id) is None
        assert store.stats()["entity_count"] == 0
        assert store.stats()["relationship_count"] == 0
        assert other.stats()["entity_count"] == 1
        assert other.delete_entity(f"{suffix}-only-b") is True
        assert other.stats()["entity_count"] == 0
        assert other.stats()["relationship_count"] == 0
    finally:
        for entity_id in (pump_id, zone_id, valve_id):
            store.delete_entity(entity_id)
        for rel_id in (rel_ab, rel_bc):
            store.delete_relationship(rel_id)
        other.delete_entity(f"{suffix}-only-b")
        store.close()
        other.close()
