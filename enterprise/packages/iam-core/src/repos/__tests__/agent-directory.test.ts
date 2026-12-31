import { getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

type StoredRow = Record<string, unknown>;

const agents: StoredRow[] = [];
const spaces: StoredRow[] = [];
const endpoints: StoredRow[] = [];

function storeFor(table: unknown): StoredRow[] {
  const name = getTableName(table as Parameters<typeof getTableName>[0]);
  if (name.includes("endpoint")) return endpoints;
  if (name.includes("space")) return spaces;
  return agents;
}

vi.mock("../../db", () => ({
  getIamDb: () => ({
    insert: (table: unknown) => ({
      values: async (row: StoredRow) => {
        storeFor(table).push({ ...row });
        return [];
      },
    }),
    update: (table: unknown) => ({
      set: (patch: StoredRow) => ({
        where: async () => {
          const rows = storeFor(table);
          for (const row of rows) Object.assign(row, patch);
          return [];
        },
      }),
    }),
    select: () => ({
      from: (table: unknown) => ({
        where: () => {
          const rows = storeFor(table);
          const pending = Promise.resolve(rows) as Promise<StoredRow[]> & {
            limit: () => Promise<StoredRow[]>;
            orderBy: () => Promise<StoredRow[]>;
          };
          pending.limit = async () => rows;
          pending.orderBy = async () => rows;
          return pending;
        },
        orderBy: async () => storeFor(table),
      }),
    }),
  }),
}));

vi.mock("../mysql/agents", () => ({
  mysqlListAgents: async () => agents,
  mysqlFindAgent: async (_tenant: string, id: string) => agents.find((row) => row.id === id) ?? null,
  mysqlFindAgentBySlug: async (_tenant: string, slug: string) => agents.find((row) => row.slug === slug) ?? null,
  mysqlInsertAgent: async (row: StoredRow) => {
    agents.push({ ...row });
  },
  mysqlUpdateAgent: async () => undefined,
  mysqlDeleteAgent: async () => undefined,
}));

import {
  importExternalAgent,
  parseAgentCard,
  publishExternalAgentCard,
  searchAgentsVisibleToKeys,
  stageExternalAgentCardUpdate,
} from "../agent-directory";

const TENANT = "tenant-directory";

const CARD = {
  name: "合同审阅",
  description: "审阅采购合同条款",
  url: "https://agents.example.com/contract",
  protocolVersion: "1.0",
  preferredTransport: "JSONRPC",
  skills: [{ name: "clause-review", description: "条款核对" }],
};

beforeEach(() => {
  agents.length = 0;
  spaces.length = 0;
  endpoints.length = 0;
});

describe("agent directory", () => {
  it("imports external agent from json card", async () => {
    const parsed = parseAgentCard(CARD);
    const created = await importExternalAgent(TENANT, {
      slug: "contract-review",
      displayName: parsed.name,
      description: parsed.description,
      assignmentKeys: ["all"],
      cardUrl: "https://agents.example.com/.well-known/agent-card.json",
      card: CARD,
    });
    expect(created.origin).toBe("external");
    expect(created.lifecycle).toBe("draft");
    expect(endpoints).toHaveLength(1);
    expect(String(endpoints[0]?.cardDigest ?? "")).toMatch(/^sha256:[0-9a-f]{64}$/);
    expect(endpoints[0]?.protocolVersion).toBe("1.0");
    expect(endpoints[0]?.signatureStatus).toBe("none");
    const interfaces = endpoints[0]?.supportedInterfaces;
    expect(Array.isArray(interfaces) ? interfaces.length : 0).toBeGreaterThan(0);
  });

  it("stages card update without changing published digest", async () => {
    await importExternalAgent(TENANT, {
      slug: "contract-review",
      displayName: "合同审阅",
      description: "审阅采购合同条款",
      assignmentKeys: ["all"],
      cardUrl: "https://agents.example.com/card.json",
      card: CARD,
    });
    const published = String(endpoints[0]?.cardDigest ?? "");
    const next = { ...CARD, description: "更新后的描述" };
    const diff = await stageExternalAgentCardUpdate(TENANT, String(agents[0]?.id), "https://agents.example.com/card.json", next);
    expect(String(endpoints[0]?.cardDigest ?? "")).toBe(published);
    expect(String(endpoints[0]?.pendingCardDigest ?? "")).not.toBe(published);
    expect(diff.length).toBeGreaterThan(0);
    await publishExternalAgentCard(TENANT, String(agents[0]?.id));
    expect(String(endpoints[0]?.cardDigest ?? "")).not.toBe(published);
    expect(endpoints[0]?.pendingCardDigest ?? null).toBeNull();
  });

  it("search returns only visible keyword hits", async () => {
    agents.push(
      {
        id: "visible-hit",
        tenantId: TENANT,
        slug: "visible-hit",
        displayName: "合同审阅",
        description: "公开说明",
        systemPrompt: "",
        model: "external/unspecified",
        runtime: "cloud",
        capabilityIds: [],
        assignmentKeys: ["all"],
        workerKeys: [],
        status: "active",
        lifecycle: "published",
        origin: "external",
        ownerUserId: null,
        localAvatarId: null,
        metadata: {},
        spaceId: "space-default",
        createdAt: new Date("2026-12-15T00:00:00.000Z"),
        updatedAt: new Date("2026-12-15T00:00:00.000Z"),
      },
      {
        id: "hidden-hit",
        tenantId: TENANT,
        slug: "hidden-hit",
        displayName: "合同审阅内部",
        description: "不可见",
        systemPrompt: "",
        model: "external/unspecified",
        runtime: "cloud",
        capabilityIds: [],
        assignmentKeys: ["dept:secret"],
        workerKeys: [],
        status: "active",
        lifecycle: "published",
        origin: "external",
        ownerUserId: null,
        localAvatarId: null,
        metadata: {},
        spaceId: "space-default",
        createdAt: new Date("2026-12-15T00:00:00.000Z"),
        updatedAt: new Date("2026-12-15T00:00:00.000Z"),
      },
    );
    const hits = await searchAgentsVisibleToKeys(TENANT, ["all"], "合同");
    expect(hits.map((item) => item.id)).toEqual(["visible-hit"]);
  });

  it("search matches skill capability id", async () => {
    agents.push({
      id: "skill-agent",
      tenantId: TENANT,
      slug: "skill-agent",
      displayName: "技能助手",
      description: "其它",
      systemPrompt: "",
      model: "provider/model",
      runtime: "cloud",
      capabilityIds: ["skill:01ARZ3NDEKTSV4RRFFQ69G5FAV"],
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
    });
    const hits = await searchAgentsVisibleToKeys(TENANT, ["all"], "skill:01ARZ3NDEKTSV4RRFFQ69G5FAV");
    expect(hits.map((item) => item.id)).toEqual(["skill-agent"]);
  });
});
