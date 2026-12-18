export type AutomationFrequency =
  | { type: "daily"; time: string; days: number[] }
  | { type: "interval"; hours: number; days: number[] }
  | { type: "once"; time: string; date: string };

/** 取值与主进程 electron/automation-flow-run.ts 的 FLOW_FAILURE_CODES 一致 */
export const AUTOMATION_FLOW_FAILURE_CODES = [
  "flow_api_unavailable", "team_not_found", "flow_not_found", "flow_forbidden", "flow_run_limit_reached",
  "flow_invalid_request", "flow_storage_error", "flow_api_error", "network_error", "bad_response",
] as const;
export type AutomationFlowFailureCode = (typeof AUTOMATION_FLOW_FAILURE_CODES)[number];
export type AutomationFlowAction = { type: "run_flow"; team_id: string; flow_id: string; flow_name?: string };
export type AutomationFlowRunRef = { run_id: string; status: string; started_at: string };
export type AutomationFlowFailure = { code: AutomationFlowFailureCode; detail: string; at: string };

export interface AutomationTask {
  id: string;
  name: string;
  prompt: string;
  workspace?: string;
  /** 执行 /api/chat 时使用的专属会话；由侧栏「定时」打开该任务窗格时创建并回写，勿与 Near/飞书主会话混用 */
  sessionId?: string;
  /** 定时触发使用的 LLM；需 provider+model 同时设置；未设置则用 Studio 默认 */
  provider?: string;
  model?: string;
  frequency: AutomationFrequency;
  effectiveDateRange?: { start?: string; end?: string };
  enabled: boolean;
  createdAt: string;
  lastRunAt?: string;
  lastRunStatus?: "success" | "error" | "interrupted";
  /** 最近一次失败时的核心报错（短文本，由主进程截断后写入） */
  lastRunError?: string;
  runningSince?: string;
  consecutiveFailures?: number;
  autoPausedReason?: string;
  autoPausedAt?: string;
  fromTemplate?: string;
  /** 运行团队流程；没有 action 的任务是发送提示词的普通任务 */
  action?: AutomationFlowAction;
  lastFlowRun?: AutomationFlowRunRef;
  lastFlowFailure?: AutomationFlowFailure;
}

export interface AutomationTemplate {
  id: string;
  name: string;
  icon: string;
  description: string;
  defaultPrompt: string;
  defaultFrequency: AutomationFrequency;
}
