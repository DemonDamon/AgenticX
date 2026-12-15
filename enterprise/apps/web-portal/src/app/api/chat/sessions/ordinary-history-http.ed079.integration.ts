import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ulid } from "ulid";
import type { ChatMessage, ChatSession } from "@agenticx/core-api";
import {
  applyEd079Env,
  cleanupEd079Run,
  requireEd079DatabaseUrl,
  seedEd079Run,
  type Ed079RunSeed,
} from "../../../../lib/chat-history/ed079-integration-helper";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
}));

vi.mock("../../../../lib/session", () => ({
  getSessionFromCookies: mocks.getSession,
  passwordChangeRequiredResponse: vi.fn(),
}));

import { GET as listSessionsGET, POST as createSessionPOST } from "./route";
import {
  GET as getMessagesGET,
  POST as appendMessagesPOST,
} from "./[sessionId]/messages/route";

function payloadHashFor(messages: ChatMessage[]): string {
  const material = messages
    .map((message) => [message.id, message.role, message.content, message.created_at].join("|"))
    .join("\n");
  return createHash("sha256").update(material).digest("hex");
}

describe("ED-079 HTTP layer ordinary multiturn history (real PostgreSQL)", () => {
  let seed: Ed079RunSeed | undefined;
  const sessionIds: string[] = [];

  beforeAll(async () => {
    const url = requireEd079DatabaseUrl();
    applyEd079Env(url);
    seed = await seedEd079Run(url);
    mocks.getSession.mockResolvedValue({
      tenantId: seed.tenantId,
      userId: seed.userId,
      mustChangePassword: false,
    });
  });

  afterAll(async () => {
    if (!seed) return;
    try {
      const facade = await import("../../../../lib/chat-history");
      facade.__resetChatHistoryDbForTests();
    } finally {
      try {
        await cleanupEd079Run(seed.pool, seed.tenantId, [seed.userId, seed.otherUserId], sessionIds);
      } finally {
        await seed.pool.end();
      }
    }
  });

  it("creates a session over HTTP, appends two turns, lists and reads them back, hides from other user", async () => {
    expect(seed).toBeDefined();
    const run = seed!;

    const createRes = await createSessionPOST(
      new Request("http://localhost/api/chat/sessions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ title: "New chat" }),
      }),
    );
    expect(createRes.status).toBe(200);
    const createBody = (await createRes.json()) as {
      code?: string;
      data?: { session?: ChatSession };
    };
    expect(createBody.code).toBe("00000");
    const sessionId = createBody.data?.session?.id ?? "";
    expect(sessionId).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    sessionIds.push(sessionId);

    const makeMessage = (
      role: ChatMessage["role"],
      content: string,
      createdAt: string,
    ): ChatMessage => ({
      id: ulid(),
      session_id: sessionId,
      tenant_id: run.ctx.tenantId,
      user_id: run.ctx.userId,
      role,
      content,
      ...(role === "assistant" ? { model: "ed079-stub-model" } : {}),
      created_at: createdAt,
    });
    const turn1: ChatMessage[] = [
      makeMessage("user", "ED079 HTTP 第一轮问题", "2026-12-15T01:00:00.000Z"),
      makeMessage("assistant", "ED079 HTTP 第一轮回答", "2026-12-15T01:00:01.000Z"),
    ];
    const turn2: ChatMessage[] = [
      makeMessage("user", "ED079 HTTP 第二轮问题", "2026-12-15T01:00:02.000Z"),
      makeMessage("assistant", "ED079 HTTP 第二轮回答", "2026-12-15T01:00:03.000Z"),
    ];

    for (const turn of [turn1, turn2]) {
      const res = await appendMessagesPOST(
        new Request(`http://localhost/api/chat/sessions/${sessionId}/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            messages: turn,
            replace_all: false,
            operation_id: ulid(),
            payload_hash: payloadHashFor(turn),
          }),
        }),
        { params: Promise.resolve({ sessionId }) },
      );
      expect(res.status).toBe(200);
      const body = (await res.json()) as { code?: string };
      expect(body.code).toBe("00000");
    }

    const listRes = await listSessionsGET(
      new Request("http://localhost/api/chat/sessions?limit=40"),
    );
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as {
      data?: { sessions?: ChatSession[]; next_cursor?: string | null };
    };
    const listed = listBody.data?.sessions?.find((session) => session.id === sessionId);
    expect(listed).toBeDefined();
    expect(listed!.message_count).toBe(4);

    const messagesRes = await getMessagesGET(
      new Request(`http://localhost/api/chat/sessions/${sessionId}/messages`),
      { params: Promise.resolve({ sessionId }) },
    );
    expect(messagesRes.status).toBe(200);
    const messagesBody = (await messagesRes.json()) as { data?: { messages?: ChatMessage[] } };
    expect(messagesBody.data?.messages?.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(messagesBody.data?.messages?.map((message) => message.content)).toEqual([
      "ED079 HTTP 第一轮问题",
      "ED079 HTTP 第一轮回答",
      "ED079 HTTP 第二轮问题",
      "ED079 HTTP 第二轮回答",
    ]);

    mocks.getSession.mockResolvedValue({
      tenantId: run.otherCtx.tenantId,
      userId: run.otherCtx.userId,
      mustChangePassword: false,
    });
    const forbiddenRes = await getMessagesGET(
      new Request(`http://localhost/api/chat/sessions/${sessionId}/messages`),
      { params: Promise.resolve({ sessionId }) },
    );
    expect(forbiddenRes.status).toBe(404);
    const forbiddenBody = (await forbiddenRes.json()) as {
      error?: { code?: string; message?: string };
    };
    expect(forbiddenBody.error?.code).toBe("40401");

    mocks.getSession.mockResolvedValue({
      tenantId: run.ctx.tenantId,
      userId: run.ctx.userId,
      mustChangePassword: false,
    });
    const rereadRes = await getMessagesGET(
      new Request(`http://localhost/api/chat/sessions/${sessionId}/messages`),
      { params: Promise.resolve({ sessionId }) },
    );
    expect(rereadRes.status).toBe(200);
    const rereadBody = (await rereadRes.json()) as { data?: { messages?: ChatMessage[] } };
    expect(rereadBody.data?.messages).toHaveLength(4);
  });
});
