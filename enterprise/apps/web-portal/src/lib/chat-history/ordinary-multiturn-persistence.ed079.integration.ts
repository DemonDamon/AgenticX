import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ulid } from "ulid";
import type { ChatMessage } from "@agenticx/core-api";
import {
  applyEd079Env,
  cleanupEd079Run,
  requireEd079DatabaseUrl,
  seedEd079Run,
  type Ed079RunSeed,
} from "./ed079-integration-helper";

type ChatHistoryFacade = typeof import("../chat-history");

function payloadHashFor(messages: ChatMessage[]): string {
  const material = messages
    .map((message) => [message.id, message.role, message.content, message.created_at].join("|"))
    .join("\n");
  return createHash("sha256").update(material).digest("hex");
}

describe("ED-079 storage layer ordinary multiturn persistence (real PostgreSQL)", () => {
  let seed: Ed079RunSeed | undefined;
  let facade: ChatHistoryFacade | undefined;
  const sessionIds: string[] = [];

  beforeAll(async () => {
    const url = requireEd079DatabaseUrl();
    applyEd079Env(url);
    seed = await seedEd079Run(url);
    facade = await import("../chat-history");
  });

  afterAll(async () => {
    try {
      facade?.__resetChatHistoryDbForTests();
    } finally {
      if (seed) {
        try {
          await cleanupEd079Run(seed.pool, seed.tenantId, [seed.userId, seed.otherUserId], sessionIds);
        } finally {
          await seed.pool.end();
        }
      }
    }
  });

  it("persists two ordinary turns, reads them back after pool reset, replays idempotently", async () => {
    expect(seed).toBeDefined();
    expect(facade).toBeDefined();
    const run = seed!;
    const store = facade!;

    const created = await store.createChatSession(run.ctx, { title: "New chat" });
    sessionIds.push(created.id);

    const makeMessage = (
      role: ChatMessage["role"],
      content: string,
      createdAt: string,
    ): ChatMessage => ({
      id: ulid(),
      session_id: created.id,
      tenant_id: run.ctx.tenantId,
      user_id: run.ctx.userId,
      role,
      content,
      ...(role === "assistant" ? { model: "ed079-stub-model" } : {}),
      created_at: createdAt,
    });

    const turn1: ChatMessage[] = [
      makeMessage("user", "ED079 第一轮问题", "2026-12-15T01:00:00.000Z"),
      makeMessage("assistant", "ED079 第一轮回答", "2026-12-15T01:00:01.000Z"),
    ];
    const turn2: ChatMessage[] = [
      makeMessage("user", "ED079 第二轮问题", "2026-12-15T01:00:02.000Z"),
      makeMessage("assistant", "ED079 第二轮回答", "2026-12-15T01:00:03.000Z"),
    ];
    const turn1Operation = { operationId: ulid(), payloadHash: payloadHashFor(turn1) };
    const turn2Operation = { operationId: ulid(), payloadHash: payloadHashFor(turn2) };

    await store.appendChatMessages(run.ctx, created.id, turn1, turn1Operation);
    await store.appendChatMessages(run.ctx, created.id, turn2, turn2Operation);

    // Pool reset proves committed rows are readable over a fresh connection only.
    // It is not a process restart and not a browser reopen.
    store.__resetChatHistoryDbForTests();

    const sessions = await store.listChatSessions(run.ctx);
    const listed = sessions.find((session) => session.id === created.id);
    expect(listed).toBeDefined();
    expect(listed!.message_count).toBe(4);

    const messages = await store.getChatSessionMessages(run.ctx, created.id);
    expect(messages).toHaveLength(4);
    expect(messages.map((message) => message.role)).toEqual([
      "user",
      "assistant",
      "user",
      "assistant",
    ]);
    expect(messages.map((message) => message.content)).toEqual([
      "ED079 第一轮问题",
      "ED079 第一轮回答",
      "ED079 第二轮问题",
      "ED079 第二轮回答",
    ]);
    const createdAts = messages.map((message) => message.created_at);
    expect(createdAts).toEqual([...createdAts].sort());
    expect(new Set(createdAts).size).toBe(4);

    await store.appendChatMessages(run.ctx, created.id, turn2, turn2Operation);
    const afterReplay = await store.getChatSessionMessages(run.ctx, created.id);
    expect(afterReplay).toHaveLength(4);
    expect(new Set(afterReplay.map((message) => message.id))).toEqual(
      new Set(messages.map((message) => message.id)),
    );

    await expect(
      store.getChatSessionMessages(run.otherCtx, created.id),
    ).rejects.toBeInstanceOf(store.ChatHistoryNotFoundError);
    const otherSessions = await store.listChatSessions(run.otherCtx);
    expect(otherSessions.some((session) => session.id === created.id)).toBe(false);
  });
});
