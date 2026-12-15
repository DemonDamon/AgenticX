import {
  boolean,
  datetime,
  foreignKey,
  index,
  int,
  json,
  mysqlTable,
  varchar,
} from "drizzle-orm/mysql-core";

import { auditColumns, ulid } from "./_shared";

/** Invited conversation sharing (ED-021): owner grants a same-tenant member read-only access; revocation/expiry block later reads. */
export const chatSessionShares = mysqlTable(
  "chat_session_shares",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id").notNull(),
    ownerId: ulid("owner_id").notNull(),
    granteeId: ulid("grantee_id").notNull(),
    sourceKind: varchar("source_kind", { length: 16 }).notNull(),
    sourceSessionId: ulid("source_session_id").notNull(),
    allowDownload: boolean("allow_download").default(false).notNull(),
    createdAt: auditColumns.createdAt,
    expiresAt: datetime("expires_at", { fsp: 6 }).notNull(),
    revokedAt: datetime("revoked_at", { fsp: 6 }),
  },
  (table) => ({
    tenantGranteeCreatedIdx: index("chat_session_shares_tenant_grantee_created_idx").on(
      table.tenantId,
      table.granteeId,
      table.createdAt,
    ),
  }),
);

/** Frozen visible rows and artifact pins captured at grant time; never references live messages. */
export const chatSessionShareSnapshots = mysqlTable(
  "chat_session_share_snapshots",
  {
    shareId: ulid("share_id").primaryKey(),
    frozenRows: json("frozen_rows").notNull(),
    artifactPins: json("artifact_pins").notNull(),
    rowsDigest: varchar("rows_digest", { length: 64 }).notNull(),
    manifestDigest: varchar("manifest_digest", { length: 64 }).notNull(),
    freezeLastSeq: int("freeze_last_seq"),
    toolSummarySource: varchar("tool_summary_source", { length: 16 }).notNull(),
    pageCount: int("page_count").notNull(),
    createdAt: auditColumns.createdAt,
  },
  (table) => ({
    shareFk: foreignKey({
      name: "chat_session_share_snapshots_share_fk",
      columns: [table.shareId],
      foreignColumns: [chatSessionShares.id],
    }).onDelete("cascade"),
  }),
);

/** Share lifecycle audit trail (created/viewed/previewed/downloaded/revoked); identifiers only, no content copies. */
export const chatSessionShareAuditEvents = mysqlTable(
  "chat_session_share_audit_events",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id").notNull(),
    shareId: ulid("share_id").notNull(),
    eventType: varchar("event_type", { length: 16 }).notNull(),
    actorUserId: ulid("actor_user_id").notNull(),
    createdAt: auditColumns.createdAt,
  },
  (table) => ({
    shareFk: foreignKey({
      name: "chat_session_share_audit_events_share_fk",
      columns: [table.shareId],
      foreignColumns: [chatSessionShares.id],
    }).onDelete("restrict"),
    shareCreatedIdx: index("chat_session_share_audit_events_share_created_idx").on(
      table.shareId,
      table.createdAt,
    ),
  }),
);
