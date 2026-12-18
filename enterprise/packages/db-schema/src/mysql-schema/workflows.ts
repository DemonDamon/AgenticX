/**
 * 企业工作流定义（ED-112）：租户行 + definition JSON，与连接器定义、技能
 * 登记同构。智能体经 `workflow:<ulid>` 能力引用，`status` 为停用开关；
 * 执行期按租户失败关闭查找，定义内容本身由 @agenticx/config 的纯函数
 * 校验器保证形状（v1.0 为单链 prompt 节点；v1.1 另含 role_step、
 * human_confirm、condition、artifact_out 节点与带 branch 的边）。
 */
import { index, json, mysqlTable, text, uniqueIndex, varchar } from "drizzle-orm/mysql-core";

import { auditColumns, ulid } from "./_shared";
import { tenants } from "./tenants";

/**
 * definition 列的静态形状：与 @agenticx/config 的 WorkflowDefinition 结构
 * 恒等（源头是 config 的 validateWorkflowDefinition）。本包 tsconfig 的
 * rootDir 约束不允许引入包外源码类型（既有表均如此），故在此镜像同形
 * 类型，config 侧改形状时须同步此处。
 */
export type WorkflowDefinitionVersion = "1.0.0" | "1.1.0";

export type WorkflowNodeType =
  | "prompt"
  | "role_step"
  | "human_confirm"
  | "condition"
  | "artifact_out";

export type WorkflowPromptNode = {
  id: string;
  type: "prompt";
  name?: string;
  config: { instruction: string };
};

export type WorkflowRoleStepNode = {
  id: string;
  type: "role_step";
  name?: string;
  config: {
    agent_id: string;
    instruction: string;
    input_refs?: string[];
    output_contract?: string;
  };
};

export type WorkflowHumanConfirmTimeout = "wait" | "fail" | "return";

export type WorkflowHumanConfirmNode = {
  id: string;
  type: "human_confirm";
  name?: string;
  config: {
    approver: string;
    summary?: string;
    allow_return: boolean;
    on_timeout: WorkflowHumanConfirmTimeout;
  };
};

export type WorkflowConditionNode = {
  id: string;
  type: "condition";
  name?: string;
  config: { predicate: string; true_target: string; false_target: string };
};

export type WorkflowArtifactOutNode = {
  id: string;
  type: "artifact_out";
  name?: string;
  config: { title_template: string; path_template: string; source_node: string };
};

export type WorkflowNodeDefinition =
  | WorkflowPromptNode
  | WorkflowRoleStepNode
  | WorkflowHumanConfirmNode
  | WorkflowConditionNode
  | WorkflowArtifactOutNode;

export type WorkflowEdgeBranch = "true" | "false" | "return";

export type WorkflowEdgeDefinition = {
  source: string;
  target: string;
  branch?: WorkflowEdgeBranch;
};

/** v1.0 定义：单链 prompt 节点。 */
export type WorkflowDefinitionV1 = {
  version: "1.0.0";
  nodes: WorkflowPromptNode[];
  edges: WorkflowEdgeDefinition[];
};

/** v1.1 定义：五种节点与带 branch 的边。 */
export type WorkflowDefinitionV11 = {
  version: "1.1.0";
  nodes: WorkflowNodeDefinition[];
  edges: WorkflowEdgeDefinition[];
};

/** 校验器接受的全部定义，按 `version` 区分。 */
export type WorkflowDefinition = WorkflowDefinitionV1 | WorkflowDefinitionV11;

/** 企业工作流定义。`status` 只允许 active / disabled，应用层校验。 */
export const enterpriseWorkflows = mysqlTable(
  "enterprise_workflows",
  {
    id: ulid("id").primaryKey(),
    tenantId: ulid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    slug: varchar("slug", { length: 128 }).notNull(),
    displayName: varchar("display_name", { length: 128 }),
    description: text("description"),
    definition: json("definition").notNull().$type<WorkflowDefinition>(),
    status: varchar("status", { length: 16 }).notNull().default("active"),
    ...auditColumns,
  },
  (table) => ({
    tenantSlugUq: uniqueIndex("enterprise_workflows_tenant_slug_uq").on(table.tenantId, table.slug),
    tenantStatusIdx: index("enterprise_workflows_tenant_status_idx").on(table.tenantId, table.status),
  })
);

export type WorkflowRow = typeof enterpriseWorkflows.$inferSelect;
export type NewWorkflowRow = typeof enterpriseWorkflows.$inferInsert;
