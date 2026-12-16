import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-112 (skill + connector + workflow): exercise the real
// createAgent -> getAgent / listAgentsWithMa path in repos/agents.ts.
// Only the lowest-level drizzle seam (getIamDb insert/select chains) is
// substituted, following the agents-visible-to-keys.test.ts pattern: the
// fake stores exactly the row production code hands to .values() and
// returns stored rows verbatim, so validation, normalization, dedupe and
// row mapping are all produced by production code. The fake does not
// evaluate drizzle where clauses, so SQL tenant filtering is NOT covered.
// Real-DB persistence and gateway runtime consumption remain unverified.

type StoredRow = Record<string, unknown>;

let insertedRows: StoredRow[] = [];

vi.mock("../../db", () => ({
  getIamDb: () => ({
    insert: () => ({
      values: async (row: StoredRow) => {
        insertedRows.push({ ...row });
        return [];
      },
    }),
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => insertedRows,
          orderBy: async () => insertedRows,
        }),
      }),
    }),
  }),
}));

import { AgentValidationError, createAgent, getAgent, listAgentsWithMa, type AgentInput } from "../agents";

// Independent literal expectations (not derived from production output).
const SKILL_CAPABILITY_ID = "skill:01ARZ3NDEKTSV4RRFFQ69G5FAV";
const MCP_CAPABILITY_ID = "mcp:01BRZ3NDEKTSV4RRFFQ69G5FAW";
const WORKFLOW_CAPABILITY_ID = "workflow:01ARZ3NDEKTSV4RRFFQ69G5FAV";
const WORKFLOW_CAPABILITY_ID_B = "workflow:01BRZ3NDEKTSV4RRFFQ69G5FAW";
const TENANT = "tenant-ed112-synthetic";

function baseInput(capabilityIds: string[]): AgentInput {
  return {
    slug: "ed112-composed-agent",
    displayName: "ED-112 composed agent",
    model: "openai/gpt-4o",
    runtime: "cloud",
    systemPrompt: "You are a composed test agent.",
    capabilityIds,
    assignmentKeys: ["all"],
    status: "active",
    lifecycle: "draft",
  };
}

beforeEach(() => {
  insertedRows = [];
});

describe("ED-112 agent composition (skill + mcp + workflow capabilityIds)", () => {
  it("creates, stores and reads back an agent bound to one skill and one connector", async () => {
    const created = await createAgent(TENANT, baseInput([SKILL_CAPABILITY_ID, MCP_CAPABILITY_ID]));

    // Save layer: exactly one row reached the store seam, carrying the
    // literal ids in input order.
    expect(insertedRows).toHaveLength(1);
    expect(insertedRows[0]?.capabilityIds).toEqual([SKILL_CAPABILITY_ID, MCP_CAPABILITY_ID]);
    expect(insertedRows[0]?.tenantId).toBe(TENANT);
    expect(insertedRows[0]?.slug).toBe("ed112-composed-agent");

    // Readback layer: both the direct lookup and the MA list mapping must
    // surface the same literal ids.
    const readBack = await getAgent(TENANT, created.id);
    expect(readBack.id).toBe(created.id);
    expect(readBack.capabilityIds).toEqual([SKILL_CAPABILITY_ID, MCP_CAPABILITY_ID]);

    const listed = await listAgentsWithMa(TENANT);
    expect(listed).toHaveLength(1);
    expect(listed[0]?.capabilityIds).toEqual([SKILL_CAPABILITY_ID, MCP_CAPABILITY_ID]);
    expect(listed[0]?.latestVersion).toBe(1);
    expect(listed[0]?.versionRouting).toBe("follow_latest");
  });

  it("dedupes repeated capability ids while preserving first-seen order", async () => {
    const created = await createAgent(
      TENANT,
      baseInput([MCP_CAPABILITY_ID, SKILL_CAPABILITY_ID, MCP_CAPABILITY_ID]),
    );
    expect(created.capabilityIds).toEqual([MCP_CAPABILITY_ID, SKILL_CAPABILITY_ID]);
    expect(insertedRows[0]?.capabilityIds).toEqual([MCP_CAPABILITY_ID, SKILL_CAPABILITY_ID]);
  });

  it("accepts a skill-only agent and an mcp-only agent (dimensions are independent)", async () => {
    const skillOnly = await createAgent(TENANT, baseInput([SKILL_CAPABILITY_ID]));
    expect(skillOnly.capabilityIds).toEqual([SKILL_CAPABILITY_ID]);

    insertedRows = [];
    const mcpOnly = await createAgent(TENANT, baseInput([MCP_CAPABILITY_ID]));
    expect(mcpOnly.capabilityIds).toEqual([MCP_CAPABILITY_ID]);
    expect(insertedRows[0]?.capabilityIds).toEqual([MCP_CAPABILITY_ID]);
  });

  it("accepts one workflow capability ref, reads it back, and still rejects kb refs", async () => {
    const created = await createAgent(
      TENANT,
      baseInput([SKILL_CAPABILITY_ID, MCP_CAPABILITY_ID, WORKFLOW_CAPABILITY_ID]),
    );
    expect(insertedRows).toHaveLength(1);
    expect(insertedRows[0]?.capabilityIds).toEqual([
      SKILL_CAPABILITY_ID,
      MCP_CAPABILITY_ID,
      WORKFLOW_CAPABILITY_ID,
    ]);

    const readBack = await getAgent(TENANT, created.id);
    expect(readBack.capabilityIds).toEqual([
      SKILL_CAPABILITY_ID,
      MCP_CAPABILITY_ID,
      WORKFLOW_CAPABILITY_ID,
    ]);

    const listed = await listAgentsWithMa(TENANT);
    expect(listed[0]?.capabilityIds).toEqual([
      SKILL_CAPABILITY_ID,
      MCP_CAPABILITY_ID,
      WORKFLOW_CAPABILITY_ID,
    ]);

    insertedRows = [];
    // kb dimension travels via metadata.knowledgeSearchUrl, not a capability
    // ref; a kb: ref must keep failing loudly and store nothing.
    await expect(
      createAgent(TENANT, baseInput(["kb:01ARZ3NDEKTSV4RRFFQ69G5FAV"])),
    ).rejects.toBeInstanceOf(AgentValidationError);
    expect(insertedRows).toHaveLength(0);
  });

  it("rejects two workflow capability refs and stores nothing", async () => {
    await expect(
      createAgent(TENANT, baseInput([WORKFLOW_CAPABILITY_ID, WORKFLOW_CAPABILITY_ID_B])),
    ).rejects.toThrow("一个智能体最多绑定一个工作流");
    expect(insertedRows).toHaveLength(0);
  });

  it("rejects a malformed mcp capability id and stores nothing", async () => {
    await expect(createAgent(TENANT, baseInput(["mcp:not-a-ulid"]))).rejects.toBeInstanceOf(
      AgentValidationError,
    );
    expect(insertedRows).toHaveLength(0);
  });
});
