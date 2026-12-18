import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DESKTOP_SHARE_MAX_MESSAGES, mapDesktopSnapshotMessages } from "../../../../../lib/desktop-share-payload";
import { createSessionSharingService } from "../../../../../lib/chat-history/sharing";
import { POST } from "../route";
import { DELETE } from "../[shareId]/route";

const TENANT = "tenant-a";
const OWNER = "user-owner";
const GRANTEE = "user-grantee";
const THIRD = "user-third";
const SYNTHETIC_OWNER_VALUE = "agx-pat-owner-token";
const SYNTHETIC_THIRD_VALUE = "agx-pat-third-token";

/* Hoisted fake state shared by every module mock below. The fake chat store
 * implements the same ShareStorePort semantics as sharing.test.ts, and reads
 * materialized messages from the sessions written through the mocked
 * lib/chat-history append surface, so the POST happy path runs the real
 * ED-021 sharing service end to end (ordinary freeze included). */
const h = vi.hoisted(() => {
  type AnyRec = Record<string, any>;
  const state = {
    ownerDisabled: false,
    scopes: ["workspace:chat", "desktop:managed"] as string[],
    forceFreezeFailure: false,
    sessions: new Map<string, AnyRec>(),
    createSessionCalls: [] as AnyRec[],
    appendCalls: [] as AnyRec[],
    softDeleteCalls: [] as string[],
    shares: new Map<string, AnyRec>(),
    artifacts: [] as AnyRec[],
    audits: [] as AnyRec[],
    createShareCalls: [] as AnyRec[],
    lastServiceDeps: null as any,
    sessionSeq: 0,
  };
  const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;
  const active = (r: AnyRec, now: Date) => !r.revokedAt && Date.parse(r.expiresAt) > now.getTime();
  const fakeStore = {
    async createShare(record: AnyRec, audit: AnyRec) {
      state.shares.set(record.id, clone(record));
      state.audits.push(clone(audit));
    },
    async readShareForGrantee(ctx: AnyRec, shareId: string, now: Date) {
      const r = state.shares.get(shareId);
      if (!r || r.tenantId !== ctx.tenantId || r.granteeId !== ctx.userId || !active(r, now)) return null;
      return clone(r);
    },
    async listSharesForGrantee(ctx: AnyRec, now: Date) {
      return [...state.shares.values()]
        .filter((r) => r.tenantId === ctx.tenantId && r.granteeId === ctx.userId && active(r, now))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map(clone);
    },
    async revokeShare(ctx: AnyRec, shareId: string, revokedAt: Date, audit: AnyRec) {
      const r = state.shares.get(shareId);
      if (!r || r.tenantId !== ctx.tenantId || r.ownerId !== ctx.userId || r.revokedAt) return false;
      r.revokedAt = revokedAt.toISOString();
      state.audits.push(clone(audit));
      return true;
    },
    async appendShareAudit(event: AnyRec) {
      state.audits.push(clone(event));
    },
    async purgeExpiredShares() {
      return 0;
    },
    async getChatSessionMessages(_ctx: AnyRec, sessionId: string) {
      const s = state.sessions.get(sessionId);
      if (!s) return [];
      return clone(s.messages);
    },
  };
  return { state, fakeStore, clone };
});

/* Real resolveDesktopIdentity (lib/desktop-auth) runs against this fake
 * iam-core: no header, non-PAT header, unknown PAT and disabled owner all
 * resolve to null exactly as in production. */
vi.mock("@agenticx/iam-core", () => ({
  verifyPat: async (token: string) => {
    if (token === "agx-pat-owner-token") {
      return { id: 7, tenantId: "tenant-a", userId: "user-owner", deptId: "dept-1", scopes: [...h.state.scopes] };
    }
    if (token === "agx-pat-third-token") {
      return {
        id: 8,
        tenantId: "tenant-a",
        userId: "user-third",
        deptId: "dept-1",
        scopes: ["workspace:chat", "desktop:managed"],
      };
    }
    return null;
  },
  getAdminUser: async (tenantId: string, userId: string) => {
    if (tenantId !== "tenant-a") return null;
    if (userId === "user-owner") {
      return {
        id: "user-owner",
        tenantId: "tenant-a",
        email: "owner@example.invalid",
        displayName: "Owner",
        deptId: "dept-1",
        status: h.state.ownerDisabled ? "disabled" : "active",
      };
    }
    if (userId === "user-grantee") {
      return {
        id: "user-grantee",
        tenantId: "tenant-a",
        email: "grantee@example.invalid",
        displayName: "Grantee",
        deptId: "dept-1",
        status: "active",
      };
    }
    if (userId === "user-third") {
      return {
        id: "user-third",
        tenantId: "tenant-a",
        email: "third@example.invalid",
        displayName: "Third",
        deptId: "dept-1",
        status: "active",
      };
    }
    return null;
  },
  touchPatLastUsed: async () => undefined,
  insertAuditEvent: async () => undefined,
  resolveDatabaseConfig: () => ({ dialect: "postgresql" }),
  getMaSession: async () => null,
  listMaSessionEvents: async () => ({ items: [], nextAfterSeq: null }),
}));

vi.mock("../../../../../lib/chat-history", () => ({
  createChatSession: async (ctx: any, input: any) => {
    h.state.sessionSeq += 1;
    const id = `01J${String(h.state.sessionSeq).padStart(23, "0")}`;
    h.state.createSessionCalls.push({ ctx: { ...ctx }, input: { ...input } });
    h.state.sessions.set(id, { id, title: input.title, messages: [] as any[], deleted: false });
    return { id, title: input.title };
  },
  appendChatMessages: async (ctx: any, sessionId: string, messages: any[]) => {
    h.state.appendCalls.push({ ctx: { ...ctx }, sessionId, count: messages.length, messages: h.clone(messages) });
    const s = h.state.sessions.get(sessionId);
    if (s) s.messages.push(...h.clone(messages));
  },
  softDeleteChatSession: async (_ctx: any, sessionId: string) => {
    h.state.softDeleteCalls.push(sessionId);
    const s = h.state.sessions.get(sessionId);
    if (s) s.deleted = true;
  },
}));

vi.mock("../../../../../lib/chat-history/postgresql", () => ({
  postgresqlChatHistoryStore: h.fakeStore,
}));
vi.mock("../../../../../lib/chat-history/mysql", () => ({
  mysqlChatHistoryStore: h.fakeStore,
}));
vi.mock("../../../../../lib/deep-research/artifact-store", () => ({
  MAX_ARTIFACT_BYTES: 512 * 1024,
  MAX_ARTIFACTS_PER_RUN: 40,
  defaultArtifactStore: {
    write: async (input: any) => {
      const record = { id: `art-${h.state.artifacts.length + 1}`, ...input };
      h.state.artifacts.push(record);
      return record;
    },
    listBySession: async (tenantId: string, userId: string, sessionId: string) =>
      h.state.artifacts.filter(
        (a) => a.tenantId === tenantId && a.userId === userId && a.sessionId === sessionId,
      ),
    get: async (_tenantId: string, _userId: string, id: string) =>
      h.state.artifacts.find((a) => a.id === id) ?? null,
  },
}));

/* Delegate to the real sharing factory, recording each createShare input;
 * the failure flag swaps in a FreezeIncompleteError stub for rollback. */
vi.mock("../../../../../lib/chat-history/sharing", async (importOriginal) => {
  const orig = await importOriginal<typeof import("../../../../../lib/chat-history/sharing")>();
  const createSessionSharingService = (deps: any) => {
    h.state.lastServiceDeps = deps;
    const svc = orig.createSessionSharingService(deps);
    if (h.state.forceFreezeFailure) {
      return {
        ...svc,
        createShare: async () => {
          throw new orig.FreezeIncompleteError("freeze-digest-mismatch");
        },
      };
    }
    return {
      ...svc,
      createShare: async (ctx: any, input: any) => {
        h.state.createShareCalls.push({ ctx: { ...ctx }, input: { ...input } });
        return svc.createShare(ctx, input);
      },
    };
  };
  return { ...orig, createSessionSharingService };
});

/* Replicates desktopRoomUnauthorized() verbatim (lib/desktop-collab-room-http)
 * without loading its session/cookie import chain into this suite. */
vi.mock("../../../../../lib/desktop-collab-room-http", async () => {
  const { NextResponse } = await import("next/server");
  return {
    desktopRoomUnauthorized: () =>
      NextResponse.json({ code: "40101", message: "企业登录已失效，请重新登录" }, { status: 401 }),
  };
});

beforeEach(() => {
  h.state.ownerDisabled = false;
  h.state.scopes = ["workspace:chat", "desktop:managed"];
  h.state.forceFreezeFailure = false;
  h.state.sessions.clear();
  h.state.createSessionCalls.length = 0;
  h.state.appendCalls.length = 0;
  h.state.softDeleteCalls.length = 0;
  h.state.shares.clear();
  h.state.artifacts.length = 0;
  h.state.audits.length = 0;
  h.state.createShareCalls.length = 0;
  h.state.lastServiceDeps = null;
  h.state.sessionSeq = 0;
});

function ulidLike(n: number): string {
  return `01J${String(n).padStart(23, "0")}`;
}

function postRequest(body: unknown, token: string | null = SYNTHETIC_OWNER_VALUE): Request {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("http://localhost/api/desktop/shares", {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
}

function deleteRequest(token: string | null = SYNTHETIC_OWNER_VALUE): Request {
  const headers: Record<string, string> = {};
  if (token !== null) headers.authorization = `Bearer ${token}`;
  return new Request("http://localhost/api/desktop/shares/some-share", { method: "DELETE", headers });
}

function validBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    granteeId: GRANTEE,
    title: "季度复盘",
    desktopSourceSessionId: "desktop-session-123",
    messages: [
      { role: "user", content: "ED068 question", created_at: "2026-12-16T01:00:00.000Z" },
      { role: "assistant", content: "<think>secret reasoning</think>ED068 visible answer" },
    ],
    ...overrides,
  };
}

describe("mapDesktopSnapshotMessages", () => {
  it("snapshot mapping enforces roles and caps", () => {
    expect(DESKTOP_SHARE_MAX_MESSAGES).toBe(2000);
    let seq = 0;
    const mapped = mapDesktopSnapshotMessages(
      { tenantId: TENANT, userId: OWNER },
      ulidLike(99),
      [
        { role: "user", content: "hello", created_at: "2026-12-16T01:00:00.000Z" },
        { role: "assistant", content: "hi there" },
        { role: "assistant", content: "again", created_at: "not-a-date" },
      ],
      {
        createId: () => ulidLike(++seq),
        now: () => new Date("2026-12-16T02:00:00.000Z"),
      },
    );
    expect(mapped).toHaveLength(3);
    expect(mapped[0]).toMatchObject({
      id: ulidLike(1),
      session_id: ulidLike(99),
      tenant_id: TENANT,
      user_id: OWNER,
      role: "user",
      content: "hello",
      created_at: "2026-12-16T01:00:00.000Z",
    });
    expect(mapped[1]).toMatchObject({ id: ulidLike(2), role: "assistant", created_at: "2026-12-16T02:00:00.000Z" });
    expect(mapped[2]).toMatchObject({ id: ulidLike(3), role: "assistant", created_at: "2026-12-16T02:00:00.000Z" });

    const ctx = { tenantId: TENANT, userId: OWNER };
    expect(() =>
      mapDesktopSnapshotMessages(ctx, ulidLike(99), [{ role: "tool", content: "x" }], {}),
    ).toThrow("invalid role: tool");
    expect(() =>
      mapDesktopSnapshotMessages(ctx, ulidLike(99), [{ role: "system", content: "x" }], {}),
    ).toThrow("invalid role: system");
    expect(() =>
      mapDesktopSnapshotMessages(ctx, ulidLike(99), [{ role: "user", content: "x".repeat(128_001) }], {}),
    ).toThrow("message content too large");
    expect(() =>
      mapDesktopSnapshotMessages(ctx, ulidLike(99), [{ role: "user", content: 42 }], {}),
    ).toThrow("message content too large");
    expect(() =>
      mapDesktopSnapshotMessages(
        ctx,
        ulidLike(99),
        Array.from({ length: 2001 }, () => ({ role: "user", content: "x" })),
        {},
      ),
    ).toThrow("messages too large");
    expect(() =>
      mapDesktopSnapshotMessages(ctx, ulidLike(99), [{ role: "user", content: "   " }], {}),
    ).toThrow("message content required");
    expect(() => mapDesktopSnapshotMessages(ctx, ulidLike(99), [], {})).toThrow("messages required");
    expect(() => mapDesktopSnapshotMessages(ctx, ulidLike(99), undefined, {})).toThrow("messages required");
  });
});

describe("POST /api/desktop/shares", () => {
  it("unauthenticated and invalid PAT requests are rejected", async () => {
    const cases: Array<[string, () => Request]> = [
      ["no Authorization header", () => postRequest(validBody(), null)],
      ["non-PAT bearer", () => postRequest(validBody(), "not-a-pat-token")],
      ["unknown PAT", () => postRequest(validBody(), "agx-pat-bogus")],
    ];
    for (const [label, make] of cases) {
      const res = await POST(make());
      expect(res.status, label).toBe(401);
      expect(await res.json(), label).toMatchObject({ code: "40101" });
    }
    h.state.ownerDisabled = true;
    const disabled = await POST(postRequest(validBody()));
    expect(disabled.status).toBe(401);
    expect(h.state.createSessionCalls).toHaveLength(0);
    expect(h.state.createShareCalls).toHaveLength(0);
    expect(h.state.shares.size).toBe(0);

    const del = await DELETE(deleteRequest(null), { params: Promise.resolve({ shareId: "some-share" }) });
    expect(del.status).toBe(401);
  });

  it("scope-missing PAT is refused with 403", async () => {
    h.state.scopes = ["workspace:chat"];
    const res = await POST(postRequest(validBody()));
    expect(res.status).toBe(403);
    expect(await res.json()).toMatchObject({ error: { code: "40301" } });
    const del = await DELETE(deleteRequest(), { params: Promise.resolve({ shareId: "some-share" }) });
    expect(del.status).toBe(403);
    expect(h.state.createSessionCalls).toHaveLength(0);
    expect(h.state.createShareCalls).toHaveLength(0);
    expect(h.state.shares.size).toBe(0);
  });

  it("validation failures happen before materialization", async () => {
    const crossTenant = await POST(postRequest(validBody({ granteeId: "user-in-other-tenant" })));
    expect(crossTenant.status).toBe(400);
    expect(await crossTenant.json()).toMatchObject({
      error: { code: "40001", message: "grantee not in tenant" },
    });

    const selfShare = await POST(postRequest(validBody({ granteeId: OWNER })));
    expect(selfShare.status).toBe(400);
    expect(await selfShare.json()).toMatchObject({
      error: { code: "40001", message: "self grant not allowed" },
    });

    const missing = await POST(postRequest(validBody({ granteeId: "  " })));
    expect(missing.status).toBe(400);
    expect(await missing.json()).toMatchObject({ error: { code: "40001", message: "granteeId required" } });

    const oversized = await POST(
      postRequest(validBody({ messages: [{ role: "user", content: "x".repeat(128_001) }] })),
    );
    expect(oversized.status).toBe(400);
    expect(await oversized.json()).toMatchObject({
      error: { code: "40001", message: "message content too large" },
    });

    const tooMany = await POST(
      postRequest(
        validBody({ messages: Array.from({ length: 2001 }, () => ({ role: "user", content: "x" })) }),
      ),
    );
    expect(tooMany.status).toBe(400);
    expect(await tooMany.json()).toMatchObject({ error: { code: "40001", message: "messages too large" } });

    expect(h.state.createSessionCalls).toHaveLength(0);
    expect(h.state.shares.size).toBe(0);
  });

  it("create materializes then delegates to ordinary sharing", async () => {
    const before = Date.now();
    const res = await POST(postRequest(validBody()));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.code).toBe("00000");

    const materializedId = [...h.state.sessions.keys()][0];
    expect(materializedId).toBeDefined();
    expect(h.state.createSessionCalls).toHaveLength(1);
    expect(h.state.createSessionCalls[0]?.input.title).toBe("桌面分享源 · 季度复盘");

    expect(body.data.shareId).toEqual(expect.any(String));
    expect(body.data).toMatchObject({
      granteeId: GRANTEE,
      allowDownload: false,
      artifactCount: 0,
      containsArtifacts: false,
      toolSummarySource: "missing",
      sourceSessionId: materializedId,
      desktopSourceSessionId: "desktop-session-123",
    });
    const found = h.state.shares.get(body.data.shareId);
    expect(found).toBeDefined();
    const record = found!;
    const retentionMs = Date.parse(record.expiresAt) - Date.parse(record.createdAt);
    expect(retentionMs).toBeGreaterThanOrEqual(89 * 24 * 3600 * 1000);
    expect(retentionMs).toBeLessThanOrEqual(91 * 24 * 3600 * 1000);
    expect(Date.parse(record.createdAt)).toBeGreaterThanOrEqual(before - 5000);

    expect(h.state.createShareCalls).toHaveLength(1);
    expect(h.state.createShareCalls[0]?.ctx).toEqual({ tenantId: TENANT, userId: OWNER });
    expect(h.state.createShareCalls[0]?.input).toEqual({
      sourceKind: "ordinary",
      sourceSessionId: materializedId,
      granteeId: GRANTEE,
      allowDownload: false,
    });

    // Grantee reads the frozen snapshot through the existing service read path.
    const svc = createSessionSharingService(h.state.lastServiceDeps);
    const read = await svc.readShareForGrantee({ tenantId: TENANT, userId: GRANTEE }, body.data.shareId);
    expect(read.frozenRows).toEqual([
      expect.objectContaining({ kind: "user", text: "ED068 question" }),
      expect.objectContaining({ kind: "assistant", text: "ED068 visible answer" }),
    ]);
    expect(JSON.stringify(read.frozenRows)).not.toContain("secret reasoning");
  });

  it("artifacts in payload freeze into pins for the grantee", async () => {
    const res = await POST(
      postRequest(
        validBody({
          artifacts: [
            { path: "notes/report.md", content: "# 报告\ncloud-ok" },
            { path: "data.csv", title: "数据", mimeType: "text/csv", content: "a,b\n1,2" },
          ],
        }),
      ),
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data).toMatchObject({ artifactCount: 2, containsArtifacts: true });
    expect(h.state.artifacts).toHaveLength(2);
    expect(h.state.artifacts.every((a) => a.sessionId === body.data.sourceSessionId)).toBe(true);
    expect(h.state.artifacts.map((a) => a.title)).toEqual(["report.md", "数据"]);

    const record = h.state.shares.get(body.data.shareId)!;
    expect(record.artifactPins).toHaveLength(2);
    for (const pin of record.artifactPins) {
      expect(pin.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(typeof pin.content).toBe("string");
    }

    const svc = createSessionSharingService(h.state.lastServiceDeps);
    const read = await svc.readShareForGrantee(
      { tenantId: TENANT, userId: GRANTEE },
      body.data.shareId,
    );
    expect(read.frozenRows).toEqual([
      expect.objectContaining({ kind: "user", text: "ED068 question" }),
      expect.objectContaining({ kind: "assistant", text: "ED068 visible answer" }),
    ]);
  });

  it("invalid artifacts are rejected before materialization", async () => {
    const res = await POST(
      postRequest(validBody({ artifacts: [{ path: "../escape.md", content: "x" }] })),
    );
    expect(res.status).toBe(400);
    expect(h.state.createSessionCalls).toHaveLength(0);
    expect(h.state.artifacts).toHaveLength(0);
    expect(h.state.shares.size).toBe(0);
  });

  it("materialization chunks writes at one hundred", async () => {
    const messages = Array.from({ length: 250 }, (_, i) => ({
      role: i % 2 === 0 ? "user" : "assistant",
      content: `row-${i}`,
    }));
    const res = await POST(postRequest(validBody({ messages })));
    expect(res.status).toBe(200);
    const materializedId = [...h.state.sessions.keys()][0];
    expect(h.state.appendCalls.map((c) => c.count)).toEqual([100, 100, 50]);
    for (const call of h.state.appendCalls) {
      expect(call.sessionId).toBe(materializedId);
      expect(call.ctx).toEqual({ tenantId: TENANT, userId: OWNER });
    }
    expect(h.state.sessions.get(materializedId!)?.messages).toHaveLength(250);
  });

  it("failed create rolls back materialized session", async () => {
    h.state.forceFreezeFailure = true;
    const res = await POST(postRequest(validBody()));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: "40901" } });
    const materializedId = [...h.state.sessions.keys()][0];
    expect(materializedId).toBeDefined();
    expect(h.state.softDeleteCalls).toEqual([materializedId]);
    expect(h.state.sessions.get(materializedId!)?.deleted).toBe(true);
    expect(h.state.shares.size).toBe(0);
  });
});

describe("DELETE /api/desktop/shares/[shareId]", () => {
  it("desktop revoke delegates to owner revoke", async () => {
    const created = await POST(postRequest(validBody()));
    expect(created.status).toBe(200);
    const { data } = await created.json();
    const shareId = data.shareId as string;

    // Non-owner (same tenant, other user) is refused and the share stays live.
    const nonOwner = await DELETE(deleteRequest(SYNTHETIC_THIRD_VALUE), { params: Promise.resolve({ shareId }) });
    expect(nonOwner.status).toBe(404);
    expect(await nonOwner.json()).toMatchObject({ error: { code: "40401" } });
    expect(await h.fakeStore.readShareForGrantee({ tenantId: TENANT, userId: GRANTEE }, shareId, new Date())).not.toBeNull();

    const revoked = await DELETE(deleteRequest(), { params: Promise.resolve({ shareId }) });
    expect(revoked.status).toBe(200);
    const body = await revoked.json();
    expect(body.code).toBe("00000");
    expect(body.data).toMatchObject({ shareId, downloadedCopiesReclaimable: false });
    expect(typeof body.data.revokedAt).toBe("string");
    expect(await h.fakeStore.readShareForGrantee({ tenantId: TENANT, userId: GRANTEE }, shareId, new Date())).toBeNull();

    const missingId = await DELETE(deleteRequest(), { params: Promise.resolve({ shareId: "" }) });
    expect(missingId.status).toBe(400);
  });
});

describe("desktop share seam static anchors", () => {
  it("routes carry retention env names and the scope gate", () => {
    const createSource = readFileSync(new URL("../route.ts", import.meta.url), "utf8");
    const revokeSource = readFileSync(new URL("../[shareId]/route.ts", import.meta.url), "utf8");
    for (const source of [createSource, revokeSource]) {
      expect(source).toContain("AGX_SHARE_RETENTION_DAYS");
      expect(source).toContain("AGX_SHARE_AUDIT_RETENTION_DAYS");
      expect(source).toContain("desktop:managed");
      expect(source).toContain("resolveDesktopIdentity");
    }
    expect(createSource).toContain("桌面分享源 ·");
  });
});
