import { groupCapabilityIdsByKind, validateWorkflowDefinition, type WorkflowDefinitionV1 } from "@agenticx/config";
import { and, eq, inArray } from "drizzle-orm";

import { dialectCapabilityTables, type DialectQuery } from "../capability-tables";

export type LoadedAgentWorkflow = { id: string; slug: string; definition: WorkflowDefinitionV1 };

export type WorkflowLoadResult =
  | { state: "none" }
  | { state: "ready"; workflow: LoadedAgentWorkflow }
  | { state: "unavailable"; workflowId: string };

export type WorkflowRowLike = { id: string; slug: string; definition: unknown; status: string };

type PromptMessage = { role: "system" | "user" | "assistant"; content: string };

async function defaultLoadWorkflowRows(tenantId: string, ids: string[]): Promise<WorkflowRowLike[]> {
  const tables = await dialectCapabilityTables();
  const query = tables.db as unknown as DialectQuery;
  const rows = (await query
    .select({
      id: tables.workflows.id,
      slug: tables.workflows.slug,
      definition: tables.workflows.definition,
      status: tables.workflows.status,
    })
    .from(tables.workflows)
    .where(and(eq(tables.workflows.tenantId, tenantId), inArray(tables.workflows.id, ids)))) as WorkflowRowLike[];
  return rows;
}

/**
 * 解析智能体绑定的 workflow: 能力（ED-112 阶段 2）。与技能加载同构取行，
 * 但失败关闭：缺行、停用、定义损坏、多条绑定一律 unavailable，绝不静默
 * 跳过或取首条继续；只有无绑定（none）与唯一可用绑定（ready）两种放行态。
 * 日志只记 id 与租户形状信息，不记定义正文。
 */
export async function loadAgentWorkflow(
  tenantId: string,
  capabilityIds: readonly string[],
  deps?: { loadRows?: (tenantId: string, ids: string[]) => Promise<WorkflowRowLike[]> },
): Promise<WorkflowLoadResult> {
  const ids = groupCapabilityIdsByKind(capabilityIds).workflow;
  if (ids.length === 0) return { state: "none" };
  if (ids.length > 1) {
    console.warn("room.agent.workflow_multiple", { id: ids[0], tenantId });
    return { state: "unavailable", workflowId: ids[0]! };
  }
  const workflowId = ids[0]!;
  const loadRows = deps?.loadRows ?? defaultLoadWorkflowRows;
  const rows = await loadRows(tenantId, [workflowId]);
  const row = rows.find((candidate) => candidate.id === workflowId);
  if (!row) {
    console.warn("room.agent.workflow_missing", { id: workflowId, tenantId });
    return { state: "unavailable", workflowId };
  }
  if (row.status !== "active") {
    console.warn("room.agent.workflow_disabled", { id: workflowId, tenantId });
    return { state: "unavailable", workflowId };
  }
  const validation = validateWorkflowDefinition(row.definition);
  if (!validation.ok || validation.definition.version !== "1.0.0") {
    console.warn("room.agent.workflow_invalid", { id: workflowId, tenantId });
    return { state: "unavailable", workflowId };
  }
  return {
    state: "ready",
    workflow: { id: row.id, slug: row.slug, definition: validation.definition },
  };
}

/**
 * 纯函数：按工作流步骤构建本步模型消息。在首条 system 后追加本步指令行，
 * 先行输出非空时在末尾追加上一步输出；不原地改写 base。
 */
export function buildWorkflowStepMessages(
  base: PromptMessage[],
  workflow: LoadedAgentWorkflow,
  stepIndex: number,
  priorNodeId: string | null,
  priorOutput: string | null,
): PromptMessage[] {
  const messages = base.map((message) => ({ ...message }));
  const node = workflow.definition.nodes[stepIndex];
  if (!node) return messages;
  const nodeName = node.name || node.id;
  const stepLine = `工作流步骤 ${stepIndex + 1}/${workflow.definition.nodes.length}「${nodeName}」：${node.config.instruction}`;
  const systemIndex = messages.findIndex((message) => message.role === "system");
  if (systemIndex >= 0) {
    const current = messages[systemIndex]!;
    messages[systemIndex] = { ...current, content: `${current.content}\n\n${stepLine}` };
  } else {
    messages.unshift({ role: "system", content: stepLine });
  }
  if (priorOutput) {
    messages.push({ role: "user", content: `上一步「${priorNodeId}」的输出：\n${priorOutput}` });
  }
  return messages;
}
