/**
 * ED-091 · 企业租户技能版本判定（纯函数层 P，无 IO）
 *
 * 边界（计划 D1–D7 尚未裁决，本文件不替裁决）：
 * - 只消费版本记录形态做判定/规划，不读写存储、不建表、不接入建档/PATCH/发布路由；
 *   既有 `enterprise_skills.version` 自由透传行为不变。
 * - 版本字符串格式暂按仓库既有形态收敛：列默认 `0.0.0`、夹具 `1.2.3`，
 *   即三段数值核心 + 可选 prerelease/build（semver  precedence），长度上限
 *   沿列宽 varchar(32)；D2 定版后如改口径只改本文件解析层。
 * - 回退规划采用 D3 提案的「指针切换」形态（历史行不变、只改现行版本），
 *   内容回写语义不在本文件；D4 只复用既有扫描门，审批重走与否未裁决、
 *   本文件不实现任何审批流程；D6 平台副本边界未裁决、记录形态不含来源字段。
 * - 并发按 D5 提案做乐观校验判定；生产接线、存储执行与真实回退均阻塞待裁决。
 */

import {
  assertScanAllowsPublish,
  ShelfPublishError,
  type ScanVerdict,
} from "./ecp-shelf-lifecycle";

/** 版本记录形态：本层只读这些字段，不要求任何存储行类型。 */
export type SkillVersionRecordShape = {
  version: string;
  /** 货架状态（`draft`/`published`/`deprecated`），与 090 的 `shelfStatus` 同口径。 */
  shelfStatus?: string | null;
  /** 扫描结论（`safe`/`caution`/`dangerous`/未扫描为 null），沿 090 `scanVerdict` 三态。 */
  scanVerdict?: ScanVerdict;
  bundleUri?: string | null;
  bundleDigest?: string | null;
  createdAt?: string | null;
};

export type SkillVersionAppendPlan = {
  appendedRecord: SkillVersionRecordShape;
  records: readonly SkillVersionRecordShape[];
  currentVersion: string;
};

export type SkillVersionRollbackPlan = {
  records: readonly SkillVersionRecordShape[];
  previousCurrentVersion: string | null;
  currentVersion: string;
  targetVersion: string;
};

export class SkillVersionError extends Error {
  readonly currentVersion?: string;
  readonly expectedVersion?: string;

  constructor(
    message: string,
    options: { currentVersion?: string; expectedVersion?: string } = {},
  ) {
    super(message);
    this.name = "SkillVersionError";
    if (options.currentVersion !== undefined) this.currentVersion = options.currentVersion;
    if (options.expectedVersion !== undefined) this.expectedVersion = options.expectedVersion;
  }
}

/** 乐观校验冲突：拒绝后到写入，并回当前版本信息供调用方提示/重试。 */
export class SkillVersionConflictError extends SkillVersionError {
  constructor(
    message: string,
    options: { currentVersion?: string; expectedVersion?: string } = {},
  ) {
    super(message, options);
    this.name = "SkillVersionConflictError";
  }
}

/** 列宽上限：`enterprise_skills.version` 与平台目录版本列均为 varchar(32)。 */
const SKILL_VERSION_MAX_LENGTH = 32;

const SKILL_VERSION_PATTERN =
  /^v?(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?$/;

type ParsedSkillVersion = {
  trimmed: string;
  core: readonly [number, number, number];
  prerelease: readonly (number | string)[] | null;
};

function parseSkillVersion(version: unknown): ParsedSkillVersion {
  if (typeof version !== "string" || version.trim() === "") {
    throw new SkillVersionError(
      "invalid skill version string: version is required and must be a string",
    );
  }
  const trimmed = version.trim();
  if (trimmed.length > SKILL_VERSION_MAX_LENGTH) {
    throw new SkillVersionError(
      `invalid skill version string: ${trimmed} exceeds ${SKILL_VERSION_MAX_LENGTH} characters`,
    );
  }
  const match = SKILL_VERSION_PATTERN.exec(trimmed);
  if (!match) {
    throw new SkillVersionError(
      `invalid skill version string: ${trimmed} is not a MAJOR.MINOR.PATCH version`,
    );
  }
  const [, major, minor, patch, prereleaseRaw] = match;
  const prerelease = prereleaseRaw
    ? prereleaseRaw.split(".").map((part) => {
        if (/^\d+$/.test(part)) {
          if (part.length > 1 && part.startsWith("0")) {
            throw new SkillVersionError(
              `invalid skill version string: ${trimmed} has a numeric prerelease identifier with a leading zero`,
            );
          }
          return Number(part);
        }
        return part;
      })
    : null;
  return {
    trimmed,
    core: [Number(major), Number(minor), Number(patch)],
    prerelease,
  };
}

function compareParsedSkillVersions(a: ParsedSkillVersion, b: ParsedSkillVersion): number {
  for (let i = 0; i < 3; i += 1) {
    const left = a.core[i] ?? 0;
    const right = b.core[i] ?? 0;
    if (left !== right) return left < right ? -1 : 1;
  }
  if (a.prerelease === null && b.prerelease === null) return 0;
  if (a.prerelease === null) return 1;
  if (b.prerelease === null) return -1;
  const shared = Math.min(a.prerelease.length, b.prerelease.length);
  for (let i = 0; i < shared; i += 1) {
    const left = a.prerelease[i];
    const right = b.prerelease[i];
    if (left === right) continue;
    if (typeof left === "number" && typeof right === "number") return left < right ? -1 : 1;
    if (typeof left === "number") return -1;
    if (typeof right === "number") return 1;
    return String(left) < String(right) ? -1 : 1;
  }
  if (a.prerelease.length === b.prerelease.length) return 0;
  return a.prerelease.length < b.prerelease.length ? -1 : 1;
}

/** semver precedence 比较：-1/0/1；build 元数据不参与先后；非法字符串抛 `SkillVersionError`。 */
export function compareSkillVersionStrings(a: string, b: string): number {
  return compareParsedSkillVersions(parseSkillVersion(a), parseSkillVersion(b));
}

function extractVersionString(
  input: string | SkillVersionRecordShape | null | undefined,
): string | null {
  if (input === null || input === undefined) return null;
  const raw = typeof input === "string" ? input : input.version;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  return raw.trim();
}

function versionsEqual(a: string, b: string): boolean {
  try {
    return compareSkillVersionStrings(a, b) === 0;
  } catch {
    return a.trim() === b.trim();
  }
}

/** 校验版本字符串格式与长度，通过时返回去空白后的字符串（保留可选 `v` 前缀）。 */
export function validateSkillVersionString(version: string | null | undefined): string {
  return parseSkillVersion(version).trimmed;
}

/**
 * 新版本必须严格大于现行版本：重复（precedence 相等）与倒退均拒绝。
 * `currentVersion` 为空表示建档尚无现行版本，只校验候选格式。
 */
export function assertVersionMonotonic(
  candidate: string,
  currentVersion?: string | SkillVersionRecordShape | null,
): void {
  const candidateParsed = parseSkillVersion(candidate);
  const currentRaw = extractVersionString(currentVersion);
  if (currentRaw === null) return;
  const currentParsed = parseSkillVersion(currentRaw);
  const comparison = compareParsedSkillVersions(candidateParsed, currentParsed);
  if (comparison === 0) {
    throw new SkillVersionError(
      `duplicate skill version: ${candidateParsed.trimmed} is already the current version ${currentParsed.trimmed}`,
      { currentVersion: currentParsed.trimmed },
    );
  }
  if (comparison < 0) {
    throw new SkillVersionError(
      `skill version regression: ${candidateParsed.trimmed} must be greater than current version ${currentParsed.trimmed}`,
      { currentVersion: currentParsed.trimmed },
    );
  }
}

/**
 * 乐观校验：提交方预期现行版本与实际现行版本不一致时抛冲突错误并回实际版本。
 * 未提供预期版本、或尚无现行版本（建档）时不判定。
 */
export function assertExpectedCurrentVersion(
  expectedCurrentVersion: string | null | undefined,
  currentVersion: string | SkillVersionRecordShape | null | undefined,
): void {
  if (typeof expectedCurrentVersion !== "string" || expectedCurrentVersion.trim() === "") {
    return;
  }
  const expected = expectedCurrentVersion.trim();
  const actual = extractVersionString(currentVersion);
  if (actual === null) return;
  if (!versionsEqual(expected, actual)) {
    throw new SkillVersionConflictError(
      `skill version conflict: expected current version ${expected} but actual current version is ${actual}`,
      { currentVersion: actual, expectedVersion: expected },
    );
  }
}

/**
 * 回退目标资格：必须已发布且扫描结论仍允许发布（复用既有 `assertScanAllowsPublish`，
 * `caution` 可放行、`dangerous`/未扫描拒绝）；已是现行版本时拒绝无意义的指针切换；
 * 给出预期现行版本时同时做乐观校验。是否重走审批属 D4，未在本层实现。
 */
export function assertRollbackTargetEligible(
  target: SkillVersionRecordShape | null | undefined,
  options: {
    currentVersion?: string | SkillVersionRecordShape | null;
    expectedCurrentVersion?: string | null;
  } = {},
): void {
  if (!target || typeof target !== "object") {
    throw new SkillVersionError("rollback target version record is required");
  }
  const version = validateSkillVersionString(target.version);
  if (target.shelfStatus !== "published") {
    throw new SkillVersionError(
      `rollback target version ${version} must be published (got ${target.shelfStatus ?? "null"})`,
    );
  }
  try {
    assertScanAllowsPublish(target.scanVerdict ?? null);
  } catch (error) {
    if (error instanceof ShelfPublishError) {
      throw new SkillVersionError(
        `rollback target version ${version} scan verdict does not allow rollback: ${error.message}`,
      );
    }
    throw error;
  }
  const current = extractVersionString(options.currentVersion);
  if (current !== null && versionsEqual(version, current)) {
    throw new SkillVersionError(
      `rollback target version ${version} is already the current version`,
      { currentVersion: current },
    );
  }
  assertExpectedCurrentVersion(options.expectedCurrentVersion, current);
}

/**
 * 追加规划（FR-1 层 P）：候选版本须未出现过且相对最后一条记录严格递增；
 * 返回新记录副本与「既有记录原样 + 新记录」的新数组，不修改入参数组及其元素。
 * 真实落库（层 B）须待 D1 存储裁决、迁移批准与离线接缝，未在本层执行。
 */
export function planSkillVersionAppend(
  existingRecords: readonly SkillVersionRecordShape[],
  candidate: SkillVersionRecordShape,
): SkillVersionAppendPlan {
  if (!Array.isArray(existingRecords)) {
    throw new SkillVersionError("existing skill version records must be an array");
  }
  if (!candidate || typeof candidate !== "object") {
    throw new SkillVersionError("new skill version record is required");
  }
  const version = validateSkillVersionString(candidate.version);
  for (const existing of existingRecords) {
    if (
      existing &&
      typeof existing.version === "string" &&
      versionsEqual(existing.version, version)
    ) {
      throw new SkillVersionError(
        `duplicate skill version: ${version} already exists in version records`,
        { currentVersion: existing.version.trim() },
      );
    }
  }
  const last = existingRecords[existingRecords.length - 1];
  if (last) assertVersionMonotonic(version, last.version);

  const appendedRecord: SkillVersionRecordShape = { ...candidate, version };
  return {
    appendedRecord,
    records: [...existingRecords, appendedRecord],
    currentVersion: version,
  };
}

/**
 * 回退指针切换规划（D3 提案的层 P 形态）：在既有记录中定位目标版本、判定资格与
 * 乐观校验后，只返回「记录原样 + 新现行版本」，不改写任何历史记录形态。
 * 指针真切换属层 B 存储执行，待 D1/D3/D4 裁决，未在本层执行。
 */
export function planSkillVersionRollback(input: {
  records: readonly SkillVersionRecordShape[];
  targetVersion: string;
  currentVersion?: string | SkillVersionRecordShape | null;
  expectedCurrentVersion?: string | null;
}): SkillVersionRollbackPlan {
  if (!input || !Array.isArray(input.records)) {
    throw new SkillVersionError("skill version records must be an array");
  }
  const targetVersion = validateSkillVersionString(input.targetVersion);
  const target = input.records.find(
    (record) =>
      record &&
      typeof record.version === "string" &&
      versionsEqual(record.version, targetVersion),
  );
  if (!target) {
    throw new SkillVersionError(
      `rollback target version ${targetVersion} not found in version records`,
    );
  }
  assertRollbackTargetEligible(target, {
    currentVersion: input.currentVersion,
    expectedCurrentVersion: input.expectedCurrentVersion,
  });
  return {
    records: [...input.records],
    previousCurrentVersion: extractVersionString(input.currentVersion),
    currentVersion: validateSkillVersionString(target.version),
    targetVersion: validateSkillVersionString(target.version),
  };
}
