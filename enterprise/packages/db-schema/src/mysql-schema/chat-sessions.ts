import { foreignKey, index, int, mysqlTable, datetime, uniqueIndex, varchar } from "drizzle-orm/mysql-core";
import { tenants } from "./tenants";
import { users } from "./users";
import { auditColumns, ulid } from "./_shared";

export const chatSessions = mysqlTable(
  "chat_sessions",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "restrict" }),
    userId: ulid("user_id")
      .notNull()
      .references(() => users.id, { onDelete: "restrict" }),
    title: varchar("title", { length: 160 }).notNull(),
    activeModel: varchar("active_model", { length: 160 }),
    messageCount: int("message_count").notNull().default(0),
    lastMessageAt: datetime("last_message_at", { fsp: 6 }),
    pinnedAt: datetime("pinned_at", { fsp: 6 }),
    deletedAt: datetime("deleted_at", { fsp: 6 }),
    projectId: varchar("project_id", { length: 64 }),
    ...auditColumns,
  },
  (table) => ({
    idTenantUserUq: uniqueIndex("chat_sessions_id_tenant_user_uq").on(
      table.id,
      table.tenantId,
      table.userId
    ),
    tenantUserUpdatedIdx: index("chat_sessions_tenant_user_updated_idx").on(
      table.tenantId,
      table.userId,
      table.updatedAt
    ),
    tenantUserDeletedIdx: index("chat_sessions_tenant_user_deleted_idx").on(
      table.tenantId,
      table.userId,
      table.deletedAt
    ),
    tenantUserPinnedIdx: index("chat_sessions_tenant_user_pinned_idx").on(
      table.tenantId,
      table.userId,
      table.pinnedAt
    ),
    tenantUserProjectIdx: index("chat_sessions_tenant_user_project_idx").on(
      table.tenantId,
      table.userId,
      table.projectId
    ),
    userTenantFk: foreignKey({
      name: "chat_sessions_user_tenant_fk",
      columns: [table.userId, table.tenantId],
      foreignColumns: [users.id, users.tenantId],
    }).onDelete("restrict"),
  })
);

export type ChatSessionRow = typeof chatSessions.$inferSelect;
export type NewChatSessionRow = typeof chatSessions.$inferInsert;
