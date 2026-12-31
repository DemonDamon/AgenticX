/**
 * Enterprise 运行时配置（原 enterprise/.runtime/admin/*.json）。
 * Serverless/Vercel 场景下数据源为 Postgres。
 */
import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  varchar,
  numeric,
} from "drizzle-orm/pg-core";

import { auditColumns } from "./_shared";

/** 租户级模型服务商配置（单行 = 一家 provider）。 */
export const enterpriseRuntimeModelProviders = pgTable(
  "enterprise_runtime_model_providers",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    tenantId: varchar("tenant_id", { length: 26 }).notNull(),
    providerId: text("provider_id").notNull(),
    displayName: text("display_name").notNull(),
    baseUrl: text("base_url").notNull(),
    /** AES-256-GCM 封装后的字符串；不含明文 key。 */
    apiKeyCipher: text("api_key_cipher").default("").notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    isDefault: boolean("is_default").default(false).notNull(),
    route: varchar("route", { length: 64 }).default("third-party").notNull(),
    envKey: text("env_key"),
    models: jsonb("models").default([]).notNull().$type<Array<Record<string, unknown>>>(),
    ...auditColumns,
  },
  (table) => ({
    tenantProviderUk: uniqueIndex("enterprise_runtime_mp_tenant_prov_uk").on(table.tenantId, table.providerId),
  })
);

/** 用户对模型 id（provider/model）可见性映射。assignment_key：user ulid 或 email:xxx */
export const enterpriseRuntimeUserVisibleModels = pgTable(
  "enterprise_runtime_user_visible_models",
  {
    tenantId: varchar("tenant_id", { length: 26 }).notNull(),
    assignmentKey: text("assignment_key").notNull(),
    modelId: text("model_id").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({
      columns: [table.tenantId, table.assignmentKey, table.modelId],
    }),
  })
);

/** 部门默认模型。assignment_key 仅允许 `dept:<id>`。 */
export const enterpriseRuntimeScopeDefaultModels = pgTable(
  "enterprise_runtime_scope_default_models",
  {
    tenantId: varchar("tenant_id", { length: 26 }).notNull(),
    assignmentKey: text("assignment_key").notNull(),
    modelId: text("model_id").notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    pk: primaryKey({
      columns: [table.tenantId, table.assignmentKey],
      name: "enterprise_runtime_scope_default_pk",
    }),
  })
);

/** 租户 token 配额整包 JSON（等价原 quotas.json）。 */
export const enterpriseRuntimeTokenQuotas = pgTable("enterprise_runtime_token_quotas", {
  tenantId: varchar("tenant_id", { length: 26 }).primaryKey(),
  config: jsonb("config").notNull().$type<Record<string, unknown>>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** 已发布策略快照（单租户一行，JSON 等价 PolicySnapshot）。 */
export const enterpriseRuntimePolicySnapshots = pgTable("enterprise_runtime_policy_snapshots", {
  tenantId: varchar("tenant_id", { length: 26 }).primaryKey(),
  snapshot: jsonb("snapshot").notNull().$type<Record<string, unknown>>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** 租户动态计价配置（等价 pricing.yaml + surcharges，供网关快照拉取）。 */
export const enterpriseRuntimePricing = pgTable("enterprise_runtime_pricing", {
  tenantId: varchar("tenant_id", { length: 26 }).primaryKey(),
  config: jsonb("config").notNull().$type<Record<string, unknown>>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** 租户成本/词元预算整包 JSON。 */
export const enterpriseRuntimeBudgets = pgTable("enterprise_runtime_budgets", {
  tenantId: varchar("tenant_id", { length: 26 }).primaryKey(),
  config: jsonb("config").notNull().$type<Record<string, unknown>>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** 网关预算预警/熔断事件（admin 只读查询）。 */
export const gatewayBudgetAlerts = pgTable(
  "gateway_budget_alerts",
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    tenantId: varchar("tenant_id", { length: 26 }).notNull(),
    deptId: varchar("dept_id", { length: 64 }),
    userId: varchar("user_id", { length: 64 }),
    dimension: varchar("dimension", { length: 16 }).notNull(),
    dimensionKey: varchar("dimension_key", { length: 128 }).notNull(),
    period: varchar("period", { length: 16 }).notNull(),
    unit: varchar("unit", { length: 16 }).notNull(),
    alertType: varchar("alert_type", { length: 16 }).notNull(),
    usedValue: numeric("used_value", { precision: 18, scale: 8 }).default("0").notNull(),
    limitValue: numeric("limit_value", { precision: 18, scale: 8 }).default("0").notNull(),
    warnThresholdPct: numeric("warn_threshold_pct", { precision: 5, scale: 2 }).default("0").notNull(),
    description: text("description"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    tenantTimeIdx: index("gateway_budget_alerts_tenant_time_idx").on(table.tenantId, table.createdAt),
  })
);

/** 会话级临时 scope 授权（智能体协作 TTL 授予）。 */
export const sessionGrants = pgTable(
  "session_grants",
  {
    id: varchar("id", { length: 64 }).primaryKey(),
    tenantId: varchar("tenant_id", { length: 26 }).notNull(),
    sessionId: varchar("session_id", { length: 128 }).notNull(),
    scopes: jsonb("scopes").notNull().$type<string[]>(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    createdBy: varchar("created_by", { length: 64 }),
    description: text("description"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => ({
    tenantSessionIdx: index("session_grants_tenant_session_idx").on(table.tenantId, table.sessionId, table.expiresAt),
  })
);

/** PAT 吊销版本与 hash 列表（网关近实时拉取）。 */
export const enterpriseRuntimePatRevocation = pgTable("enterprise_runtime_pat_revocation", {
  tenantId: varchar("tenant_id", { length: 26 }).primaryKey(),
  version: numeric("version", { precision: 20, scale: 0 }).default("0").notNull(),
  revokedHashes: jsonb("revoked_hashes").default([]).notNull().$type<string[]>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/**
 * SP5 incident-response：JWT session 吊销列表（网关近实时拉取，pat revocation 同款范式）。
 * 网关处置端点 InvalidateLocal 即时生效；本表持久化用于重启恢复与多副本感知。
 */
export const enterpriseRuntimeSessionRevocation = pgTable("enterprise_runtime_session_revocation", {
  tenantId: varchar("tenant_id", { length: 26 }).primaryKey(),
  version: numeric("version", { precision: 20, scale: 0 }).default("0").notNull(),
  revokedSessionIds: jsonb("revoked_session_ids").default([]).notNull().$type<string[]>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** 租户合规：数据驻留、跨境策略、审计留存（HIPAA 式可配）。 */
export const enterpriseRuntimeCompliance = pgTable("enterprise_runtime_compliance", {
  tenantId: varchar("tenant_id", { length: 26 }).primaryKey(),
  dataResidency: varchar("data_residency", { length: 16 }),
  crossBorderAction: varchar("cross_border_action", { length: 32 }).default("allow").notNull(),
  auditRetentionYears: integer("audit_retention_years").default(6).notNull(),
  appendOnly: boolean("append_only").default(true).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** 租户 MCP 反代 Server 整包 JSON（gateway /v1/mcp/{server_id}/* 拉取）。 */
export const enterpriseRuntimeMcpServers = pgTable("enterprise_runtime_mcp_servers", {
  tenantId: varchar("tenant_id", { length: 26 }).primaryKey(),
  config: jsonb("config").notNull().$type<{ servers: unknown[] }>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** 租户级联网搜索配置（开关 + provider + 密钥密文）。 */
export const enterpriseRuntimeWebSearch = pgTable("enterprise_runtime_web_search", {
  tenantId: varchar("tenant_id", { length: 26 }).primaryKey(),
  enabled: boolean("enabled").default(true).notNull(),
  provider: varchar("provider", { length: 32 }).default("duckduckgo").notNull(),
  apiKeyCipher: text("api_key_cipher").default("").notNull(),
  maxResults: integer("max_results").default(50).notNull(),
  deepResearchEnabled: boolean("deep_research_enabled").default(true).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** Tenant-level desktop agent action policy. Separate from budgets so a budget rewrite cannot drop it. */
export const enterpriseDesktopAgentPolicies = pgTable("enterprise_desktop_agent_policies", {
  tenantId: varchar("tenant_id", { length: 26 }).primaryKey(),
  config: jsonb("config").notNull().$type<Record<string, unknown>>(),
  updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
});

/** web-portal refresh token 会话（多副本 serverless）。 */
export const authRefreshSessions = pgTable("auth_refresh_sessions", {
  sessionId: varchar("session_id", { length: 160 }).primaryKey(),
  userId: varchar("user_id", { length: 128 }).notNull(),
  tenantId: varchar("tenant_id", { length: 26 }).notNull(),
  deptId: varchar("dept_id", { length: 26 }),
  email: text("email").notNull(),
  scopesJson: jsonb("scopes_json").notNull().$type<string[]>(),
  mustChangePassword: boolean("must_change_password").notNull().default(false),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

/** 租户虚拟模型：对外模型名映射到带权重与优先级的真实模型。 */
export type RuntimeVirtualModelTarget = {
  model: string;
  weight: number;
  priority: number;
  scenes?: string[];
};

export const enterpriseRuntimeVirtualModels = pgTable(
  "enterprise_runtime_virtual_models",
  {
    id: varchar("id", { length: 26 }).primaryKey(),
    tenantId: varchar("tenant_id", { length: 26 }).notNull(),
    name: varchar("name", { length: 128 }).notNull(),
    displayName: varchar("display_name", { length: 256 }).notNull(),
    enabled: boolean("enabled").default(true).notNull(),
    targets: jsonb("targets").default([]).notNull().$type<RuntimeVirtualModelTarget[]>(),
    routeRule: varchar("route_rule", { length: 16 }).default("weight").notNull(),
    sessionSticky: boolean("session_sticky").default(false).notNull(),
    sessionIdleSeconds: integer("session_idle_seconds").default(3600).notNull(),
    sessionHeaders: jsonb("session_headers").default([]).notNull().$type<string[]>(),
    fallbackVirtualName: varchar("fallback_virtual_name", { length: 128 }).default("").notNull(),
    ...auditColumns,
  },
  (table) => ({
    tenantNameUk: uniqueIndex("enterprise_runtime_vm_tenant_name_uk").on(table.tenantId, table.name),
  }),
);
