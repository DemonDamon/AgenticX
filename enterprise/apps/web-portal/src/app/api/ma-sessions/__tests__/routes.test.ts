import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  list: vi.fn(),
  get: vi.fn(),
  listEvents: vi.fn(),
}));

vi.mock("../../../../lib/session", () => ({
  getSessionFromCookies: mocks.getSession,
}));

vi.mock("@agenticx/iam-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@agenticx/iam-core")>();
  return {
    ...actual,
    listMaSessions: mocks.list,
    getMaSession: mocks.get,
    listMaSessionEvents: mocks.listEvents,
  };
});

import { GET as listGET } from "../route";
import { GET as detailGET } from "../[sessionId]/route";
import { GET as eventsGET } from "../[sessionId]/events/route";

const SESSION_ID = "01J00000000000000000000001";
const identity = {
  userId: "user-1",
  tenantId: "tenant-1",
  email: "a@example.invalid",
  scopes: [],
  deptId: null,
  sessionId: "sess-1",
  mustChangePassword: false,
};

const summary = {
  id: SESSION_ID,
  tenantId: "tenant-1",
  agentId: "01AGENT00000000000000000",
  agentVersion: 3,
  environmentId: "local",
  createdByUserId: "user-1",
  source: "desktop",
  status: "idle",
  stopReason: { type: "end_turn" },
  title: "桌面任务",
  usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 0, tool_calls: 2, runtime_ms: 100 },
  vaultIds: ["vault-secret"],
  resources: [{ id: "res-secret" }],
  metadata: { internal: "secret" },
  lastSeq: 9,
  archivedAt: null,
  createdAt: "2026-12-15T00:00:00.000Z",
  updatedAt: "2026-12-15T00:01:00.000Z",
};

function eventView(seq: number, type: string, event: Record<string, unknown>) {
  return {
    id: `01EVENT0000000000000000${String(seq).padStart(2, "0")}`,
    sessionId: SESSION_ID,
    seq,
    threadId: null,
    type,
    createdAt: "2026-12-15T00:00:00.000Z",
    processedAt: null,
    event: { id: `01EVENT0000000000000000${String(seq).padStart(2, "0")}`, seq, type, created_at: "2026-12-15T00:00:00.000Z", ...event },
  };
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockResolvedValue(identity);
});

describe("GET /api/ma-sessions (own list, whitelist DTO)", () => {
  it("forces cookie identity and projects only public fields", async () => {
    mocks.list.mockResolvedValueOnce({ items: [summary], nextBeforeId: null });
    const res = await listGET(new Request("http://localhost/api/ma-sessions?userId=evil&limit=10"));
    expect(res.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith(
      "tenant-1",
      expect.objectContaining({ userId: "user-1", limit: 10 }),
    );
    const body = await res.json();
    expect(body.code).toBe("00000");
    expect(body.data.items).toHaveLength(1);
    expect(Object.keys(body.data.items[0]).sort()).toEqual(
      ["createdAt", "id", "lastSeq", "source", "status", "title", "updatedAt"].sort(),
    );
    expect(JSON.stringify(body)).not.toContain("vault-secret");
    expect(JSON.stringify(body)).not.toContain("tenant-1");
  });

  it("rejects blank tenant/user without querying the repository", async () => {
    mocks.getSession.mockResolvedValue({ ...identity, tenantId: "  " });
    const res = await listGET(new Request("http://localhost/api/ma-sessions"));
    expect(res.status).toBe(401);
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it("returns 50001 without leaking internal error text", async () => {
    mocks.list.mockRejectedValueOnce(new Error("db exploded secret-detail"));
    const res = await listGET(new Request("http://localhost/api/ma-sessions"));
    expect(res.status).toBe(500);
    const text = await res.text();
    expect(text).toContain("50001");
    expect(text).not.toContain("db exploded secret-detail");
  });
});

describe("GET /api/ma-sessions/:sessionId (own detail)", () => {
  it("returns whitelist DTO for own session", async () => {
    mocks.get.mockResolvedValueOnce({ ...summary, vaultIds: [], resources: [], metadata: {} });
    const res = await detailGET(new Request(`http://localhost/api/ma-sessions/${SESSION_ID}`), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(Object.keys(body.data.session).sort()).toEqual(
      ["createdAt", "id", "lastSeq", "source", "status", "title", "updatedAt"].sort(),
    );
  });

  it("returns 40401 for another user's session and for invalid ids", async () => {
    mocks.get.mockResolvedValueOnce({ ...summary, createdByUserId: "user-2" });
    const other = await detailGET(new Request(`http://localhost/api/ma-sessions/${SESSION_ID}`), {
      params: Promise.resolve({ sessionId: SESSION_ID }),
    });
    expect(other.status).toBe(404);
    expect((await other.json()).error.code).toBe("40401");

    const invalid = await detailGET(new Request("http://localhost/api/ma-sessions/nope"), {
      params: Promise.resolve({ sessionId: "nope" }),
    });
    expect(invalid.status).toBe(404);
    expect(mocks.get).toHaveBeenCalledTimes(1);
  });
});

describe("GET /api/ma-sessions/:sessionId/events (whitelist rows, cursor over raw seq)", () => {
  it("maps only public rows; summaries derive from status, never raw io", async () => {
    mocks.get.mockResolvedValueOnce({ ...summary });
    mocks.listEvents.mockResolvedValueOnce({
      items: [
        eventView(1, "user.message", { content: [{ type: "text", text: "桌面第一轮问题" }] }),
        eventView(2, "agent.thinking", { content: [{ type: "text", text: "SECRET_THINK 内容" }] }),
        eventView(3, "agent.tool_use", {
          id: "01TOOL000000000000000001",
          name: "bash_exec",
          input: { command: "SECRET_CMD" },
        }),
        eventView(4, "agent.tool_result", {
          tool_use_id: "01TOOL000000000000000001",
          is_error: false,
          content: [{ type: "text", text: "SECRET_OUTPUT 全文" }],
        }),
        eventView(5, "agent.mcp_tool_use", {
          id: "01TOOL000000000000000002",
          mcp_server: "srv",
          name: "read_file",
          input: { path: "SECRET_PATH" },
        }),
        eventView(6, "agent.mcp_tool_result", {
          mcp_tool_use_id: "01TOOL000000000000000002",
          is_error: true,
          content: [{ type: "text", text: "SECRET_ERROR 原文" }],
        }),
        eventView(7, "agent.message", { content: [{ type: "text", text: "桌面第一轮回答" }] }),
        eventView(8, "span.model_request_start", { internalNote: "span-secret" }),
        eventView(9, "future.unknown_event", { internalNote: "unknown-secret" }),
      ],
      nextAfterSeq: null,
    });
    const res = await eventsGET(
      new Request(`http://localhost/api/ma-sessions/${SESSION_ID}/events?limit=500`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(res.status).toBe(200);
    const body = await res.json();
    const rows = body.data.items;
    expect(rows.map((r: { kind: string }) => r.kind)).toEqual([
      "user",
      "tool",
      "tool",
      "tool",
      "tool",
      "assistant",
    ]);
    expect(rows[0].text).toBe("桌面第一轮问题");
    expect(rows[1]).toMatchObject({ toolName: "bash_exec", toolStatus: "running" });
    expect(rows[1]).not.toHaveProperty("toolInput");
    expect(rows[2]).toMatchObject({ toolStatus: "done", resultSummary: "状态：完成" });
    expect(rows[3]).toMatchObject({ toolName: "srv/read_file", toolStatus: "running" });
    expect(rows[4]).toMatchObject({ toolStatus: "error", resultSummary: "状态：失败" });
    expect(rows[5].text).toBe("桌面第一轮回答");
    const serialized = JSON.stringify(body);
    for (const secret of ["SECRET_THINK", "SECRET_CMD", "SECRET_PATH", "SECRET_OUTPUT", "SECRET_ERROR", "span-secret", "unknown-secret"]) {
      expect(serialized).not.toContain(secret);
    }
  });

  it("advances cursor over an all-nonpublic page without losing later records", async () => {
    mocks.get.mockResolvedValue({ ...summary });
    mocks.listEvents
      .mockResolvedValueOnce({
        items: [
          eventView(1, "agent.thinking", { content: [{ type: "text", text: "SECRET_THINK" }] }),
          eventView(2, "span.model_request_start", {}),
        ],
        nextAfterSeq: 2,
      })
      .mockResolvedValueOnce({
        items: [eventView(3, "user.message", { content: [{ type: "text", text: "后续问题" }] })],
        nextAfterSeq: null,
      });
    const first = await eventsGET(
      new Request(`http://localhost/api/ma-sessions/${SESSION_ID}/events?after_seq=0&limit=2`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    const firstBody = await first.json();
    expect(firstBody.data.items).toEqual([]);
    expect(firstBody.data.nextAfterSeq).toBe(2);

    const second = await eventsGET(
      new Request(`http://localhost/api/ma-sessions/${SESSION_ID}/events?after_seq=2&limit=2`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    const secondBody = await second.json();
    expect(mocks.listEvents).toHaveBeenLastCalledWith(
      "tenant-1",
      SESSION_ID,
      expect.objectContaining({ afterSeq: 2 }),
    );
    expect(secondBody.data.items).toHaveLength(1);
    expect(secondBody.data.items[0].text).toBe("后续问题");
  });

  it("does not query events for another user's session; rejects bad paging params", async () => {
    mocks.get.mockResolvedValueOnce({ ...summary, createdByUserId: "user-2" });
    const forbidden = await eventsGET(
      new Request(`http://localhost/api/ma-sessions/${SESSION_ID}/events`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(forbidden.status).toBe(404);
    expect(mocks.listEvents).not.toHaveBeenCalled();

    mocks.get.mockResolvedValue({ ...summary });
    const bad = await eventsGET(
      new Request(`http://localhost/api/ma-sessions/${SESSION_ID}/events?after_seq=abc`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(bad.status).toBe(400);
    expect((await bad.json()).error.code).toBe("40001");
    expect(mocks.listEvents).not.toHaveBeenCalled();
  });
});
