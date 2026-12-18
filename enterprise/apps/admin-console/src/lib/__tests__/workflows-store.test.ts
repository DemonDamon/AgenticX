import { beforeEach, describe, expect, it, vi } from "vitest";

// Fake drizzle client: stores exactly the rows production code hands to
// .values() and evaluates eq()/and() conditions by extracting the Param
// values paired with their column names, so tenant scoping in the where
// clauses is genuinely exercised (not just call-shape mocked).

type Row = Record<string, unknown>;

const harness = vi.hoisted(() => ({ rows: [] as Row[] }));

function camel(column: string): string {
  return column.replace(/_([a-z0-9])/g, (_m, c: string) => c.toUpperCase());
}

function collectPairs(
  node: unknown,
  pairs: Array<{ column: string; value: unknown }>,
  state: { lastColumn: string | null },
  seen: Set<unknown>,
): void {
  if (!node || typeof node !== "object" || seen.has(node)) return;
  seen.add(node);
  const record = node as Record<string, unknown>;
  const ctor = (node as { constructor?: { name?: string } }).constructor?.name;
  if (ctor === "Param") {
    pairs.push({ column: state.lastColumn ?? "", value: record.value });
    return;
  }
  if (
    typeof record.columnType === "string" &&
    typeof record.name === "string" &&
    record.table
  ) {
    state.lastColumn = record.name;
    return;
  }
  if (Array.isArray(node)) {
    for (const item of node) collectPairs(item, pairs, state, seen);
    return;
  }
  if (ctor === "SQL") {
    collectPairs(record.queryChunks, pairs, state, seen);
    return;
  }
  for (const value of Object.values(record)) collectPairs(value, pairs, state, seen);
}

function matches(row: Row, condition: unknown): boolean {
  const pairs: Array<{ column: string; value: unknown }> = [];
  collectPairs(condition, pairs, { lastColumn: null }, new Set());
  return pairs.every(
    (pair) => String(row[camel(pair.column)] ?? "") === String(pair.value ?? ""),
  );
}

const fakeDb = {
  select: () => ({
    from: () => ({
      where: (condition: unknown) => {
        const filtered = harness.rows.filter((row) => matches(row, condition));
        return {
          orderBy: async () => filtered,
          limit: async (n: number) => filtered.slice(0, n),
          then: (
            resolve?: (value: Row[]) => unknown,
            reject?: (error: unknown) => unknown,
          ) => Promise.resolve(filtered).then(resolve, reject),
        };
      },
    }),
  }),
  insert: () => ({
    values: async (row: Row) => {
      const duplicate = harness.rows.some(
        (existing) => existing.tenantId === row.tenantId && existing.slug === row.slug,
      );
      if (duplicate) {
        throw Object.assign(
          new Error("duplicate key value violates unique constraint"),
          { code: "23505" },
        );
      }
      harness.rows.push({ ...row });
      return [];
    },
  }),
  update: () => ({
    set: (patch: Row) => ({
      where: async (condition: unknown) => {
        for (const row of harness.rows) {
          if (matches(row, condition)) Object.assign(row, patch);
        }
        return [];
      },
    }),
  }),
};

vi.mock("@agenticx/iam-core", () => ({
  getIamDb: () => fakeDb,
  resolveDatabaseConfig: () => ({ dialect: "postgresql" }),
}));

import {
  createWorkflow,
  getWorkflow,
  listWorkflows,
  updateWorkflow,
} from "../db-stores/postgresql/workflows-store";

const TENANT_A = "tenant-a";
const TENANT_B = "tenant-b";

const outOfOrderDefinition = {
  version: "1.0.0",
  nodes: [
    { id: "summarize", type: "prompt", config: { instruction: " 总结 " } },
    { id: "collect", type: "prompt", config: { instruction: "收集" } },
  ],
  edges: [{ source: "collect", target: "summarize" }],
};

describe("workflows-store (PG)", () => {
  beforeEach(() => {
    harness.rows = [];
    process.env.DEFAULT_TENANT_ID = TENANT_A;
  });

  it("creates a workflow under the default tenant with the definition normalized", async () => {
    const created = await createWorkflow({
      slug: "daily-report",
      displayName: "日报流",
      definition: outOfOrderDefinition,
    });
    expect(created.tenantId).toBe(TENANT_A);
    expect(created.slug).toBe("daily-report");
    expect(created.status).toBe("active");
    expect(created.definition.nodes.map((n) => n.id)).toEqual(["collect", "summarize"]);
    expect(created.definition.nodes[1]).toEqual({ id: "summarize", type: "prompt", config: { instruction: "总结" } });

    const stored = harness.rows[0];
    expect(stored?.tenantId).toBe(TENANT_A);
    expect(
      (stored?.definition as { nodes: Array<{ id: string }> }).nodes.map((n) => n.id),
    ).toEqual(["collect", "summarize"]);
  });

  it("stores a v1.1 definition normalized with human_confirm defaults kept explicit", async () => {
    const created = await createWorkflow({
      slug: "review-flow",
      definition: {
        version: "1.1.0",
        nodes: [
          {
            id: "gate",
            type: "human_confirm",
            config: { approver: "mentor", allow_return: false, on_timeout: "fail" },
          },
          { id: "draft", type: "prompt", config: { instruction: " 起草 " } },
        ],
        edges: [{ source: "draft", target: "gate" }],
      },
    });
    expect(created.definition).toEqual({
      version: "1.1.0",
      nodes: [
        { id: "draft", type: "prompt", config: { instruction: "起草" } },
        {
          id: "gate",
          type: "human_confirm",
          config: { approver: "mentor", allow_return: false, on_timeout: "fail" },
        },
      ],
      edges: [{ source: "draft", target: "gate" }],
    });
  });

  it("rejects an invalid slug, an invalid status and an invalid definition without inserting", async () => {
    await expect(
      createWorkflow({ slug: "Bad Slug", definition: outOfOrderDefinition }),
    ).rejects.toThrow("slug is invalid");
    await expect(
      createWorkflow({
        slug: "ok-slug",
        definition: outOfOrderDefinition,
        status: "paused" as never,
      }),
    ).rejects.toThrow(/status/);
    await expect(
      createWorkflow({
        slug: "ok-slug",
        definition: {
          version: "1.0.0",
          nodes: [{ id: "collect", type: "tool", config: { instruction: "x" } }],
          edges: [],
        },
      }),
    ).rejects.toThrow(/collect/);
    expect(harness.rows).toHaveLength(0);
  });

  it("maps a unique-slug conflict to the fixed message", async () => {
    await createWorkflow({ slug: "daily-report", definition: outOfOrderDefinition });
    await expect(
      createWorkflow({ slug: "daily-report", definition: outOfOrderDefinition }),
    ).rejects.toThrow("workflow slug already exists");
  });

  it("scopes get/list/update to the default tenant", async () => {
    const created = await createWorkflow({
      slug: "daily-report",
      definition: outOfOrderDefinition,
    });

    process.env.DEFAULT_TENANT_ID = TENANT_B;
    expect(await getWorkflow(created.id)).toBeNull();
    expect(await listWorkflows()).toEqual([]);
    await expect(
      updateWorkflow(created.id, { status: "disabled" }),
    ).rejects.toThrow("workflow not found");

    process.env.DEFAULT_TENANT_ID = TENANT_A;
    expect((await getWorkflow(created.id))?.slug).toBe("daily-report");
    expect(await listWorkflows()).toHaveLength(1);
  });

  it("updates only the provided fields, normalizing a new definition and allowing disable", async () => {
    const created = await createWorkflow({
      slug: "daily-report",
      displayName: "日报流",
      definition: outOfOrderDefinition,
    });

    const disabled = await updateWorkflow(created.id, { status: "disabled" });
    expect(disabled.status).toBe("disabled");
    expect(disabled.displayName).toBe("日报流");
    expect(disabled.definition.nodes.map((n) => n.id)).toEqual(["collect", "summarize"]);

    const redefined = await updateWorkflow(created.id, {
      definition: {
        version: "1.0.0",
        nodes: [{ id: "only", type: "prompt", config: { instruction: " 独自一步 " } }],
        edges: [],
      },
    });
    expect(redefined.definition.nodes).toEqual([
      { id: "only", type: "prompt", config: { instruction: "独自一步" } },
    ]);
    expect(redefined.status).toBe("disabled");
  });

  it("rejects an invalid definition on update and leaves the row unchanged", async () => {
    const created = await createWorkflow({
      slug: "daily-report",
      definition: outOfOrderDefinition,
    });
    await expect(
      updateWorkflow(created.id, {
        definition: { version: "2.0.0", nodes: [], edges: [] },
      }),
    ).rejects.toThrow(/工作流定义版本不合法/);
    const after = await getWorkflow(created.id);
    expect(after?.definition.nodes.map((n) => n.id)).toEqual(["collect", "summarize"]);
  });

  it("throws workflow not found when updating a missing id", async () => {
    await expect(
      updateWorkflow("01ARZ3NDEKTSV4RRFFQ69G5FAV", { displayName: "x" }),
    ).rejects.toThrow("workflow not found");
  });
});
