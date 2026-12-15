import {
  boolean,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  timestamp,
  varchar,
} from "drizzle-orm/pg-core";

import { ulid } from "./_shared";

/** Invited conversation sharing (ED-021): owner grants a same-tenant member read-only access; revocation/expiry block later reads. */
export const chatSessionShares = pgTable(
  "chat_session_shares",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id").notNull(),
    ownerId: ulid("owner_id").notNull(),
    granteeId: ulid("grantee_id").notNull(),
    sourceKind: varchar("source_kind", { length: 16 }).notNull(),
    sourceSessionId: ulid("source_session_id").notNull(),
    allowDownload: boolean("allow_download").default(false).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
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
export const chatSessionShareSnapshots = pgTable(
  "chat_session_share_snapshots",
  {
    shareId: ulid("share_id").primaryKey(),
    frozenRows: jsonb("frozen_rows").notNull(),
    artifactPins: jsonb("artifact_pins").notNull(),
    rowsDigest: varchar("rows_digest", { length: 64 }).notNull(),
    manifestDigest: varchar("manifest_digest", { length: 64 }).notNull(),
    freezeLastSeq: integer("freeze_last_seq"),
    toolSummarySource: varchar("tool_summary_source", { length: 16 }).notNull(),
    pageCount: integer("page_count").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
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
export const chatSessionShareAuditEvents = pgTable(
  "chat_session_share_audit_events",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id").notNull(),
    shareId: ulid("share_id").notNull(),
    eventType: varchar("event_type", { length: 16 }).notNull(),
    actorUserId: ulid("actor_user_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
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
