import { describe, expect, it } from "vitest";
import { ulid } from "ulid";
import { mapMessage, SqlChatHistoryStore, type SqlClient, type SqlResult } from "./sql-store";
import { ChatHistoryConflictError } from "./types";

type Row = Record<string, unknown>;

function createFakeClient(): SqlClient & {
  sessions: Map<string, Row>;
  messages: Map<string, Row>;
  operations: Map<string, Row>;
} {
  const sessions = new Map<string, Row>();
  const messages = new Map<string, Row>();
  const operations = new Map<string, Row>();

  const client: SqlClient & {
    sessions: Map<string, Row>;
    messages: Map<string, Row>;
    operations: Map<string, Row>;
  } = {
    sessions,
    messages,
    operations,
    async query(statement: string, params: unknown[] = []): Promise<SqlResult> {
      const sql = statement.replace(/\s+/g, " ").trim().toLowerCase();

      if (sql.startsWith("select * from chat_sessions")) {
        const id = String(params[0] ?? "");
        const tenantId = String(params[1] ?? "");
        const userId = String(params[2] ?? "");
        const row = sessions.get(id);
        if (
          row &&
          row.tenant_id === tenantId &&
          row.user_id === userId &&
          row.deleted_at == null
        ) {
          return { rows: [row], rowCount: 1 };
        }
        return { rows: [], rowCount: 0 };
      }

      if (sql.includes("from chat_history_operations") && sql.includes("where operation_id")) {
        const operationId = String(params[0] ?? "");
        const row = operations.get(operationId);
        return row ? { rows: [row], rowCount: 1 } : { rows: [], rowCount: 0 };
      }

      if (sql.startsWith("select metadata from chat_messages")) {
        const id = String(params[0] ?? "");
        const row = messages.get(id);
        return row ? { rows: [{ metadata: row.metadata }], rowCount: 1 } : { rows: [], rowCount: 0 };
      }

      if (sql.startsWith("select * from chat_messages") && sql.includes("where id")) {
        const id = String(params[0] ?? "");
        const row = messages.get(id);
        return row ? { rows: [row], rowCount: 1 } : { rows: [], rowCount: 0 };
      }

      if (sql.startsWith("insert into chat_messages")) {
        // values: id, session, tenant, user, role, content, model, status, metadata, created, updated
        for (let i = 0; i + 10 < params.length; i += 11) {
          const id = String(params[i]);
          messages.set(id, {
            id,
            session_id: params[i + 1],
            tenant_id: params[i + 2],
            user_id: params[i + 3],
            role: params[i + 4],
            content: params[i + 5],
            model: params[i + 6],
            status: params[i + 7],
            metadata: params[i + 8],
            created_at: params[i + 9],
            updated_at: params[i + 10],
          });
        }
        return { rows: [], rowCount: params.length / 11 };
      }

      if (sql.startsWith("insert into chat_history_operations")) {
        const [operationId, tenantId, userId, sessionId, payloadHash, createdAt] = params;
        operations.set(String(operationId), {
          operation_id: operationId,
          tenant_id: tenantId,
          user_id: userId,
          session_id: sessionId,
          payload_hash: payloadHash,
          created_at: createdAt,
        });
        return { rows: [], rowCount: 1 };
      }

      if (sql.startsWith("select id, metadata from chat_messages")) {
        const [sessionId, tenantId, userId] = params as string[];
        const rows = [...messages.values()]
          .filter((row) => row.session_id === sessionId && row.tenant_id === tenantId && row.user_id === userId)
          .map((row) => ({ id: row.id, metadata: row.metadata }));
        return { rows, rowCount: rows.length };
      }

      if (sql.startsWith("delete from chat_messages")) {
        const [sessionId, tenantId, userId] = params as string[];
        let removed = 0;
        for (const [id, row] of [...messages.entries()]) {
          if (row.session_id === sessionId && row.tenant_id === tenantId && row.user_id === userId) {
            messages.delete(id);
            removed += 1;
          }
        }
        return { rows: [], rowCount: removed };
      }

      if (sql.includes("from chat_messages") && sql.includes("count(")) {
        const [sessionId, tenantId, userId] = params as string[];
        const rows = [...messages.values()].filter(
          (row) =>
            row.session_id === sessionId &&
            row.tenant_id === tenantId &&
            row.user_id === userId,
        );
        const last = rows.reduce<Date | null>((max, row) => {
          const at = row.created_at instanceof Date ? row.created_at : new Date(String(row.created_at));
          if (!max || at > max) return at;
          return max;
        }, null);
        return {
          rows: [{ message_count: rows.length, last_message_at: last }],
          rowCount: 1,
        };
      }

      if (sql.startsWith("update chat_sessions set title")) {
        const [title, messageCount, lastMessageAt, updatedAt, id, tenantId, userId] = params;
        const row = sessions.get(String(id));
        if (!row || row.tenant_id !== tenantId || row.user_id !== userId) {
          return { rows: [], rowCount: 0 };
        }
        row.title = title;
        row.message_count = messageCount;
        row.last_message_at = lastMessageAt;
        row.updated_at = updatedAt;
        return { rows: [], rowCount: 1 };
      }

      if (sql.startsWith("update chat_messages")) {
        // content, model, metadata, updated_at, id, session_id, tenant_id, user_id
        const [content, model, metadata, updatedAt, id, sessionId, tenantId, userId] = params;
        const row = messages.get(String(id));
        if (
          !row ||
          row.session_id !== sessionId ||
          row.tenant_id !== tenantId ||
          row.user_id !== userId
        ) {
          return { rows: [], rowCount: 0 };
        }
        row.content = content;
        row.model = model;
        row.metadata = metadata;
        row.updated_at = updatedAt;
        return { rows: [], rowCount: 1 };
      }

      if (sql.includes("to_regclass") || sql.includes("information_schema.tables")) {
        return { rows: [{ present: false }], rowCount: 1 };
      }

      throw new Error(`unhandled sql in fake client: ${statement}`);
    },
    async transaction(callback) {
      return callback(client);
    },
    close() {},
  };
  return client;
}

function seedSession(client: ReturnType<typeof createFakeClient>, sessionId: string) {
  client.sessions.set(sessionId, {
    id: sessionId,
    tenant_id: "01TENANTAAAAAAAAAAAAAAAAAA",
    user_id: "01USERAAAAAAAAAAAAAAAAAAAA",
    title: "New chat",
    active_model: null,
    message_count: 0,
    last_message_at: null,
    deleted_at: null,
    created_at: new Date("2026-07-30T00:00:00.000Z"),
    updated_at: new Date("2026-07-30T00:00:00.000Z"),
  });
}

describe.each(["postgresql", "mysql"] as const)("append idempotency (%s)", (dialect) => {
  it("same operation_id inserts once and keeps COUNT correct (AC-2)", async () => {
    const client = createFakeClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const sessionId = ulid();
    seedSession(client, sessionId);
    const userId = ulid();
    const assistantId = ulid();
    const operationId = ulid();
    const payloadHash = "a".repeat(64);
    const messages = [
      {
        id: userId,
        session_id: sessionId,
        tenant_id: "01TENANTAAAAAAAAAAAAAAAAAA",
        user_id: "01USERAAAAAAAAAAAAAAAAAAAA",
        role: "user" as const,
        content: "hi",
        created_at: "2026-07-30T00:00:00.000Z",
      },
      {
        id: assistantId,
        session_id: sessionId,
        tenant_id: "01TENANTAAAAAAAAAAAAAAAAAA",
        user_id: "01USERAAAAAAAAAAAAAAAAAAAA",
        role: "assistant" as const,
        content: "hello",
        created_at: "2026-07-30T00:00:01.000Z",
      },
    ];

    await store.appendChatMessages(
      { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" },
      sessionId,
      messages,
      { operationId, payloadHash },
    );
    await store.appendChatMessages(
      { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" },
      sessionId,
      messages,
      { operationId, payloadHash },
    );

    expect(client.messages.size).toBe(2);
    expect(client.operations.size).toBe(1);
    expect(client.sessions.get(sessionId)?.message_count).toBe(2);
  });

  it("same message id same payload replays; owned content/metadata checkpoint upserts (AC-3)", async () => {
    const client = createFakeClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const sessionId = ulid();
    seedSession(client, sessionId);
    const messageId = ulid();
    const base = {
      id: messageId,
      session_id: sessionId,
      tenant_id: "01TENANTAAAAAAAAAAAAAAAAAA",
      user_id: "01USERAAAAAAAAAAAAAAAAAAAA",
      role: "assistant" as const,
      content: "",
      created_at: "2026-07-30T00:00:00.000Z",
      deep_research: {
        runId: "pending",
        status: "running" as const,
        events: [] as Array<{ type: "run_started"; runId: string }>,
      },
    };
    await store.appendChatMessages(
      { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" },
      sessionId,
      [base],
    );
    await store.appendChatMessages(
      { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" },
      sessionId,
      [base],
    );
    expect(client.messages.size).toBe(1);

    // Mid-run checkpoint: richer deep_research + grown content must update, not 409.
    await store.appendChatMessages(
      { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" },
      sessionId,
      [
        {
          ...base,
          content: "partial",
          deep_research: {
            runId: "run-1",
            status: "running",
            events: [{ type: "run_started", runId: "run-1" }],
          },
        },
      ],
    );
    expect(client.messages.size).toBe(1);
    expect(client.messages.get(messageId)?.content).toBe("partial");
    const meta = JSON.parse(String(client.messages.get(messageId)?.metadata ?? "{}")) as {
      deep_research?: { runId?: string; events?: unknown[] };
    };
    expect(meta.deep_research?.runId).toBe("run-1");
    expect(meta.deep_research?.events).toHaveLength(1);

    // Cross-session id reuse is still a hard conflict.
    const otherSession = ulid();
    seedSession(client, otherSession);
    await expect(
      store.appendChatMessages(
        { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" },
        otherSession,
        [{ ...base, session_id: otherSession, content: "hijack" }],
      ),
    ).rejects.toBeInstanceOf(ChatHistoryConflictError);
  });

  it("rejects invalid message id (AC-4)", async () => {
    const client = createFakeClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const sessionId = ulid();
    seedSession(client, sessionId);
    await expect(
      store.appendChatMessages(
        { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" },
        sessionId,
        [
          {
            id: "not-a-ulid",
            session_id: sessionId,
            tenant_id: "01TENANTAAAAAAAAAAAAAAAAAA",
            user_id: "01USERAAAAAAAAAAAAAAAAAAAA",
            role: "user",
            content: "x",
            created_at: "2026-07-30T00:00:00.000Z",
          },
        ],
      ),
    ).rejects.toThrow(/valid ULID/);
    expect(client.messages.size).toBe(0);
  });

  it("continues an interrupted answer in place without accepting prefix edits or stale snapshots", async () => {
    const client = createFakeClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const sessionId = ulid();
    seedSession(client, sessionId);
    const ctx = { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" };
    const message = {
      id: ulid(),
      session_id: sessionId,
      tenant_id: ctx.tenantId,
      user_id: ctx.userId,
      role: "assistant" as const,
      content: "first\n\nnetwork error",
      model: "m",
      created_at: "2026-07-30T00:00:00.000Z",
      interruption: { reason: "failed" as const, contentLength: 5 },
    };
    await store.appendChatMessages(ctx, sessionId, [message]);
    await expect(store.appendChatMessages(ctx, sessionId, [{ ...message, content: "replaced" }])).rejects.toBeInstanceOf(ChatHistoryConflictError);
    const continued = { ...message, content: "first second", interruption: undefined };
    await store.appendChatMessages(ctx, sessionId, [continued]);
    const continuedRow = mapMessage(client.messages.get(message.id)!);
    expect(continuedRow).toMatchObject({ id: message.id, content: "first second" });
    expect(continuedRow.interruption).toBeUndefined();
    expect(client.messages.size).toBe(1);
    await expect(store.appendChatMessages(ctx, sessionId, [message])).rejects.toBeInstanceOf(ChatHistoryConflictError);
    await expect(store.appendChatMessages(ctx, sessionId, [{ ...continued, content: "arbitrary rewrite" }])).rejects.toBeInstanceOf(ChatHistoryConflictError);
  });

  it("advances ordinary checkpoints, survives reload, and clears recovery on completion", async () => {
    const client = createFakeClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const sessionId = ulid();
    seedSession(client, sessionId);
    const ctx = { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" };
    const first = {
      id: ulid(),
      session_id: sessionId,
      tenant_id: ctx.tenantId,
      user_id: ctx.userId,
      role: "assistant" as const,
      content: "partial",
      model: "m",
      created_at: "2026-07-30T00:00:00.000Z",
      interruption: { reason: "disconnected" as const, contentLength: 7 },
    };
    await store.appendChatMessages(ctx, sessionId, [first]);
    const next = { ...first, content: "partial answer", interruption: { ...first.interruption, contentLength: 14 } };
    await store.appendChatMessages(ctx, sessionId, [next]);
    expect(mapMessage(client.messages.get(first.id)!)).toMatchObject(next);
    await expect(store.appendChatMessages(ctx, sessionId, [first])).rejects.toBeInstanceOf(ChatHistoryConflictError);
    await store.appendChatMessages(ctx, sessionId, [{ ...next, interruption: undefined }]);
    expect(mapMessage(client.messages.get(first.id)!).interruption).toBeUndefined();
    await expect(store.appendChatMessages(ctx, sessionId, [next])).rejects.toBeInstanceOf(ChatHistoryConflictError);
    expect(client.messages.size).toBe(1);
  });

  it("same operation_id different hash → conflict", async () => {
    const client = createFakeClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const sessionId = ulid();
    seedSession(client, sessionId);
    const operationId = ulid();
    const message = {
      id: ulid(),
      session_id: sessionId,
      tenant_id: "01TENANTAAAAAAAAAAAAAAAAAA",
      user_id: "01USERAAAAAAAAAAAAAAAAAAAA",
      role: "user" as const,
      content: "x",
      created_at: "2026-07-30T00:00:00.000Z",
    };
    await store.appendChatMessages(
      { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" },
      sessionId,
      [message],
      { operationId, payloadHash: "a".repeat(64) },
    );
    await expect(
      store.appendChatMessages(
        { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" },
        sessionId,
        [{ ...message, content: "y" }],
        { operationId, payloadHash: "b".repeat(64) },
      ),
    ).rejects.toBeInstanceOf(ChatHistoryConflictError);
  });

  it("source marker survives append and replace_all roundtrip", async () => {
    const client = createFakeClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const sessionId = ulid();
    seedSession(client, sessionId);
    const ctx = { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" };
    const userId = ulid();
    const rowOf = (id: string) => client.messages.get(id)!;
    const metaOf = (id: string) =>
      JSON.parse(String(rowOf(id).metadata ?? "{}")) as Record<string, unknown>;

    // 1) append with marker, read back via mapMessage.
    await store.appendChatMessages(ctx, sessionId, [
      {
        id: userId,
        session_id: sessionId,
        tenant_id: ctx.tenantId,
        user_id: ctx.userId,
        role: "user" as const,
        content: "hello",
        created_at: "2026-07-30T00:00:00.000Z",
        source: "ordinary_chat",
      } as never,
    ]);
    expect(mapMessage(rowOf(userId)).source).toBe("ordinary_chat");

    // 2) checkpoint resend of same id WITHOUT marker keeps stored marker.
    await store.appendChatMessages(ctx, sessionId, [
      {
        id: userId,
        session_id: sessionId,
        tenant_id: ctx.tenantId,
        user_id: ctx.userId,
        role: "user" as const,
        content: "hello",
        created_at: "2026-07-30T00:00:00.000Z",
      },
    ]);
    expect(metaOf(userId).source).toBe("ordinary_chat");

    // 3) replace_all: existing id keeps marker even when payload omits it.
    await store.replaceAllChatSessionMessages(ctx, sessionId, [
      {
        id: userId,
        session_id: sessionId,
        tenant_id: ctx.tenantId,
        user_id: ctx.userId,
        role: "user" as const,
        content: "hello",
        created_at: "2026-07-30T00:00:00.000Z",
      },
    ]);
    expect(metaOf(userId).source).toBe("ordinary_chat");

    // 4) brand-new unmarked row is stamped unknown at receive; unmarked
    // historical row inserted directly stays key-less on readback.
    const newUserId = ulid();
    await store.appendChatMessages(ctx, sessionId, [
      {
        id: newUserId,
        session_id: sessionId,
        tenant_id: ctx.tenantId,
        user_id: ctx.userId,
        role: "user" as const,
        content: "legacy client question",
        created_at: "2026-07-30T00:01:00.000Z",
      },
    ]);
    expect(metaOf(newUserId).source).toBe("unknown");

    const histId = ulid();
    client.messages.set(histId, {
      id: histId,
      session_id: sessionId,
      tenant_id: ctx.tenantId,
      user_id: ctx.userId,
      role: "user",
      content: "historical",
      model: null,
      status: "complete",
      metadata: null,
      created_at: new Date("2026-07-29T00:00:00.000Z"),
      updated_at: new Date("2026-07-29T00:00:00.000Z"),
    });
    expect(mapMessage(rowOf(histId)).source).toBeUndefined();
  });
  it("historical keyless rows keep no-key through replace and checkpoint, new rows stamp unknown", async () => {
    const client = createFakeClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const sessionId = ulid();
    seedSession(client, sessionId);
    const ctx = { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" };
    const histId = ulid();
    const stampOf = (id: string) => {
      const meta = JSON.parse(String(client.messages.get(id)?.metadata ?? "{}")) as Record<string, unknown>;
      return meta.source;
    };
    const histRow = {
      id: histId,
      session_id: sessionId,
      tenant_id: ctx.tenantId,
      user_id: ctx.userId,
      role: "user" as const,
      content: "historical question",
      created_at: "2026-07-29T00:00:00.000Z",
    };
    client.messages.set(histId, {
      id: histId,
      session_id: sessionId,
      tenant_id: ctx.tenantId,
      user_id: ctx.userId,
      role: "user",
      content: "historical question",
      model: null,
      status: "complete",
      metadata: null,
      created_at: new Date("2026-07-29T00:00:00.000Z"),
      updated_at: new Date("2026-07-29T00:00:00.000Z"),
    });
    expect(mapMessage(client.messages.get(histId)!).source).toBeUndefined();

    await store.replaceAllChatSessionMessages(ctx, sessionId, [{ ...histRow }]);
    expect(stampOf(histId)).toBeUndefined();
    expect(mapMessage(client.messages.get(histId)!).source).toBeUndefined();

    await store.replaceAllChatSessionMessages(ctx, sessionId, [
      { ...histRow, source: "ordinary_chat" } as never,
    ]);
    expect(stampOf(histId)).toBeUndefined();

    const newId = ulid();
    await store.replaceAllChatSessionMessages(ctx, sessionId, [
      { ...histRow },
      {
        id: newId,
        session_id: sessionId,
        tenant_id: ctx.tenantId,
        user_id: ctx.userId,
        role: "user" as const,
        content: "new question",
        created_at: "2026-07-30T00:00:00.000Z",
      },
    ]);
    expect(stampOf(newId)).toBe("unknown");
    expect(stampOf(histId)).toBeUndefined();

    await store.replaceAllChatSessionMessages(ctx, sessionId, [
      { ...histRow },
      {
        id: newId,
        session_id: sessionId,
        tenant_id: ctx.tenantId,
        user_id: ctx.userId,
        role: "user" as const,
        content: "new question",
        created_at: "2026-07-30T00:00:00.000Z",
        source: "unknown",
      } as never,
    ]);
    expect(stampOf(newId)).toBe("unknown");
  });

  it("checkpoint replay cannot reclassify existing user row source", async () => {
    const client = createFakeClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const sessionId = ulid();
    seedSession(client, sessionId);
    const ctx = { tenantId: "01TENANTAAAAAAAAAAAAAAAAAA", userId: "01USERAAAAAAAAAAAAAAAAAAAA" };
    const stampOf = (id: string) =>
      (JSON.parse(String(client.messages.get(id)?.metadata ?? "{}")) as Record<string, unknown>).source;

    // Historical keyless row: single explicit-source replay must not reclassify it.
    const histId = ulid();
    client.messages.set(histId, {
      id: histId,
      session_id: sessionId,
      tenant_id: ctx.tenantId,
      user_id: ctx.userId,
      role: "user",
      content: "historical question",
      model: null,
      status: "complete",
      metadata: null,
      created_at: new Date("2026-07-29T00:00:00.000Z"),
      updated_at: new Date("2026-07-29T00:00:00.000Z"),
    });
    await store.appendChatMessages(ctx, sessionId, [
      {
        id: histId,
        session_id: sessionId,
        tenant_id: ctx.tenantId,
        user_id: ctx.userId,
        role: "user" as const,
        content: "historical question",
        created_at: "2026-07-29T00:00:00.000Z",
        source: "ordinary_chat",
      } as never,
    ]);
    expect(stampOf(histId)).toBeUndefined();

    // Ordinary-marked row: explicit conflicting replay must not overwrite.
    const ordId = ulid();
    await store.appendChatMessages(ctx, sessionId, [
      {
        id: ordId,
        session_id: sessionId,
        tenant_id: ctx.tenantId,
        user_id: ctx.userId,
        role: "user" as const,
        content: "ordinary question",
        created_at: "2026-07-30T00:00:00.000Z",
        source: "ordinary_chat",
      } as never,
    ]);
    expect(stampOf(ordId)).toBe("ordinary_chat");
    await store.appendChatMessages(ctx, sessionId, [
      {
        id: ordId,
        session_id: sessionId,
        tenant_id: ctx.tenantId,
        user_id: ctx.userId,
        role: "user" as const,
        content: "ordinary question",
        created_at: "2026-07-30T00:00:00.000Z",
        source: "deep_research",
      } as never,
    ]);
    expect(stampOf(ordId)).toBe("ordinary_chat");
  });

});
