import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { ulid } from "ulid";
import type { ChatMessage } from "@agenticx/core-api";
import type { ChatChunk as SdkChatChunk, ChatClient as SdkChatClient, ChatRequest as SdkChatRequest, SendMessageResult as SdkSendMessageResult } from "@agenticx/sdk-ts";
import {
  applyEd079Env,
  cleanupEd079Run,
  requireEd079DatabaseUrl,
  seedEd079Run,
  type Ed079RunSeed,
} from "./ed079-integration-helper";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
}));

vi.mock("../session", () => ({
  getSessionFromCookies: mocks.getSession,
  passwordChangeRequiredResponse: vi.fn(),
}));

import { useChatStore } from "@agenticx/feature-chat/src/store";
import {
  GET as listSessionsGET,
  POST as createSessionPOST,
} from "../../app/api/chat/sessions/route";
import {
  DELETE as deleteSessionDELETE,
  GET as getSessionGET,
  PATCH as patchSessionPATCH,
} from "../../app/api/chat/sessions/[sessionId]/route";
import {
  GET as getMessagesGET,
  POST as appendMessagesPOST,
} from "../../app/api/chat/sessions/[sessionId]/messages/route";

class RecordingChatClient implements SdkChatClient {
  public readonly requests: SdkChatRequest[] = [];
  private readonly replyByRequestId = new Map<string, string>();

  public constructor(private readonly replies: string[]) {}

  public async sendMessage(request: SdkChatRequest): Promise<SdkSendMessageResult> {
    this.requests.push(request);
    const requestId = `ed079-req-${this.requests.length}`;
    this.replyByRequestId.set(requestId, this.replies[this.requests.length - 1] ?? "reply");
    return { requestId, traceId: ulid() };
  }

  public async *stream(requestId: string): AsyncIterable<SdkChatChunk> {
    yield { requestId, done: false, delta: this.replyByRequestId.get(requestId) ?? "" };
    yield { requestId, done: true };
  }

  public async cancel(): Promise<void> {}
}

function resetChatStoreToFreshClient(): void {
  useChatStore.setState({
    sessions: [],
    activeSessionId: null,
    messages: [],
    hydrated: false,
    historyLoading: false,
    historyListLoaded: false,
    historyNextCursor: null,
    historyLoadingMore: false,
    historyLoadMoreError: null,
    historyPrincipal: null,
    historyError: null,
    sessionMessagesLoading: false,
    status: "idle",
    activeModel: "mock-model-v1",
    activeRequestId: null,
    errorMessage: null,
    sessionTokens: {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      lastInputTokens: 0,
      lastOutputTokens: 0,
      lastUpdatedAt: null,
    },
    sessionTokensBySessionId: {},
    draftSessionId: null,
    responseVersionsByUserMessageId: {},
    pendingMessages: [],
    streamingSessionId: null,
    streamStateBySessionId: {},
  });
}

describe("ED-079 real client chain ordinary multiturn reopen and continue (real PostgreSQL)", () => {
  let seed: Ed079RunSeed | undefined;
  let originalFetch: typeof fetch | undefined;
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

    originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const rawUrl =
        typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const url = new URL(rawUrl, "http://localhost");
      const method = (
        init?.method ?? (input instanceof Request ? input.method : "GET")
      ).toUpperCase();
      const bodyText = init?.body
        ? String(init.body)
        : input instanceof Request
          ? await input.clone().text()
          : undefined;
      const headers = new Headers(
        init?.headers ?? (input instanceof Request ? input.headers : undefined),
      );
      const request = new Request(url, {
        method,
        headers,
        body: method === "GET" || method === "DELETE" ? undefined : bodyText || undefined,
      });
      const path = url.pathname;
      const messagesMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)\/messages$/);
      const sessionMatch = path.match(/^\/api\/chat\/sessions\/([^/]+)$/);
      if (path === "/api/chat/sessions") {
        return method === "GET" ? listSessionsGET(request) : createSessionPOST(request);
      }
      if (messagesMatch) {
        const sessionId = decodeURIComponent(messagesMatch[1]!);
        const params = Promise.resolve({ sessionId });
        return method === "GET"
          ? getMessagesGET(request, { params })
          : appendMessagesPOST(request, { params });
      }
      if (sessionMatch) {
        const sessionId = decodeURIComponent(sessionMatch[1]!);
        const params = Promise.resolve({ sessionId });
        if (method === "GET") return getSessionGET(request, { params });
        if (method === "PATCH") return patchSessionPATCH(request, { params });
        return deleteSessionDELETE(request, { params });
      }
      return Response.json({ error: { code: "40401", message: "not found" } }, { status: 404 });
    }) as typeof fetch;
  });

  afterAll(async () => {
    if (originalFetch) {
      globalThis.fetch = originalFetch;
    }
    if (!seed) return;
    try {
      const facade = await import("../chat-history");
      facade.__resetChatHistoryDbForTests();
    } finally {
      try {
        await cleanupEd079Run(seed.pool, seed.tenantId, [seed.userId, seed.otherUserId], sessionIds);
      } finally {
        await seed.pool.end();
      }
    }
  });

  async function pollMessages(sessionId: string, expectedCount: number): Promise<ChatMessage[]> {
    let latest: ChatMessage[] = [];
    await vi.waitFor(
      async () => {
        const res = await fetch(`http://localhost/api/chat/sessions/${sessionId}/messages`);
        expect(res.status).toBe(200);
        const body = (await res.json()) as { data?: { messages?: ChatMessage[] } };
        latest = body.data?.messages ?? [];
        expect(latest).toHaveLength(expectedCount);
      },
      { timeout: 15000, interval: 100 },
    );
    return latest;
  }

  it("sends two turns, reloads as a fresh client, reopens from history, continues with context in one session", async () => {
    expect(seed).toBeDefined();
    const run = seed!;
    const client = new RecordingChatClient([
      "ED079 客户端第一轮回答",
      "ED079 客户端第二轮回答",
      "ED079 客户端第三轮回答",
    ]);
    const state = () => useChatStore.getState();

    resetChatStoreToFreshClient();
    await state().hydrateSessions();
    expect(state().hydrated).toBe(true);
    expect(state().sessions).toHaveLength(0);

    await state().sendMessage(client, {
      content: "ED079 客户端第一轮问题",
      tenantId: run.ctx.tenantId,
      userId: run.ctx.userId,
    });
    const sessionId = state().activeSessionId ?? "";
    expect(sessionId).toMatch(/^[0-7][0-9A-HJKMNP-TV-Z]{25}$/);
    sessionIds.push(sessionId);
    const afterTurn1 = await pollMessages(sessionId, 2);
    expect(afterTurn1.map((message) => message.content)).toEqual([
      "ED079 客户端第一轮问题",
      "ED079 客户端第一轮回答",
    ]);

    await state().sendMessage(client, {
      content: "ED079 客户端第二轮问题",
      tenantId: run.ctx.tenantId,
      userId: run.ctx.userId,
    });
    const afterTurn2 = await pollMessages(sessionId, 4);
    expect(afterTurn2.map((message) => message.content)).toEqual([
      "ED079 客户端第一轮问题",
      "ED079 客户端第一轮回答",
      "ED079 客户端第二轮问题",
      "ED079 客户端第二轮回答",
    ]);

    // Fresh-client reload: in-memory state reset only, not a process restart.
    resetChatStoreToFreshClient();
    await state().hydrateSessions();
    expect(state().sessions.some((session) => session.id === sessionId)).toBe(true);

    await state().switchSession(sessionId);
    expect(state().activeSessionId).toBe(sessionId);
    const reopened = state().messages.filter((message) => message.session_id === sessionId);
    expect(reopened.map((message) => message.content)).toEqual([
      "ED079 客户端第一轮问题",
      "ED079 客户端第一轮回答",
      "ED079 客户端第二轮问题",
      "ED079 客户端第二轮回答",
    ]);

    await state().sendMessage(client, {
      content: "ED079 客户端第三轮问题",
      tenantId: run.ctx.tenantId,
      userId: run.ctx.userId,
    });
    expect(client.requests).toHaveLength(3);
    expect(client.requests[2]!.sessionId).toBe(sessionId);
    expect(client.requests[2]!.messages.map((message) => String(message.content))).toEqual([
      "ED079 客户端第一轮问题",
      "ED079 客户端第一轮回答",
      "ED079 客户端第二轮问题",
      "ED079 客户端第二轮回答",
      "ED079 客户端第三轮问题",
    ]);

    const afterTurn3 = await pollMessages(sessionId, 6);
    expect(afterTurn3.map((message) => message.content)).toEqual([
      "ED079 客户端第一轮问题",
      "ED079 客户端第一轮回答",
      "ED079 客户端第二轮问题",
      "ED079 客户端第二轮回答",
      "ED079 客户端第三轮问题",
      "ED079 客户端第三轮回答",
    ]);
    expect(new Set(afterTurn3.map((message) => message.session_id))).toEqual(new Set([sessionId]));

    const listRes = await fetch("http://localhost/api/chat/sessions?limit=40");
    expect(listRes.status).toBe(200);
    const listBody = (await listRes.json()) as { data?: { sessions?: { id: string }[] } };
    expect(listBody.data?.sessions?.map((session) => session.id)).toEqual([sessionId]);
  });
});
