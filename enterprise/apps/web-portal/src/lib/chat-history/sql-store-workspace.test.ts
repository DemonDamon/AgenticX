import { describe, expect, it, vi } from "vitest";
import { SqlChatHistoryStore, type SqlClient, type SqlDialect, type SqlResult } from "./sql-store";
import type { ChatSessionListCursor } from "./types";

/* ED-080: 同一账号下个人面 / 项目甲 / 项目乙三面互不串台（假 SqlClient 按 SQL 文本实际谓词过滤）。 */

const PROJECT_A = "01JPROJECT0000000000000A";
const PROJECT_B = "01JPROJECT0000000000000B";

const PERSONAL_ID = "01J00000000000000000000011";
const A1 = "01J00000000000000000000012";
const A2 = "01J00000000000000000000013";
const A3 = "01J00000000000000000000014";
const B1 = "01J00000000000000000000015";
const OTHER_TENANT_A = "01J00000000000000000000016";
const OTHER_USER_A = "01J00000000000000000000017";
const DELETED_A = "01J00000000000000000000018";
const ZERO_MSG_PERSONAL = "01J00000000000000000000019";

type Row = {
  id: string;
  tenant_id: string;
  user_id: string;
  title: string;
  active_model: string | null;
  project_id: string | null;
  message_count: number;
  last_message_at: string | null;
  pinned_at: string | null;
  deleted_at: string | null;
  created_at: string;
  updated_at: string;
};

function seedRows(): Row[] {
  const base = { active_model: null, pinned_at: null, deleted_at: null };
  return [
    { ...base, id: PERSONAL_ID, tenant_id: "tenant-a", user_id: "user-a", title: "personal", project_id: null, message_count: 1, last_message_at: "2026-09-03T00:00:00.000Z", created_at: "2026-09-03T00:00:00.000Z", updated_at: "2026-09-03T00:00:00.000Z" },
    { ...base, id: A1, tenant_id: "tenant-a", user_id: "user-a", title: "a1", project_id: PROJECT_A, message_count: 1, last_message_at: "2026-09-02T00:00:00.000Z", created_at: "2026-09-02T00:00:00.000Z", updated_at: "2026-09-02T00:00:00.000Z" },
    { ...base, id: A2, tenant_id: "tenant-a", user_id: "user-a", title: "a2", project_id: PROJECT_A, message_count: 1, last_message_at: "2026-09-01T00:00:00.000Z", created_at: "2026-09-01T00:00:00.000Z", updated_at: "2026-09-01T00:00:00.000Z" },
    { ...base, id: A3, tenant_id: "tenant-a", user_id: "user-a", title: "a3", project_id: PROJECT_A, message_count: 1, last_message_at: "2026-08-31T00:00:00.000Z", created_at: "2026-08-31T00:00:00.000Z", updated_at: "2026-08-31T00:00:00.000Z" },
    { ...base, id: B1, tenant_id: "tenant-a", user_id: "user-a", title: "b1", project_id: PROJECT_B, message_count: 1, last_message_at: "2026-09-04T00:00:00.000Z", created_at: "2026-09-04T00:00:00.000Z", updated_at: "2026-09-04T00:00:00.000Z" },
    { ...base, id: OTHER_TENANT_A, tenant_id: "tenant-b", user_id: "user-a", title: "other-tenant", project_id: PROJECT_A, message_count: 1, last_message_at: "2026-09-02T00:00:00.000Z", created_at: "2026-09-02T00:00:00.000Z", updated_at: "2026-09-02T00:00:00.000Z" },
    { ...base, id: OTHER_USER_A, tenant_id: "tenant-a", user_id: "user-b", title: "other-user", project_id: PROJECT_A, message_count: 1, last_message_at: "2026-09-02T00:00:00.000Z", created_at: "2026-09-02T00:00:00.000Z", updated_at: "2026-09-02T00:00:00.000Z" },
    { ...base, id: DELETED_A, tenant_id: "tenant-a", user_id: "user-a", title: "deleted", project_id: PROJECT_A, message_count: 1, last_message_at: "2026-09-02T00:00:00.000Z", created_at: "2026-09-02T00:00:00.000Z", updated_at: "2026-09-02T00:00:00.000Z", deleted_at: "2026-09-05T00:00:00.000Z" },
    { ...base, id: ZERO_MSG_PERSONAL, tenant_id: "tenant-a", user_id: "user-a", title: "zero", project_id: null, message_count: 0, last_message_at: null, created_at: "2026-09-06T00:00:00.000Z", updated_at: "2026-09-06T00:00:00.000Z" },
  ];
}

function compareRows(a: Row, b: Row): number {
  const created = Date.parse(String(b.created_at)) - Date.parse(String(a.created_at));
  if (created !== 0) return created;
  return String(b.id).localeCompare(String(a.id));
}

function afterCursor(row: Row, createdAtMs: number, cursorId: string): boolean {
  const created = Date.parse(String(row.created_at));
  if (created < createdAtMs) return true;
  if (created > createdAtMs) return false;
  return String(row.id) < cursorId;
}

function createWorkspaceClient() {
  const rows: Row[] = seedRows();
  const query = vi.fn(async (statement: string, params: unknown[] = []): Promise<SqlResult> => {
    const sql = statement;
    // createChatSession insert: map column names to bound values by position.
    if (/insert into chat_sessions/i.test(sql)) {
      const match = sql.match(/insert into chat_sessions\s*\(([^)]+)\)/i);
      const columns = (match?.[1] ?? "").split(",").map((c) => c.trim());
      const record: Record<string, unknown> = {};
      columns.forEach((column, index) => {
        record[column] = params[index] ?? null;
      });
      const stored: Row = {
        id: String(record.id),
        tenant_id: String(record.tenant_id),
        user_id: String(record.user_id),
        title: String(record.title),
        active_model: record.active_model == null ? null : String(record.active_model),
        project_id: record.project_id == null ? null : String(record.project_id),
        message_count: Number(record.message_count ?? 0),
        last_message_at: record.last_message_at == null ? null : String(record.last_message_at),
        pinned_at: record.pinned_at == null ? null : String(record.pinned_at),
        deleted_at: record.deleted_at == null ? null : String(record.deleted_at),
        created_at: String(record.created_at),
        updated_at: String(record.updated_at),
      };
      rows.push(stored);
      return { rows: [], rowCount: 1 };
    }
    // ownedSession lookup (select * ... where id = ...)
    if (/from chat_sessions\b/.test(sql) && /where\s+id\s*=/.test(sql) && !/from\s*\(\s*select/i.test(sql) && !sql.includes("preview_text")) {
      const [id, tenantId, userId] = params as string[];
      const found = rows.filter(
        (row) => row.id === id && row.tenant_id === tenantId && row.user_id === userId && !row.deleted_at,
      );
      return { rows: found.map((row) => ({ ...row })), rowCount: found.length };
    }
    // list / paged list queries: tenant + user are the first two bound params.
    const [tenantId, userId] = params as string[];
    let items = rows.filter(
      (row) => row.tenant_id === tenantId && row.user_id === userId && !row.deleted_at && row.message_count > 0,
    );
    if (sql.includes("s.project_id is null")) {
      items = items.filter((row) => (row.project_id ?? null) === null);
    } else if (sql.includes("s.project_id =")) {
      const projectParam = params.find((p) => p === PROJECT_A || p === PROJECT_B);
      items = items.filter((row) => row.project_id === projectParam);
    }
    const isPage = /from\s*\(\s*select \* from chat_sessions s/i.test(sql);
    if (isPage) {
      const fixtureIds = new Set(rows.map((r) => r.id));
      const cursorIdIndex = params.findIndex(
        (p, index) => typeof p === "string" && fixtureIds.has(p) && index >= 2,
      );
      if (cursorIdIndex >= 0) {
        const cursorId = String(params[cursorIdIndex]);
        // nearest Date before the cursor id is the cursor createdAt.
        let cursorCreatedMs = Number.NaN;
        for (let i = cursorIdIndex - 1; i >= 0; i -= 1) {
          if (params[i] instanceof Date) {
            cursorCreatedMs = (params[i] as Date).getTime();
            break;
          }
        }
        if (Number.isFinite(cursorCreatedMs)) {
          items = items.filter((row) => afterCursor(row, cursorCreatedMs, cursorId));
        }
      }
    }
    items.sort(compareRows);
    if (isPage) {
      const limit = Number(params.at(-1));
      if (Number.isFinite(limit) && limit > 0) items = items.slice(0, limit);
    }
    const mapped = items.map((row) => ({
      ...row,
      project_id: row.project_id,
      preview_text: null,
    }));
    return { rows: mapped, rowCount: mapped.length };
  });
  const client: SqlClient = {
    query,
    async transaction<T>(callback: (tx: SqlClient) => Promise<T>): Promise<T> {
      return callback(client);
    },
    close: vi.fn(),
  };
  return { client, query, rows };
}

const ctx = { tenantId: "tenant-a", userId: "user-a" };

describe.each(["postgresql", "mysql"] as const)("workspace isolation (%s)", (dialect: SqlDialect) => {
  it("assertion 1: default list returns only the personal row and never echoes the key", async () => {
    const { client } = createWorkspaceClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const byDefault = await store.listChatSessions(ctx);
    expect(byDefault.map((s) => s.id)).toEqual([PERSONAL_ID]);
    expect((await store.listChatSessions(ctx, { projectId: null })).map((s) => s.id)).toEqual([PERSONAL_ID]);
    expect((await store.listChatSessions(ctx, { projectId: "" })).map((s) => s.id)).toEqual([PERSONAL_ID]);
    for (const row of byDefault) {
      expect(row).not.toHaveProperty("project_id");
      expect(row).not.toHaveProperty("projectId");
    }
  });

  it("assertion 2: project A and B lists are disjoint and union equals all own visible rows", async () => {
    const { client } = createWorkspaceClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const personal = await store.listChatSessions(ctx);
    const a = await store.listChatSessions(ctx, { projectId: PROJECT_A });
    const b = await store.listChatSessions(ctx, { projectId: PROJECT_B });
    expect(a.map((s) => s.id)).toEqual([A1, A2, A3]);
    expect(b.map((s) => s.id)).toEqual([B1]);
    const sets = [personal, a, b].map((list) => new Set(list.map((s) => s.id)));
    const overlap = (x: Set<string>, y: Set<string>): number => [...x].filter((id) => y.has(id)).length;
    expect(overlap(sets[0]!, sets[1]!)).toBe(0);
    expect(overlap(sets[0]!, sets[2]!)).toBe(0);
    expect(overlap(sets[1]!, sets[2]!)).toBe(0);
    const union = new Set([...sets[0]!, ...sets[1]!, ...sets[2]!]);
    expect(union).toEqual(new Set([PERSONAL_ID, A1, A2, A3, B1]));
    for (const leaked of [OTHER_TENANT_A, OTHER_USER_A, DELETED_A, ZERO_MSG_PERSONAL]) {
      expect(union.has(leaked)).toBe(false);
    }
  });

  it("assertion 3: paged list with a project key pages exactly that project; unkeyed page binds no extra param", async () => {
    const { client, query } = createWorkspaceClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const first = await store.listChatSessionsPage(ctx, { limit: 2, cursor: null, projectId: PROJECT_A });
    expect(first.sessions.map((s) => s.id)).toEqual([A1, A2]);
    expect(first.nextCursor).not.toBeNull();
    const second = await store.listChatSessionsPage(ctx, { limit: 2, cursor: first.nextCursor as ChatSessionListCursor, projectId: PROJECT_A });
    expect(second.sessions.map((s) => s.id)).toEqual([A3]);
    expect(second.nextCursor).toBeNull();
    const joined = [...first.sessions, ...second.sessions].map((s) => s.id);
    expect(new Set(joined).size).toBe(joined.length);
    expect(joined).toEqual([A1, A2, A3]);

    const unkeyed = createWorkspaceClient();
    const unkeyedStore = new SqlChatHistoryStore(dialect, unkeyed.client);
    const page = await unkeyedStore.listChatSessionsPage(ctx, { limit: 2, cursor: null });
    expect(page.sessions.map((s) => s.id)).toEqual([PERSONAL_ID]);
    expect(unkeyed.query.mock.calls[0]?.[1]).toEqual(["tenant-a", "user-a", 3]);
    expect(query).toBeDefined();
  });

  it("assertion 4: create persists the project key when provided and null otherwise", async () => {
    const { client, query, rows } = createWorkspaceClient();
    const store = new SqlChatHistoryStore(dialect, client);
    const withProject = await store.createChatSession(ctx, { title: "in A", projectId: PROJECT_A });
    const without = await store.createChatSession(ctx, { title: "personal new" });
    const insertCalls = query.mock.calls.filter(([sql]) => /insert into chat_sessions/i.test(String(sql)));
    expect(insertCalls).toHaveLength(2);
    for (const [sql] of insertCalls) {
      expect(String(sql)).toContain("project_id");
    }
    expect(insertCalls[0]?.[1]?.at(-1)).toBe(PROJECT_A);
    expect(insertCalls[1]?.[1]?.at(-1)).toBeNull();
    expect(withProject).not.toHaveProperty("project_id");
    expect(withProject).not.toHaveProperty("projectId");
    expect(without).not.toHaveProperty("project_id");
    expect(without).not.toHaveProperty("projectId");
    // stored rows carry the persisted key (new rows have message_count 0, so the
    // message_count>0 list predicate correctly keeps them out of every face)
    expect(rows.find((r) => r.id === withProject.id)?.project_id).toBe(PROJECT_A);
    expect(rows.find((r) => r.id === without.id)?.project_id).toBeNull();
  });
});
