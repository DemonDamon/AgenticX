import { readFileSync } from "node:fs";

import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const requireAdminScopeMock = vi.fn();
const listMaSessionsMock = vi.fn();
const getMaSessionMock = vi.fn();
const listMaSessionEventsMock = vi.fn();
const listMaWorkItemsMock = vi.fn();
const loadAuthUserByEmailMock = vi.fn();
const getAdminUserMock = vi.fn();
const listAgentsMock = vi.fn();
const updateMaSessionTitleMock = vi.fn();
const setMaSessionFavoriteMock = vi.fn();
const archiveMaSessionMock = vi.fn();

vi.mock("server-only", () => ({}));

vi.mock("../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScopeMock(...args),
}));

vi.mock("@agenticx/iam-core", () => ({
  listMaSessions: (...args: unknown[]) => listMaSessionsMock(...args),
  getMaSession: (...args: unknown[]) => getMaSessionMock(...args),
  listMaSessionEvents: (...args: unknown[]) => listMaSessionEventsMock(...args),
  listMaWorkItems: (...args: unknown[]) => listMaWorkItemsMock(...args),
  loadAuthUserByEmail: (...args: unknown[]) => loadAuthUserByEmailMock(...args),
  getAdminUser: (...args: unknown[]) => getAdminUserMock(...args),
  listAgents: (...args: unknown[]) => listAgentsMock(...args),
  updateMaSessionTitle: (...args: unknown[]) => updateMaSessionTitleMock(...args),
  setMaSessionFavorite: (...args: unknown[]) => setMaSessionFavoriteMock(...args),
  archiveMaSession: (...args: unknown[]) => archiveMaSessionMock(...args),
}));

const SESSION_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const SESSION_ID_2 = "01ARZ3NDEKTSV4RRFFQ69G5FB0";

type ListGet = (request: Request) => Promise<Response>;
type DetailGet = (request: Request, context: { params: Promise<{ sessionId: string }> }) => Promise<Response>;

let listGET: ListGet;
let detailGET: DetailGet;
let detailPATCH: DetailGet;
let detailDELETE: DetailGet;
let eventsGET: DetailGet;

function sessionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SESSION_ID,
    title: "协作房间",
    agentId: "A1",
    agentVersion: 2,
    environmentId: "local",
    createdByUserId: "U1",
    source: "portal",
    status: "idle",
    stopReason: { type: "end_turn", event_ids: [] },
    usage: {
      input_tokens: 1200,
      output_tokens: 300,
      cache_read_input_tokens: 0,
      tool_calls: 2,
      runtime_ms: 8400,
    },
    lastSeq: 17,
    createdAt: "2026-10-26T08:00:00.000Z",
    updatedAt: "2026-10-26T08:00:09.000Z",
    vaultIds: ["vault-1"],
    resources: [{ kind: "file" }],
    ...overrides,
  };
}

describe("admin ma-sessions routes", () => {
  beforeAll(async () => {
    listGET = (await import("../route")).GET;
    const detail = await import("../[sessionId]/route");
    detailGET = detail.GET;
    detailPATCH = detail.PATCH;
    detailDELETE = detail.DELETE;
    eventsGET = (await import("../[sessionId]/events/route")).GET;
  });

  beforeEach(() => {
    requireAdminScopeMock.mockReset();
    listMaSessionsMock.mockReset();
    getMaSessionMock.mockReset();
    listMaSessionEventsMock.mockReset();
    listMaWorkItemsMock.mockReset();
    loadAuthUserByEmailMock.mockReset();
    getAdminUserMock.mockReset();
    listAgentsMock.mockReset();
    updateMaSessionTitleMock.mockReset();
    setMaSessionFavoriteMock.mockReset();
    archiveMaSessionMock.mockReset();
    requireAdminScopeMock.mockResolvedValue({
      ok: true,
      session: { tenantId: "t1", userId: "admin", email: "admin@example.com" },
      scopes: ["audit:read:all"],
    });
    listMaSessionsMock.mockResolvedValue({ items: [], nextBeforeId: null });
    getMaSessionMock.mockResolvedValue(null);
    listMaSessionEventsMock.mockResolvedValue({ items: [], nextAfterSeq: null });
    listMaWorkItemsMock.mockResolvedValue([]);
    loadAuthUserByEmailMock.mockResolvedValue(null);
    getAdminUserMock.mockResolvedValue(null);
    listAgentsMock.mockResolvedValue([]);
  });

  it("list requires audit:read:all", async () => {
    const response = new Response(JSON.stringify({ code: "40300", message: "forbidden" }), { status: 403 });
    requireAdminScopeMock.mockResolvedValue({ ok: false, response });
    const result = await listGET(new Request("http://localhost/api/admin/ma-sessions"));
    expect(requireAdminScopeMock).toHaveBeenCalledWith(["audit:read:all"]);
    expect(result).toBe(response);
    expect(listMaSessionsMock).not.toHaveBeenCalled();
  });

  it("list uses the admin session tenant and range", async () => {
    const response = await listGET(new Request("http://localhost/api/admin/ma-sessions"));
    expect(response.status).toBe(200);
    expect(listMaSessionsMock).toHaveBeenCalledWith(
      "t1",
      expect.objectContaining({ limit: 50, createdFrom: expect.any(String) }),
    );
  });

  it("resolves user_email to a user id", async () => {
    loadAuthUserByEmailMock.mockResolvedValue({ id: "U1", email: "alice@example.com" });
    const response = await listGET(new Request("http://localhost/api/admin/ma-sessions?user_email=Alice@Example.com"));
    expect(response.status).toBe(200);
    expect(loadAuthUserByEmailMock).toHaveBeenCalledWith("t1", "alice@example.com");
    expect(listMaSessionsMock).toHaveBeenCalledWith("t1", expect.objectContaining({ userId: "U1" }));
  });

  it("returns empty list for unknown email", async () => {
    loadAuthUserByEmailMock.mockResolvedValue(null);
    const response = await listGET(new Request("http://localhost/api/admin/ma-sessions?user_email=missing@example.com"));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ data: { items: [], nextBeforeId: null } });
    expect(listMaSessionsMock).not.toHaveBeenCalled();
  });

  it("enriches agent and user names", async () => {
    listMaSessionsMock.mockResolvedValue({
      items: [
        sessionRow({ id: SESSION_ID, createdByUserId: "U1", agentId: "A1" }),
        sessionRow({ id: SESSION_ID_2, createdByUserId: "U2", agentId: "A1" }),
        sessionRow({ id: SESSION_ID, createdByUserId: "U1", agentId: "A1" }),
      ],
      nextBeforeId: null,
    });
    listAgentsMock.mockResolvedValue([{ id: "A1", displayName: "报告助手", slug: "r" }]);
    getAdminUserMock.mockImplementation(async (_tenant: string, id: string) => {
      if (id === "U1") return { email: "a@x.com", displayName: "Alice" };
      throw new Error("missing");
    });
    const response = await listGET(new Request("http://localhost/api/admin/ma-sessions"));
    const body = (await response.json()) as {
      data: { items: Array<{ agentName: string | null; user: { id: string; email: string; displayName: string } | null }> };
    };
    expect(body.data.items[0]?.agentName).toBe("报告助手");
    expect(body.data.items[0]?.user?.displayName).toBe("Alice");
    expect(body.data.items[1]?.user).toEqual({ id: "U2", email: "", displayName: "" });
    const ids = getAdminUserMock.mock.calls.map((call) => call[1]);
    expect(ids.filter((id) => id === "U1")).toHaveLength(1);
    expect(ids.filter((id) => id === "U2")).toHaveLength(1);
  });

  it("rejects invalid filters with 400", async () => {
    const response = await listGET(new Request("http://localhost/api/admin/ma-sessions?status=paused"));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "40000", message: "状态参数不合法" });
  });

  it("detail returns 404 for unknown or malformed ids", async () => {
    getMaSessionMock.mockResolvedValue(null);
    const unknown = await detailGET(new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(unknown.status).toBe(404);
    expect(await unknown.json()).toMatchObject({ code: "40400", message: "会话不存在" });

    getMaSessionMock.mockClear();
    const malformed = await detailGET(new Request("http://localhost/api/admin/ma-sessions/x"), {
      params: Promise.resolve({ sessionId: "x" }),
    });
    expect(malformed.status).toBe(404);
    expect(await malformed.json()).toMatchObject({ message: "会话不存在" });
    expect(getMaSessionMock).not.toHaveBeenCalled();
  });

  it("detail returns session and work items", async () => {
    getMaSessionMock.mockResolvedValue(sessionRow());
    listMaWorkItemsMock.mockResolvedValue([{ id: "w1", status: "completed" }]);
    const response = await detailGET(new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      data: { session: { id: string; vaultIds: string[]; resources: unknown[] }; workItems: unknown[] };
    };
    expect(body.data.session.id).toBe(SESSION_ID);
    expect(body.data.session.vaultIds).toEqual(["vault-1"]);
    expect(body.data.session.resources).toEqual([{ kind: "file" }]);
    expect(body.data.workItems).toEqual([{ id: "w1", status: "completed" }]);
  });

  it("events forwards after_seq and limit", async () => {
    getMaSessionMock.mockResolvedValue(sessionRow());
    const response = await eventsGET(
      new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}/events?after_seq=17&limit=500`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(response.status).toBe(200);
    expect(listMaSessionEventsMock).toHaveBeenCalledWith("t1", SESSION_ID, { afterSeq: 17, limit: 500 });
  });

  it("events rejects negative after_seq", async () => {
    const response = await eventsGET(
      new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}/events?after_seq=-1`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "40000", message: "分页参数不合法" });
  });

  it("maps missing tables to 503", async () => {
    listMaSessionsMock.mockRejectedValue(new Error('relation "ma_sessions" does not exist'));
    const response = await listGET(new Request("http://localhost/api/admin/ma-sessions"));
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: "50301" });
  });

  it("hides internal error details", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    listMaSessionsMock.mockRejectedValue(new Error("boom secret"));
    const response = await listGET(new Request("http://localhost/api/admin/ma-sessions"));
    const text = await response.text();
    expect(response.status).toBe(500);
    expect(text).not.toContain("secret");
    expect(JSON.parse(text)).toMatchObject({ code: "50001", message: "internal error" });
    errorSpy.mockRestore();
  });

  it("filters by agent id and omits the key when absent", async () => {
    const listed = await listGET(new Request(`http://localhost/api/admin/ma-sessions?agent_id=${SESSION_ID}`));
    expect(listed.status).toBe(200);
    expect(listMaSessionsMock).toHaveBeenCalledWith("t1", expect.objectContaining({ agentId: SESSION_ID }));
    listMaSessionsMock.mockClear();
    const open = await listGET(new Request("http://localhost/api/admin/ma-sessions"));
    expect(open.status).toBe(200);
    const filter = listMaSessionsMock.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(listMaSessionsMock.mock.calls[0]?.[0]).toBe("t1");
    expect(filter).not.toHaveProperty("agentId");
  });

  it("forwards source=channel and source=portal", async () => {
    const channel = await listGET(new Request("http://localhost/api/admin/ma-sessions?source=channel"));
    expect(channel.status).toBe(200);
    expect(listMaSessionsMock).toHaveBeenCalledWith("t1", expect.objectContaining({ source: "channel" }));
    listMaSessionsMock.mockClear();
    const portal = await listGET(new Request("http://localhost/api/admin/ma-sessions?source=portal"));
    expect(portal.status).toBe(200);
    expect(listMaSessionsMock).toHaveBeenCalledWith("t1", expect.objectContaining({ source: "portal" }));
  });

  it("falls back to a null agent name and still attaches the user brief", async () => {
    listMaSessionsMock.mockResolvedValue({
      items: [sessionRow({ agentId: "missing-agent", createdByUserId: "U9" })],
      nextBeforeId: null,
    });
    listAgentsMock.mockResolvedValue([{ id: "A1", displayName: "报告助手", slug: "r" }]);
    getAdminUserMock.mockResolvedValue({ id: "U9", email: "u9@example.com", displayName: "九月" });
    const response = await listGET(new Request("http://localhost/api/admin/ma-sessions"));
    const body = (await response.json()) as {
      data: { items: Array<{ agentId: string; agentName: string | null; user: { id: string; email: string; displayName: string } | null }> };
    };
    expect(body.data.items[0]?.agentName).toBeNull();
    expect(body.data.items[0]?.agentId).toBe("missing-agent");
    expect(body.data.items[0]?.user).toEqual({ id: "U9", email: "u9@example.com", displayName: "九月" });
  });

  it("passes favorite=1 and favorite=0 through and rejects other values", async () => {
    const only = await listGET(new Request("http://localhost/api/admin/ma-sessions?favorite=1"));
    expect(only.status).toBe(200);
    expect(listMaSessionsMock).toHaveBeenCalledWith("t1", expect.objectContaining({ favorite: true }));
    listMaSessionsMock.mockClear();
    const others = await listGET(new Request("http://localhost/api/admin/ma-sessions?favorite=0"));
    expect(others.status).toBe(200);
    expect(listMaSessionsMock).toHaveBeenCalledWith("t1", expect.objectContaining({ favorite: false }));
    listMaSessionsMock.mockClear();
    const absent = await listGET(new Request("http://localhost/api/admin/ma-sessions"));
    const filter = absent.ok ? (listMaSessionsMock.mock.calls[0]?.[1] as Record<string, unknown>) : {};
    expect(filter).not.toHaveProperty("favorite");
    const illegal = await listGET(new Request("http://localhost/api/admin/ma-sessions?favorite=2"));
    expect(illegal.status).toBe(400);
    expect(await illegal.json()).toMatchObject({ code: "40000", message: "收藏参数不合法" });
    expect(listMaSessionsMock).toHaveBeenCalledTimes(1);
  });

  it("detail, patch, and delete stop when the guard denies", async () => {
    const response = new Response(JSON.stringify({ code: "40300", message: "forbidden" }), { status: 403 });
    requireAdminScopeMock.mockResolvedValue({ ok: false, response });
    const context = { params: Promise.resolve({ sessionId: SESSION_ID }) };
    const detail = await detailGET(new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`), context);
    const patched = await detailPATCH(new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`, { method: "PATCH" }), context);
    const removed = await detailDELETE(new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`, { method: "DELETE" }), context);
    expect(detail).toBe(response);
    expect(patched).toBe(response);
    expect(removed).toBe(response);
    expect(requireAdminScopeMock).toHaveBeenCalledWith(["audit:read:all"]);
    expect(getMaSessionMock).not.toHaveBeenCalled();
    expect(listMaWorkItemsMock).not.toHaveBeenCalled();
    expect(updateMaSessionTitleMock).not.toHaveBeenCalled();
    expect(setMaSessionFavoriteMock).not.toHaveBeenCalled();
    expect(archiveMaSessionMock).not.toHaveBeenCalled();
  });

  it("renames with a trimmed title and projects that title", async () => {
    updateMaSessionTitleMock.mockResolvedValue(sessionRow({ title: "季度复盘" }));
    const response = await detailPATCH(
      new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`, {
        method: "PATCH",
        body: JSON.stringify({ title: "  季度复盘  " }),
      }),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(response.status).toBe(200);
    expect(updateMaSessionTitleMock).toHaveBeenCalledTimes(1);
    expect(updateMaSessionTitleMock).toHaveBeenCalledWith("t1", SESSION_ID, "季度复盘");
    expect(setMaSessionFavoriteMock).not.toHaveBeenCalled();
    const body = (await response.json()) as { data: { title: string } };
    expect(body.data.title).toBe("季度复盘");
  });

  it("rejects patch bodies outside the title or favorite whitelist", async () => {
    const longTitle = "题".repeat(256);
    const bodies = [
      { title: "季度复盘", favorite: true },
      { agentId: "A1" },
      { usage: { input_tokens: 1 } },
      { title: longTitle },
      { title: "   " },
      {},
      { favorite: "yes" },
    ];
    for (const body of bodies) {
      updateMaSessionTitleMock.mockClear();
      setMaSessionFavoriteMock.mockClear();
      const response = await detailPATCH(
        new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`, {
          method: "PATCH",
          body: JSON.stringify(body),
        }),
        { params: Promise.resolve({ sessionId: SESSION_ID }) },
      );
      expect(response.status).toBe(400);
      expect(await response.json()).toMatchObject({ code: "40000" });
      expect(updateMaSessionTitleMock).not.toHaveBeenCalled();
      expect(setMaSessionFavoriteMock).not.toHaveBeenCalled();
    }
  });

  it("returns 404 when the title write misses or the id is not a ULID", async () => {
    updateMaSessionTitleMock.mockResolvedValue(null);
    const missing = await detailPATCH(
      new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`, {
        method: "PATCH",
        body: JSON.stringify({ title: "季度复盘" }),
      }),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "40400", message: "会话不存在" });

    updateMaSessionTitleMock.mockClear();
    const malformed = await detailPATCH(
      new Request("http://localhost/api/admin/ma-sessions/x", {
        method: "PATCH",
        body: JSON.stringify({ title: "季度复盘" }),
      }),
      { params: Promise.resolve({ sessionId: "x" }) },
    );
    expect(malformed.status).toBe(404);
    expect(await malformed.json()).toMatchObject({ code: "40400" });
    expect(updateMaSessionTitleMock).not.toHaveBeenCalled();
  });

  it("projects favorite from the written metadata", async () => {
    setMaSessionFavoriteMock.mockResolvedValue(
      sessionRow({ metadata: { topic: "keep", adminFavorite: true, adminFavoriteAt: "2026-12-16T00:00:00.000Z" } }),
    );
    const marked = await detailPATCH(
      new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`, {
        method: "PATCH",
        body: JSON.stringify({ favorite: true }),
      }),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(marked.status).toBe(200);
    expect(setMaSessionFavoriteMock).toHaveBeenCalledTimes(1);
    expect(setMaSessionFavoriteMock).toHaveBeenCalledWith("t1", SESSION_ID, true);
    expect(updateMaSessionTitleMock).not.toHaveBeenCalled();
    const markedBody = (await marked.json()) as { data: { favorite: boolean } };
    expect(markedBody.data.favorite).toBe(true);

    setMaSessionFavoriteMock.mockClear();
    setMaSessionFavoriteMock.mockResolvedValue(sessionRow({ metadata: { topic: "keep" } }));
    const cleared = await detailPATCH(
      new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`, {
        method: "PATCH",
        body: JSON.stringify({ favorite: false }),
      }),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(cleared.status).toBe(200);
    expect(setMaSessionFavoriteMock).toHaveBeenCalledWith("t1", SESSION_ID, false);
    const clearedBody = (await cleared.json()) as { data: { favorite: boolean } };
    expect(clearedBody.data.favorite).toBe(false);
  });

  it("archives a quiet session, rejects a running one, and hides a missing one", async () => {
    archiveMaSessionMock.mockResolvedValue({
      kind: "archived",
      session: sessionRow({ status: "archived", archivedAt: "2026-12-16T01:02:03.000Z" }),
    });
    const archived = await detailDELETE(
      new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`, {
        method: "DELETE",
        body: JSON.stringify({ title: "ignored" }),
      }),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(archived.status).toBe(200);
    expect(archiveMaSessionMock).toHaveBeenCalledTimes(1);
    expect(archiveMaSessionMock).toHaveBeenCalledWith("t1", SESSION_ID);
    expect(updateMaSessionTitleMock).not.toHaveBeenCalled();
    expect(setMaSessionFavoriteMock).not.toHaveBeenCalled();
    const archivedBody = (await archived.json()) as { data: { status: string; archivedAt: string | null } };
    expect(archivedBody.data.status).toBe("archived");
    expect(archivedBody.data.archivedAt).toBe("2026-12-16T01:02:03.000Z");

    archiveMaSessionMock.mockResolvedValue({ kind: "running" });
    const running = await detailDELETE(new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`, { method: "DELETE" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(running.status).toBe(400);
    const runningBody = (await running.json()) as { code: string; message: string };
    expect(runningBody.code).toBe("40000");
    expect(runningBody.message).toContain("运行中");

    archiveMaSessionMock.mockResolvedValue({ kind: "missing" });
    const missing = await detailDELETE(new Request(`http://localhost/api/admin/ma-sessions/${SESSION_ID}`, { method: "DELETE" }), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(missing.status).toBe(404);
    expect(await missing.json()).toMatchObject({ code: "40400", message: "会话不存在" });

    archiveMaSessionMock.mockClear();
    const malformed = await detailDELETE(new Request("http://localhost/api/admin/ma-sessions/x", { method: "DELETE" }), {
      params: Promise.resolve({ sessionId: "x" }),
    });
    expect(malformed.status).toBe(404);
    expect(await malformed.json()).toMatchObject({ code: "40400" });
    expect(archiveMaSessionMock).not.toHaveBeenCalled();
  });

  it("exports read handlers plus patch and delete, and no create or share handler", async () => {
    const listMod = await import("../route");
    const detailMod = await import("../[sessionId]/route");
    const eventsMod = await import("../[sessionId]/events/route");
    const agentsMod = await import("../agents/route");
    const httpKeys = (mod: object) => Object.keys(mod).filter((key) => key !== "dynamic").sort();
    expect(httpKeys(listMod)).toEqual(["GET"]);
    expect(httpKeys(detailMod)).toEqual(["DELETE", "GET", "PATCH"]);
    expect(httpKeys(eventsMod)).toEqual(["GET"]);
    expect(httpKeys(agentsMod)).toEqual(["GET"]);
    for (const mod of [listMod, detailMod, eventsMod, agentsMod]) {
      const keys = Object.keys(mod);
      expect(keys).not.toContain("POST");
      expect(keys.some((key) => /share/i.test(key))).toBe(false);
    }
    const source = readFileSync(new URL("../[sessionId]/route.ts", import.meta.url), "utf8");
    expect(source).toContain("archiveMaSession");
    expect(source).not.toMatch(/deleteMaSession|removeMaSession|export async function POST/);
    expect(source).not.toMatch(/\.delete\(/);
  });
});
