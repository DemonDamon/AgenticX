/**
 * Pure flow-trigger helpers for automation tasks.
 * main.ts cannot be imported in tests, so every decision lives here and main.ts only calls it.
 * Inputs are never mutated.
 */

export const FLOW_TRIGGER_TIMEOUT_MS = 15_000;

export const FLOW_FAILURE_CODES = [
  "flow_api_unavailable", "team_not_found", "flow_not_found", "flow_forbidden", "flow_run_limit_reached",
  "flow_invalid_request", "flow_storage_error", "flow_api_error", "network_error", "bad_response",
] as const;
export type AutomationFlowFailureCode = (typeof FLOW_FAILURE_CODES)[number];
export type AutomationFlowAction = { type: "run_flow"; team_id: string; flow_id: string; flow_name?: string };
export type AutomationFlowRunRef = { run_id: string; status: string; started_at: string };
export type AutomationFlowFailure = { code: AutomationFlowFailureCode; detail: string; at: string };
type FlowTaskFields = { action?: unknown; lastFlowRun?: AutomationFlowRunRef; lastFlowFailure?: AutomationFlowFailure };
export type FlowTriggerResult =
  | { ok: true; run: AutomationFlowRunRef }
  | { ok: false; error: string; failure: AutomationFlowFailure };

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** Returns the action only when it is well-formed; anything else means "prompt task". */
export function readAutomationFlowAction(raw: unknown): AutomationFlowAction | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const rec = raw as Record<string, unknown>;
  if (rec.type !== "run_flow") return undefined;
  const teamId = nonEmptyString(rec.team_id);
  const flowId = nonEmptyString(rec.flow_id);
  if (!teamId || !flowId) return undefined;
  const action: AutomationFlowAction = { type: "run_flow", team_id: teamId, flow_id: flowId };
  if (typeof rec.flow_name === "string") action.flow_name = rec.flow_name;
  return action;
}

export function classifyFlowTriggerFailure(status: number, detail: string): AutomationFlowFailureCode {
  if (status === 404) {
    if (detail === "team_not_found") return "team_not_found";
    if (detail === "flow_not_found") return "flow_not_found";
    if (detail !== "flow_run_not_found") return "flow_api_unavailable";
  }
  if (status === 403) return "flow_forbidden";
  if (status === 409) return "flow_run_limit_reached";
  if (status === 422) return "flow_invalid_request";
  if (status === 500 && detail === "flow_storage_corrupt") return "flow_storage_error";
  return "flow_api_error";
}

export function applyFlowTriggerStarted<T extends FlowTaskFields>(task: T, ref: AutomationFlowRunRef): T {
  const next = { ...task, lastFlowRun: ref };
  delete next.lastFlowFailure;
  return next;
}

export function applyFlowTriggerFailed<T extends FlowTaskFields>(task: T, failure: AutomationFlowFailure): T {
  return { ...task, lastFlowFailure: failure };
}

export function flowTriggerErrorText(failure: AutomationFlowFailure): string {
  if (failure.code === "bad_response") return "流程触发失败：bad_response（响应里没有 run_id）";
  return `流程触发失败：${failure.code}（${failure.detail}）`;
}

/** Reads the `detail` of an error body: string, object with `code`, or list of `msg`; "" when none. */
async function readFlowErrorDetail(resp: Response): Promise<string> {
  try {
    const body = (await resp.json()) as { detail?: unknown };
    const detail = body?.detail;
    if (typeof detail === "string" && detail.trim()) return detail.trim();
    if (Array.isArray(detail)) {
      const parts = detail
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object" && "msg" in item) return String((item as { msg: unknown }).msg);
          return "";
        })
        .filter((part) => part.trim());
      if (parts.length > 0) return parts.join("；");
    }
    if (detail && typeof detail === "object" && "code" in detail) {
      const code = String((detail as { code: unknown }).code ?? "").trim();
      if (code) return code;
    }
  } catch {
    // Response body was not JSON.
  }
  return "";
}

/** Starts one flow run. Never rejects: every failure becomes `{ ok: false, failure }`. */
export async function triggerAutomationFlowRun(
  task: { id: string; action: AutomationFlowAction },
  opts: { base: string; token: string; fetchImpl?: typeof fetch; timeoutMs?: number; nowIso?: string },
): Promise<FlowTriggerResult> {
  const timeoutMs = opts.timeoutMs ?? FLOW_TRIGGER_TIMEOUT_MS;
  const at = opts.nowIso ?? new Date().toISOString();
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.token) headers["x-agx-desktop-token"] = opts.token;
  const url = `${opts.base}/api/flows/${encodeURIComponent(task.action.flow_id)}/runs`;
  try {
    const resp = await (opts.fetchImpl ?? fetch)(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ team_id: task.action.team_id, actor: "local-owner", trigger_type: "schedule" }),
      signal: ac.signal,
    });
    if (!resp.ok) {
      const bodyDetail = await readFlowErrorDetail(resp);
      const failure: AutomationFlowFailure = {
        code: classifyFlowTriggerFailure(resp.status, bodyDetail),
        detail: `HTTP ${resp.status} ${bodyDetail || resp.statusText}`.trim(),
        at,
      };
      return { ok: false, error: flowTriggerErrorText(failure), failure };
    }
    let run: { run_id?: unknown; status?: unknown } | undefined;
    try {
      run = ((await resp.json()) as { run?: { run_id?: unknown; status?: unknown } }).run;
    } catch {
      run = undefined;
    }
    const runId = typeof run?.run_id === "string" || typeof run?.run_id === "number" ? String(run.run_id).trim() : "";
    if (!runId) {
      const failure: AutomationFlowFailure = { code: "bad_response", detail: "响应里没有 run_id", at };
      return { ok: false, error: flowTriggerErrorText(failure), failure };
    }
    return { ok: true, run: { run_id: runId, status: String(run?.status ?? "running"), started_at: at } };
  } catch (err) {
    const failure: AutomationFlowFailure = { code: "network_error", detail: err instanceof Error ? err.message : String(err), at };
    return { ok: false, error: flowTriggerErrorText(failure), failure };
  } finally {
    clearTimeout(timer);
  }
}
