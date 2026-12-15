import { describe, expect, it } from "vitest";

import {
  assertExpectedCurrentVersion,
  assertRollbackTargetEligible,
  assertVersionMonotonic,
  compareSkillVersionStrings,
  planSkillVersionAppend,
  planSkillVersionRollback,
  SkillVersionConflictError,
  SkillVersionError,
  validateSkillVersionString,
  type SkillVersionRecordShape,
} from "../ecp-skill-version";

/** 合成静态记录夹具（ED-091 层 P）：不执行样本、不连库、不含真实技能正文。 */
function record(overrides: Partial<SkillVersionRecordShape> = {}): SkillVersionRecordShape {
  return {
    version: "1.0.0",
    shelfStatus: "published",
    scanVerdict: "safe",
    bundleUri: "bundle://synthetic-skill/1.0.0",
    bundleDigest: "sha256:synthetic-digest",
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

describe("ecp-skill-version (ED-091 layer P)", () => {
  it("test_version_string_rules: accepts strictly increasing versions and rejects duplicate, regression and malformed strings", () => {
    expect(validateSkillVersionString(" 1.2.3 ")).toBe("1.2.3");
    expect(validateSkillVersionString("0.0.0")).toBe("0.0.0");

    expect(() => assertVersionMonotonic("1.2.4", "1.2.3")).not.toThrow();
    expect(() => assertVersionMonotonic("1.3.0", "1.2.9")).not.toThrow();
    expect(() => assertVersionMonotonic("2.0.0", "1.9.9")).not.toThrow();
    expect(() => assertVersionMonotonic("0.0.1", "0.0.0")).not.toThrow();
    expect(() => assertVersionMonotonic("1.0.0", "1.0.0-alpha")).not.toThrow();
    expect(() => assertVersionMonotonic("1.2.3", null)).not.toThrow();

    expect(() => assertVersionMonotonic("1.2.3", "1.2.3")).toThrow(SkillVersionError);
    expect(() => assertVersionMonotonic("1.2.3", "1.2.3")).toThrow(/duplicate/i);
    expect(() => assertVersionMonotonic("1.2.3", "1.2.4")).toThrow(/greater|regression/i);
    expect(() => assertVersionMonotonic("0.9.9", "1.0.0")).toThrow(SkillVersionError);

    for (const invalid of ["", "   ", "abc", "1.2", "1.2.3.4", "1..3", "01.2.3", "1.2.x", "-1.2.3"]) {
      expect(() => validateSkillVersionString(invalid), invalid).toThrow(SkillVersionError);
    }
    expect(() => validateSkillVersionString(`${"1".repeat(29)}.0.0`)).toThrow(/32/);
    expect(() => validateSkillVersionString(null)).toThrow(SkillVersionError);
    expect(() => validateSkillVersionString(undefined)).toThrow(SkillVersionError);

    expect(compareSkillVersionStrings("1.0.0-alpha", "1.0.0")).toBe(-1);
    expect(compareSkillVersionStrings("1.0.0-alpha", "1.0.0-alpha.1")).toBe(-1);
    expect(compareSkillVersionStrings("1.0.0-alpha.1", "1.0.0-alpha.beta")).toBe(-1);
    expect(compareSkillVersionStrings("1.0.0+build.1", "1.0.0")).toBe(0);
    expect(compareSkillVersionStrings("v1.2.3", "1.2.3")).toBe(0);
  });

  it("test_version_record_plan_is_append_only: planning an append leaves every existing record field-identical", () => {
    const existing = [
      record({ version: "1.0.0" }),
      record({ version: "1.1.0", bundleUri: "bundle://synthetic-skill/1.1.0" }),
    ];
    const snapshot = JSON.parse(JSON.stringify(existing)) as SkillVersionRecordShape[];
    const candidate = record({
      version: " 1.2.3 ",
      bundleUri: "bundle://synthetic-skill/1.2.3",
      createdAt: "2026-02-01T00:00:00.000Z",
    });

    const plan = planSkillVersionAppend(existing, candidate);

    expect(existing).toEqual(snapshot);
    expect(existing).toHaveLength(2);
    expect(candidate.version).toBe(" 1.2.3 ");
    expect(plan.appendedRecord).not.toBe(candidate);
    expect(plan.appendedRecord.version).toBe("1.2.3");
    expect(plan.records).toHaveLength(3);
    expect(plan.records.slice(0, 2)).toEqual(snapshot);
    expect(plan.records[2]).toEqual(plan.appendedRecord);
    expect(plan.currentVersion).toBe("1.2.3");

    expect(() => planSkillVersionAppend([], record({ version: "0.0.0" }))).not.toThrow();
    expect(() => planSkillVersionAppend(existing, record({ version: "1.1.0" }))).toThrow(/duplicate/i);
    expect(() => planSkillVersionAppend(existing, record({ version: "1.0.0" }))).toThrow(/duplicate/i);
    expect(() => planSkillVersionAppend(existing, record({ version: "1.0.9" }))).toThrow(
      SkillVersionError,
    );
    expect(existing).toEqual(snapshot);
  });

  it("test_rollback_target_eligibility: only published targets with a publishable scan verdict may be rolled back to", () => {
    expect(() =>
      assertRollbackTargetEligible(record({ shelfStatus: "published", scanVerdict: "safe" })),
    ).not.toThrow();
    expect(() =>
      assertRollbackTargetEligible(record({ shelfStatus: "published", scanVerdict: "caution" })),
    ).not.toThrow();

    expect(() =>
      assertRollbackTargetEligible(record({ shelfStatus: "draft", scanVerdict: "safe" })),
    ).toThrow(/published/);
    expect(() =>
      assertRollbackTargetEligible(record({ shelfStatus: "deprecated", scanVerdict: "safe" })),
    ).toThrow(/published/);
    expect(() =>
      assertRollbackTargetEligible(record({ shelfStatus: "published", scanVerdict: "dangerous" })),
    ).toThrow(/dangerous/);
    expect(() =>
      assertRollbackTargetEligible(record({ shelfStatus: "published", scanVerdict: null })),
    ).toThrow(/scan/i);
    expect(() =>
      assertRollbackTargetEligible(record({ shelfStatus: "published", scanVerdict: undefined })),
    ).toThrow(/scan/i);
    expect(() => assertRollbackTargetEligible(null)).toThrow(SkillVersionError);
    expect(() =>
      assertRollbackTargetEligible(record({ version: "1.2.3" }), { currentVersion: "1.2.3" }),
    ).toThrow(/already.*current/i);
  });

  it("test_optimistic_current_version_conflict: a stale expected current version is rejected and reports the actual current version", () => {
    expect(() => assertExpectedCurrentVersion("1.2.3", "1.2.3")).not.toThrow();
    expect(() => assertExpectedCurrentVersion("1.2.3", null)).not.toThrow();

    let caught: unknown = null;
    try {
      assertExpectedCurrentVersion("1.0.0", "1.2.3");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SkillVersionConflictError);
    expect(caught).toBeInstanceOf(SkillVersionError);
    expect((caught as SkillVersionError).currentVersion).toBe("1.2.3");
    expect((caught as SkillVersionError).expectedVersion).toBe("1.0.0");

    expect(() =>
      assertRollbackTargetEligible(record({ version: "1.0.0" }), {
        currentVersion: "1.2.3",
        expectedCurrentVersion: "1.2.3",
      }),
    ).not.toThrow();
    expect(() =>
      assertRollbackTargetEligible(record({ version: "1.0.0" }), {
        currentVersion: "1.2.3",
        expectedCurrentVersion: "1.1.0",
      }),
    ).toThrow(SkillVersionConflictError);
  });

  it("pointer-switch plan (D3 proposal) changes only the current-version pointer and leaves history rows untouched", () => {
    const records = [
      record({ version: "1.0.0" }),
      record({ version: "1.1.0", bundleUri: "bundle://synthetic-skill/1.1.0" }),
      record({ version: "1.2.3", bundleUri: "bundle://synthetic-skill/1.2.3" }),
    ];
    const snapshot = JSON.parse(JSON.stringify(records)) as SkillVersionRecordShape[];

    const plan = planSkillVersionRollback({
      records,
      targetVersion: "1.0.0",
      currentVersion: "1.2.3",
      expectedCurrentVersion: "1.2.3",
    });

    expect(records).toEqual(snapshot);
    expect(plan.records).toEqual(snapshot);
    expect(plan.records[0]).toBe(records[0]);
    expect(plan.previousCurrentVersion).toBe("1.2.3");
    expect(plan.currentVersion).toBe("1.0.0");
    expect(plan.targetVersion).toBe("1.0.0");

    expect(() =>
      planSkillVersionRollback({ records, targetVersion: "9.9.9", currentVersion: "1.2.3" }),
    ).toThrow(/not found/);
    expect(() =>
      planSkillVersionRollback({
        records: [record({ version: "0.9.0", shelfStatus: "draft" }), ...records],
        targetVersion: "0.9.0",
        currentVersion: "1.2.3",
      }),
    ).toThrow(/published/);
    expect(() =>
      planSkillVersionRollback({
        records,
        targetVersion: "1.0.0",
        currentVersion: "1.2.3",
        expectedCurrentVersion: "1.1.0",
      }),
    ).toThrow(SkillVersionConflictError);
    expect(records).toEqual(snapshot);
  });
});
