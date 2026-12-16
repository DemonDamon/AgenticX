/**
 * ED-088（B2）· 组织快照同步执行面（MySQL 镜像）。
 *
 * 与 PG 版同语义：preview 零写入计算纯差异计划；apply 在事务内按计划
 * 处置并写映射、运行记录（处置清单 + preimage）与审计。部门缺席快照只
 * 归档映射（不删行）；新建用户随机初始密码 + 默认 member 角色，不重置
 * 既有用户密码。DB 经可注入接缝 `deps.db`（默认 `getMysqlRepositoryDb()`）。
 */
import { hashPassword } from "@agenticx/auth";
import {
  auditEvents,
  departments,
  organizationSyncMappings,
  organizationSyncRuns,
  organizations,
  roles,
  userRoles,
  users,
} from "@agenticx/db-schema/mysql";
import { and, eq, isNull } from "drizzle-orm";
import { randomInt } from "node:crypto";
import { ulid } from "ulid";

import type { MySqlDrizzleDb } from "../../database/mysql";
import { assertActorHasScope, type AdministrativeActor } from "../privilege-guard";
import {
  buildOrganizationSyncPlan,
  type OrgSyncLocalState,
  type OrgSyncOperation,
  type OrgSyncPlan,
  type OrgSyncSnapshot,
} from "../organization-sync-plan";
import { getMysqlRepositoryDb } from "./db";

export type OrganizationSyncMysqlDeps = {
  db?: MySqlDrizzleDb;
  now?: Date;
  hashPassword?: (plain: string) => Promise<string>;
  generatePassword?: () => string;
};

export type OrganizationSyncState = OrgSyncLocalState & { defaultOrgId: string | null };

export type ApplyOrganizationSyncInput = {
  actor: AdministrativeActor;
  source?: string;
};

export type ApplyOrganizationSyncResult = {
  runId: string;
  summary: OrgSyncPlan["summary"];
  plan: OrgSyncPlan;
  preimage: unknown[];
};

function genPw(): string {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789!@#$%";
  let out = "";
  for (let i = 0; i < 12; i++) out += chars[randomInt(0, chars.length)]!;
  return out;
}

async function resolveDb(deps?: OrganizationSyncMysqlDeps): Promise<MySqlDrizzleDb> {
  return deps?.db ?? getMysqlRepositoryDb();
}

function timeValue(v: unknown): number {
  if (v instanceof Date) return v.getTime();
  const t = new Date(String(v)).getTime();
  return Number.isNaN(t) ? 0 : t;
}

async function loadStateMysql(
  tenantId: string,
  deps?: OrganizationSyncMysqlDeps,
): Promise<OrganizationSyncState> {
  const db = await resolveDb(deps);
  const deptRows = await db
    .select()
    .from(departments)
    .where(eq(departments.tenantId, tenantId));
  const userRows = await db
    .select({
      id: users.id,
      email: users.email,
      displayName: users.displayName,
      deptId: users.deptId,
      status: users.status,
      phone: users.phone,
      employeeNo: users.employeeNo,
      jobTitle: users.jobTitle,
    })
    .from(users)
    .where(
      and(
        eq(users.tenantId, tenantId),
        eq(users.isDeleted, false),
        isNull(users.deletedAt),
      ),
    );
  const mappingRows = await db
    .select()
    .from(organizationSyncMappings)
    .where(eq(organizationSyncMappings.tenantId, tenantId));
  const orgRows = await db
    .select()
    .from(organizations)
    .where(eq(organizations.tenantId, tenantId));
  const defaultOrgId =
    orgRows.length > 0
      ? [...orgRows].sort((a, b) => timeValue(a.createdAt) - timeValue(b.createdAt))[0]!.id
      : null;
  return {
    departments: deptRows.map((r) => ({
      id: r.id,
      parentId: r.parentId,
      name: r.name,
      path: r.path,
    })),
    users: userRows.map((r) => ({
      id: r.id,
      email: r.email,
      displayName: r.displayName,
      deptId: r.deptId,
      status: r.status,
      phone: r.phone ?? null,
      employeeNo: r.employeeNo ?? null,
      jobTitle: r.jobTitle ?? null,
    })),
    mappings: mappingRows.map((r) => ({
      entityKind: r.entityKind as "department" | "user",
      externalId: r.externalId,
      localId: r.localId,
      status: r.status,
    })),
    defaultOrgId,
  };
}

function joinPath(parentPath: string, name: string): string {
  return parentPath === "" ? `/${name}/` : `${parentPath.replace(/\/$/, "")}/${name}/`;
}

async function applyMysql(
  tenantId: string,
  snapshot: OrgSyncSnapshot,
  input: ApplyOrganizationSyncInput,
  deps?: OrganizationSyncMysqlDeps,
): Promise<ApplyOrganizationSyncResult> {
  assertActorHasScope(input.actor, tenantId, "user:create");
  const db = await resolveDb(deps);
  const now = deps?.now ?? new Date();
  const state = await loadStateMysql(tenantId, deps);
  const plan = buildOrganizationSyncPlan(snapshot, state);
  const deptCreates = plan.operations.filter(
    (op) => op.kind === "department" && op.action === "create",
  );
  if (deptCreates.length > 0 && !state.defaultOrgId) {
    throw new Error("no organization for tenant");
  }

  const deptById = new Map(state.departments.map((d) => [d.id, { ...d }]));
  const userById = new Map(state.users.map((u) => [u.id, { ...u }]));
  const externalDeptLocal = new Map<string, string>(
    state.mappings
      .filter((m) => m.entityKind === "department")
      .map((m) => [m.externalId, m.localId]),
  );
  const externalUserLocal = new Map<string, string>(
    state.mappings
      .filter((m) => m.entityKind === "user")
      .map((m) => [m.externalId, m.localId]),
  );
  for (const op of plan.operations) {
    if (op.action === "update") {
      if (op.kind === "department") externalDeptLocal.set(op.externalId, op.localId);
      else externalUserLocal.set(op.externalId, op.localId);
    }
  }
  for (const w of plan.mappingWrites) {
    if (w.localId) {
      if (w.entityKind === "department") externalDeptLocal.set(w.externalId, w.localId);
      else externalUserLocal.set(w.externalId, w.localId);
    }
  }

  const preimage: unknown[] = [];
  for (const op of plan.operations) {
    if (op.kind === "department" && op.action === "update") {
      const before = deptById.get(op.localId);
      preimage.push({
        kind: op.kind,
        action: op.action,
        externalId: op.externalId,
        localId: op.localId,
        before: before ? { name: before.name, parentId: before.parentId, path: before.path } : null,
      });
    } else if (op.kind === "user" && op.action === "update") {
      const before = userById.get(op.localId);
      preimage.push({
        kind: op.kind,
        action: op.action,
        externalId: op.externalId,
        localId: op.localId,
        before: before
          ? {
              displayName: before.displayName,
              email: before.email,
              deptId: before.deptId,
              status: before.status,
              phone: before.phone,
              employeeNo: before.employeeNo,
              jobTitle: before.jobTitle,
            }
          : null,
      });
    } else if (op.action === "disable") {
      const before = op.kind === "user" ? userById.get(op.localId) : deptById.get(op.localId);
      preimage.push({
        kind: op.kind,
        action: op.action,
        externalId: op.externalId,
        localId: op.localId,
        before: before ? { ...(before as Record<string, unknown>) } : null,
      });
    }
  }

  const runId = ulid();
  const createdLocalByExternal = new Map<string, string>();
  const hashFn = deps?.hashPassword ?? hashPassword;
  const genFn = deps?.generatePassword ?? genPw;

  await db.transaction(async (tx) => {
    type DeptCreateOrUpdateOp =
      | Extract<OrgSyncOperation, { kind: "department"; action: "create" }>
      | Extract<OrgSyncOperation, { kind: "department"; action: "update" }>;
    const deptOps = plan.operations.filter(
      (op): op is DeptCreateOrUpdateOp =>
        op.kind === "department" && (op.action === "create" || op.action === "update"),
    );
    const pending = [...deptOps];
    const processedExternal = new Set<string>();
    while (pending.length > 0) {
      const parentExtOf = (op: DeptCreateOrUpdateOp): string | null => {
        if (op.action === "create") return op.parentExternalId;
        return op.changes.parentExternalId ? op.changes.parentExternalId.toExternalId : null;
      };
      const pendingExt = new Set(pending.map((o) => o.externalId));
      let ready = pending.filter((op) => {
        const p = parentExtOf(op);
        return p === null || !pendingExt.has(p) || processedExternal.has(p);
      });
      if (ready.length === 0) ready = [[...pending].sort((a, b) => (a.externalId < b.externalId ? -1 : 1))[0]!];
      ready.sort((a, b) => (a.externalId < b.externalId ? -1 : a.externalId > b.externalId ? 1 : 0));
      for (const op of ready) {
        pending.splice(pending.indexOf(op), 1);
        processedExternal.add(op.externalId);
        if (op.action === "create") {
          const parentLocalId = op.parentExternalId
            ? (externalDeptLocal.get(op.parentExternalId) ?? null)
            : null;
          const parent = parentLocalId ? deptById.get(parentLocalId) : undefined;
          const path = joinPath(parent?.path ?? "", op.name);
          const id = ulid();
          await tx.insert(departments).values({
            id,
            tenantId,
            orgId: state.defaultOrgId!,
            parentId: parentLocalId,
            name: op.name,
            path,
            createdAt: now,
            updatedAt: now,
          });
          deptById.set(id, { id, parentId: parentLocalId, name: op.name, path });
          externalDeptLocal.set(op.externalId, id);
          createdLocalByExternal.set(`department:${op.externalId}`, id);
        } else {
          const model = deptById.get(op.localId);
          if (!model) continue;
          const newName = op.changes.name?.to ?? model.name;
          let newParentLocalId = model.parentId;
          if (op.changes.parentExternalId) {
            const toExt = op.changes.parentExternalId.toExternalId;
            newParentLocalId = toExt ? (externalDeptLocal.get(toExt) ?? null) : null;
          }
          const parentModel = newParentLocalId ? deptById.get(newParentLocalId) : undefined;
          if (parentModel && parentModel.path.startsWith(model.path)) {
            throw new Error("cannot move department into its subtree");
          }
          const oldPath = model.path;
          const newPath = joinPath(parentModel?.path ?? "", newName);
          if (newPath !== oldPath || newName !== model.name || newParentLocalId !== model.parentId) {
            await tx
              .update(departments)
              .set({ name: newName, parentId: newParentLocalId, path: newPath, updatedAt: now })
              .where(and(eq(departments.tenantId, tenantId), eq(departments.id, op.localId)));
            model.name = newName;
            model.parentId = newParentLocalId;
            model.path = newPath;
            if (oldPath !== newPath) {
              for (const d of deptById.values()) {
                if (d.id === op.localId || !d.path.startsWith(oldPath)) continue;
                const suffix = d.path.slice(oldPath.length);
                const merged = `${newPath.replace(/\/$/, "")}/${suffix.replace(/^\//, "")}`;
                const finalPath = merged.endsWith("/") ? merged : `${merged}/`;
                await tx
                  .update(departments)
                  .set({ path: finalPath, updatedAt: now })
                  .where(and(eq(departments.tenantId, tenantId), eq(departments.id, d.id)));
                d.path = finalPath;
              }
            }
          }
        }
      }
    }

    const memberRoles = await tx
      .select()
      .from(roles)
      .where(and(eq(roles.tenantId, tenantId), eq(roles.code, "member")))
      .limit(1);
    for (const op of plan.operations) {
      if (op.kind !== "user") continue;
      if (op.action === "create") {
        const deptLocalId = op.deptExternalId
          ? (externalDeptLocal.get(op.deptExternalId) ?? null)
          : null;
        const id = ulid();
        const passwordHash = await hashFn(genFn());
        await tx.insert(users).values({
          id,
          tenantId,
          deptId: deptLocalId,
          email: op.email,
          displayName: op.displayName,
          passwordHash,
          mustChangePassword: false,
          status: "active",
          phone: op.phone,
          employeeNo: op.employeeNo,
          jobTitle: op.jobTitle,
          failedLoginCount: 0,
          lockedUntil: null,
          isDeleted: false,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        });
        if (memberRoles[0]) {
          await tx.insert(userRoles).values({
            tenantId,
            userId: id,
            roleId: memberRoles[0].id,
            scopeOrgId: state.defaultOrgId,
            scopeDeptId: deptLocalId,
            createdAt: now,
            updatedAt: now,
          });
        }
        externalUserLocal.set(op.externalId, id);
        createdLocalByExternal.set(`user:${op.externalId}`, id);
      } else if (op.action === "update") {
        const set: Record<string, unknown> = { updatedAt: now };
        if (op.changes.displayName) set.displayName = op.changes.displayName.to;
        if (op.changes.email) set.email = op.changes.email.to;
        if (op.changes.deptExternalId) {
          const toExt = op.changes.deptExternalId.toExternalId;
          set.deptId = toExt ? (externalDeptLocal.get(toExt) ?? null) : null;
        }
        if (op.changes.status) set.status = op.changes.status.to;
        if (op.changes.phone) set.phone = op.changes.phone.to;
        if (op.changes.employeeNo) set.employeeNo = op.changes.employeeNo.to;
        if (op.changes.jobTitle) set.jobTitle = op.changes.jobTitle.to;
        await tx
          .update(users)
          .set(set)
          .where(and(eq(users.tenantId, tenantId), eq(users.id, op.localId)));
      } else if (op.action === "disable") {
        await tx
          .update(users)
          .set({ status: "disabled", updatedAt: now })
          .where(and(eq(users.tenantId, tenantId), eq(users.id, op.localId)));
      }
    }

    const existingMappingByKey = new Map(
      state.mappings.map((m) => [`${m.entityKind}:${m.externalId}`, m]),
    );
    for (const w of plan.mappingWrites) {
      const localId =
        w.localId ??
        externalDeptLocal.get(w.externalId) ??
        externalUserLocal.get(w.externalId) ??
        createdLocalByExternal.get(`${w.entityKind}:${w.externalId}`);
      if (!localId) throw new Error(`organization sync mapping target unresolved: ${w.externalId}`);
      const key = `${w.entityKind}:${w.externalId}`;
      const existing = existingMappingByKey.get(key);
      if (existing) {
        await tx
          .update(organizationSyncMappings)
          .set({ localId, status: w.status, updatedAt: now })
          .where(
            and(
              eq(organizationSyncMappings.tenantId, tenantId),
              eq(organizationSyncMappings.entityKind, w.entityKind),
              eq(organizationSyncMappings.externalId, w.externalId),
            ),
          );
      } else {
        await tx.insert(organizationSyncMappings).values({
          id: ulid(),
          tenantId,
          entityKind: w.entityKind,
          externalId: w.externalId,
          localId,
          status: w.status,
          createdAt: now,
          updatedAt: now,
        });
      }
    }

    for (const op of plan.operations) {
      if (op.action === "create") {
        preimage.push({
          kind: op.kind,
          action: "create",
          externalId: op.externalId,
          localId: createdLocalByExternal.get(`${op.kind}:${op.externalId}`) ?? null,
          before: null,
        });
      }
    }

    await tx.insert(organizationSyncRuns).values({
      id: runId,
      tenantId,
      source: input.source ?? snapshot.source ?? "snapshot",
      status: "applied",
      triggeredBy: input.actor.kind === "user" ? input.actor.userId : null,
      summary: plan.summary as unknown as Record<string, unknown>,
      operations: plan.operations as unknown as unknown[],
      preimage,
      createdAt: now,
      updatedAt: now,
    });

    await tx.insert(auditEvents).values({
      id: ulid(),
      tenantId,
      actorUserId: input.actor.kind === "user" ? input.actor.userId : null,
      eventType: "iam.organization_sync.apply",
      targetKind: "organization_sync_run",
      targetId: runId,
      detail: { summary: plan.summary as unknown as Record<string, unknown>, source: input.source ?? snapshot.source ?? "snapshot" },
      createdAt: now,
      updatedAt: now,
    });
  });

  return { runId, summary: plan.summary, plan, preimage };
}

export const mysqlOrganizationSync = {
  dialect: "mysql" as const,
  loadOrganizationSyncState: (tenantId: string, deps?: OrganizationSyncMysqlDeps) =>
    loadStateMysql(tenantId, deps),
  previewOrganizationSync: async (
    tenantId: string,
    snapshot: OrgSyncSnapshot,
    deps?: OrganizationSyncMysqlDeps,
  ): Promise<OrgSyncPlan> => {
    const state = await loadStateMysql(tenantId, deps);
    return buildOrganizationSyncPlan(snapshot, state);
  },
  applyOrganizationSync: (tenantId: string, snapshot: OrgSyncSnapshot, input: ApplyOrganizationSyncInput, deps?: OrganizationSyncMysqlDeps) =>
    applyMysql(tenantId, snapshot, input, deps),
};
