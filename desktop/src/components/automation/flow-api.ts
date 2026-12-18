// 写法照抄 desktop/src/components/teams/api.ts：令牌、超时由 studioFetch 负责，非 2xx 抛 TeamApiError。
import { TeamApiError } from "../teams/api";
import { studioFetch } from "../../utils/studio-fetch";

export type FlowRecord = { flow_id: string; team_id: string; name: string; description: string; created_at: string; updated_at: string };
export type FlowSummary = Pick<FlowRecord, "flow_id" | "team_id" | "name" | "description">;
export type FlowRunRecord = {
  run_id: string; team_id: string; flow_id: string; status: string; current_node_id: string | null;
  node_runs: Record<string, { status: string; attempts: number; output_summary: string }>;
  artifact_refs: Array<{ artifact_id: string; node_id: string; path: string; title: string }>;
  error: { code: string; message: string; node_id: string | null } | null;
  created_at: string; updated_at: string;
};

async function authHeaders(apiToken: string): Promise<HeadersInit> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = apiToken || (await window.agenticxDesktop.getApiAuthToken()) || "";
  if (token) headers["x-agx-desktop-token"] = token;
  return headers;
}

async function readErrorDetail(resp: Response): Promise<string> {
  try {
    const body = (await resp.json()) as { detail?: unknown };
    const detail = body.detail;
    if (typeof detail === "string" && detail.trim()) return detail.trim();
    if (Array.isArray(detail)) {
      const parts = detail
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object" && "msg" in item) return String((item as { msg: unknown }).msg);
          return "";
        })
        .filter(Boolean);
      if (parts.length > 0) return parts.join("；");
    }
  } catch {
    // Response body was not JSON.
  }
  return resp.statusText || `HTTP ${resp.status}`;
}

async function request<T>(apiToken: string, path: string): Promise<T> {
  const resp = await studioFetch(path, { apiToken, headers: await authHeaders(apiToken) });
  if (!resp.ok) throw new TeamApiError(resp.status, await readErrorDetail(resp));
  return (await resp.json()) as T;
}

export async function listFlows(apiToken: string, teamId: string): Promise<FlowSummary[]> {
  const body = await request<{ flows?: FlowSummary[] }>(apiToken, `/api/flows?team_id=${encodeURIComponent(teamId)}`);
  return body.flows ?? [];
}

export async function getFlowRun(apiToken: string, runId: string): Promise<FlowRunRecord> {
  const response = await request<{ run: FlowRunRecord }>(apiToken, `/api/flows/runs/${encodeURIComponent(runId)}`);
  return response.run;
}
