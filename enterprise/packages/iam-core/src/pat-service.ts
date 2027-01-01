import { PAT_SCOPES } from "@agenticx/core-api";
import { getAdminUser } from "./repos/users";
import { assertAdministrativeActor, assertActorHasScope, assertActorMayGrantScopes, assertDepartmentBelongsToTenant, PrivilegeEscalationError, type AdministrativeActor } from "./repos/privilege-guard";
/**
 * Personal Access Token (PAT) lifecycle for Enterprise Gateway.
 */

import { apiTokens as patTable } from "@agenticx/db-schema";
import { createHash, randomInt } from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { getIamDb } from "./db";
import { resolveDatabaseConfig } from "./database/config";
import { recordPatRevocation } from "./pat-revocation-store";
import {
  createMysqlPatRow,
  listMysqlPats,
  revokeMysqlPat,
  touchMysqlPatLastUsed,
  verifyMysqlPat,
} from "./repos/mysql/pat";

export type PatStatus = "active" | "revoked" | "expired";

export type PatRecord = {
  id: number;
  tenantId: string;
  userId: string;
  deptId: string | null;
  name: string;
  tokenPrefix: string;
  scopes: string[];
  status: PatStatus;
  expireAt: string | null;
  lastUsedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
};

export type CreatePatInput = {
  actor: AdministrativeActor;
  tenantId: string;
  userId: string;
  deptId?: string | null;
  name: string;
  createdBy: string;
  scopes?: string[];
  expireDays?: number;
};

export type CreatePatResult = {
  record: PatRecord;
  token: string;
};

const BASE62 = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";

function randomBase62(length: number): string {
  let out = "";
  for (let i = 0; i < length; i++) {
    out += BASE62[randomInt(0, BASE62.length)]!;
  }
  return out;
}

function hashToken(plain: string): string {
  return createHash("sha256").update(plain, "utf8").digest("hex");
}

function defaultExpireDays(): number {
  const raw = process.env.PAT_DEFAULT_EXPIRE_DAYS?.trim();
  const n = raw ? Number(raw) : 90;
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 90;
}

function rowToRecord(row: typeof patTable.$inferSelect): PatRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    deptId: row.deptId ?? null,
    name: row.name,
    tokenPrefix: row.tokenPrefix,
    scopes: Array.isArray(row.scopes) ? row.scopes.map(String) : [],
    status: (row.status as PatStatus) || "active",
    expireAt: row.expireAt ? row.expireAt.toISOString() : null,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    createdBy: row.createdBy,
    createdAt: row.createdAt instanceof Date ? row.createdAt.toISOString() : String(row.createdAt),
    updatedAt: row.updatedAt instanceof Date ? row.updatedAt.toISOString() : String(row.updatedAt),
  };
}

export function generatePatPlaintext(): string {
  return `agx-pat-${randomBase62(24)}`;
}

export const ALLOWED_PAT_SCOPES: readonly string[] = ["workspace:chat", "desktop:managed", "metering:usage", ...PAT_SCOPES];

export function isAllowedPatScope(scope: string): boolean {
  return ALLOWED_PAT_SCOPES.includes(scope);
}

function assertPatScopeCeiling(scopes: string[], wanted: string[]): void {
  if (scopes.includes("*")) return;
  if (wanted.some((scope) => {
    if (scope === "desktop:managed") return !scopes.includes("workspace:chat");
    if (scope === "metering:usage") return !scopes.includes("workspace:chat") && !scopes.includes("*");
    if (scope.startsWith("ma:") && scopes.includes("ma:admin")) return false;
    return !scopes.includes(scope);
  })) throw new PrivilegeEscalationError("forbidden: token permissions exceed account privileges");
}

/** Administrative token visibility/revocation uses the same target boundary as issuance. */
export async function assertActorMayManagePatUser(tenantId: string, userId: string, actor: AdministrativeActor): Promise<void> {
  assertAdministrativeActor(actor, tenantId);
  if (actor.kind === "system") return;
  const [target, current] = await Promise.all([getAdminUser(tenantId, userId), getAdminUser(tenantId, actor.userId)]);
  if (!target || !current || current.status !== "active") throw new PrivilegeEscalationError("forbidden: user unavailable");
  if (actor.userId !== target.id) {
    const live: AdministrativeActor = { ...actor, scopes: current.scopes };
    assertActorHasScope(live, tenantId, "user:update");
    assertActorMayGrantScopes(live, tenantId, target.scopes);
  }
}

export async function createPat(input: CreatePatInput): Promise<CreatePatResult> {
  assertAdministrativeActor(input.actor, input.tenantId);
  const scopes = input.scopes?.length ? [...new Set(input.scopes.map((scope) => scope.trim()))] : ["workspace:chat"];
  if (scopes.some((scope) => !isAllowedPatScope(scope))) throw new Error("unsupported token scope");
  const target = await getAdminUser(input.tenantId, input.userId);
  if (!target || target.status !== "active") throw new PrivilegeEscalationError("forbidden: target user unavailable");
  await assertDepartmentBelongsToTenant(input.tenantId, target.deptId);
  assertPatScopeCeiling(target.scopes, scopes);
  let createdBy = input.createdBy;
  if (input.actor.kind === "user") {
    const actingUser = input.actor.userId === target.id ? target : await getAdminUser(input.tenantId, input.actor.userId);
    if (!actingUser || actingUser.status !== "active") throw new PrivilegeEscalationError("forbidden: actor unavailable");
    const actor: AdministrativeActor = { ...input.actor, scopes: actingUser.scopes };
    if (actor.userId !== target.id) {
      assertActorHasScope(actor, input.tenantId, "user:update");
      assertActorMayGrantScopes(actor, input.tenantId, target.scopes);
    }
    assertPatScopeCeiling(actor.scopes, scopes);
    createdBy = actor.userId;
  }
  const deptId = target.deptId;
  const plain = generatePatPlaintext();
  const tokenHash = hashToken(plain);
  const tokenPrefix = plain.slice(0, 12);
  const days = input.expireDays ?? defaultExpireDays();
  const expireAt = new Date(Date.now() + days * 24 * 60 * 60 * 1000);
  if (resolveDatabaseConfig().dialect === "mysql") {
    const record = await createMysqlPatRow({
      tenantId: input.tenantId,
      userId: input.userId,
      deptId,
      name: input.name.trim(),
      tokenHash,
      tokenPrefix,
      scopes,
      expireAt,
      createdBy,
    });
    return { record, token: plain };
  }

  const db = getIamDb();
  const inserted = await db
    .insert(patTable)
    .values({
      tenantId: input.tenantId,
      userId: input.userId,
      deptId,
      name: input.name.trim(),
      tokenHash,
      tokenPrefix,
      scopes,
      status: "active",
      expireAt,
      createdBy,
    })
    .returning();

  const row = inserted[0];
  if (!row) throw new Error("create pat failed");
  return { record: rowToRecord(row), token: plain };
}

export async function listPats(filter: {
  tenantId: string;
  userId?: string;
}): Promise<PatRecord[]> {
  if (resolveDatabaseConfig().dialect === "mysql") {
    return listMysqlPats(filter.tenantId, filter.userId);
  }
  const db = getIamDb();
  const cond = filter.userId
    ? and(eq(patTable.tenantId, filter.tenantId), eq(patTable.userId, filter.userId))
    : eq(patTable.tenantId, filter.tenantId);
  const rows = await db.select().from(patTable).where(cond).orderBy(desc(patTable.createdAt));
  return rows.map(rowToRecord);
}

export async function revokePat(id: number, tenantId: string): Promise<PatRecord | null> {
  if (resolveDatabaseConfig().dialect === "mysql") {
    const result = await revokeMysqlPat(id, tenantId);
    if (result) await recordPatRevocation(result.tokenHash);
    return result?.record ?? null;
  }
  const db = getIamDb();
  const [existing] = await db
    .select({ tokenHash: patTable.tokenHash })
    .from(patTable)
    .where(and(eq(patTable.id, id), eq(patTable.tenantId, tenantId)))
    .limit(1);
  const updated = await db
    .update(patTable)
    .set({ status: "revoked", updatedAt: new Date() })
    .where(and(eq(patTable.id, id), eq(patTable.tenantId, tenantId)))
    .returning();
  if (updated[0] && existing?.tokenHash) {
    await recordPatRevocation(existing.tokenHash);
  }
  return updated[0] ? rowToRecord(updated[0]) : null;
}

export type VerifyPatResult = {
  id: number;
  tenantId: string;
  userId: string;
  deptId: string | null;
  scopes: string[];
  status: PatStatus;
};

export async function verifyPat(plain: string): Promise<VerifyPatResult | null> {
  if (!plain.startsWith("agx-pat-")) return null;
  const tokenHash = hashToken(plain);
  if (resolveDatabaseConfig().dialect === "mysql") {
    return verifyMysqlPat(tokenHash);
  }
  const db = getIamDb();
  const rows = await db.select().from(patTable).where(eq(patTable.tokenHash, tokenHash)).limit(1);
  const row = rows[0];
  if (!row) return null;
  if (row.status === "revoked") return null;
  if (row.expireAt && row.expireAt.getTime() < Date.now()) return null;
  return {
    id: row.id,
    tenantId: row.tenantId,
    userId: row.userId,
    deptId: row.deptId ?? null,
    scopes: Array.isArray(row.scopes) ? row.scopes.map(String) : [],
    status: (row.status as PatStatus) || "active",
  };
}

export async function touchPatLastUsed(id: number): Promise<void> {
  if (resolveDatabaseConfig().dialect === "mysql") {
    await touchMysqlPatLastUsed(id);
    return;
  }
  const db = getIamDb();
  await db.update(patTable).set({ lastUsedAt: new Date(), updatedAt: new Date() }).where(eq(patTable.id, id));
}

export { hashToken as patHashToken };
