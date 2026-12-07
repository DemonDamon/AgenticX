# GraphStore — recommended read facade

This package is the **publish source of truth** for K3 knowledge graphs.
`Neo4jGraphStore` is the production default when `NEO4J_URI` is set.
`HydraDBGraphStore` is a second Bolt backend: the graph lives on object
storage or a local directory, and callers still go through this Protocol.
`memory` / `file` are for tests and offline fixtures only.

## Sole recommended read surface

Callers (agents, admin bridges, managed templates, SDKs) **must** read the
graph through the `GraphStore` Protocol helpers — not by opening a backend
driver, issuing ad-hoc Cypher/SQL, or parsing store files directly.

| Method | Purpose | Shape |
|--------|---------|--------|
| `neighborhood(entity_id, *, depth=1, limit=200)` | BFS hops around a center | `{center_id, nodes, edges}` |
| `subgraph(*, entity_ids=None, limit_nodes=200)` | Capped export / filter by ids | `{nodes, edges, stats}` |

Shared pure helpers live in `query.py` (`build_neighborhood` /
`build_subgraph`). Backends (`memory`, `file`, `neo4j`, `hydradb`) and the
admin `query_cli` bridge all route through the same Protocol methods so the
read contract stays one surface.

### Do / Don't

- **Do** obtain a store via `create_graph_store(...)` (or inject a
  `GraphStore`-compatible test double) and call `neighborhood` / `subgraph`.
- **Do** use `list_entities` / `list_relationships` / `get_*` for point
  lookups and capped listings when a neighborhood is not needed.
- **Don't** import a backend driver client in product code to bypass the
  Protocol.
- **Don't** treat file/JSON dumps as a second production SoT.

## Write path note

Incremental publish upserts via `publish_to_store` in
`agenticx.knowledge.graphers.incremental.publish`. Primary upsert
success/failure is reported with `ok` / `primary_failures`; secondary
side-effect failures (for example optional stats or hooks) are listed under
`warnings` and **must not** flip `ok` when the primary upserts succeeded.

## HydraDB

Select it with `create_graph_store("hydradb")`. With `backend` omitted,
`NEO4J_URI` still wins; `HYDRADB_URI` is used only when Neo4j is not configured.

| Variable | Default | Role |
|----------|---------|------|
| `HYDRADB_URI` | `bolt://localhost:7687` | Bolt address. Presence selects this backend |
| `HYDRADB_TOKEN` | empty | Password sent to Bolt. Any username is accepted by the server; this client sends `hydradb` |
| `HYDRADB_GRAPH` | `default` | Graph id, passed as the Bolt database |
| `HYDRADB_TENANT_ID` | `default` | Property scope, same idea as `NEO4J_TENANT_ID` |

The `graph` extra already depends on `neo4j` (the Bolt driver). No extra package is required.

String entity and relationship ids are stored as `key`. The integer id written to the server is a non-negative 63-bit value taken from `sha256` of the tenant id and that string. On upsert the stored `key` is read back and a mismatch raises, so a hash collision does not overwrite another id. There is no uniqueness constraint to declare (`ensure_constraints()` does nothing). Attribute maps and `source_chunks` are JSON strings, because values on this server are scalars (int, float, bool, string). Neighborhood and subgraph reads are computed in process from `list_entities` / `list_relationships`, same as the Neo4j backend.

A local node is documented under `agenticx/knowledge/graphers/incremental/README.md`.
