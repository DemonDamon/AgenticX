import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { getTableColumns, getTableName, is, Table } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import * as mysqlSchema from "../mysql-schema";
import * as postgresSchema from "../schema";

type LogicalColumn = {
  name: string;
  notNull: boolean;
  type: string;
};

type LogicalTable = {
  name: string;
  columns: Map<string, LogicalColumn>;
};

const MYSQL_HELPER_COLUMNS = new Set(["active_email_key", "active_scope_key"]);
const packageRoot = join(dirname(fileURLToPath(import.meta.url)), "../..");

function logicalType(column: { dataType: string; columnType: string }): string {
  // Normalize dialect physical differences into logical types.
  if (column.dataType === "date") return "datetime";
  if (column.dataType === "boolean") return "boolean";
  if (column.dataType === "json") return "json";
  if (column.dataType === "array") return "json"; // PG text[] ↔ MySQL json
  return column.dataType;
}

function collectTables(schema: Record<string, unknown>): Map<string, LogicalTable> {
  const tables = new Map<string, LogicalTable>();
  for (const value of Object.values(schema)) {
    if (!is(value, Table)) continue;
    const name = getTableName(value);
    const columns = new Map(
      Object.values(getTableColumns(value)).map((column) => [
        column.name,
        {
          name: column.name,
          notNull: column.notNull,
          type: logicalType(column),
        },
      ]),
    );
    tables.set(name, { name, columns });
  }
  return tables;
}

describe("postgresql/mysql schema parity", () => {
  const pgTables = collectTables(postgresSchema);
  const mysqlTables = collectTables(mysqlSchema);

  it("mirrors all 138 PostgreSQL tables in MySQL", () => {
    expect(pgTables.size).toBe(138);
    expect([...mysqlTables.keys()].sort()).toEqual([...pgTables.keys()].sort());
  });

  it("creates agent directory tables in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("enterprise_agent_spaces")).toBe(true);
      expect(dialect.has("enterprise_agent_endpoints")).toBe(true);
      expect(dialect.get("enterprise_agents")?.columns.has("space_id")).toBe(true);
    }
  });

  it("creates access rules table in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("enterprise_access_rules")).toBe(true);
      expect(dialect.get("enterprise_access_rules")?.columns.has("subject_kind")).toBe(true);
      expect(dialect.get("enterprise_access_rules")?.columns.has("agent_chain")).toBe(true);
      expect(dialect.get("enterprise_access_rules")?.columns.has("effect")).toBe(true);
      expect(dialect.get("enterprise_access_rules")?.columns.has("status")).toBe(true);
    }
  });

  it("creates external issuers table in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("enterprise_external_issuers")).toBe(true);
      expect(dialect.get("enterprise_external_issuers")?.columns.has("issuer")).toBe(true);
      expect(dialect.get("enterprise_external_issuers")?.columns.has("jwks_url")).toBe(true);
      expect(dialect.get("enterprise_external_issuers")?.columns.has("audience")).toBe(true);
      expect(dialect.get("enterprise_external_issuers")?.columns.has("algorithms")).toBe(true);
      expect(dialect.get("enterprise_external_issuers")?.columns.has("claims")).toBe(true);
      expect(dialect.get("enterprise_external_issuers")?.columns.has("enabled")).toBe(true);
    }
  });

  it("creates mcp toolset tables in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("mcp_toolsets")).toBe(true);
      expect(dialect.has("mcp_toolset_items")).toBe(true);
      expect(dialect.get("mcp_toolsets")?.columns.has("return_mode")).toBe(true);
      expect(dialect.get("mcp_toolset_items")?.columns.has("public_name")).toBe(true);
      expect(dialect.get("mcp_toolset_items")?.columns.has("source_fingerprint")).toBe(true);
    }
  });

  it("creates edge node tables in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("enterprise_edge_nodes")).toBe(true);
      expect(dialect.has("enterprise_edge_shares")).toBe(true);
      expect(dialect.get("enterprise_edge_nodes")?.columns.has("device_id")).toBe(true);
      expect(dialect.get("enterprise_edge_shares")?.columns.has("hosted_name")).toBe(true);
      expect(dialect.get("enterprise_edge_shares")?.columns.has("caller_scope")).toBe(true);
    }
  });

  it("creates approval tickets table in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("enterprise_approval_tickets")).toBe(true);
      expect(dialect.get("enterprise_approval_tickets")?.columns.has("params_sha256")).toBe(true);
      expect(dialect.get("enterprise_approval_tickets")?.columns.has("rule_version")).toBe(true);
      expect(dialect.get("enterprise_access_rules")?.columns.has("allow_self_approve")).toBe(true);
    }
  });

  it("creates gateway audit evidence columns in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.get("gateway_audit_events")?.columns.has("task_id")).toBe(true);
      expect(dialect.get("gateway_audit_events")?.columns.has("call_id")).toBe(true);
      expect(dialect.get("gateway_audit_events")?.columns.has("parent_call_id")).toBe(true);
      expect(dialect.get("gateway_audit_events")?.columns.has("rule_version")).toBe(true);
    }
  });

  it("creates user oauth tables in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("mcp_user_oauth_clients")).toBe(true);
      expect(dialect.has("mcp_user_oauth_grants")).toBe(true);
      expect(dialect.has("mcp_user_oauth_states")).toBe(true);
      expect(dialect.get("mcp_user_oauth_grants")?.columns.has("token_cipher")).toBe(true);
      expect(dialect.get("mcp_user_oauth_grants")?.columns.has("user_id")).toBe(true);
      expect(dialect.get("mcp_user_oauth_states")?.columns.has("state_hash")).toBe(true);
    }
  });

  it("creates SP5 incident-response tables in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("security_incidents")).toBe(true);
      expect(dialect.has("security_incident_actions")).toBe(true);
      expect(dialect.has("enterprise_runtime_session_revocation")).toBe(true);
    }
  });

  it("creates enterprise_skills with scan columns in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      const skills = dialect.get("enterprise_skills");
      expect(skills, "enterprise_skills missing").toBeTruthy();
      for (const column of [
        "scan_verdict",
        "scan_source",
        "scanned_at",
        "scanned_by",
        "scan_findings",
        "origin",
        "platform_catalog_item_id",
      ]) {
        expect(skills?.columns.has(column), column).toBe(true);
      }
    }
  });

  it("creates ECP approval workflow tables", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("approval_requests")).toBe(true);
      expect(dialect.has("approval_steps")).toBe(true);
      expect(dialect.has("approval_workflow_presets")).toBe(true);
      expect(dialect.has("ecp_approval_settings")).toBe(true);
      expect(dialect.has("ecp_platform_approval_settings")).toBe(true);
    }
  });

  it("creates ECP tenant distribution settings", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("ecp_tenant_settings")).toBe(true);
      const settings = dialect.get("ecp_tenant_settings");
      expect(settings?.columns.has("install_copy_enabled")).toBe(true);
      const packs = dialect.get("enterprise_capability_packs");
      expect(packs?.columns.has("origin"), "enterprise_capability_packs.origin").toBe(true);
      expect(
        packs?.columns.has("platform_catalog_item_id"),
        "enterprise_capability_packs.platform_catalog_item_id",
      ).toBe(true);
      const versions = dialect.get("platform_catalog_item_versions");
      expect(versions?.columns.has("pack_manifest"), "platform_catalog_item_versions.pack_manifest").toBe(
        true,
      );
      const skills = dialect.get("enterprise_skills");
      expect(skills?.columns.has("install_copy_of"), "enterprise_skills.install_copy_of").toBe(true);
    }
  });

  it("creates ED-091 tenant skill version records + current pointer in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("enterprise_skill_versions")).toBe(true);
      const versions = dialect.get("enterprise_skill_versions");
      for (const column of [
        "tenant_id",
        "skill_id",
        "version",
        "bundle_uri",
        "bundle_digest",
        "scan_verdict",
        "scan_findings",
        "shelf_status",
      ]) {
        expect(versions?.columns.has(column), column).toBe(true);
      }
      const skills = dialect.get("enterprise_skills");
      expect(skills?.columns.has("current_version_id"), "enterprise_skills.current_version_id").toBe(
        true,
      );
    }
  });

  it("creates ED-088 organization sync mapping + run tables in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("organization_sync_mappings")).toBe(true);
      const mappings = dialect.get("organization_sync_mappings");
      for (const column of [
        "tenant_id",
        "entity_kind",
        "external_id",
        "local_id",
        "status",
      ]) {
        expect(mappings?.columns.has(column), `organization_sync_mappings.${column}`).toBe(true);
      }
      expect(dialect.has("organization_sync_runs")).toBe(true);
      const runs = dialect.get("organization_sync_runs");
      for (const column of [
        "tenant_id",
        "source",
        "status",
        "triggered_by",
        "summary",
        "operations",
        "preimage",
      ]) {
        expect(runs?.columns.has(column), `organization_sync_runs.${column}`).toBe(true);
      }
    }
  });

  it("creates ED-112 enterprise_workflows in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("enterprise_workflows")).toBe(true);
      const workflows = dialect.get("enterprise_workflows");
      for (const column of [
        "id",
        "tenant_id",
        "slug",
        "display_name",
        "description",
        "definition",
        "status",
        "created_at",
        "updated_at",
      ]) {
        expect(workflows?.columns.has(column), `enterprise_workflows.${column}`).toBe(true);
      }
      expect(workflows?.columns.get("definition")?.type).toBe("json");
      expect(workflows?.columns.get("slug")?.notNull).toBe(true);
      expect(workflows?.columns.get("status")?.notNull).toBe(true);
    }
  });

  it("creates ED-080 chat_sessions workspace key in both dialects", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      const sessions = dialect.get("chat_sessions");
      expect(sessions, "chat_sessions missing").toBeTruthy();
      expect(sessions?.columns.has("project_id"), "chat_sessions.project_id").toBe(true);
      expect(sessions?.columns.get("project_id")?.notNull).toBe(false);
    }
  });

  it("creates platform catalog distribution tables", () => {
    for (const dialect of [pgTables, mysqlTables]) {
      expect(dialect.has("platform_catalog_items")).toBe(true);
      expect(dialect.has("platform_catalog_item_versions")).toBe(true);
      expect(dialect.has("tenant_distribution_grants")).toBe(true);
      const skills = dialect.get("enterprise_skills");
      expect(skills?.columns.has("shelf_status"), "enterprise_skills.shelf_status").toBe(true);
    }
  });

  it("keeps logical columns, nullability, and data types aligned", () => {
    const failures: string[] = [];
    for (const [tableName, pgTable] of pgTables) {
      const mysqlTable = mysqlTables.get(tableName);
      if (!mysqlTable) {
        failures.push(`${tableName}: missing MySQL table`);
        continue;
      }

      const mysqlColumns = new Map(
        [...mysqlTable.columns].filter(([name]) => !MYSQL_HELPER_COLUMNS.has(name)),
      );
      if ([...pgTable.columns.keys()].sort().join(",") !== [...mysqlColumns.keys()].sort().join(",")) {
        failures.push(`${tableName}: column names differ`);
        continue;
      }

      for (const [columnName, pgColumn] of pgTable.columns) {
        const mysqlColumn = mysqlColumns.get(columnName);
        if (!mysqlColumn) continue;
        if (pgColumn.notNull !== mysqlColumn.notNull) {
          failures.push(`${tableName}.${columnName}: nullability differs`);
        }
        if (pgColumn.type !== mysqlColumn.type) {
          failures.push(
            `${tableName}.${columnName}: logical type differs (${pgColumn.type} vs ${mysqlColumn.type})`,
          );
        }
      }
    }
    expect(failures, failures.join("\n")).toEqual([]);
  });
});

describe("mysql baseline migration inventory", () => {
  const migrationDir = join(packageRoot, "drizzle-mysql");
  const baselinePath = join(migrationDir, "0000_mysql_baseline.sql");

  it("contains the baseline plus incremental migrations", () => {
    const sqlFiles = readdirSync(migrationDir).filter((name) => name.endsWith(".sql"));
    expect(sqlFiles.sort()).toEqual([
      "0000_mysql_baseline.sql",
      "0001_audit_checksum_payload.sql",
      "0002_desktop_device_auth.sql",
      "0003_enterprise_runtime_web_search.sql",
      "0004_web_search_max_results_default.sql",
      "0005_enterprise_runtime_deep_research.sql",
      "0006_deep_research_enabled_default_true.sql",
      "0007_enterprise_chat_artifacts.sql",
      "0008_chat_sessions_pinned_at.sql",
      "0009_user_password_change_required.sql",
      "0010_chat_history_operations.sql",
      "0011_enterprise_chat_attachments.sql",
      "0012_enterprise_deep_research_runs.sql",
      "0013_chat_artifacts_content_mediumtext.sql",
      "0014_chat_messages_content_mediumtext.sql",
      "0015_gateway_audit_trace_id.sql",
      "0016_portal_request_logs.sql",
      "0017_deep_research_runs_trace_id.sql",
      "0018_portal_request_logs_mode.sql",
      "0019_portal_request_logs_session_idx.sql",
      "0020_enterprise_capability_packs.sql",
      "0021_enterprise_user_groups.sql",
      "0022_enterprise_user_opt_outs.sql",
      "0023_enterprise_collab_rooms.sql",
      "0024_enterprise_scope_default_models.sql",
      "0025_connector_gateway.sql",
      "0026_enterprise_desktop_agent_policy.sql",
      "0027_enterprise_agents.sql",
      "0028_enterprise_agent_tasks.sql",
      "0029_enterprise_agent_lifecycle.sql",
      "0030_enterprise_cases.sql",
      "0031_enterprise_projects.sql",
      "0032_chat_message_feedback.sql",
      "0033_gateway_budget_ledger.sql",
      "0034_enterprise_feature_usage.sql",
      "0035_ma_control_plane.sql",
      "0036_ma_work_inbox.sql",
      "0037_ma_vaults.sql",
      "0038_ma_memory_stores.sql",
      "0039_ma_schedules_webhooks.sql",
      "0040_ma_channels.sql",
      "0041_ma_agent_quotas.sql",
      "0042_ma_evals.sql",
      "0043_ma_memory_dreams.sql",
      "0044_ma_webhook_catalog.sql",
      "0045_ecp_platform_catalog.sql",
      "0046_ecp_e2_shelf_lifecycle.sql",
      "0047_ecp_e3_approval_workflow.sql",
      "0048_ecp_e4_expert_package.sql",
      "0049_gateway_instances.sql",
      "0050_mcp_server_versions.sql",
      "0051_enterprise_runtime_virtual_models.sql",
      "0052_security_incident_response.sql",
      "0053_sso_identity_links.sql",
      "0054_gateway_quota_ledger_request_index.sql",
      "0055_ma_session_resume_attempts.sql",
      "0056_task_artifact_versions.sql",
      "0057_chat_session_shares.sql",
      "0058_quota_increment_requests.sql",
      "0059_agent_publish_preset.sql",
      "0060_skill_versions.sql",
      "0061_device_auth_channel.sql",
      "0062_organization_sync.sql",
      "0063_chat_sessions_project.sql",
      "0064_enterprise_workflows.sql",
      "0065_gateway_audit_agent_id.sql",
      "0066_authz_version.sql",
      "0067_api_token_allowed_models.sql",
      "0068_usage_records_billing_agent.sql",
      "0069_virtual_model_routing.sql",
      "0070_enterprise_agent_directory.sql",
      "0071_enterprise_access_rules.sql",
      "0072_mcp_toolsets.sql",
      "0073_enterprise_edge_nodes.sql",
      "0074_gateway_audit_evidence.sql",
      "0075_enterprise_approval_tickets.sql",
      "0076_mcp_user_oauth.sql",
      "0077_enterprise_external_issuers.sql",
    ]);

    const sql = readFileSync(baselinePath, "utf8");
    expect(sql.match(/CREATE TABLE `/g)).toHaveLength(42);
    expect(sql).toContain("CREATE OR REPLACE VIEW `usage_records_daily_mv`");
    expect(sql).not.toMatch(/MATERIALIZED\s+VIEW/i);
  });

  it("tracks MySQL migrations and excludes PostgreSQL orphan migrations", () => {
    const journal = JSON.parse(
      readFileSync(join(migrationDir, "meta/_journal.json"), "utf8"),
    ) as {
      dialect: string;
      entries: Array<{ idx: number; tag: string }>;
    };
    expect(journal.dialect).toBe("mysql");
    expect(journal.entries).toEqual([
      expect.objectContaining({ idx: 0, tag: "0000_mysql_baseline" }),
      expect.objectContaining({ idx: 1, tag: "0001_audit_checksum_payload" }),
      expect.objectContaining({ idx: 2, tag: "0002_desktop_device_auth" }),
      expect.objectContaining({ idx: 3, tag: "0003_enterprise_runtime_web_search" }),
      expect.objectContaining({ idx: 4, tag: "0004_web_search_max_results_default" }),
      expect.objectContaining({ idx: 5, tag: "0005_enterprise_runtime_deep_research" }),
      expect.objectContaining({ idx: 6, tag: "0006_deep_research_enabled_default_true" }),
      expect.objectContaining({ idx: 7, tag: "0007_enterprise_chat_artifacts" }),
      expect.objectContaining({ idx: 8, tag: "0008_chat_sessions_pinned_at" }),
      expect.objectContaining({ idx: 9, tag: "0009_user_password_change_required" }),
      expect.objectContaining({ idx: 10, tag: "0010_chat_history_operations" }),
      expect.objectContaining({ idx: 11, tag: "0011_enterprise_chat_attachments" }),
      expect.objectContaining({ idx: 12, tag: "0012_enterprise_deep_research_runs" }),
      expect.objectContaining({ idx: 13, tag: "0013_chat_artifacts_content_mediumtext" }),
      expect.objectContaining({ idx: 14, tag: "0014_chat_messages_content_mediumtext" }),
      expect.objectContaining({ idx: 15, tag: "0015_gateway_audit_trace_id" }),
      expect.objectContaining({ idx: 16, tag: "0016_portal_request_logs" }),
      expect.objectContaining({ idx: 17, tag: "0017_deep_research_runs_trace_id" }),
      expect.objectContaining({ idx: 18, tag: "0018_portal_request_logs_mode" }),
      expect.objectContaining({ idx: 19, tag: "0019_portal_request_logs_session_idx" }),
      expect.objectContaining({ idx: 20, tag: "0020_enterprise_capability_packs" }),
      expect.objectContaining({ idx: 21, tag: "0021_enterprise_user_groups" }),
      expect.objectContaining({ idx: 22, tag: "0022_enterprise_user_opt_outs" }),
      expect.objectContaining({ idx: 23, tag: "0023_enterprise_collab_rooms" }),
      expect.objectContaining({ idx: 24, tag: "0024_enterprise_scope_default_models" }),
      expect.objectContaining({ idx: 25, tag: "0025_connector_gateway" }),
      expect.objectContaining({ idx: 26, tag: "0026_enterprise_desktop_agent_policy" }),
      expect.objectContaining({ idx: 27, tag: "0027_enterprise_agents" }),
      expect.objectContaining({ idx: 28, tag: "0028_enterprise_agent_tasks" }),
      expect.objectContaining({ idx: 29, tag: "0029_enterprise_agent_lifecycle" }),
      expect.objectContaining({ idx: 30, tag: "0030_enterprise_cases" }),
      expect.objectContaining({ idx: 31, tag: "0031_enterprise_projects" }),
      expect.objectContaining({ idx: 32, tag: "0032_chat_message_feedback" }),
      expect.objectContaining({ idx: 33, tag: "0033_gateway_budget_ledger" }),
      expect.objectContaining({ idx: 34, tag: "0034_enterprise_feature_usage" }),
      expect.objectContaining({ idx: 35, tag: "0035_ma_control_plane" }),
      expect.objectContaining({ idx: 36, tag: "0036_ma_work_inbox" }),
      expect.objectContaining({ idx: 37, tag: "0037_ma_vaults" }),
      expect.objectContaining({ idx: 38, tag: "0038_ma_memory_stores" }),
      expect.objectContaining({ idx: 39, tag: "0039_ma_schedules_webhooks" }),
      expect.objectContaining({ idx: 40, tag: "0040_ma_channels" }),
      expect.objectContaining({ idx: 41, tag: "0041_ma_agent_quotas" }),
      expect.objectContaining({ idx: 42, tag: "0042_ma_evals" }),
      expect.objectContaining({ idx: 43, tag: "0043_ma_memory_dreams" }),
      expect.objectContaining({ idx: 44, tag: "0044_ma_webhook_catalog" }),
      expect.objectContaining({ idx: 45, tag: "0045_ecp_platform_catalog" }),
      expect.objectContaining({ idx: 46, tag: "0046_ecp_e2_shelf_lifecycle" }),
      expect.objectContaining({ idx: 47, tag: "0047_ecp_e3_approval_workflow" }),
      expect.objectContaining({ idx: 48, tag: "0048_ecp_e4_expert_package" }),
      expect.objectContaining({ idx: 49, tag: "0049_gateway_instances" }),
      expect.objectContaining({ idx: 50, tag: "0050_mcp_server_versions" }),
      expect.objectContaining({ idx: 51, tag: "0051_enterprise_runtime_virtual_models" }),
      expect.objectContaining({ idx: 52, tag: "0052_security_incident_response" }),
      expect.objectContaining({ idx: 53, tag: "0053_sso_identity_links" }),
      expect.objectContaining({ idx: 54, tag: "0054_gateway_quota_ledger_request_index" }),
      expect.objectContaining({ idx: 55, tag: "0055_ma_session_resume_attempts" }),
      expect.objectContaining({ idx: 56, tag: "0056_task_artifact_versions" }),
      expect.objectContaining({ idx: 57, tag: "0057_chat_session_shares" }),
      expect.objectContaining({ idx: 58, tag: "0058_quota_increment_requests" }),
      expect.objectContaining({ idx: 59, tag: "0059_agent_publish_preset" }),
      expect.objectContaining({ idx: 60, tag: "0060_skill_versions" }),
      expect.objectContaining({ idx: 61, tag: "0061_device_auth_channel" }),
      expect.objectContaining({ idx: 62, tag: "0062_organization_sync" }),
      expect.objectContaining({ idx: 63, tag: "0063_chat_sessions_project" }),
      expect.objectContaining({ idx: 64, tag: "0064_enterprise_workflows" }),
      expect.objectContaining({ idx: 65, tag: "0065_gateway_audit_agent_id" }),
      expect.objectContaining({ idx: 66, tag: "0066_authz_version" }),
      expect.objectContaining({ idx: 67, tag: "0067_api_token_allowed_models" }),
      expect.objectContaining({ idx: 68, tag: "0068_usage_records_billing_agent" }),
      expect.objectContaining({ idx: 69, tag: "0069_virtual_model_routing" }),
      expect.objectContaining({ idx: 70, tag: "0070_enterprise_agent_directory" }),
      expect.objectContaining({ idx: 71, tag: "0071_enterprise_access_rules" }),
      expect.objectContaining({ idx: 72, tag: "0072_mcp_toolsets" }),
      expect.objectContaining({ idx: 73, tag: "0073_enterprise_edge_nodes" }),
      expect.objectContaining({ idx: 74, tag: "0074_gateway_audit_evidence" }),
      expect.objectContaining({ idx: 75, tag: "0075_enterprise_approval_tickets" }),
      expect.objectContaining({ idx: 76, tag: "0076_mcp_user_oauth" }),
      expect.objectContaining({ idx: 77, tag: "0077_enterprise_external_issuers" }),
    ]);
    expect(readdirSync(migrationDir)).not.toContain("0016_mcp_hosting.sql");
    expect(readdirSync(migrationDir)).not.toContain(
      "0025_enterprise_runtime_mcp_servers.sql",
    );
  });

  it("separates every Phase 1+ statement with --> statement-breakpoint", () => {
    // drizzle 只按 `--> statement-breakpoint` 切分迁移文件。mysql2 默认
    // multipleStatements:false，多语句手写迁移没有标记就会整文件发不出去。
    const failures: string[] = [];
    for (const name of readdirSync(migrationDir).filter((f) => f.endsWith(".sql"))) {
      const match = name.match(/^(\d{4})_/);
      if (!match || Number(match[1]) < 20) continue;
      const sql = readFileSync(join(migrationDir, name), "utf8");
      const breakpoints = sql.split("--> statement-breakpoint").length - 1;
      const statements = countTopLevelStatements(sql);
      if (statements > 1 && breakpoints !== statements - 1) {
        failures.push(`${name}: ${statements} statements but ${breakpoints} breakpoints`);
      }
    }
    expect(failures, failures.join("\n")).toEqual([]);
  });

  it("never declares an explicit charset or collation on a table", () => {
    const offenders = readdirSync(migrationDir)
      .filter((name) => name.endsWith(".sql"))
      .filter((name) =>
        /\b(CHARSET|COLLATE)\b/i.test(stripSqlComments(readFileSync(join(migrationDir, name), "utf8"))),
      );

    expect(offenders, offenders.join(", ")).toEqual([]);
  });
});

function stripSqlComments(sql: string): string {
  return sql
    .split("\n")
    .map((line) => {
      const idx = line.indexOf("--");
      return idx === -1 ? line : line.slice(0, idx);
    })
    .join("\n");
}

function countTopLevelStatements(sql: string): number {
  const withoutComments = stripSqlComments(sql);

  let count = 0;
  let depth = 0;
  let inString = false;
  for (const ch of withoutComments) {
    if (inString) {
      if (ch === "'") inString = false;
      continue;
    }
    if (ch === "'") inString = true;
    else if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    else if (ch === ";" && depth === 0) count += 1;
  }
  return count;
}
