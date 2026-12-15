import { describe, expect, it } from "vitest";

import {
  ApprovalRequiredError,
  BUILTIN_APPROVAL_PRESETS,
  canActorApproveManualStep,
  deriveRequestStatusFromSteps,
  evaluateAutoScanStep,
  assertPublishApprovalGate,
  presetRequiredForAction,
} from "../ecp-approval-workflow";

describe("ecp-approval-workflow", () => {
  it("exposes three builtin presets with scan as first auto node", () => {
    expect(BUILTIN_APPROVAL_PRESETS).toHaveLength(3);
    for (const preset of BUILTIN_APPROVAL_PRESETS.slice(0, 2)) {
      expect(preset.steps[0]).toEqual({ kind: "auto_scan", actorScope: null });
    }
    expect(BUILTIN_APPROVAL_PRESETS[1].steps).toHaveLength(3);
    // ED-111: quota increments have no scan verdict; single dept-admin step.
    const quotaPreset = BUILTIN_APPROVAL_PRESETS.find((p) => p.slug === "dept_admin_only");
    expect(quotaPreset?.steps).toEqual([{ kind: "manual", actorScope: "dept_admin" }]);
  });

  it("auto scan node blocks dangerous and unscanned verdicts", () => {
    expect(evaluateAutoScanStep("dangerous").status).toBe("failed");
    expect(evaluateAutoScanStep(null).status).toBe("failed");
    expect(evaluateAutoScanStep("safe").status).toBe("passed");
  });

  it("two-step preset blocks publish until request approved and unconsumed", () => {
    expect(() =>
      assertPublishApprovalGate({
        presetSlug: "enterprise_admin_platform",
        requestStatus: "pending",
        consumedAt: null,
      }),
    ).toThrow(ApprovalRequiredError);
    expect(() =>
      assertPublishApprovalGate({
        presetSlug: "enterprise_admin_platform",
        requestStatus: "approved",
        consumedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toThrow(ApprovalRequiredError);
    expect(() =>
      assertPublishApprovalGate({
        presetSlug: "enterprise_admin_platform",
        requestStatus: "approved",
        consumedAt: null,
      }),
    ).not.toThrow();
  });

  it("derives approved only after all steps pass", () => {
    const steps = [
      { stepOrder: 0, stepKind: "auto_scan" as const, actorScope: null, status: "passed" as const },
      {
        stepOrder: 1,
        stepKind: "manual" as const,
        actorScope: "enterprise_admin" as const,
        status: "passed" as const,
      },
      {
        stepOrder: 2,
        stepKind: "manual" as const,
        actorScope: "platform_operator" as const,
        status: "pending" as const,
      },
    ];
    expect(deriveRequestStatusFromSteps(steps)).toBe("pending");
    steps[2].status = "passed";
    expect(deriveRequestStatusFromSteps(steps)).toBe("approved");
  });

  it("reject leaves auditable failed step state", () => {
    const steps = [
      { stepOrder: 0, stepKind: "auto_scan" as const, actorScope: null, status: "passed" as const },
      {
        stepOrder: 1,
        stepKind: "manual" as const,
        actorScope: "enterprise_admin" as const,
        status: "failed" as const,
      },
    ];
    expect(deriveRequestStatusFromSteps(steps)).toBe("rejected");
  });

  it("resolves preset per action from tenant settings", () => {
    expect(
      presetRequiredForAction(
        {
          skillPublishPresetSlug: "enterprise_admin_only",
          platformIntroducePresetSlug: "enterprise_admin_platform",
        },
        "shelf_publish",
        "enterprise_skill",
      ),
    ).toBe("enterprise_admin_only");
    expect(
      presetRequiredForAction(
        { platformIntroducePresetSlug: "enterprise_admin_platform" },
        "platform_introduce",
        "enterprise_skill",
      ),
    ).toBe("enterprise_admin_platform");
  });

  it("scopes enterprise vs platform manual approvers", () => {
    const pendingPlatformStep = {
      stepOrder: 2,
      stepKind: "manual" as const,
      actorScope: "platform_operator" as const,
      status: "pending" as const,
    };
    expect(
      canActorApproveManualStep({
        step: pendingPlatformStep,
        actorScopes: ["provider:update"],
        actorTenantId: "01PLATFORM",
        requestTenantId: "01TENANT",
        platformOperatorTenantId: "01PLATFORM",
      }),
    ).toBe(true);
    expect(
      canActorApproveManualStep({
        step: pendingPlatformStep,
        actorScopes: ["provider:update"],
        actorTenantId: "01TENANT",
        requestTenantId: "01TENANT",
        platformOperatorTenantId: "01PLATFORM",
      }),
    ).toBe(false);
  });

  it("ED-102: resolves the platform catalog preset on shelf_publish for catalog versions", () => {
    expect(
      presetRequiredForAction(
        { catalogPublishPresetSlug: "enterprise_admin_only" },
        "shelf_publish",
        "platform_catalog_version",
      ),
    ).toBe("enterprise_admin_only");
  });

  it("ED-102: returns null for a slug that is not a builtin preset", () => {
    expect(
      presetRequiredForAction(
        { skillPublishPresetSlug: "no_such_preset" },
        "shelf_publish",
        "enterprise_skill",
      ),
    ).toBeNull();
    expect(
      presetRequiredForAction(
        { catalogPublishPresetSlug: "no_such_preset" },
        "shelf_publish",
        "platform_catalog_version",
      ),
    ).toBeNull();
  });

  it("ED-102: shelf_publish stays null for resources without a preset slot", () => {
    const allSlots = {
      skillPublishPresetSlug: "enterprise_admin_only",
      platformIntroducePresetSlug: "enterprise_admin_platform",
      catalogPublishPresetSlug: "enterprise_admin_only",
    };
    expect(presetRequiredForAction(allSlots, "shelf_publish", "expert_package")).toBeNull();
    expect(presetRequiredForAction(allSlots, "shelf_publish", "platform_catalog_item")).toBeNull();
  });

  it("ED-102: introduce never borrows the catalog preset slot", () => {
    expect(
      presetRequiredForAction(
        { catalogPublishPresetSlug: "enterprise_admin_only" },
        "platform_introduce",
        "platform_catalog_item",
      ),
    ).toBeNull();
  });

  it("ED-111: quota_increment always resolves the dept_admin preset", () => {
    expect(presetRequiredForAction({}, "quota_increment", "quota_increment")).toBe(
      "dept_admin_only",
    );
    expect(
      presetRequiredForAction(
        { skillPublishPresetSlug: "enterprise_admin_only" },
        "quota_increment",
        "quota_increment",
      ),
    ).toBe("dept_admin_only");
  });

  it("ED-111: dept_admin step requires same direct dept and an admin scope", () => {
    const step = {
      stepOrder: 0,
      stepKind: "manual" as const,
      actorScope: "dept_admin" as const,
      status: "pending" as const,
    };
    const base = {
      step,
      actorTenantId: "tenant-1",
      requestTenantId: "tenant-1",
      platformOperatorTenantId: null,
    };
    expect(
      canActorApproveManualStep({
        ...base,
        actorScopes: ["audit:read:dept"],
        actorDeptId: "dept-1",
        requestDeptId: "dept-1",
      }),
    ).toBe(true);
    expect(
      canActorApproveManualStep({
        ...base,
        actorScopes: ["metering:manage"],
        actorDeptId: "dept-1",
        requestDeptId: "dept-1",
      }),
    ).toBe(true);
    // other department / missing dept / plain member scope all fail
    expect(
      canActorApproveManualStep({
        ...base,
        actorScopes: ["audit:read:dept"],
        actorDeptId: "dept-2",
        requestDeptId: "dept-1",
      }),
    ).toBe(false);
    expect(
      canActorApproveManualStep({
        ...base,
        actorScopes: ["audit:read:dept"],
        actorDeptId: null,
        requestDeptId: "dept-1",
      }),
    ).toBe(false);
    expect(
      canActorApproveManualStep({
        ...base,
        actorScopes: ["user:read"],
        actorDeptId: "dept-1",
        requestDeptId: "dept-1",
      }),
    ).toBe(false);
    // legacy callers without dept context never pass a dept_admin step
    expect(
      canActorApproveManualStep({ ...base, actorScopes: ["audit:read:dept"] }),
    ).toBe(false);
  });

  it("ED-102: platform_catalog_item resolves the introduce preset, coexisting with catalog preset", () => {
    const settings = {
      skillPublishPresetSlug: "enterprise_admin_only",
      catalogPublishPresetSlug: "enterprise_admin_platform",
      platformIntroducePresetSlug: "enterprise_admin_only",
    };
    expect(
      presetRequiredForAction(settings, "platform_introduce", "platform_catalog_item"),
    ).toBe("enterprise_admin_only");
    expect(
      presetRequiredForAction(settings, "shelf_publish", "platform_catalog_version"),
    ).toBe("enterprise_admin_platform");
    expect(
      presetRequiredForAction(settings, "shelf_publish", "enterprise_skill"),
    ).toBe("enterprise_admin_only");
  });

  it("ED-115: agent resolves its tenant preset slot on shelf_publish", () => {
    // agent resource type + tenant agent preset slot -> configured preset slug
    expect(
      presetRequiredForAction(
        { agentPublishPresetSlug: "enterprise_admin_only" },
        "shelf_publish",
        "agent",
      ),
    ).toBe("enterprise_admin_only");
    // empty or non-builtin slug -> null (no gate)
    expect(
      presetRequiredForAction({ agentPublishPresetSlug: null }, "shelf_publish", "agent"),
    ).toBeNull();
    expect(presetRequiredForAction({}, "shelf_publish", "agent")).toBeNull();
    expect(
      presetRequiredForAction(
        { agentPublishPresetSlug: "no_such_preset" },
        "shelf_publish",
        "agent",
      ),
    ).toBeNull();
    // skill slot alone never gates agents (no borrowing across slots)
    expect(
      presetRequiredForAction(
        { skillPublishPresetSlug: "enterprise_admin_only" },
        "shelf_publish",
        "agent",
      ),
    ).toBeNull();
    // and the skill slot still resolves for skills when only it is set
    expect(
      presetRequiredForAction(
        { skillPublishPresetSlug: "enterprise_admin_only" },
        "shelf_publish",
        "enterprise_skill",
      ),
    ).toBe("enterprise_admin_only");
  });
});
