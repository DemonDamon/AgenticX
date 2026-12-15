import {
  bigint,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  varchar,
} from "drizzle-orm/pg-core";

import { enterpriseChatAttachments } from "./chat-attachments";
import { maSessions } from "./ma-sessions";
import { auditColumns, ulid } from "./_shared";

/** Versioned enterprise task artifacts (ED-082 §5.2). Rows are immutable per version. */
export const taskArtifacts = pgTable(
  "task_artifacts",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id").notNull(),
    sessionId: ulid("session_id").notNull(),
    userId: ulid("user_id").notNull(),
    artifactId: ulid("artifact_id").notNull(),
    version: integer("version").notNull(),
    taskRef: ulid("task_ref").notNull(),
    fileName: text("file_name").notNull(),
    mimeType: varchar("mime_type", { length: 128 }).notNull(),
    byteSize: bigint("byte_size", { mode: "number" }).notNull(),
    sha256: varchar("sha256", { length: 64 }).notNull(),
    blobAttachmentId: ulid("blob_attachment_id").notNull(),
    baseSha256: varchar("base_sha256", { length: 64 }),
    operationId: ulid("operation_id"),
    fingerprint: varchar("fingerprint", { length: 64 }),
    editOperationId: ulid("edit_operation_id"),
    editFingerprint: varchar("edit_fingerprint", { length: 64 }),
    ...auditColumns,
  },
  (table) => ({
    sessionFk: foreignKey({
      name: "task_artifacts_session_fk",
      columns: [table.sessionId],
      foreignColumns: [maSessions.id],
    }).onDelete("restrict"),
    blobFk: foreignKey({
      name: "task_artifacts_blob_fk",
      columns: [table.blobAttachmentId],
      foreignColumns: [enterpriseChatAttachments.id],
    }).onDelete("restrict"),
    tenantSessionOperationUq: uniqueIndex("task_artifacts_tenant_session_operation_uq").on(
      table.tenantId,
      table.sessionId,
      table.operationId,
    ),
    tenantSessionArtifactVersionUq: uniqueIndex(
      "task_artifacts_tenant_session_artifact_version_uq",
    ).on(table.tenantId, table.sessionId, table.artifactId, table.version),
    tenantArtifactEditOperationUq: uniqueIndex(
      "task_artifacts_tenant_artifact_edit_operation_uq",
    ).on(table.tenantId, table.artifactId, table.editOperationId),
    tenantSessionCreatedIdx: index("task_artifacts_tenant_session_created_idx").on(
      table.tenantId,
      table.sessionId,
      table.createdAt,
    ),
  }),
);

/** Successful edit-append operations only; rejected edits are never recorded. */
export const taskArtifactOperations = pgTable(
  "task_artifact_operations",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id").notNull(),
    sessionId: ulid("session_id").notNull(),
    userId: ulid("user_id").notNull(),
    artifactId: ulid("artifact_id").notNull(),
    operationId: ulid("operation_id").notNull(),
    requestFingerprint: varchar("request_fingerprint", { length: 64 }).notNull(),
    resultVersion: integer("result_version").notNull(),
    resultSha256: varchar("result_sha256", { length: 64 }).notNull(),
    ...auditColumns,
  },
  (table) => ({
    sessionFk: foreignKey({
      name: "task_artifact_operations_session_fk",
      columns: [table.sessionId],
      foreignColumns: [maSessions.id],
    }).onDelete("restrict"),
    tenantArtifactOperationUq: uniqueIndex(
      "task_artifact_operations_tenant_artifact_operation_uq",
    ).on(table.tenantId, table.artifactId, table.operationId),
  }),
);
