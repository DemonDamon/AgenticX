import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AuditActor, AuditQueryInput } from "../types";
import { MysqlAuditStore } from "./mysql-store";
import { PgAuditStore } from "./pg-store";

// ED-106 §5.2: drive the real Pg/Mysql exportCsv application logic
// (condition building, retention, count cap, CSV assembly) with only
// the lowest-level row fetch substituted. The fake db returns canned
// count/rows verbatim and never interprets drizzle conditions, so no
// SQL predicate behavior is proven by this file. A single shared
// order array records retention/count/rows calls in real sequence.

interface Holder {
  count: number;
  rows: unknown[];
}

const state = vi.hoisted(() => {
  const order: string[] = [];
  function fakeDb(holder: Holder) {
    return {
      select: (sel?: unknown) => ({
        from: () => ({
          where: () => {
            if (sel !== undefined) {
              order.push("count");
              return Promise.resolve([{ n: holder.count }]);
            }
            return {
              orderBy: () => ({
                limit: (n: number) => ({
                  offset: async (off: number) => {
                    order.push("rows");
                    return holder.rows.slice(off, off + n);
                  },
                }),
              }),
            };
          },
        }),
      }),
    };
  }
  return {
    pg: { count: 0, rows: [] as unknown[] } as Holder,
    mysql: { count: 0, rows: [] as unknown[] } as Holder,
    order,
    fakeDb,
  };
});

vi.mock("@agenticx/iam-core", () => ({
  getIamDb: () => state.fakeDb(state.pg),
  getAuditRetentionCutoff: async () => {
    state.order.push("retention");
    return null;
  },
}));

vi.mock("./mysql-database", () => ({
  getAuditMysqlDb: () => state.fakeDb(state.mysql),
}));

const ACTOR = {
  tenantId: "tenant-1",
  userId: "admin-1",
  scopes: ["audit:read:all"],
} as AuditActor;

const INPUT = {
  tenant_id: "tenant-1",
  trace_id: "trace-shared",
} as AuditQueryInput;

function pgRow(overrides: Record<string, unknown>) {
  return {
    id: "evt-x",
    tenantId: "tenant-1",
    eventTime: new Date("2026-12-15T08:00:00.000Z"),
    eventType: "chat_call",
    userId: null,
    userEmail: null,
    departmentId: null,
    sessionId: "sess-1",
    traceId: "trace-shared",
    clientType: "web-portal",
    clientIp: null,
    provider: null,
    model: null,
    route: "chat/completions",
    channelId: null,
    channelKeyRef: null,
    apiTokenId: null,
    inputTokens: 100,
    outputTokens: 50,
    totalTokens: 150,
    latencyMs: 42,
    policiesHit: null,
    digest: null,
    toolsCalled: null,
    mcpServer: null,
    mcpToolName: null,
    mcpInputHash: null,
    mcpOutputHash: null,
    mcpStatus: null,
    prevChecksum: "GENESIS",
    checksum: "chk-x",
    checksumVersion: 2,
    signature: null,
    srcRegion: null,
    dstRegion: null,
    crossBorder: false,
    residencyRule: null,
    ...overrides,
  };
}

const ROW_A = pgRow({
  id: "evt-a",
  userId: null,
  provider: 'prov"x',
  model: "mod,el",
  totalTokens: 150,
  latencyMs: 42,
  checksum: "chk-a",
  srcRegion: "cn",
  dstRegion: null,
  crossBorder: true,
  residencyRule: "rule-1",
});

const ROW_B = pgRow({
  id: "evt-b",
  eventTime: new Date("2026-12-15T09:00:00.000Z"),
  userId: "user-2",
  departmentId: "dept-1",
  provider: null,
  model: null,
  totalTokens: null,
  latencyMs: null,
  checksum: "chk-b",
});

const EXPECTED_CSV = [
  "id,tenant_id,event_time,event_type,user_id,trace_id,department_id,provider,model,route,src_region,dst_region,cross_border,residency_rule,total_tokens,latency_ms,checksum",
  '"evt-a","tenant-1","2026-12-15T08:00:00.000Z","chat_call","","trace-shared","","prov""x","mod,el","chat/completions","cn","","true","rule-1","150","42","chk-a"',
  '"evt-b","tenant-1","2026-12-15T09:00:00.000Z","chat_call","user-2","trace-shared","dept-1","","","chat/completions","","","","","0","0","chk-b"',
].join("\n");

beforeEach(() => {
  for (const holder of [state.pg, state.mysql]) {
    holder.count = 2;
    holder.rows = [ROW_A, ROW_B];
  }
  state.order.length = 0;
});

describe("PgAuditStore.exportCsv (ED-106)", () => {
  it("exports both same-trace rows with exact 17-column mapping and escaping", async () => {
    const csv = await new PgAuditStore().exportCsv(ACTOR, INPUT);
    expect(csv).toBe(EXPECTED_CSV);
    expect(state.order).toEqual(["retention", "count", "rows"]);
  });

  it("throws over the hard cap after retention+count without reading rows", async () => {
    state.pg.count = 100001;
    await expect(new PgAuditStore().exportCsv(ACTOR, INPUT)).rejects.toThrow(/exceeds hard cap/);
    expect(state.order).toEqual(["retention", "count"]);
  });
});

describe("MysqlAuditStore.exportCsv (ED-106)", () => {
  it("exports both same-trace rows with exact 17-column mapping and escaping", async () => {
    const csv = await new MysqlAuditStore().exportCsv(ACTOR, INPUT);
    expect(csv).toBe(EXPECTED_CSV);
    expect(state.order).toEqual(["retention", "count", "rows"]);
  });

  it("throws over the hard cap after retention+count without reading rows", async () => {
    state.mysql.count = 100001;
    await expect(new MysqlAuditStore().exportCsv(ACTOR, INPUT)).rejects.toThrow(/exceeds hard cap/);
    expect(state.order).toEqual(["retention", "count"]);
  });
});
