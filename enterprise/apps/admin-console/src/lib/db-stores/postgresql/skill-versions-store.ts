/**
 * admin-console · ED-091 企业租户技能版本记录（PG，D1 模型 A）。
 *
 * 版本行不可变追加 + `enterprise_skills.current_version_id` 指针；回退只
 * 切换指针（D3）。判定走层 P 纯函数（`@agenticx/config` 的
 * `planSkillVersionAppend` / `planSkillVersionRollback`）。
 *
 * DB 接缝：各函数接受可选 `deps.db`（默认懒解析 `getIamDb()`），离线合成
 * 测试可注入最底层数据替身驱动真实业务函数（计划 §5.0 层 B 口径），
 * 新代码不直接散落 `getIamDb()` 调用。
 */
import {
  compareSkillVersionStrings,
  planSkillVersionAppend,
  planSkillVersionRollback,
  SkillVersionConflictError,
  SkillVersionError,
  type ScanVerdict,
  type ShelfStatus,
} from "@agenticx/config";
import { enterpriseSkillVersions, enterpriseSkills } from "@agenticx/db-schema";
import { getIamDb, type IamDb } from "@agenticx/iam-core";
import { and, asc, desc, eq, isNull } from "drizzle-orm";
import { ulid } from "ulid";

import {
  assertTenantOwnedSkillForVersions,
  skillVersionRecordToShape,
  type AppendSkillVersionInput,
  type RollbackSkillVersionInput,
  type SkillVersionRecord,
  type SkillVersionRollbackResult,
  type SkillVersionSkillShape,
} from "../skill-versions-logic";

export type { AppendSkillVersionInput, RollbackSkillVersionInput, SkillVersionRecord };
export { SkillVersionPlatformCopyBlockedError } from "../skill-versions-logic";
export { SkillVersionConflictError, SkillVersionError } from "@agenticx/config";

export type SkillVersionsDeps = {
  db?: IamDb;
  tenantId?: string;
  now?: Date;
};

function resolveDb(deps?: SkillVersionsDeps): IamDb {
  return deps?.db ?? getIamDb();
}

function resolveTenantId(deps?: SkillVersionsDeps): string {
  const tenant = (deps?.tenantId ?? process.env.DEFAULT_TENANT_ID)?.trim();
  if (!tenant) throw new Error("DEFAULT_TENANT_ID is required for skill version persistence.");
  return tenant;
}

function iso(value: unknown): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

type SkillRow = typeof enterpriseSkills.$inferSelect;
type VersionRow = typeof enterpriseSkillVersions.$inferSelect;

function rowToSkillShape(row: SkillRow): SkillVersionSkillShape {
  return {
    id: row.id,
    tenantId: row.tenantId,
    version: row.version,
    bundleUri: row.bundleUri ?? null,
    bundleDigest: row.bundleDigest ?? null,
    shelfStatus: (row.shelfStatus as ShelfStatus) || "draft",
    scanVerdict: (row.scanVerdict as ScanVerdict) ?? null,
    scanSource: row.scanSource ?? null,
    scannedAt: row.scannedAt ?? null,
    scannedBy: row.scannedBy ?? null,
    scanFindings: Array.isArray(row.scanFindings) ? row.scanFindings : [],
    origin: row.origin ?? null,
    installCopyOf: row.installCopyOf ?? null,
    currentVersionId: row.currentVersionId ?? null,
  };
}

function rowToRecord(row: VersionRow): SkillVersionRecord {
  return {
    id: row.id,
    tenantId: row.tenantId,
    skillId: row.skillId,
    version: row.version,
    bundleUri: row.bundleUri ?? null,
    bundleDigest: row.bundleDigest ?? null,
    shelfStatus: (row.shelfStatus as ShelfStatus) || "draft",
    scanVerdict: (row.scanVerdict as ScanVerdict) ?? null,
    scanSource: row.scanSource ?? null,
    scannedAt: row.scannedAt ?? null,
    scannedBy: row.scannedBy ?? null,
    scanFindings: Array.isArray(row.scanFindings) ? row.scanFindings : [],
    createdAt: iso(row.createdAt),
    updatedAt: iso(row.updatedAt),
  };
}

async function loadSkillRow(
  db: IamDb,
  tenantId: string,
  skillId: string,
): Promise<SkillVersionSkillShape | null> {
  const rows = await db
    .select()
    .from(enterpriseSkills)
    .where(and(eq(enterpriseSkills.tenantId, tenantId), eq(enterpriseSkills.id, skillId)))
    .limit(1);
  return rows[0] ? rowToSkillShape(rows[0]) : null;
}

async function loadVersionRecords(
  db: IamDb,
  tenantId: string,
  skillId: string,
  direction: "asc" | "desc",
): Promise<SkillVersionRecord[]> {
  const rows = await db
    .select()
    .from(enterpriseSkillVersions)
    .where(
      and(
        eq(enterpriseSkillVersions.tenantId, tenantId),
        eq(enterpriseSkillVersions.skillId, skillId),
      ),
    )
    .orderBy(
      direction === "asc"
        ? asc(enterpriseSkillVersions.createdAt)
        : desc(enterpriseSkillVersions.createdAt),
    );
  return rows.map(rowToRecord);
}

/** 版本历史（新到旧）。技能不存在（或不属当前租户）抛 `skill not found`。 */
export async function listSkillVersions(
  skillId: string,
  deps?: SkillVersionsDeps,
): Promise<SkillVersionRecord[]> {
  const db = resolveDb(deps);
  const tenantId = resolveTenantId(deps);
  const skill = await loadSkillRow(db, tenantId, skillId);
  if (!skill) throw new Error("skill not found");
  return loadVersionRecords(db, tenantId, skillId, "desc");
}

/**
 * 追加一条不可变版本行并移动现行指针。重复/倒退判定沿层 P 暂行口径
 * （D2 未定版前只在此新入口生效，不回溯加严建档/PATCH 既有路径）。
 * 本函数尚未接线到建档/发布既有流程（090 边界），接线待 D2/D5 裁决。
 */
export async function appendSkillVersion(
  skillId: string,
  input: AppendSkillVersionInput,
  deps?: SkillVersionsDeps,
): Promise<SkillVersionRecord> {
  const db = resolveDb(deps);
  const tenantId = resolveTenantId(deps);
  const now = deps?.now ?? new Date();
  const skill = await loadSkillRow(db, tenantId, skillId);
  if (!skill) throw new Error("skill not found");
  assertTenantOwnedSkillForVersions(skill);

  const existing = await loadVersionRecords(db, tenantId, skillId, "asc");
  const plan = planSkillVersionAppend(existing.map(skillVersionRecordToShape), {
    version: input.version,
    shelfStatus: input.shelfStatus ?? skill.shelfStatus,
    scanVerdict: input.scanVerdict !== undefined ? input.scanVerdict : skill.scanVerdict,
    bundleUri: input.bundleUri ?? skill.bundleUri,
    bundleDigest: input.bundleDigest ?? skill.bundleDigest,
  });

  const id = ulid();
  const row: VersionRow = {
    id,
    tenantId,
    skillId,
    version: plan.currentVersion,
    bundleUri: plan.appendedRecord.bundleUri ?? null,
    bundleDigest: plan.appendedRecord.bundleDigest ?? null,
    scanVerdict: input.scanVerdict !== undefined ? input.scanVerdict : skill.scanVerdict,
    scanSource: input.scanSource ?? skill.scanSource,
    scannedAt: input.scannedAt ?? skill.scannedAt,
    scannedBy: input.scannedBy ?? skill.scannedBy,
    scanFindings: input.scanFindings ?? skill.scanFindings,
    shelfStatus: plan.appendedRecord.shelfStatus ?? skill.shelfStatus,
    createdAt: now,
    updatedAt: now,
  };
  await db.insert(enterpriseSkillVersions).values(row);
  await db
    .update(enterpriseSkills)
    .set({
      currentVersionId: id,
      version: row.version,
      bundleUri: row.bundleUri,
      bundleDigest: row.bundleDigest,
      updatedAt: now,
    })
    .where(and(eq(enterpriseSkills.tenantId, tenantId), eq(enterpriseSkills.id, skillId)));
  return rowToRecord(row);
}

/**
 * 回退 = 指针切换（D3）：只更新技能行现行指针（及同步展示用的
 * version/bundleUri/bundleDigest，与平台目录生效切换同构），历史版本行
 * 不变。资格与乐观校验走层 P（扫描门 + 预期现行版本）；更新条件带现行
 * 指针 CAS，后写者与先写者冲突时整单拒绝并回当前版本（D5 暂行口径仅
 * 限本回退入口）。平台来源/安装副本在入口被明确拒绝（D6）。
 */
export async function rollbackSkillVersion(
  skillId: string,
  input: RollbackSkillVersionInput,
  deps?: SkillVersionsDeps,
): Promise<SkillVersionRollbackResult> {
  const db = resolveDb(deps);
  const tenantId = resolveTenantId(deps);
  const now = deps?.now ?? new Date();
  const skill = await loadSkillRow(db, tenantId, skillId);
  if (!skill) throw new Error("skill not found");
  assertTenantOwnedSkillForVersions(skill);

  const records = await loadVersionRecords(db, tenantId, skillId, "desc");
  const plan = planSkillVersionRollback({
    records: records.map(skillVersionRecordToShape),
    targetVersion: input.targetVersion,
    currentVersion: skill.version,
    expectedCurrentVersion: input.expectedCurrentVersion ?? null,
  });
  const target = records.find(
    (record) => compareSkillVersionStrings(record.version, plan.targetVersion) === 0,
  );
  if (!target) {
    throw new SkillVersionError(
      `rollback target version ${plan.targetVersion} not found in version records`,
    );
  }

  const cas = skill.currentVersionId
    ? eq(enterpriseSkills.currentVersionId, skill.currentVersionId)
    : isNull(enterpriseSkills.currentVersionId);
  const updated = await db
    .update(enterpriseSkills)
    .set({
      currentVersionId: target.id,
      version: target.version,
      bundleUri: target.bundleUri,
      bundleDigest: target.bundleDigest,
      updatedAt: now,
    })
    .where(
      and(
        eq(enterpriseSkills.tenantId, tenantId),
        eq(enterpriseSkills.id, skillId),
        cas,
      ),
    )
    .returning({ id: enterpriseSkills.id });
  if (updated.length === 0) {
    throw new SkillVersionConflictError(
      "skill version conflict: current version changed during rollback",
      {
        currentVersion: skill.version,
        expectedVersion: input.expectedCurrentVersion?.trim() || undefined,
      },
    );
  }
  return {
    record: target,
    previousCurrentVersion: plan.previousCurrentVersion,
    currentVersionId: target.id,
  };
}
