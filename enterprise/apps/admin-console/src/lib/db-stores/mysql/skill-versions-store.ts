/**
 * admin-console · ED-091 企业租户技能版本记录（MySQL 镜像，D1 模型 A）。
 *
 * 与 PG 版同语义：版本行不可变追加 + `enterprise_skills.current_version_id`
 * 指针，回退只切换指针（D3），判定走层 P 纯函数。DB 经可注入接缝
 * `deps.db` 取得（默认懒解析 `getAdminMysqlDb()`）。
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
import { enterpriseSkillVersions, enterpriseSkills } from "@agenticx/db-schema/mysql";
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
import { getAdminMysqlDb } from "./database";

export type { AppendSkillVersionInput, RollbackSkillVersionInput, SkillVersionRecord };
export { SkillVersionPlatformCopyBlockedError } from "../skill-versions-logic";
export { SkillVersionConflictError, SkillVersionError } from "@agenticx/config";

export type SkillVersionsDb = ReturnType<typeof getAdminMysqlDb>;

export type SkillVersionsDeps = {
  db?: SkillVersionsDb;
  tenantId?: string;
  now?: Date;
};

function resolveDb(deps?: SkillVersionsDeps): SkillVersionsDb {
  return deps?.db ?? getAdminMysqlDb();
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
  db: SkillVersionsDb,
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
  db: SkillVersionsDb,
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

function versionsEqual(a: string, b: string): boolean {
  try {
    return compareSkillVersionStrings(a, b) === 0;
  } catch {
    return a.trim() === b.trim();
  }
}

function normBundlePart(v: string | null | undefined): string {
  return (v ?? "").trim();
}

/**
 * CAS 移动现行指针（与 `rollbackSkillVersion` 同构）：更新条件带当前指针
 * 等值或 IS NULL，后写者与先写者冲突时抛 `SkillVersionConflictError`。
 */
async function casMoveSkillPointer(
  db: SkillVersionsDb,
  tenantId: string,
  skillId: string,
  expectedCurrentVersionId: string | null,
  target: Pick<SkillVersionRecord, "id" | "version" | "bundleUri" | "bundleDigest">,
  now: Date,
): Promise<void> {
  const cas = expectedCurrentVersionId
    ? eq(enterpriseSkills.currentVersionId, expectedCurrentVersionId)
    : isNull(enterpriseSkills.currentVersionId);
  const result = (await db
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
    )) as unknown as [{ affectedRows: number }];
  if (!result[0] || result[0].affectedRows !== 1) {
    throw new SkillVersionConflictError(
      "skill version conflict: current version changed during publish",
      { currentVersion: target.version },
    );
  }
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
 * ED-091 发布接线后由 `recordSkillVersionOnPublish` 在发布链调用；指针
 * 更新带 CAS，冲突时版本行已插入为孤行，重试发布走幂等路径收敛。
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
  await casMoveSkillPointer(db, tenantId, skillId, skill.currentVersionId, rowToRecord(row), now);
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
  const result = (await db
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
    )) as unknown as [{ affectedRows: number }];
  if (!result[0] || result[0].affectedRows !== 1) {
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

/** ED-091 发布接线：发布时刻登记已发布版本行。幂等/拒绝/CAS 语义见计划 §6 FR-1..FR-4。 */
export async function recordSkillVersionOnPublish(
  skillId: string,
  deps?: SkillVersionsDeps,
): Promise<SkillVersionRecord> {
  const db = resolveDb(deps);
  const tenantId = resolveTenantId(deps);
  const now = deps?.now ?? new Date();
  const skill = await loadSkillRow(db, tenantId, skillId);
  if (!skill) throw new Error("skill not found");
  assertTenantOwnedSkillForVersions(skill);

  const records = await loadVersionRecords(db, tenantId, skillId, "asc");
  const found = records.find((r) => versionsEqual(r.version, skill.version));
  if (found) {
    if (
      normBundlePart(found.bundleDigest) !== normBundlePart(skill.bundleDigest) ||
      normBundlePart(found.bundleUri) !== normBundlePart(skill.bundleUri)
    ) {
      throw new SkillVersionError(
        `skill version ${skill.version} already recorded with different bundle content; bump the version before republishing`,
        { currentVersion: found.version },
      );
    }
    // 同版同内容：幂等跳过追加；指针不在本行时按行 CAS 修复（上次部分失败的重试收敛点）。
    if (skill.currentVersionId !== found.id) {
      await casMoveSkillPointer(db, tenantId, skillId, skill.currentVersionId, found, now);
    }
    return found;
  }
  return appendSkillVersion(
    skillId,
    {
      version: skill.version,
      shelfStatus: "published",
      bundleUri: skill.bundleUri,
      bundleDigest: skill.bundleDigest,
      scanVerdict: skill.scanVerdict,
      scanSource: skill.scanSource,
      scannedAt: skill.scannedAt,
      scannedBy: skill.scannedBy,
      scanFindings: skill.scanFindings,
    },
    { db, tenantId, now },
  );
}
