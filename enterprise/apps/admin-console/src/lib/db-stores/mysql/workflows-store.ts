/**
 * admin-console · 企业工作流定义持久化（MySQL）
 *
 * 租户只用 DEFAULT_TENANT_ID（与 capability-packs-store 同一约定）；智能体
 * 经 `workflow:<ulid>` 引用本表行。定义落库前必过 @agenticx/config 的
 * validateWorkflowDefinition，只存规范化结果，执行期再按租户失败关闭查找。
 */

import { enterpriseWorkflows } from "@agenticx/db-schema/mysql";
import { validateWorkflowDefinition, type WorkflowDefinition } from "@agenticx/config";
import { getAdminMysqlDb } from "./database";
import { and, desc, eq } from "drizzle-orm";
import { ulid } from "ulid";

export type WorkflowStatus = "active" | "disabled";

export interface WorkflowRecord {
  id: string;
  tenantId: string;
  slug: string;
  displayName: string;
  description: string;
  definition: WorkflowDefinition;
  status: WorkflowStatus;
  createdAt: string;
  updatedAt: string;
}

export interface CreateWorkflowInput {
  slug: string;
  displayName?: string;
  description?: string;
  definition: unknown;
  status?: WorkflowStatus;
}

export interface UpdateWorkflowInput {
  displayName?: string;
  description?: string;
  definition?: unknown;
  status?: WorkflowStatus;
}

const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,127}$/;

function requiredTenantId(): string {
  const t = process.env.DEFAULT_TENANT_ID?.trim();
  if (!t) throw new Error("DEFAULT_TENANT_ID is required for workflow persistence.");
  return t;
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** drizzle 把驱动错误挂在 cause 上，PG 23505 / MySQL 1062 都要顺着链找。 */
function isUniqueViolation(error: unknown): boolean {
  const seen = new Set<unknown>();
  let current: unknown = error;
  while (current && typeof current === "object" && !seen.has(current)) {
    seen.add(current);
    const coded = current as { code?: string; errno?: number; cause?: unknown; message?: string };
    if (coded.code === "23505" || coded.code === "ER_DUP_ENTRY" || coded.errno === 1062) return true;
    if (
      typeof coded.message === "string" &&
      /duplicate key|ER_DUP_ENTRY|enterprise_workflows_tenant_slug_uq/i.test(coded.message)
    ) {
      return true;
    }
    current = coded.cause;
  }
  return false;
}

function normalizeDefinition(definition: unknown): WorkflowDefinition {
  const result = validateWorkflowDefinition(definition);
  if (!result.ok) throw new Error(result.errors.join("; "));
  return result.definition;
}

function normalizeStatus(status: string | undefined): WorkflowStatus {
  if (status === undefined || status === "active") return "active";
  if (status === "disabled") return "disabled";
  throw new Error(`invalid workflow status: ${status}`);
}

function rowToWorkflow(row: typeof enterpriseWorkflows.$inferSelect): WorkflowRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    slug: row.slug,
    displayName: row.displayName ?? "",
    description: row.description ?? "",
    definition: row.definition as WorkflowDefinition,
    status: (row.status as WorkflowStatus) || "active",
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

export async function listWorkflows(): Promise<WorkflowRecord[]> {
  const db = getAdminMysqlDb();
  const tenantId = requiredTenantId();
  const rows = await db
    .select()
    .from(enterpriseWorkflows)
    .where(eq(enterpriseWorkflows.tenantId, tenantId))
    .orderBy(desc(enterpriseWorkflows.updatedAt));
  return rows.map(rowToWorkflow);
}

export async function getWorkflow(id: string): Promise<WorkflowRecord | null> {
  const db = getAdminMysqlDb();
  const tenantId = requiredTenantId();
  const rows = await db
    .select()
    .from(enterpriseWorkflows)
    .where(and(eq(enterpriseWorkflows.tenantId, tenantId), eq(enterpriseWorkflows.id, id)))
    .limit(1);
  return rows[0] ? rowToWorkflow(rows[0]) : null;
}

export async function createWorkflow(input: CreateWorkflowInput): Promise<WorkflowRecord> {
  const db = getAdminMysqlDb();
  const tenantId = requiredTenantId();
  const slug = input.slug.trim();
  if (!SLUG_RE.test(slug)) throw new Error("slug is invalid");
  const status = normalizeStatus(input.status);
  const definition = normalizeDefinition(input.definition);
  const id = ulid();
  const now = new Date();
  try {
    await db.insert(enterpriseWorkflows).values({
      id,
      tenantId,
      slug,
      displayName: input.displayName?.trim() || slug,
      description: input.description ?? "",
      definition,
      status,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    if (isUniqueViolation(error)) throw new Error("workflow slug already exists");
    throw error;
  }
  const created = await getWorkflow(id);
  if (!created) throw new Error("create failed");
  return created;
}

export async function updateWorkflow(
  id: string,
  input: UpdateWorkflowInput,
): Promise<WorkflowRecord> {
  const db = getAdminMysqlDb();
  const tenantId = requiredTenantId();
  const existing = await getWorkflow(id);
  if (!existing) throw new Error("workflow not found");

  const patch: Partial<typeof enterpriseWorkflows.$inferInsert> = { updatedAt: new Date() };
  if (input.displayName !== undefined) patch.displayName = input.displayName;
  if (input.description !== undefined) patch.description = input.description;
  if (input.status !== undefined) patch.status = normalizeStatus(input.status);
  if (input.definition !== undefined) patch.definition = normalizeDefinition(input.definition);

  await db
    .update(enterpriseWorkflows)
    .set(patch)
    .where(and(eq(enterpriseWorkflows.tenantId, tenantId), eq(enterpriseWorkflows.id, id)));
  const updated = await getWorkflow(id);
  if (!updated) throw new Error("workflow not found");
  return updated;
}
