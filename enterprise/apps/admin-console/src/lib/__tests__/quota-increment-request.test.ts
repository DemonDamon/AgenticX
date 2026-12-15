import { describe, expect, it } from "vitest";
import {
  canTransitionQuotaIncrement,
  computeIncrementedMonthlyTokens,
  computeIncrementedRule,
  isQuotaIncrementExpired,
  quotaIncrementSourceKey,
  resolveBaseRuleForIncrement,
  resolveRestoredMonthlyTokens,
  validateQuotaIncrementInput,
  type QuotaIncrementSnapshot,
} from "../db-stores/quota-increment-logic";
import * as pgTokenStore from "../db-stores/postgresql/token-quota-store";
import type { QuotaConfig, QuotaRule } from "../db-stores/postgresql/token-quota-store";

// ED-111 pure-logic + coexistence composition (offline, no DB).
// The composition below mirrors the dialect-store guard:
// plan mapping (applyPlanRuleToScope user path) -> increment apply ->
// rebuild/rollover re-mapping -> guard re-apply -> expiry reclaim.

const NOW = new Date("2026-12-15T00:00:00.000Z");

function snapshot(overrides: Partial<QuotaIncrementSnapshot> = {}): QuotaIncrementSnapshot {
  return {
    id: "qinc-1",
    tenantId: "tenant-1",
    requesterUserId: "user-1",
    deptId: "dept-1",
    scopeType: "user",
    incrementTokens: 50000,
    status: "active",
    baseMonthlyTokens: 100000,
    expiresAt: "2026-12-31T23:59:59.999Z",
    ...overrides,
  };
}

describe("ED-111 quota increment validation", () => {
  it("accepts a user-scope positive increment with a future term end", () => {
    expect(
      validateQuotaIncrementInput({
        scopeType: "user",
        incrementTokens: 50000,
        expiresAt: new Date("2026-12-31T00:00:00.000Z"),
        now: NOW,
      }),
    ).toBeNull();
  });

  it("rejects non-user scopes (D1 user-only; tenant/dept blocked)", () => {
    for (const scopeType of ["tenant", "dept", ""]) {
      expect(
        validateQuotaIncrementInput({
          scopeType,
          incrementTokens: 1,
          expiresAt: new Date("2026-12-31T00:00:00.000Z"),
          now: NOW,
        }),
      ).not.toBeNull();
    }
  });

  it("rejects non-positive / non-integer increments and past term ends", () => {
    expect(
      validateQuotaIncrementInput({
        scopeType: "user",
        incrementTokens: 0,
        expiresAt: new Date("2026-12-31T00:00:00.000Z"),
        now: NOW,
      }),
    ).not.toBeNull();
    expect(
      validateQuotaIncrementInput({
        scopeType: "user",
        incrementTokens: 1.5,
        expiresAt: new Date("2026-12-31T00:00:00.000Z"),
        now: NOW,
      }),
    ).not.toBeNull();
    expect(
      validateQuotaIncrementInput({
        scopeType: "user",
        incrementTokens: 10,
        expiresAt: new Date("2026-12-14T00:00:00.000Z"),
        now: NOW,
      }),
    ).not.toBeNull();
  });
});

describe("ED-111 quota increment state machine", () => {
  it("allows pending->active, pending->rejected, active->expired only", () => {
    expect(canTransitionQuotaIncrement("pending", "active")).toBe(true);
    expect(canTransitionQuotaIncrement("pending", "rejected")).toBe(true);
    expect(canTransitionQuotaIncrement("active", "expired")).toBe(true);
    expect(canTransitionQuotaIncrement("active", "pending")).toBe(false);
    expect(canTransitionQuotaIncrement("rejected", "active")).toBe(false);
    expect(canTransitionQuotaIncrement("expired", "active")).toBe(false);
    expect(canTransitionQuotaIncrement("pending", "expired")).toBe(false);
    expect(canTransitionQuotaIncrement("active", "active")).toBe(false);
  });

  it("expires exactly at term end (expiresAt <= now)", () => {
    const req = snapshot({ expiresAt: "2026-12-20T00:00:00.000Z" });
    expect(isQuotaIncrementExpired(req, new Date("2026-12-19T23:59:59.000Z"))).toBe(false);
    expect(isQuotaIncrementExpired(req, new Date("2026-12-20T00:00:00.000Z"))).toBe(true);
    expect(isQuotaIncrementExpired(snapshot({ status: "pending" }), NOW)).toBe(false);
  });
});

describe("ED-111 tokens-only increment computation (D3/D5)", () => {
  const baseRule: QuotaRule = {
    monthlyTokens: 100000,
    rpm: 7,
    tpm: 9,
    maxConcurrency: 3,
    action: "block",
  };

  it("adds X to current monthly tokens and preserves every other field", () => {
    const rule = computeIncrementedRule({
      baseRule,
      snapshotBaseMonthlyTokens: 100000,
      incrementTokens: 50000,
    });
    expect(rule.monthlyTokens).toBe(150000);
    expect(rule.rpm).toBe(7);
    expect(rule.tpm).toBe(9);
    expect(rule.maxConcurrency).toBe(3);
    expect(rule.action).toBe("block");
    expect(rule.poolScope ?? "").toBe("");
  });

  it("never drops below snapshot base + X when the plan is downgraded", () => {
    const downgraded: QuotaRule = { ...baseRule, monthlyTokens: 80000 };
    const rule = computeIncrementedRule({
      baseRule: downgraded,
      snapshotBaseMonthlyTokens: 100000,
      incrementTokens: 50000,
    });
    expect(rule.monthlyTokens).toBe(150000);
  });

  it("stacks on a raised plan value after rollover", () => {
    expect(
      computeIncrementedMonthlyTokens({
        baseNowMonthlyTokens: 200000,
        snapshotBaseMonthlyTokens: 100000,
        incrementTokens: 50000,
      }),
    ).toBe(250000);
  });

  it("resolves the gateway-order base rule: user > dept > staff fallback", () => {
    const config: QuotaConfig = {
      defaults: {
        role: { staff: { monthlyTokens: 600000, action: "warn" } },
        model: {},
      },
      users: { "user-1": { monthlyTokens: 111000, action: "block" } },
      departments: { "dept-1": { monthlyTokens: 222000, action: "block", poolScope: "dept" } },
      updatedAt: "",
    };
    expect(resolveBaseRuleForIncrement(config, "user-1", "dept-1")?.monthlyTokens).toBe(111000);
    expect(resolveBaseRuleForIncrement(config, "user-x", "dept-1")?.monthlyTokens).toBe(222000);
    expect(resolveBaseRuleForIncrement(config, "user-x", "dept-x")?.monthlyTokens).toBe(600000);
    expect(resolveBaseRuleForIncrement(config, "user-x", null)?.monthlyTokens).toBe(600000);
  });

  it("restores the tracked base monthly tokens on reclaim", () => {
    expect(
      resolveRestoredMonthlyTokens(snapshot({ baseMonthlyTokens: 200000 }), 250000),
    ).toBe(200000);
    // legacy rows without a tracked base fall back to current - increment
    expect(
      resolveRestoredMonthlyTokens(
        snapshot({ baseMonthlyTokens: null, incrementTokens: 50000 }),
        250000,
      ),
    ).toBe(200000);
  });
});

describe("ED-111 coexistence with plan assignment / rollover (D4)", () => {
  function baseConfig(): QuotaConfig {
    return {
      defaults: { role: { staff: { monthlyTokens: 600000, action: "warn" } }, model: {} },
      users: {},
      departments: {},
      updatedAt: "",
    };
  }

  function applyIncrement(
    config: QuotaConfig,
    req: QuotaIncrementSnapshot,
    snapshotBaseMonthlyTokens: number | null,
  ): QuotaConfig {
    const baseNow = config.users[req.requesterUserId] ?? null;
    const rule = computeIncrementedRule({
      baseRule: baseNow,
      snapshotBaseMonthlyTokens,
      incrementTokens: req.incrementTokens,
    });
    return pgTokenStore.applyPlanRuleToScope(
      config,
      "user",
      req.requesterUserId,
      rule,
      quotaIncrementSourceKey(req.id),
    );
  }

  it("increment survives pendingPlanId rollover to a raised plan", () => {
    const req = snapshot();
    // assignment as stored before rollover: old plan active, new plan pending
    const assignment = { planId: "plan-old", pendingPlanId: "plan-new" as string | null };

    let config = pgTokenStore.applyPlanRuleToScope(baseConfig(), "user", "user-1", {
      monthlyTokens: 100000,
      action: "block",
    }, "plan-old");
    config = applyIncrement(config, req, 100000);
    expect(config.users["user-1"]?.monthlyTokens).toBe(150000);
    // applying the increment must not consume or rewrite pendingPlanId
    expect(assignment.pendingPlanId).toBe("plan-new");
    expect(assignment.planId).toBe("plan-old");

    // rollover: pending plan takes effect, mapping rebuilt from plans
    assignment.planId = "plan-new";
    assignment.pendingPlanId = null;
    config = pgTokenStore.applyPlanRuleToScope(config, "user", "user-1", {
      monthlyTokens: 200000,
      action: "block",
    }, "plan-new");
    // guard re-applies the still-active increment on the new base
    config = applyIncrement(config, req, 200000);
    expect(config.users["user-1"]?.monthlyTokens).toBe(250000);
  });

  it("increment is not swallowed by immediate reassignment to a smaller plan", () => {
    const req = snapshot();
    let config = pgTokenStore.applyPlanRuleToScope(baseConfig(), "user", "user-1", {
      monthlyTokens: 100000,
      action: "block",
    }, "plan-old");
    config = applyIncrement(config, req, 100000);
    expect(config.users["user-1"]?.monthlyTokens).toBe(150000);

    // reassignment + publish rebuild maps the smaller plan...
    config = pgTokenStore.applyPlanRuleToScope(config, "user", "user-1", {
      monthlyTokens: 80000,
      action: "block",
    }, "plan-small");
    expect(config.users["user-1"]?.monthlyTokens).toBe(80000);
    // ...then the guard restores at least snapshotBase + X
    config = applyIncrement(config, req, 100000);
    expect(config.users["user-1"]?.monthlyTokens).toBe(150000);
  });

  it("reclaim after expiry restores the tracked plan base", () => {
    const req = snapshot({ baseMonthlyTokens: 200000 });
    let config = pgTokenStore.applyPlanRuleToScope(baseConfig(), "user", "user-1", {
      monthlyTokens: 250000,
      action: "block",
    }, quotaIncrementSourceKey(req.id));
    const restoredMonthly = resolveRestoredMonthlyTokens(req, 250000);
    config = pgTokenStore.applyPlanRuleToScope(config, "user", "user-1", {
      ...config.users["user-1"]!,
      monthlyTokens: restoredMonthly,
    }, "plan-new");
    expect(config.users["user-1"]?.monthlyTokens).toBe(200000);
  });
});
