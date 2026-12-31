import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-113: exercise the real listAgentsVisibleToKeys filtering and
// mapAgent mapping in repos/agents.ts. Only the lowest-level query
// (getIamDb drizzle chain in listRows) is substituted with synthetic
// rows returned verbatim; the fake performs no filtering of its own,
// so every inclusion/exclusion below is produced by production code.
// The fake also does not execute the drizzle where clause, so SQL
// tenant/status filtering is NOT covered by this slice.

interface SyntheticRow {
  id: string;
  tenantId: string;
  slug: string;
  displayName: string;
  description: string | null;
  systemPrompt: string;
  model: string;
  runtime: string;
  capabilityIds: string[];
  assignmentKeys: string[];
  workerKeys: string[];
  status: string;
  lifecycle: string;
  origin: string;
  ownerUserId: string | null;
  localAvatarId: string | null;
  metadata: Record<string, unknown>;
  spaceId?: string | null;
  createdAt: Date;
  updatedAt: Date;
}

let syntheticRows: SyntheticRow[] = [];
let selectCalls = 0;

vi.mock("../../db", () => ({
  getIamDb: () => ({
    select: () => {
      selectCalls += 1;
      return {
        from: () => ({
          where: () => ({
            orderBy: async () => syntheticRows,
          }),
        }),
      };
    },
  }),
}));

import { listAgentsVisibleToKeys } from "../agents";

const TENANT = "tenant-synthetic";

function row(overrides: Partial<SyntheticRow>): SyntheticRow {
  return {
    id: "agent-x",
    tenantId: TENANT,
    slug: "agent-x",
    displayName: "Agent X",
    description: null,
    systemPrompt: "",
    model: "provider/model",
    runtime: "cloud",
    capabilityIds: [],
    assignmentKeys: ["all"],
    workerKeys: [],
    status: "active",
    lifecycle: "published",
    origin: "enterprise",
    ownerUserId: null,
    localAvatarId: null,
    metadata: {},
    createdAt: new Date("2026-12-15T00:00:00.000Z"),
    updatedAt: new Date("2026-12-15T00:00:00.000Z"),
    ...overrides,
  };
}

beforeEach(() => {
  syntheticRows = [];
  selectCalls = 0;
});

describe("listAgentsVisibleToKeys with synthetic rows", () => {
  it("returns [] for blank keys without querying", async () => {
    syntheticRows = [row({ id: "a-all", assignmentKeys: ["all"] })];
    await expect(listAgentsVisibleToKeys(TENANT, ["", "  "])).resolves.toEqual([]);
    expect(selectCalls).toBe(0);
  });

  it("intersects assignmentKeys for all/dept/user key shapes", async () => {
    syntheticRows = [
      row({ id: "a-all", assignmentKeys: ["all"] }),
      row({ id: "a-dept1", assignmentKeys: ["dept:d1"] }),
      row({ id: "a-dept2", assignmentKeys: ["dept:d2"] }),
      row({ id: "a-user", assignmentKeys: ["user-ulid-1"] }),
    ];
    await expect(
      listAgentsVisibleToKeys(TENANT, ["all"]).then((r) => r.map((a) => a.id)),
    ).resolves.toEqual(["a-all"]);
    await expect(
      listAgentsVisibleToKeys(TENANT, ["dept:d1"]).then((r) => r.map((a) => a.id)),
    ).resolves.toEqual(["a-dept1"]);
    await expect(
      listAgentsVisibleToKeys(TENANT, ["user-ulid-1"]).then((r) => r.map((a) => a.id)),
    ).resolves.toEqual(["a-user"]);
    await expect(
      listAgentsVisibleToKeys(TENANT, ["dept:d1", "all"]).then((r) => r.map((a) => a.id)),
    ).resolves.toEqual(["a-all", "a-dept1"]);
  });

  it("gates lifecycle and status on top of key intersection", async () => {
    syntheticRows = [
      row({ id: "a-pub", assignmentKeys: ["all"], lifecycle: "published", status: "active" }),
      row({ id: "a-draft", assignmentKeys: ["all"], lifecycle: "draft", status: "active" }),
      row({ id: "a-recalled", assignmentKeys: ["all"], lifecycle: "recalled", status: "active" }),
      row({ id: "a-disabled", assignmentKeys: ["all"], lifecycle: "published", status: "disabled" }),
    ];
    await expect(
      listAgentsVisibleToKeys(TENANT, ["all"]).then((r) => r.map((a) => a.id)),
    ).resolves.toEqual(["a-pub"]);
  });

  it("maps rows through mapAgent", async () => {
    syntheticRows = [
      row({
        id: "a-map",
        slug: "mapped",
        displayName: "Mapped Agent",
        description: "desc",
        systemPrompt: "prompt",
        runtime: "desktop_worker",
        capabilityIds: ["skill:skill-1", "mcp:mcp-1"],
        assignmentKeys: ["dept:d1"],
        workerKeys: ["user-ulid-9"],
        ownerUserId: "user-ulid-9",
      }),
    ];
    const [agent] = await listAgentsVisibleToKeys(TENANT, ["dept:d1"]);
    expect(agent?.id).toBe("a-map");
    expect(agent?.slug).toBe("mapped");
    expect(agent?.displayName).toBe("Mapped Agent");
    expect(agent?.runtime).toBe("desktop_worker");
    expect(agent?.capabilityIds).toEqual(["skill:skill-1", "mcp:mcp-1"]);
    expect(agent?.assignmentKeys).toEqual(["dept:d1"]);
    expect(agent?.workerKeys).toEqual(["user-ulid-9"]);
    expect(agent?.status).toBe("active");
    expect(agent?.lifecycle).toBe("published");
    expect(agent?.createdAt).toBe("2026-12-15T00:00:00.000Z");
  });

  it("keeps visibility when agents carry default space", async () => {
    syntheticRows = [
      row({ id: "a-all", assignmentKeys: ["all"], spaceId: "space-default" }),
      row({ id: "a-dept2", assignmentKeys: ["dept:d2"], spaceId: "space-default" }),
    ];
    await expect(
      listAgentsVisibleToKeys(TENANT, ["all"]).then((r) => r.map((a) => a.id)),
    ).resolves.toEqual(["a-all"]);
    await expect(
      listAgentsVisibleToKeys(TENANT, ["dept:d1"]).then((r) => r.map((a) => a.id)),
    ).resolves.toEqual([]);
  });
});

