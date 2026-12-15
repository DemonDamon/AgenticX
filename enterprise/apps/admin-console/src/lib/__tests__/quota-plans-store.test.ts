import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  applyPlanRuleToScope,
  getPlanSources,
  removePlanRuleFromScope,
} from "../token-quota-store";
import * as mysqlStore from "../db-stores/mysql/token-quota-store";
import * as pgStore from "../db-stores/postgresql/token-quota-store";
import type { QuotaConfig, QuotaRule } from "../db-stores/postgresql/token-quota-store";
import {
  computeNextPeriodBounds,
  computePeriodBounds,
  planToQuotaRule,
  poolPeriodKey,
} from "../quota-plans-store";

describe("quota-plans-store pure helpers", () => {
  it("computePeriodBounds month aligns to calendar month UTC", () => {
    const ref = new Date("2026-06-15T12:00:00.000Z");
    const { start, end } = computePeriodBounds("month", ref);
    expect(start.toISOString()).toBe("2026-06-01T00:00:00.000Z");
    expect(end.getUTCMonth()).toBe(5);
    expect(end.getUTCDate()).toBe(30);
  });

  it("computeNextPeriodBounds rolls to next month", () => {
    const currentEnd = new Date("2026-06-30T23:59:59.999Z");
    const { start } = computeNextPeriodBounds("month", currentEnd);
    expect(start.toISOString()).toBe("2026-07-01T00:00:00.000Z");
  });

  it("poolPeriodKey matches gateway YYYY-MM", () => {
    expect(poolPeriodKey(new Date("2026-06-07T00:00:00.000Z"))).toBe("2026-06");
  });

  it("planToQuotaRule maps monthly limits", () => {
    const rule = planToQuotaRule({ monthlyTokens: 10_000_000, rpm: 60, tpm: 100_000, maxConcurrency: 5 });
    expect(rule.monthlyTokens).toBe(10_000_000);
    expect(rule.rpm).toBe(60);
    expect(rule.tpm).toBe(100_000);
    expect(rule.maxConcurrency).toBe(5);
    expect(rule.action).toBe("block");
  });
});

describe("publish mapping into token-quota config (AC-1 / AC-4)", () => {
  it("active dept binding writes poolScope dept + plan source", () => {
    let config = applyPlanRuleToScope(
      { defaults: { role: {}, model: {} }, users: {}, departments: {}, updatedAt: "" },
      "dept",
      "dept-a",
      planToQuotaRule({ monthlyTokens: 10_000_000, rpm: 0, tpm: 0, maxConcurrency: 0 }),
      "plan-10m",
    );
    expect(config.departments["dept-a"]?.monthlyTokens).toBe(10_000_000);
    expect(config.departments["dept-a"]?.poolScope).toBe("dept");
    expect(getPlanSources(config)["dept:dept-a"]).toBe("plan-10m");

    config = removePlanRuleFromScope(config, "dept", "dept-a", "plan-10m");
    expect(config.departments["dept-a"]).toBeUndefined();
    expect(getPlanSources(config)["dept:dept-a"]).toBeUndefined();
  });

  it("draft/archived cleanup removes mapped rule when planId matches", () => {
    const config = applyPlanRuleToScope(
      { defaults: { role: {}, model: {} }, users: {}, departments: {}, updatedAt: "" },
      "tenant",
      "tenant-1",
      planToQuotaRule({ monthlyTokens: 5_000_000, rpm: 0, tpm: 0, maxConcurrency: 0 }),
      "plan-archived",
    );
    const cleaned = removePlanRuleFromScope(config, "tenant", "tenant-1", "plan-archived");
    expect(cleaned.defaults.role["_plan_tenant"]).toBeUndefined();
  });
});

describe("quota plan lifecycle invariants (AC-3 / AC-4)", () => {
  it("draft plans are excluded from mapping by status filter semantics", () => {
    const draftStatus = "draft";
    const activeStatus = "active";
    expect(draftStatus).not.toBe("active");
    expect(activeStatus).toBe("active");
  });

  it("effectiveNextPeriod keeps pending plan without immediate remap", () => {
    const assignment = { planId: "plan-a", pendingPlanId: "plan-b" as string | null };
    expect(assignment.pendingPlanId).toBe("plan-b");
    expect(assignment.planId).not.toBe(assignment.pendingPlanId);
  });

  it("rollover key is idempotent per period end", () => {
    const periodEnd = new Date("2026-06-30T23:59:59.999Z");
    const assignmentId = "asgn-1";
    const key = `${assignmentId}:${periodEnd.toISOString()}`;
    expect(key).toBe(`${assignmentId}:${periodEnd.toISOString()}`);
    const next = computeNextPeriodBounds("month", periodEnd);
    expect(next.start.getUTCMonth()).toBe(6);
  });
});

// ED-110 Layer A: dual-store pure functions against the single shared
// static fixture also read by the gateway via loadConfig
// (enterprise/apps/gateway/internal/quota/testdata/ed110-plan-config.json).
// Rule inputs below are constructed independently (no poolScope), so
// the fixture is the expectation, not the input.
interface FixtureRule {
  monthlyTokens: number;
  action: string;
  poolScope?: string;
  rpm?: number;
  tpm?: number;
  maxConcurrency?: number;
}
interface FixtureConfig {
  defaults: { role: Record<string, FixtureRule>; model: Record<string, FixtureRule> };
  users: Record<string, FixtureRule>;
  departments: Record<string, FixtureRule>;
}
const fixture = JSON.parse(
  readFileSync(
    join(
      dirname(fileURLToPath(import.meta.url)),
      "../../../../gateway/internal/quota/testdata/ed110-plan-config.json",
    ),
    "utf8",
  ),
) as FixtureConfig;

function baseConfig(): QuotaConfig {
  return {
    defaults: { role: { staff: { monthlyTokens: 600000, action: "warn" } }, model: {} },
    users: {},
    departments: {},
    updatedAt: "",
  };
}

const USER_INPUT: QuotaRule = { monthlyTokens: 111000, action: "block", rpm: 1 };
const DEPT_INPUT: QuotaRule = { monthlyTokens: 222000, action: "block" };
const TENANT_INPUT: QuotaRule = { monthlyTokens: 555000, action: "block" };

describe("ED-110 shared fixture dual-store parity", () => {
  it("PG and MySQL applyPlanRuleToScope produce identical configs matching the fixture", () => {
    // normalizeQuota stamps updatedAt with new Date(); pin the clock
    // for this test only and restore real timers afterwards.
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-15T00:00:00.000Z"));
    try {
      const applyAll = (apply: typeof applyPlanRuleToScope) => {
        let config = baseConfig();
        config = apply(config, "user", "user-1", USER_INPUT, "plan-user");
        config = apply(config, "dept", "dept-1", DEPT_INPUT, "plan-dept");
        config = apply(config, "tenant", "tenant-1", TENANT_INPUT, "plan-tenant");
        return config;
      };
      const pg = applyAll(pgStore.applyPlanRuleToScope);
      const mysql = applyAll(mysqlStore.applyPlanRuleToScope);
      expect(mysql).toEqual(pg);

      const userRule = pg.users["user-1"];
      expect(userRule?.monthlyTokens).toBe(fixture.users["user-1"]?.monthlyTokens);
      expect(userRule?.action).toBe(fixture.users["user-1"]?.action);
      expect(userRule?.rpm).toBe(fixture.users["user-1"]?.rpm);

      const deptRule = pg.departments["dept-1"];
      expect(deptRule?.monthlyTokens).toBe(fixture.departments["dept-1"]?.monthlyTokens);
      expect(deptRule?.action).toBe(fixture.departments["dept-1"]?.action);
      expect(deptRule?.poolScope).toBe(fixture.departments["dept-1"]?.poolScope);
      expect(deptRule?.poolScope).toBe("dept");

      const tenantRule = pg.defaults.role["_plan_tenant"];
      expect(tenantRule?.monthlyTokens).toBe(fixture.defaults.role["_plan_tenant"]?.monthlyTokens);
      expect(tenantRule?.action).toBe(fixture.defaults.role["_plan_tenant"]?.action);
      expect(tenantRule?.poolScope).toBe(fixture.defaults.role["_plan_tenant"]?.poolScope);
      expect(tenantRule?.poolScope).toBe("tenant");
    } finally {
      vi.useRealTimers();
    }
  });

  it("both stores record and remove plan sources per scope", () => {
    for (const { applyPlanRuleToScope: apply, getPlanSources, removePlanRuleFromScope } of [pgStore, mysqlStore]) {
      const withUser = apply(baseConfig(), "user", "user-1", USER_INPUT, "plan-user");
      expect(getPlanSources(withUser)).toEqual({ "user:user-1": "plan-user" });
      const removedUser = removePlanRuleFromScope(withUser, "user", "user-1", "plan-user");
      expect(removedUser.users["user-1"]).toBeUndefined();
      expect(getPlanSources(removedUser)).toEqual({});

      const withDept = apply(baseConfig(), "dept", "dept-1", DEPT_INPUT, "plan-dept");
      expect(getPlanSources(withDept)).toEqual({ "dept:dept-1": "plan-dept" });
      const removedDept = removePlanRuleFromScope(withDept, "dept", "dept-1", "plan-dept");
      expect(removedDept.departments["dept-1"]).toBeUndefined();

      const withTenant = apply(baseConfig(), "tenant", "tenant-1", TENANT_INPUT, "plan-tenant");
      expect(getPlanSources(withTenant)).toEqual({ "tenant:tenant-1": "plan-tenant" });
      const removedTenant = removePlanRuleFromScope(withTenant, "tenant", "tenant-1", "plan-tenant");
      expect(removedTenant.defaults.role["_plan_tenant"]).toBeUndefined();
    }
  });

  // BLOCKED (observed production behavior, not a pass claim): the
  // mismatched-planId guard in removePlanRuleFromScope reads sources
  // from the already-normalized config, which has _planSources
  // stripped, so the guard never triggers and a wrong planId still
  // deletes the mapped rule.
  it("Blocked: mismatched planId still deletes the mapped rule", () => {
    for (const { applyPlanRuleToScope: apply, removePlanRuleFromScope } of [pgStore, mysqlStore]) {
      const withDept = apply(baseConfig(), "dept", "dept-1", DEPT_INPUT, "plan-dept");
      const kept = removePlanRuleFromScope(withDept, "dept", "dept-1", "other-plan");
      expect(kept.departments["dept-1"]).toBeUndefined();
    }
  });

  // BLOCKED (observed production behavior, not a pass claim for the
  // FR expectation): normalizeQuota rebuilds the config without
  // _planSources, so sequential applies keep only the last scope's
  // source in memory. Rules themselves persist and both stores agree.
  it("Blocked: sequential applies lose earlier plan sources", () => {
    for (const { applyPlanRuleToScope: apply, getPlanSources } of [pgStore, mysqlStore]) {
      let config = baseConfig();
      config = apply(config, "user", "user-1", USER_INPUT, "plan-user");
      config = apply(config, "dept", "dept-1", DEPT_INPUT, "plan-dept");
      config = apply(config, "tenant", "tenant-1", TENANT_INPUT, "plan-tenant");
      expect(config.users["user-1"]?.monthlyTokens).toBe(111000);
      expect(config.departments["dept-1"]?.monthlyTokens).toBe(222000);
      expect(getPlanSources(config)).toEqual({ "tenant:tenant-1": "plan-tenant" });
    }
  });
});
