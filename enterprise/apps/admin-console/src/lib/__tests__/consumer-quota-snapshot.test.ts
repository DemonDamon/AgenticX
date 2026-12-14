import type { MaAgentQuota } from "@agenticx/iam-core";
import { describe, expect, it } from "vitest";

import { buildConsumerQuotaSnapshot } from "../consumer-quota-snapshot";

const AGENT = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const AGENT2 = "01ARZ3NDEKTSV4RRFFQ69G5FB1";
const USER = "01ARZ3NDEKTSV4RRFFQ69G5FB0";

function maRow(patch: Partial<MaAgentQuota> = {}): MaAgentQuota {
  return {
    id: "01ARZ3NDEKTSV4RRFFQ69G5FC0",
    tenantId: "tenant-a",
    agentId: AGENT,
    subject: "default",
    userId: null,
    dailyTokens: 100,
    weeklyTokens: 200,
    monthlyTokens: 300,
    createdBy: "admin",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...patch,
  };
}

describe("buildConsumerQuotaSnapshot", () => {
  it("maps default rows to per-user defaults and user rows to overrides", () => {
    const snapshot = buildConsumerQuotaSnapshot({
      tenantId: "tenant-a",
      timeZone: "Asia/Shanghai",
      aggregatedAt: "2026-01-02T00:00:00.000Z",
      agentLimits: {
        [AGENT]: { monthlyTokens: 1000, dailyTokens: 100, weeklyTokens: 0, tpm: 50, rpm: 10, maxConcurrency: 2, action: "block" },
      },
      quotas: [
        maRow({}),
        maRow({
          id: "01ARZ3NDEKTSV4RRFFQ69G5FC1",
          agentId: AGENT2,
          subject: "user",
          userId: USER,
          dailyTokens: 7,
          weeklyTokens: 8,
          monthlyTokens: 9,
        }),
      ],
    });

    expect(snapshot.tenantId).toBe("tenant-a");
    expect(snapshot.timeZone).toBe("Asia/Shanghai");
    expect(snapshot.aggregatedAt).toBe("2026-01-02T00:00:00.000Z");
    expect(snapshot.agentLimits[AGENT]?.monthlyTokens).toBe(1000);
    expect(snapshot.agentUserDefaults[AGENT]).toEqual({ dailyTokens: 100, weeklyTokens: 200, monthlyTokens: 300 });
    expect(snapshot.agentUsers[AGENT2]?.[USER]).toEqual({ dailyTokens: 7, weeklyTokens: 8, monthlyTokens: 9 });
    expect(snapshot.agentUsers[AGENT]).toBeUndefined();
  });

  it("returns empty maps when there are no quotas or limits", () => {
    const snapshot = buildConsumerQuotaSnapshot({
      tenantId: "tenant-a",
      timeZone: "UTC",
      aggregatedAt: "",
      agentLimits: undefined,
      quotas: [],
    });
    expect(snapshot.agentLimits).toEqual({});
    expect(snapshot.agentUserDefaults).toEqual({});
    expect(snapshot.agentUsers).toEqual({});
  });

  it("drops rows whose ids are not ULIDs", () => {
    const snapshot = buildConsumerQuotaSnapshot({
      tenantId: "tenant-a",
      timeZone: "UTC",
      aggregatedAt: "",
      agentLimits: { "not-a-ulid": { monthlyTokens: 1, action: "block" } },
      quotas: [maRow({ agentId: "bad", subject: "user", userId: "also-bad" })],
    });
    expect(snapshot.agentLimits).toEqual({});
    expect(snapshot.agentUserDefaults).toEqual({});
    expect(snapshot.agentUsers).toEqual({});
  });
});
