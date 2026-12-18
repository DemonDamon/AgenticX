/**
 * 与主进程 electron/automation-flow-run.ts 的 readAutomationFlowAction 是同一条形状规则的两份实现
 * （主进程与渲染层不互相 import）。流程任务 = action 形状正确的任务，其余都是提示词任务。
 */
import type { AutomationFlowAction } from "./types";

function nonEmptyString(value: unknown): boolean {
  return typeof value === "string" && Boolean(value.trim());
}

export function isFlowTask(task: { action?: unknown }): task is { action: AutomationFlowAction } {
  const action = task.action;
  if (!action || typeof action !== "object") return false;
  const rec = action as Record<string, unknown>;
  return rec.type === "run_flow" && nonEmptyString(rec.team_id) && nonEmptyString(rec.flow_id);
}

export function runNowHintKey(task: { action?: unknown }): string {
  return isFlowTask(task) ? "automation.flow.runTriggered" : "automation.runTriggered";
}

export function flowFailureTextKey(code: string): string {
  return `automation.flow.failureReason.${code}`;
}
