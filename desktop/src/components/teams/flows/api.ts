import { studioFetch } from "../../../utils/studio-fetch";
import { TEAM_SPACE_ACTOR } from "../api";
import type { Flow, FlowBuild, FlowDefinition, FlowRun } from "./flow-types";

export class FlowApiError extends Error {
  readonly status: number;
  /** 字符串 detail；detail 是对象时取它的 code。 */
  readonly detail: string;
  /** 422 对象 detail 里的 code，其它情况为 null。 */
  readonly code: string | null;
  /** 422 对象 detail 里的 errors，或 FastAPI 数组 detail 里的 msg；其它情况为空数组。 */
  readonly errors: string[];

  constructor(status: number, detail: string, code: string | null, errors: string[]) {
    super(`HTTP ${status}: ${detail}`);
    this.name = "FlowApiError";
    this.status = status;
    this.detail = detail;
    this.code = code;
    this.errors = errors;
  }
}

export function isFlowApiError(x: unknown): x is FlowApiError {
  return x instanceof FlowApiError;
}

const DATA_NOT_FOUND = new Set(["team_not_found", "flow_not_found", "flow_run_not_found"]);

/** 路由未注册（Studio 没有流程接口）时返回的 404，区别于数据不存在。 */
export function isFlowRouteMissing(x: unknown): boolean {
  return isFlowApiError(x) && x.status === 404 && !DATA_NOT_FOUND.has(x.detail);
}

export function isFlowForbidden(x: unknown): boolean {
  return isFlowApiError(x) && x.status === 403 && x.detail === "mentor_permission_denied";
}

export function isTeamNotFound(x: unknown): boolean {
  return isFlowApiError(x) && x.detail === "team_not_found";
}

export function isFlowNotFound(x: unknown): boolean {
  return isFlowApiError(x) && x.detail === "flow_not_found";
}

export function isFlowRunNotFound(x: unknown): boolean {
  return isFlowApiError(x) && x.detail === "flow_run_not_found";
}

export function isFlowRunNotWaiting(x: unknown): boolean {
  return isFlowApiError(x) && x.status === 409 && x.detail === "flow_run_not_waiting";
}

export function isFlowRunNotActive(x: unknown): boolean {
  return isFlowApiError(x) && x.status === 409 && x.detail === "flow_run_not_active";
}

export function isFlowRunLimitReached(x: unknown): boolean {
  return isFlowApiError(x) && x.status === 409 && x.detail === "flow_run_limit_reached";
}

async function authHeaders(apiToken: string): Promise<HeadersInit> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = apiToken || (await window.agenticxDesktop.getApiAuthToken()) || "";
  if (token) headers["x-agx-desktop-token"] = token;
  return headers;
}

async function readError(resp: Response): Promise<FlowApiError> {
  let detail: unknown;
  try {
    detail = ((await resp.json()) as { detail?: unknown }).detail;
  } catch {
    // Response body was not JSON.
  }
  if (detail && typeof detail === "object" && !Array.isArray(detail) && "code" in detail) {
    const coded = detail as { code: unknown; errors?: unknown };
    const errors = Array.isArray(coded.errors) ? coded.errors.map((item) => String(item)) : [];
    return new FlowApiError(resp.status, String(coded.code), String(coded.code), errors);
  }
  if (typeof detail === "string" && detail.trim()) {
    return new FlowApiError(resp.status, detail.trim(), null, []);
  }
  if (Array.isArray(detail)) {
    const parts = detail
      .map((item) => {
        if (typeof item === "string") return item;
        if (item && typeof item === "object" && "msg" in item) return String((item as { msg: unknown }).msg);
        return "";
      })
      .filter(Boolean);
    if (parts.length > 0) return new FlowApiError(resp.status, parts.join("；"), null, parts);
  }
  return new FlowApiError(resp.status, resp.statusText || `HTTP ${resp.status}`, null, []);
}

async function request<T>(apiToken: string, path: string, init: RequestInit = {}): Promise<T> {
  const resp = await studioFetch(path, { ...init, apiToken, headers: await authHeaders(apiToken) });
  if (!resp.ok) throw await readError(resp);
  return (await resp.json()) as T;
}

function flowPath(flowId: string): string {
  return `/api/flows/${encodeURIComponent(flowId)}`;
}

export async function listFlows(apiToken: string, teamId: string): Promise<Flow[]> {
  const body = await request<{ flows?: Flow[] }>(
    apiToken,
    `/api/flows?team_id=${encodeURIComponent(teamId)}`,
  );
  return body.flows ?? [];
}

export function composeFlow(
  apiToken: string,
  body: { team_id: string; description: string; agent_ids: string[] },
): Promise<FlowBuild & Pick<Flow, "name" | "definition">> {
  return request(apiToken, "/api/flows/compose", {
    method: "POST",
    body: JSON.stringify({ ...body, actor: TEAM_SPACE_ACTOR }),
  });
}

export async function listFlowRuns(apiToken: string, teamId: string, flowId?: string): Promise<FlowRun[]> {
  const base = flowId ? flowPath(flowId) : "/api/flows";
  const body = await request<{ runs: FlowRun[] }>(apiToken, `${base}/runs?team_id=${encodeURIComponent(teamId)}`);
  return body.runs;
}

export async function createFlow(
  apiToken: string,
  body: { team_id: string; name: string; description?: string; definition: FlowDefinition; github?: Flow["github"] },
): Promise<Flow> {
  const response = await request<{ flow: Flow }>(apiToken, "/api/flows", {
    method: "POST",
    body: JSON.stringify({ ...body, actor: TEAM_SPACE_ACTOR }),
  });
  return response.flow;
}

export async function updateFlow(
  apiToken: string,
  flowId: string,
  patch: { team_id: string; definition: FlowDefinition },
): Promise<Flow> {
  const response = await request<{ flow: Flow }>(apiToken, flowPath(flowId), {
    method: "PATCH",
    body: JSON.stringify({ ...patch, actor: TEAM_SPACE_ACTOR }),
  });
  return response.flow;
}

export async function deleteFlow(apiToken: string, teamId: string, flowId: string): Promise<void> {
  await request<{ ok: boolean }>(
    apiToken,
    `${flowPath(flowId)}?team_id=${encodeURIComponent(teamId)}&actor=${TEAM_SPACE_ACTOR}`,
    { method: "DELETE" },
  );
}

export async function startFlowRun(apiToken: string, teamId: string, flowId: string): Promise<FlowRun> {
  const response = await request<{ run: FlowRun }>(apiToken, `${flowPath(flowId)}/runs`, {
    method: "POST",
    body: JSON.stringify({ team_id: teamId, actor: TEAM_SPACE_ACTOR }),
  });
  return response.run;
}

export async function getFlowRun(apiToken: string, runId: string): Promise<FlowRun> {
  const response = await request<{ run: FlowRun }>(apiToken, `/api/flows/runs/${encodeURIComponent(runId)}`);
  return response.run;
}

export async function decideFlowRun(
  apiToken: string,
  runId: string,
  body: { approved: boolean; comment?: string },
): Promise<FlowRun> {
  const payload: Record<string, unknown> = { approved: body.approved };
  const comment = (body.comment ?? "").trim();
  if (comment) payload.comment = comment;
  payload.actor = TEAM_SPACE_ACTOR;
  const response = await request<{ run: FlowRun }>(
    apiToken,
    `/api/flows/runs/${encodeURIComponent(runId)}/decision`,
    { method: "POST", body: JSON.stringify(payload) },
  );
  return response.run;
}

export async function cancelFlowRun(apiToken: string, runId: string): Promise<FlowRun> {
  const response = await request<{ run: FlowRun }>(apiToken, `/api/flows/runs/${encodeURIComponent(runId)}/cancel`, {
    method: "POST",
    body: JSON.stringify({ actor: TEAM_SPACE_ACTOR }),
  });
  return response.run;
}

type Translate = (key: string, options?: Record<string, unknown>) => string;

/** 把接口错误翻译成界面文案，顺序固定：权限 → 数据不存在 → 运行状态冲突 → 数据损坏 → 其它接口错误 → 非接口错误。 */
export function flowErrorText(err: unknown, t: Translate): string {
  if (isFlowForbidden(err)) return t("teams.error.forbidden");
  if (isTeamNotFound(err)) return t("teams.teamMissing");
  if (isFlowNotFound(err)) return t("teams.flows.error.flowMissing");
  if (isFlowRunNotFound(err)) return t("teams.flows.error.runMissing");
  if (isFlowRunNotWaiting(err)) return t("teams.flows.error.notWaiting");
  if (isFlowRunNotActive(err)) return t("teams.flows.error.notActive");
  if (isFlowRunLimitReached(err)) return t("teams.flows.error.limitReached");
  if (isFlowApiError(err) && err.detail === "flow_storage_corrupt") return t("teams.flows.error.storage");
  // 422 对象 detail 的 detail 只有错误码：把 errors 逐条接在错误码后面。
  // FastAPI 数组 detail（code 为 null）的 detail 已经是拼接后的错误，不再重复。
  if (isFlowApiError(err)) {
    return err.errors.length > 0 && err.code !== null ? [err.detail, ...err.errors].join("；") : err.detail;
  }
  return err instanceof Error ? err.message : String(err);
}
