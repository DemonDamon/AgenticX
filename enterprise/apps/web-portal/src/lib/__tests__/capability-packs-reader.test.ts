import type { CapabilitySurface, PlatformFeature } from "@agenticx/config";
import { listUserOptOuts, resolveAssignmentKeysForUser } from "@agenticx/iam-core";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("@agenticx/iam-core", () => ({
  listUserOptOuts: vi.fn(async () => []),
  resolveAssignmentKeysForUser: vi.fn(async () => ["all"]),
}));

type RecordedQuery = {
  op: string;
  fields?: unknown;
  from?: unknown;
  join?: { table: unknown; cond: unknown };
  where?: unknown;
};

const hoisted = vi.hoisted(() => ({
  queries: [] as RecordedQuery[],
  stagedRows: [] as unknown[][],
}));

vi.mock("drizzle-orm", () => ({
  eq: (col: unknown, val: unknown) => ({ op: "eq", col, val }),
  and: (...conds: unknown[]) => ({ op: "and", conds }),
  inArray: (col: unknown, vals: unknown[]) => ({ op: "inArray", col, vals }),
}));

vi.mock("../capability-tables", () => {
  const tables = {
    packs: { id: "packs.id", tenantId: "packs.tenantId", status: "packs.status" },
    assignments: { packId: "assignments.packId", assignmentKey: "assignments.assignmentKey" },
    members: { packId: "members.packId", capabilityId: "members.capabilityId" },
    skills: {
      id: "skills.id",
      tenantId: "skills.tenantId",
      status: "skills.status",
      shelfStatus: "skills.shelfStatus",
    },
    mcp: { id: "mcp.id", tenantId: "mcp.tenantId", status: "mcp.status" },
  };
  class FakeQuery {
    private record: RecordedQuery = { op: "select" };
    select(fields?: unknown) {
      this.record.fields = fields;
      return this;
    }
    from(table: unknown) {
      this.record.from = table;
      hoisted.queries.push(this.record);
      return this;
    }
    innerJoin(table: unknown, cond: unknown) {
      this.record.join = { table, cond };
      return this;
    }
    where(cond: unknown) {
      this.record.where = cond;
      return this;
    }
    then<TResult1, TResult2>(
      onFulfilled?: ((value: unknown[]) => TResult1 | PromiseLike<TResult1>) | null,
      onRejected?: ((reason: unknown) => TResult2 | PromiseLike<TResult2>) | null,
    ): Promise<TResult1 | TResult2> {
      return Promise.resolve(hoisted.stagedRows.shift() ?? []).then(onFulfilled, onRejected);
    }
  }
  const db = { select: (fields?: unknown) => new FakeQuery().select(fields) };
  return {
    requiredCapabilityTenant: () => "tenant_synth",
    dialectCapabilityTables: async () => ({ db, ...tables }),
  };
});

import {
  ALL_MEMBERS_ASSIGNMENT_KEY,
  capabilityStatesFromView,
  effectiveFromView,
  findUnmetSkillDependencies,
  loadUserCapabilityView,
  DEFAULT_CAPABILITY_SURFACES,
  type PortalCapability,
} from "../capability-packs-reader";

const MCP_ID = "mcp:01JQMZ8K3N4P5Q6R7S8T9VWXYZ";
const SKILL_ID = "skill:01JQMZ8K3N4P5Q6R7S8T9VWXY0";

function skill(
  id: string,
  requires: string[] = [],
  surfaces: readonly CapabilitySurface[] = DEFAULT_CAPABILITY_SURFACES,
): PortalCapability {
  return { id, kind: "skill", name: "s", displayName: "S", requires, surfaces };
}
function mcp(
  id: string,
  surfaces: readonly CapabilitySurface[] = DEFAULT_CAPABILITY_SURFACES,
): PortalCapability {
  return { id, kind: "mcp", name: "m", displayName: "M", requires: [], surfaces };
}

describe("findUnmetSkillDependencies", () => {
  it("reports a declared dependency that was not delivered with the pack", () => {
    // Skill 装上了但依赖的 MCP 没随包下发，员工那边点了就是报错。
    expect(findUnmetSkillDependencies([skill(SKILL_ID, [MCP_ID])])).toEqual([MCP_ID]);
  });

  it("stays silent once the dependency is delivered too", () => {
    expect(findUnmetSkillDependencies([skill(SKILL_ID, [MCP_ID]), mcp(MCP_ID)])).toEqual([]);
  });

  it("ignores malformed dependency entries rather than reporting them as missing", () => {
    expect(findUnmetSkillDependencies([skill(SKILL_ID, ["market-data", ""])])).toEqual([]);
  });

  it("dedupes a dependency shared by several skills", () => {
    expect(
      findUnmetSkillDependencies([
        skill("skill:01JQMZ8K3N4P5Q6R7S8T9VWXY1", [MCP_ID]),
        skill("skill:01JQMZ8K3N4P5Q6R7S8T9VWXY2", [MCP_ID]),
      ]),
    ).toEqual([MCP_ID]);
  });
});

describe("assignment keys", () => {
  it("pins the all-members key that admin and portal must agree on", () => {
    expect(ALL_MEMBERS_ASSIGNMENT_KEY).toBe("all");
  });
});

describe("view -> delivery / listing", () => {
  const view = {
    assigned: [skill(SKILL_ID), mcp(MCP_ID)],
    assignedPlatformFeatures: new Set<PlatformFeature>(["deep_research"]),
    optOuts: new Set([SKILL_ID]),
  };

  it("does not deliver user-disabled or server-only platform capabilities", () => {
    expect(effectiveFromView(view).map((item) => item.id)).toEqual([MCP_ID]);
  });

  it("still lists the disabled one, otherwise it can never be turned back on", () => {
    expect(capabilityStatesFromView(view).map((item) => [item.id, item.state])).toEqual([
      [SKILL_ID, "off"],
      [MCP_ID, "on"],
    ]);
  });
});

// Layer Q: real loadUserCapabilityView assembly over a recording fake query
// builder. Staged rows are post-query fixtures (inputs to assembly), so this
// proves query construction parameters and view assembly only — never that
// a real database would match/filter rows the same way (layer B, blocked).
describe("loadUserCapabilityView query construction and assembly", () => {
  const SKILL_ULID = "01JQMZ8K3N4P5Q6R7S8T9VWXY0";
  const MCP_ULID = "01JQMZ8K3N4P5Q6R7S8T9VWXYZ";
  const KEYS = ["all", "01USER", "dept:leaf"];

  function skillRow() {
    return {
      id: SKILL_ULID,
      slug: "s",
      displayName: "S",
      description: null,
      version: "1.0.0",
      bundleUri: "",
      bundleDigest: "",
      requiredCapabilities: [],
      scanVerdict: "safe",
      origin: "tenant",
      shelfStatus: "published",
      status: "active",
    };
  }

  beforeEach(() => {
    vi.mocked(listUserOptOuts).mockClear();
    vi.mocked(resolveAssignmentKeysForUser).mockClear();
    hoisted.queries.length = 0;
    hoisted.stagedRows.length = 0;
    vi.mocked(resolveAssignmentKeysForUser).mockResolvedValue(KEYS);
    vi.mocked(listUserOptOuts).mockResolvedValue([SKILL_ID]);
  });

  it("constructs tenant/active/published conditions per segment and assembles the view", async () => {
    hoisted.stagedRows.push(
      [{ id: "pack1" }],
      [{ capabilityId: SKILL_ID }, { capabilityId: MCP_ID }],
      [skillRow()],
      [{ id: MCP_ULID, name: "m", displayName: "M" }],
    );

    const view = await loadUserCapabilityView("01USER", "ada@example.invalid", "leaf");

    expect(resolveAssignmentKeysForUser).toHaveBeenCalledWith(
      "tenant_synth",
      "01USER",
      "ada@example.invalid",
      "leaf",
    );
    expect(hoisted.queries).toHaveLength(4);
    expect(hoisted.queries[0]!.join?.cond).toEqual({
      op: "eq", col: "assignments.packId", val: "packs.id",
    });
    expect(hoisted.queries[1]!.where).toEqual({
      op: "inArray", col: "members.packId", vals: ["pack1"],
    });
    expect(listUserOptOuts).toHaveBeenCalledWith("tenant_synth", "01USER");
    expect(hoisted.queries[0]!.where).toEqual({
      op: "and",
      conds: [
        { op: "eq", col: "packs.tenantId", val: "tenant_synth" },
        { op: "eq", col: "packs.status", val: "active" },
        { op: "inArray", col: "assignments.assignmentKey", vals: KEYS },
      ],
    });
    expect(hoisted.queries[2]!.where).toEqual({
      op: "and",
      conds: [
        { op: "eq", col: "skills.tenantId", val: "tenant_synth" },
        { op: "eq", col: "skills.status", val: "active" },
        { op: "eq", col: "skills.shelfStatus", val: "published" },
        { op: "inArray", col: "skills.id", vals: [SKILL_ULID] },
      ],
    });
    expect(view.assigned.map((item) => item.id)).toEqual([MCP_ID, SKILL_ID]);
    expect(view.assigned.find((item) => item.id === SKILL_ID)).toMatchObject({
      kind: "skill",
      scanVerdict: "safe",
      origin: "tenant",
    });
    expect([...view.optOuts]).toEqual([SKILL_ID]);
  });

  it("returns an empty view after the pack segment when no pack matches", async () => {
    hoisted.stagedRows.push([]);

    const view = await loadUserCapabilityView("01USER", undefined, null);

    expect(view.assigned).toEqual([]);
    expect(hoisted.queries).toHaveLength(1);
    expect(listUserOptOuts).not.toHaveBeenCalled();
  });
});
