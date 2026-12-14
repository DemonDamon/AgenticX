import type { MaAgentQuota } from "@agenticx/iam-core";

/**
 * Read-time aggregation of the consumerV1 snapshot served to the gateway.
 * MA per-user defaults stay per-user (never an agent-wide pool); explicit
 * agentLimits are the only shared agent totals and are maintained in the
 * token quota config, not derived from MA rows.
 */

export type PersonalWindowV1 = {
  dailyTokens: number;
  weeklyTokens: number;
  monthlyTokens: number;
};

export type AgentLimitV1 = PersonalWindowV1 & {
  tpm: number;
  rpm: number;
  maxConcurrency: number;
  action: "block" | "warn";
};

export type ConsumerQuotaSnapshotV1 = {
  tenantId: string;
  timeZone: string;
  aggregatedAt: string;
  agentLimits: Record<string, AgentLimitV1>;
  agentUserDefaults: Record<string, PersonalWindowV1>;
  agentUsers: Record<string, Record<string, PersonalWindowV1>>;
};

export type AgentLimitInput = {
  monthlyTokens?: number;
  dailyTokens?: number;
  weeklyTokens?: number;
  tpm?: number;
  rpm?: number;
  maxConcurrency?: number;
  action?: string;
};

const ULID_RE = /^[0-9A-HJKMNP-TV-Z]{26}$/;

function nonNegativeInt(value: number | undefined): number {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return 0;
  return Math.floor(value);
}

function normalizeAgentLimit(input: AgentLimitInput): AgentLimitV1 {
  return {
    dailyTokens: nonNegativeInt(input.dailyTokens),
    weeklyTokens: nonNegativeInt(input.weeklyTokens),
    monthlyTokens: nonNegativeInt(input.monthlyTokens),
    tpm: nonNegativeInt(input.tpm),
    rpm: nonNegativeInt(input.rpm),
    maxConcurrency: nonNegativeInt(input.maxConcurrency),
    action: input.action === "warn" ? "warn" : "block",
  };
}

export function buildConsumerQuotaSnapshot(input: {
  tenantId: string;
  timeZone: string;
  aggregatedAt: string;
  agentLimits?: Record<string, AgentLimitInput>;
  quotas: MaAgentQuota[];
}): ConsumerQuotaSnapshotV1 {
  const agentLimits: Record<string, AgentLimitV1> = {};
  for (const [agentId, limit] of Object.entries(input.agentLimits ?? {})) {
    if (!ULID_RE.test(agentId)) continue;
    agentLimits[agentId] = normalizeAgentLimit(limit);
  }

  const agentUserDefaults: Record<string, PersonalWindowV1> = {};
  const agentUsers: Record<string, Record<string, PersonalWindowV1>> = {};
  for (const row of input.quotas) {
    if (!ULID_RE.test(row.agentId)) continue;
    const window: PersonalWindowV1 = {
      dailyTokens: row.dailyTokens,
      weeklyTokens: row.weeklyTokens,
      monthlyTokens: row.monthlyTokens,
    };
    if (row.subject === "user") {
      if (!row.userId || !ULID_RE.test(row.userId)) continue;
      const perAgent = agentUsers[row.agentId] ?? {};
      perAgent[row.userId] = window;
      agentUsers[row.agentId] = perAgent;
    } else {
      agentUserDefaults[row.agentId] = window;
    }
  }

  return {
    tenantId: input.tenantId,
    timeZone: input.timeZone,
    aggregatedAt: input.aggregatedAt,
    agentLimits,
    agentUserDefaults,
    agentUsers,
  };
}
