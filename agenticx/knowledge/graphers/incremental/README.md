# Graph incremental sync (K3)

Reusable A-layer spine for **图谱增量更新与审核留痕**.

## Pipeline

1. **Fingerprint** sources (`SourceChangeTracker`) → `ChangeSet` (added / changed / removed / unchanged).
2. **Resolve affected** objects via `SourceObjectIndex` (skip full rebuild).
3. **Extract** only `needs_extract` sources through a pluggable `Extractor` into K2 lifecycle **drafts**.
4. **Review / publish** via K2 status machine + `ChangeTrailStore`.
5. **Publish** into pluggable **`GraphStore`** (Neo4j when `NEO4J_URI` is set, otherwise HydraDB when `HYDRADB_URI` is set; in-memory/file only for tests). Optional mirror into in-process `KnowledgeGraph` for backward compatibility — **file/JSON is not production SoT**.

## Synthetic sample (no domain ontology / no LLM)

```python
from agenticx.knowledge.graphers.incremental import (
    IncrementalGraphSync,
    SourceDocument,
    ExtractedEntity,
    ExtractedGraph,
    ExtractedRelation,
)

class MockExtractor:
    def extract(self, doc):
        # Deterministic demo extraction keyed by source id
        eid = f"ent-{doc.id}"
        return ExtractedGraph(
            entities=[ExtractedEntity(id=eid, name=f"Sample-{doc.id}", source_id=doc.id)],
            relations=[],
        )

sync = IncrementalGraphSync("/tmp/k3-demo", extractor=MockExtractor(), auto_publish=True)
r1 = sync.sync([SourceDocument(id="doc-a", content="alpha")])
r2 = sync.sync([
    SourceDocument(id="doc-a", content="alpha"),           # unchanged → skipped
    SourceDocument(id="doc-b", content="bravo"),           # added
])
assert "doc-a" in r2.unchanged
assert r2.extracted_source_ids == ["doc-b"]
```

Admin UI: `/admin/graph-incremental` in `enterprise/apps/admin-console` (store/API under `graph-incremental-*`, e2e `enterprise/scripts/e2e-graph-incremental.ts`). This package remains the library spine.

## GraphStore (publish source of truth)

**Read facade:** the sole recommended read APIs are `GraphStore.neighborhood` and `GraphStore.subgraph` (see `../store/README.md`). Do not bypass the Protocol with a raw backend driver.

K3 incremental publish writes lifecycle-published entities/relations into a
`GraphStore` backend:

| Backend | When | Production? |
|---------|------|-------------|
| `Neo4jGraphStore` | `NEO4J_URI` set or `create_graph_store("neo4j")` | **Yes** (default) |
| `HydraDBGraphStore` | `create_graph_store("hydradb")`, or `HYDRADB_URI` set and `NEO4J_URI` unset | **Yes** |
| `InMemoryGraphStore` | tests / neither URI set | No (ephemeral) |
| `FileGraphStore` | offline fixtures only | **No** — do not use as SoT |

```python
from agenticx.knowledge.graphers.store import create_graph_store, InMemoryGraphStore
from agenticx.knowledge.graphers.incremental import IncrementalGraphSync, SourceDocument

store = InMemoryGraphStore()  # or create_graph_store() → Neo4j when NEO4J_URI set, else HydraDB when HYDRADB_URI set
sync = IncrementalGraphSync(
    "/tmp/k3-demo",
    extractor=MockExtractor(),
    auto_publish=True,
    graph_store=store,
)
report = sync.sync([SourceDocument(id="doc-a", content="alpha")])
assert report.graph_stats["store_backend"] == "memory"
assert store.get_entity("ent-doc-a") is not None
```

### Point at local Neo4j

```bash
export NEO4J_URI=bolt://localhost:7687
export NEO4J_USER=neo4j          # or NEO4J_USERNAME
export NEO4J_PASSWORD=password
export NEO4J_DATABASE=neo4j      # optional
export NEO4J_TENANT_ID=brand-a   # optional multi-tenant property scope

# Live store tests (skipped in CI without NEO4J_URI):
pytest tests/knowledge/graphers/store/test_neo4j_store.py -q --no-cov
```

### Point at local HydraDB

The server keeps the graph on a local directory (or object storage, when you run it that way) and speaks Bolt. Use a token you generate yourself and do not commit it. On Linux the process in the image runs as uid `10001`, so that user has to own the mounted store and the token file.

```bash
mkdir -p .hydradb/store
umask 077
printf '%s\n' "$HYDRADB_TOKEN" > .hydradb/auth-token
chown -R 10001:10001 .hydradb/store .hydradb/auth-token

docker run -d --name hydradb \
  -p 127.0.0.1:7687:7687 -p 127.0.0.1:8443:8443 -p 127.0.0.1:9090:9090 \
  -v "$PWD/.hydradb/store:/data" \
  -v "$PWD/.hydradb/auth-token:/run/secrets/auth-token:ro" \
  -e CLOUD_PROVIDER=local -e LOCAL_PATH=/data \
  -e GRAPH_NAMESPACE=default -e GRAPH_ID=default \
  -e GRAPH_CELL_ID=cell-0 -e GRAPH_CELLS=cell-0 -e GRAPH_NODE_ID=node-0 \
  -e GRAPH_ADVERTISED_BOLT_ADDR=127.0.0.1:7687 \
  -e GRAPH_BOLT_NODE_ADDRESSES=node-0=127.0.0.1:7687 \
  -e GRAPH_AUTH_TOKEN_FILE=/run/secrets/auth-token -e GRAPH_ALLOW_PLAINTEXT=true \
  ghcr.io/hydra-db/hydradb:0.5.0

curl -fsS http://127.0.0.1:9090/readyz && echo READY

export HYDRADB_URI=bolt://127.0.0.1:7687
export HYDRADB_GRAPH=default          # optional
export HYDRADB_TENANT_ID=brand-a      # optional

# Live store tests (skipped unless HYDRADB_URI is set):
pytest tests/knowledge/graphers/store/test_hydradb_store.py -q --no-cov
```

These steps were checked against `ghcr.io/hydra-db/hydradb:0.5.0` (`sha256:6edb164cfe06015443bbc67003c68ee5e04e42b2d4f088779867ff1654b9bc0b`), which is also the current `latest` tag. Ids sent to the server are non-negative integers derived from the string id; attribute maps and chunk lists are JSON text; there is no uniqueness constraint to create. See `../store/README.md`.

Incremental upserts use `MERGE` by id (no full clear+export). Retired lifecycle
objects are deleted from the store. `SyncReport.graph_stats` includes
`store_backend`, counts, and optional `retire` stats.

### Visualization (admin graph explorer)

Admin **`/admin/graph-explorer`** queries GraphStore (force-directed canvas):

| Mode | How |
|------|-----|
| Local without Neo4j | `AGX_GRAPH_STORE_BACKEND=file` (default) or `memory`; seed Brand-A via UI or `POST /api/admin/graph-explorer/seed` |
| With Neo4j | set `NEO4J_URI` (+ `NEO4J_USER` / `NEO4J_PASSWORD`); optional `AGX_GRAPH_STORE_BACKEND=neo4j`. Admin uses Python `query_cli` bridge to the same GraphStore SoT |

```bash
# without Neo4j
export AGX_GRAPH_STORE_BACKEND=file
pnpm -C enterprise exec tsx scripts/e2e-graph-explorer.ts

# with Neo4j
export NEO4J_URI=bolt://localhost:7687
export NEO4J_USER=neo4j
export NEO4J_PASSWORD=password
export AGX_GRAPH_STORE_BACKEND=neo4j
pnpm -C enterprise exec tsx scripts/e2e-graph-explorer.ts
```

`/admin/graph-incremental` shows `store_backend` from GraphStore and links to the explorer.
JSON sync-run files are control-plane metadata — **not** graph SoT.


### Admin closed loop (seed → sync → explorer)

Admin `runMockSync` publishes touched object ids into GraphStore via `publishTouchedObjects`
(stamps `last_synced_at` / `last_sync_run_id` on entities). `/admin/graph-incremental` shows
`store_backend` from GraphStore stats; `/admin/graph-explorer` reads the same store.
