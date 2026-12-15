import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  get: vi.fn(),
  resolveConfig: vi.fn(),
  stream: vi.fn(),
}));

vi.mock("../../../../lib/session", () => ({
  getSessionFromCookies: mocks.getSession,
}));

vi.mock("@agenticx/iam-core", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@agenticx/iam-core")>();
  return { ...actual, getMaSession: mocks.get };
});

vi.mock("../../../../lib/collab-room/ma-runtime-client", () => ({
  resolveMaRuntimeConfig: mocks.resolveConfig,
  streamMaEvents: mocks.stream,
}));

import { GET } from "../[sessionId]/events/stream/route";

const SESSION_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const identity = {
  userId: "user-1",
  tenantId: "tenant-1",
  email: "a@example.invalid",
  scopes: [],
  deptId: null,
  sessionId: "sess-1",
  mustChangePassword: false,
};
const configMarker = "fixture-runtime-only";
const config = { baseUrl: "http://runtime.invalid", serviceToken: configMarker, replyTimeoutMs: 1000 };
const ownDetail = { id: SESSION_ID, tenantId: "tenant-1", createdByUserId: "user-1" };

function wire(seq: number, type: string, extra: Record<string, unknown> = {}) {
  return {
    id: `01WIRE0000000000000000${String(seq).padStart(2, "0")}`,
    seq,
    type,
    created_at: "2026-12-15T00:00:00.000Z",
    ...extra,
  };
}

const HAPPY_WIRES = [
  wire(1, "user.message", { content: [{ type: "text", text: "托管第一问" }] }),
  wire(2, "agent.thinking", { content: [{ type: "text", text: "SECRET_THINK" }] }),
  wire(3, "agent.tool_use", {
    id: "01TOOL000000000000000001",
    name: "bash_exec",
    input: { command: "SECRET_CMD" },
  }),
  wire(4, "agent.tool_result", {
    tool_use_id: "01TOOL000000000000000001",
    is_error: false,
    content: [{ type: "text", text: "SECRET_OUTPUT" }],
  }),
  wire(5, "agent.message", { content: [{ type: "text", text: "托管第一答" }] }),
  wire(6, "session.status_idle", {}),
];

function parseFrames(text: string) {
  return text
    .split("\n\n")
    .filter((chunk) => chunk.trim().length > 0)
    .map((chunk) => {
      const line = chunk.split("\n").find((l) => l.startsWith("data:"));
      return JSON.parse(line!.slice("data:".length).trim()) as Record<string, unknown>;
    });
}

beforeEach(() => {
  vi.resetAllMocks();
  mocks.getSession.mockResolvedValue(identity);
  mocks.get.mockResolvedValue(ownDetail);
  mocks.resolveConfig.mockReturnValue(config);
});

describe("GET /api/ma-sessions/:sessionId/events/stream", () => {
  it("forwards only whitelist DTO frames in order, without thinking/raw io or the service token", async () => {
    let captured: { afterSeq?: number; signal?: AbortSignal } = {};
    mocks.stream.mockImplementation(async function* (_config: unknown, _id: string, opts: { afterSeq: number; signal: AbortSignal }) {
      captured = opts;
      for (const w of HAPPY_WIRES) yield w;
    });
    const res = await GET(
      new Request(`http://localhost/api/ma-sessions/${SESSION_ID}/events/stream?after_seq=0`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    const text = await res.text();
    const frames = parseFrames(text);
    expect(frames.map((f) => f.kind)).toEqual(["user", "tool", "tool", "assistant", "status"]);
    expect(frames[0].text).toBe("托管第一问");
    expect(frames[1]).toMatchObject({ toolName: "bash_exec", toolStatus: "running" });
    expect(frames[2]).toMatchObject({ toolStatus: "done", resultSummary: "状态：完成" });
    expect(frames[4]).toMatchObject({ text: "session.status_idle" });
    for (const secret of ["SECRET_THINK", "SECRET_CMD", "SECRET_OUTPUT", configMarker]) {
      expect(text).not.toContain(secret);
    }
    expect(captured.afterSeq).toBe(0);
    expect(captured.signal).toBeInstanceOf(AbortSignal);
  });

  it("returns 40401 for another user's session without subscribing upstream", async () => {
    mocks.get.mockResolvedValueOnce({ ...ownDetail, createdByUserId: "user-2" });
    const res = await GET(
      new Request(`http://localhost/api/ma-sessions/${SESSION_ID}/events/stream`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(res.status).toBe(404);
    expect((await res.json()).error.code).toBe("40401");
    expect(mocks.stream).not.toHaveBeenCalled();
  });

  it("returns 40101 for blank identity without querying or subscribing; 50001 when runtime disabled", async () => {
    mocks.getSession.mockResolvedValueOnce({ ...identity, tenantId: "  " });
    const blank = await GET(
      new Request(`http://localhost/api/ma-sessions/${SESSION_ID}/events/stream`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(blank.status).toBe(401);
    expect(mocks.get).not.toHaveBeenCalled();
    expect(mocks.stream).not.toHaveBeenCalled();

    mocks.resolveConfig.mockReturnValueOnce(null);
    const disabled = await GET(
      new Request(`http://localhost/api/ma-sessions/${SESSION_ID}/events/stream`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(disabled.status).toBe(500);
    expect((await disabled.json()).error.code).toBe("50001");
    expect(mocks.stream).not.toHaveBeenCalled();
  });

  it("rejects bad after_seq with 40001 and propagates request abort upstream", async () => {
    const bad = await GET(
      new Request(`http://localhost/api/ma-sessions/${SESSION_ID}/events/stream?after_seq=abc`),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(bad.status).toBe(400);
    expect(mocks.stream).not.toHaveBeenCalled();

    let capturedSignal: AbortSignal | undefined;
    mocks.stream.mockImplementation(async function* (_c: unknown, _id: string, opts: { signal: AbortSignal }) {
      capturedSignal = opts.signal;
      yield HAPPY_WIRES[0]!;
      await new Promise<void>((resolve) => {
        opts.signal.addEventListener("abort", () => resolve(), { once: true });
      });
    });
    const controller = new AbortController();
    const res = await GET(
      new Request(`http://localhost/api/ma-sessions/${SESSION_ID}/events/stream`, {
        signal: controller.signal,
      }),
      { params: Promise.resolve({ sessionId: SESSION_ID }) },
    );
    expect(res.status).toBe(200);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(capturedSignal).toBeDefined();
    controller.abort();
    expect(capturedSignal!.aborted).toBe(true);
    await res.text();
  });
});
