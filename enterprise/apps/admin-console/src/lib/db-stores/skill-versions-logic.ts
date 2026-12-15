/**
 * ED-091 · 企业租户技能版本记录纯逻辑（无 IO，双库共用）。
 *
 * 口径（第三批 B 裁决，任务包内暂行）：
 * - D1 模型 A：独立不可变版本记录表 + `enterprise_skills.current_version_id`
 *   指针；回退只切换指针（D3），历史行从不改写；
 * - D2 格式定版前：层 P semver 三段式只作暂行判定（append 的重复/递增
 *   由 `planSkillVersionAppend` 判定），不在建档/PATCH 既有路径上加严；
 * - D4 审批重走未裁决：回退只复用层 P 扫描门（`assertRollbackTargetEligible`
 *   内的 `assertScanAllowsPublish`），不虚构审批重提流程；
 * - D6 平台边界未定版：平台来源技能与安装副本命中版本写入/回退时以
 *   `SkillVersionPlatformCopyBlockedError` 明确拒绝（blocked/unsupported），
 *   不反向修改平台目录生效版本，也不另立副本回退规则；
 * - D7 暂行：版本行只存元数据 + 包 URI/摘要，不复制包体。
 */
import type { ScanVerdict, ShelfStatus, SkillVersionRecordShape } from "@agenticx/config";

export type SkillVersionRecord = {
  id: string;
  tenantId: string;
  skillId: string;
  version: string;
  bundleUri: string | null;
  bundleDigest: string | null;
  shelfStatus: ShelfStatus;
  scanVerdict: ScanVerdict;
  scanSource: string | null;
  scannedAt: string | null;
  scannedBy: string | null;
  scanFindings: unknown[];
  createdAt: string;
  updatedAt: string;
};

/** 本层读取的技能行形态（只含版本/指针/来源判定所需字段）。 */
export type SkillVersionSkillShape = {
  id: string;
  tenantId: string;
  version: string;
  bundleUri: string | null;
  bundleDigest: string | null;
  shelfStatus: ShelfStatus;
  scanVerdict: ScanVerdict;
  scanSource: string | null;
  scannedAt: string | null;
  scannedBy: string | null;
  scanFindings: unknown[];
  origin: string | null;
  installCopyOf: string | null;
  currentVersionId: string | null;
};

export type AppendSkillVersionInput = {
  version: string;
  bundleUri?: string | null;
  bundleDigest?: string | null;
  shelfStatus?: ShelfStatus;
  scanVerdict?: ScanVerdict;
  scanSource?: string | null;
  scannedAt?: string | null;
  scannedBy?: string | null;
  scanFindings?: unknown[];
};

export type RollbackSkillVersionInput = {
  targetVersion: string;
  expectedCurrentVersion?: string | null;
};

export type SkillVersionRollbackResult = {
  record: SkillVersionRecord;
  previousCurrentVersion: string | null;
  currentVersionId: string;
};

/**
 * D6 边界拒绝：平台来源技能（`origin=platform`）与安装副本
 * （`installCopyOf` 非空）不走租户侧版本写入/回退。副本跟随平台生效
 * 版本的最终口径待 D6 定版；当前只明确 blocked/unsupported，不自创规则。
 */
export class SkillVersionPlatformCopyBlockedError extends Error {
  constructor(
    message = "blocked: platform/install-copy skills cannot roll back tenant skill versions (unsupported)",
  ) {
    super(message);
    this.name = "SkillVersionPlatformCopyBlockedError";
  }
}

export function assertTenantOwnedSkillForVersions(skill: SkillVersionSkillShape): void {
  if (skill.origin === "platform" || (skill.installCopyOf != null && skill.installCopyOf.trim() !== "")) {
    throw new SkillVersionPlatformCopyBlockedError();
  }
}

export function skillVersionRecordToShape(record: SkillVersionRecord): SkillVersionRecordShape {
  return {
    version: record.version,
    shelfStatus: record.shelfStatus,
    scanVerdict: record.scanVerdict,
    bundleUri: record.bundleUri,
    bundleDigest: record.bundleDigest,
    createdAt: record.createdAt,
  };
}
