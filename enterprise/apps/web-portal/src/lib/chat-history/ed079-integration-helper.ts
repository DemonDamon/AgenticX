import { Pool } from "pg";
import { ulid } from "ulid";

export interface Ed079RunSeed {
  pool: Pool;
  tenantId: string;
  userId: string;
  otherUserId: string;
  ctx: { tenantId: string; userId: string };
  otherCtx: { tenantId: string; userId: string };
}

type ChatHistoryFacade = typeof import("../chat-history");

export function requireEd079DatabaseUrl(): string {
  const url = (process.env.ED079_DATABASE_URL ?? "").trim();
  if (!url) {
    throw new Error(
      "ED079_DATABASE_URL 未设置或不合规：ED-079 集成测试必须指向库名以 ed079_test 结尾的一次性专用测试库，拒绝连接默认库",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(
      "ED079_DATABASE_URL 未设置或不合规：ED-079 集成测试必须指向库名以 ed079_test 结尾的一次性专用测试库，拒绝连接默认库",
    );
  }
  const databaseName = decodeURIComponent(parsed.pathname.replace(/^\//, ""));
  const isDefaultDatabase =
    (parsed.hostname === "127.0.0.1" || parsed.hostname === "localhost") &&
    (parsed.port === "" || parsed.port === "5432") &&
    databaseName === "agenticx";
  if (
    (parsed.protocol !== "postgresql:" && parsed.protocol !== "postgres:") ||
    !/ed079_test$/.test(databaseName) ||
    isDefaultDatabase
  ) {
    throw new Error(
      "ED079_DATABASE_URL 未设置或不合规：ED-079 集成测试必须指向库名以 ed079_test 结尾的一次性专用测试库，拒绝连接默认库",
    );
  }
  return url;
}

export function applyEd079Env(url: string): string {
  process.env.DATABASE_URL = url;
  process.env.DATABASE_DIALECT = "postgresql";
  return url;
}

export async function seedEd079Run(url: string): Promise<Ed079RunSeed> {
  const pool = new Pool({ connectionString: url });
  const tenantId = ulid();
  const userId = ulid();
  const otherUserId = ulid();
  let tenantInserted = false;
  const insertedUserIds: string[] = [];

  try {
    const existing = await pool.query("select id from tenants where id = $1", [tenantId]);
    if (existing.rows.length > 0) {
      throw new Error("ED-079 seed collision: tenant id already exists");
    }
    await pool.query("insert into tenants (id, code, name) values ($1, $2, $3)", [
      tenantId,
      `ed079-${tenantId.slice(-10)}`,
      "ED-079 integration",
    ]);
    tenantInserted = true;

    const facade: ChatHistoryFacade = await import("../chat-history");
    const baseUser = {
      tenantId,
      deptId: null,
      displayName: "ED-079 user",
      passwordHash: "ed079-test-hash",
      mustChangePassword: false,
      status: "active" as const,
      failedLoginCount: 0,
      scopes: [] as string[],
    };
    await facade.syncAuthUserToDatabase({
      ...baseUser,
      id: userId,
      email: `ed079-${userId.slice(-10)}@example.invalid`,
    });
    insertedUserIds.push(userId);
    await facade.syncAuthUserToDatabase({
      ...baseUser,
      id: otherUserId,
      email: `ed079-${otherUserId.slice(-10)}@example.invalid`,
    });
    insertedUserIds.push(otherUserId);

    return {
      pool,
      tenantId,
      userId,
      otherUserId,
      ctx: { tenantId, userId },
      otherCtx: { tenantId, userId: otherUserId },
    };
  } catch (error) {
    // Clean up only rows this seed call actually inserted. The tenant flag is
    // set only after the insert resolves, so a collision detected above (or a
    // failed insert) never deletes a pre-existing tenant row.
    if (tenantInserted) {
      try {
        await cleanupEd079Run(pool, tenantId, insertedUserIds, []);
      } catch (cleanupError) {
        console.error("[ed079 seed cleanup failed]", cleanupError);
      }
    }
    await pool.end().catch(() => undefined);
    throw error;
  }
}

export async function cleanupEd079Run(
  pool: Pool,
  tenantId: string,
  userIds: string[],
  sessionIds: string[],
): Promise<void> {
  let firstError: unknown;
  const attempt = async (sql: string, params: unknown[]): Promise<void> => {
    try {
      await pool.query(sql, params);
    } catch (error) {
      firstError ??= error;
    }
  };

  if (sessionIds.length > 0) {
    await attempt(
      "delete from chat_history_operations where tenant_id = $1 and user_id = any($2::text[]) and session_id = any($3::text[])",
      [tenantId, userIds, sessionIds],
    );
    await attempt(
      "delete from chat_messages where tenant_id = $1 and user_id = any($2::text[]) and session_id = any($3::text[])",
      [tenantId, userIds, sessionIds],
    );
    await attempt(
      "delete from chat_sessions where tenant_id = $1 and user_id = any($2::text[]) and id = any($3::text[])",
      [tenantId, userIds, sessionIds],
    );
  }
  await attempt("delete from users where tenant_id = $1 and id = any($2::text[])", [
    tenantId,
    userIds,
  ]);
  await attempt("delete from tenants where id = $1", [tenantId]);
  if (firstError) {
    throw firstError;
  }
  const remaining = await pool.query("select count(*)::int as count from tenants where id = $1", [
    tenantId,
  ]);
  if (Number(remaining.rows[0]?.count ?? 0) !== 0) {
    throw new Error("ED-079 cleanup incomplete: tenant row still exists");
  }
}
