import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), trend: vi.fn() }));
vi.mock("../../../../lib/admin-auth", () => ({ requireAdminScope: mocks.auth }));
vi.mock("../../../../lib/feature-usage-report", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return { ...actual, readFeatureUsageTrend: mocks.trend };
});

import { POST } from "./route";
import { foldQaMessageRows, foldSkillUsageRows, readQaRows, readSkillRows, windowBounds } from "../../../../lib/feature-usage-report";

const request = (body: unknown) => new Request("http://localhost/api/metering/feature-usage", {
  method: "POST",
  body: JSON.stringify(body),
});

describe("feature usage report", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.auth.mockResolvedValue({ ok: true, session: { tenantId: "authenticated-tenant" } });
    mocks.trend.mockResolvedValue({ points: [], totals: {} });
  });

  it("reads the authenticated tenant even when the payload names another", async () => {
    const response = await POST(request({
      tenantId: "other-tenant",
      start: "2026-09-01",
      end: "2026-09-21",
      dept_id: ["d-1"],
      user_id: "u-1",
    }));
    expect(response.status).toBe(200);
    expect(mocks.auth).toHaveBeenCalledWith(["metering:read"]);
    expect(mocks.trend).toHaveBeenCalledWith({
      tenantId: "authenticated-tenant",
      fromDay: "2026-09-01",
      toDay: "2026-09-21",
      deptIds: ["d-1"],
      userIds: ["u-1"],
    });
  });

  it.each([null, [], "bad body"])("rejects malformed bodies without querying usage: %s", async (body) => {
    expect((await POST(request(body))).status).toBe(400);
    expect(mocks.trend).not.toHaveBeenCalled();
  });

  it("rejects a non-string user filter", async () => {
    expect((await POST(request({ user_id: 12 }))).status).toBe(400);
    expect(mocks.trend).not.toHaveBeenCalled();
  });
  it("foldSkillUsageRows counts skill_use steps only and separates failures", () => {
    const row = (stepNo: number, toolName: unknown, status: string, source: unknown = "near") => ({
      tenantId: "t1",
      traceId: "tr-1",
      stepNo,
      stepKind: "tool",
      status,
      createdAt: "2026-09-10T10:00:00.000Z",
      metadata: { tool_name: toolName, source, user_id: "u-1" },
    });
    const rows = [
      row(1, "skill_use", "ok"),
      row(2, "skill_use", "ok"),
      row(2, "skill_use", "ok"),
      row(3, "skill_use", "error"),
      row(4, "skill_use", "cancelled"),
      row(5, "read_file", "ok"),
      row(6, "agent/skill", "ok"),
      row(7, "skill_use", "ok", "gateway"),
      { ...row(8, undefined, "ok") },
    ];
    const result = foldSkillUsageRows(rows, { fromDay: "2026-09-01", toDay: "2026-09-30" });
    expect(result.skillCalls).toBe(2);
    expect(result.skillFailures).toBe(1);
    expect(result.skillCancelled).toBe(1);
    expect(result.skillUnattributed).toBe(1);
    expect(result.duplicateDropped).toBe(1);
  });

  it("skill read failure degrades skill fields only", async () => {
    mocks.trend.mockResolvedValue({
      points: [{ day: "2026-09-21", searchCalls: 3, researchRuns: 1, searchUsers: 1, researchUsers: 1 }],
      totals: {
        searchCalls: 3,
        researchRuns: 1,
        searchUsers: 1,
        researchUsers: 1,
        qaRounds: 7,
        deepResearchRounds: 2,
        historicalUnclassified: 4,
        unknownSource: 1,
        skillCalls: null,
        skillFailures: null,
        skillCancelled: null,
        skillUnattributed: null,
        skillUnavailableReason: "skill_source_unavailable",
      },
    });
    const response = await POST(request({ start: "2026-09-01", end: "2026-09-21" }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.totals.searchCalls).toBe(3);
    expect(body.data.totals.researchRuns).toBe(1);
    expect(body.data.totals.skillCalls).toBeNull();
    expect(body.data.totals.skillUnavailableReason).toBe("skill_source_unavailable");

    mocks.trend.mockResolvedValue({
      points: [],
      totals: {
        searchCalls: 3, researchRuns: 1, searchUsers: 1, researchUsers: 1,
        qaRounds: 0, deepResearchRounds: 0, historicalUnclassified: 0, unknownSource: 0,
        skillCalls: null, skillFailures: null, skillCancelled: null, skillUnattributed: null,
        skillUnavailableReason: "dept_filter_unsupported",
      },
    });
    const deptResponse = await POST(request({ start: "2026-09-01", end: "2026-09-21", dept_id: ["d-1"] }));
    const deptBody = await deptResponse.json();
    expect(deptResponse.status).toBe(200);
    expect(deptBody.data.totals.skillCalls).toBeNull();
    expect(deptBody.data.totals.skillUnavailableReason).toBe("dept_filter_unsupported");
    expect(deptBody.data.totals.searchCalls).toBe(3);
  });

  it("qaRounds counts distinct saved user questions including failed answers", () => {
    const rows = [
      { id: "m1", tenantId: "t1", userId: "u-1", sessionId: "s1", role: "user", createdAt: "2026-09-10T01:00:00.000Z", source: "ordinary_chat" },
      { id: "m1", tenantId: "t1", userId: "u-1", sessionId: "s1", role: "user", createdAt: "2026-09-10T01:00:00.000Z", source: "ordinary_chat" },
      { id: "m2", tenantId: "t1", userId: "u-1", sessionId: "s1", role: "user", createdAt: "2026-09-10T01:01:00.000Z", content: "dup text", source: "ordinary_chat" },
      { id: "m3", tenantId: "t1", userId: "u-1", sessionId: "s1", role: "user", createdAt: "2026-09-10T01:02:00.000Z", content: "dup text", source: "ordinary_chat" },
      { id: "m4", tenantId: "t1", userId: "u-1", sessionId: "s1", role: "assistant", createdAt: "2026-09-10T01:03:00.000Z", source: "ordinary_chat" },
      { id: "m5", tenantId: "t1", userId: "u-1", sessionId: "s1", role: "user", createdAt: "2026-08-01T01:00:00.000Z", source: "ordinary_chat" },
    ];
    const result = foldQaMessageRows(rows as never, { fromDay: "2026-09-01", toDay: "2026-09-30" });
    expect(result.qaRounds).toBe(3);
  });

  it("foldQaMessageRows buckets by source marker including revision feedback", () => {
    const rows = [
      { id: "m-ord", tenantId: "t1", userId: "u-1", sessionId: "s1", role: "user", createdAt: "2026-09-10T01:00:00.000Z", source: "deep_research" },
      { id: "m-ord2", tenantId: "t1", userId: "u-1", sessionId: "s1", role: "user", createdAt: "2026-09-10T02:00:00.000Z", source: "ordinary_chat" },
      { id: "m-ctl", tenantId: "t1", userId: "u-1", sessionId: "s1", role: "user", createdAt: "2026-09-10T03:00:00.000Z", source: "deep_research", control: "continue_report" },
      { id: "m-hist", tenantId: "t1", userId: "u-1", sessionId: "s1", role: "user", createdAt: "2026-09-10T06:00:00.000Z" },
      { id: "m-unk", tenantId: "t1", userId: "u-1", sessionId: "s1", role: "user", createdAt: "2026-09-10T04:00:00.000Z", source: "unknown" },
      { id: "m-nosess", tenantId: "t1", userId: "u-1", role: "user", createdAt: "2026-09-10T05:00:00.000Z", source: "ordinary_chat" },
    ];
    const result = foldQaMessageRows(rows as never, { fromDay: "2026-09-01", toDay: "2026-09-30" });
    expect(result.deepResearchRounds).toBe(1);
    expect(result.qaRounds).toBe(1);
    expect(result.historicalUnclassified).toBe(1);
    expect(result.unknownSource).toBe(1);
    expect(result.unattributed).toBe(1);
    expect(result.controlExcluded).toBe(1);
  });

  it("usage totals reuse overview window and filters", async () => {
    await POST(request({ start: "2026-09-01", end: "2026-09-21", dept_id: ["d-1"], user_id: ["u-1"] }));
    expect(mocks.trend).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "authenticated-tenant",
        fromDay: "2026-09-01",
        toDay: "2026-09-21",
        deptIds: ["d-1"],
        userIds: ["u-1"],
      }),
    );
  });

});

describe("feature usage read construction", () => {
  function flatten(value: unknown, out: string[] = []): string[] {
    if (value == null) return out;
    if (value instanceof Date) { out.push(value.toISOString()); return out; }
    if (typeof value === "string" || typeof value === "number") { out.push(String(value)); return out; }
    if (Array.isArray(value)) { value.forEach((v) => flatten(v, out)); return out; }
    if (typeof value === "object") {
      const o = value as Record<string, unknown>;
      if (Array.isArray(o.queryChunks)) o.queryChunks.forEach((c) => flatten(c, out));
      if ("value" in o) flatten(o.value, out);
      if (typeof o.name === "string") out.push(o.name);
    }
    return out;
  }

  function fakeDb(captured: { where?: unknown; join?: unknown }, rows: unknown[]) {
    const chain: Record<string, unknown> = {
      select: () => chain,
      from: () => chain,
      leftJoin: (_table: unknown, cond: unknown) => {
        captured.join = cond;
        return chain;
      },
      where: (cond: unknown) => {
        captured.where = cond;
        return Promise.resolve(rows);
      },
    };
    return chain;
  }

  it("qa and skill reads bind tenant window users and exclusive end", async () => {
    const bounds = windowBounds({ tenantId: "t1", fromDay: "2026-09-01", toDay: "2026-09-21", deptIds: [], userIds: [] });
    expect(bounds.from.toISOString()).toBe("2026-09-01T00:00:00.000Z");
    expect(bounds.toExclusive.toISOString()).toBe("2026-09-22T00:00:00.000Z");

    const qaCaptured: { where?: unknown; join?: unknown } = {};
    const qaRows = await readQaRows(
      { tenantId: "t1", fromDay: "2026-09-01", toDay: "2026-09-21", deptIds: ["d-1"], userIds: ["u-1"] },
      fakeDb(qaCaptured, []),
    );
    expect(qaRows).toEqual([]);
    const qaText = flatten(qaCaptured.where).join(" ");
    expect(qaText).toContain("user_id");
    expect(qaText).toContain("u-1");
    expect(qaText).toContain("d-1");
    expect(qaText).toContain("2026-09-22T00:00:00.000Z");
    const joinText = flatten(qaCaptured.join).join(" ");
    expect(joinText).toContain("tenant_id");
    expect((joinText.match(/tenant_id/g) ?? []).length).toBeGreaterThanOrEqual(2);

    const skillCaptured: { where?: unknown } = {};
    await readSkillRows(
      { tenantId: "t1", fromDay: "2026-09-01", toDay: "2026-09-21", deptIds: [], userIds: [] },
      fakeDb(skillCaptured, []),
    );
    const skillText = flatten(skillCaptured.where).join(" ");
    expect(skillText).toContain("tool");
    expect(skillText).toContain("2026-09-01T00:00:00.000Z");
    expect(skillText).toContain("2026-09-22T00:00:00.000Z");
  });
});
