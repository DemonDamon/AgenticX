import type { PrvBBox } from "./browser-prv-overlay";
import type { PrvManifest, PrvRunKind, PrvStep, PrvVerifyStatus } from "./browser-prv-recorder";

export type PrvClientConfig = {
  apiBase: string;
  apiToken: string;
};

export type CreatePrvRunInput = {
  session_id: string;
  kind: PrvRunKind;
  title: string;
  run_id?: string;
  baseline_run_id?: string | null;
};

export type AppendPrvStepPayload = {
  session_id?: string;
  action: string;
  target_label?: string;
  selector_hint?: string;
  bbox?: PrvBBox;
  narration?: string;
  caption?: string;
  verify_status?: PrvVerifyStatus;
  generation_id?: number;
  duration_ms?: number;
  frame_b64?: string;
};

export type ComposePrvRunInput = {
  session_id?: string;
  prefer_ffmpeg?: boolean;
};

export type ComparePrvRunsInput = {
  prv_run_id: string;
  acceptance_run_id: string;
  session_id?: string;
  prv_session_id?: string;
  acceptance_session_id?: string;
  visual_diff_threshold?: number;
};

export type PrvArtifactKind = "video" | "replay" | "compare_html" | "compare_json";

export type PrvRunListItem = PrvManifest & {
  version?: number;
  run_dir?: string;
  video_path?: string | null;
  replay_html_path?: string | null;
};

export type PrvRunListResponse = {
  ok: boolean;
  runs: PrvRunListItem[];
  count: number;
};

export type PrvRunDetailResponse = {
  ok: boolean;
  manifest: PrvManifest;
  steps: PrvStep[];
};

export type PrvCreateRunResponse = {
  ok: boolean;
  manifest: PrvManifest;
};

export type PrvAppendStepResponse = {
  ok: boolean;
  step: PrvStep;
  manifest: PrvManifest;
};

export type PrvStopRunResponse = {
  ok: boolean;
  manifest: PrvManifest;
};

export type PrvComposeResult = {
  ok: boolean;
  degraded?: boolean;
  degrade_reason?: string;
  video_path?: string | null;
  replay_html_path?: string;
  error?: string;
};

export type PrvComposeRunResponse = {
  ok: boolean;
  result: PrvComposeResult;
  manifest: PrvManifest;
};

export type PrvCompareRunResponse = {
  ok: boolean;
  report: Record<string, unknown>;
  compare_json_path?: string;
  compare_html_path?: string;
};

function normalizeBase(apiBase: string): string {
  return apiBase.replace(/\/+$/, "");
}

function prvHeaders(apiToken: string): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "x-agx-desktop-token": apiToken,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

async function readErrorDetail(resp: Response): Promise<string> {
  try {
    const body: unknown = await resp.json();
    if (isRecord(body) && body.detail != null) {
      return typeof body.detail === "string" ? body.detail : JSON.stringify(body.detail);
    }
    if (isRecord(body) && typeof body.error === "string") return body.error;
    return JSON.stringify(body);
  } catch {
    return resp.statusText || "request_failed";
  }
}

async function prvRequest<T>(
  cfg: PrvClientConfig,
  path: string,
  init?: { method?: string; body?: unknown; query?: Record<string, string | undefined> },
): Promise<T> {
  const base = normalizeBase(cfg.apiBase);
  const params = new URLSearchParams();
  if (init?.query) {
    for (const [key, value] of Object.entries(init.query)) {
      if (value != null && value !== "") params.set(key, value);
    }
  }
  const qs = params.toString();
  const url = `${base}${path}${qs ? `?${qs}` : ""}`;
  const method = init?.method ?? "GET";
  const resp = await fetch(url, {
    method,
    headers: prvHeaders(cfg.apiToken),
    body: init?.body === undefined ? undefined : JSON.stringify(init.body),
  });
  if (!resp.ok) {
    const detail = await readErrorDetail(resp);
    throw new Error(`PRV HTTP ${resp.status}: ${detail}`);
  }
  return (await resp.json()) as T;
}

export async function createPrvRun(
  cfg: PrvClientConfig,
  input: CreatePrvRunInput,
): Promise<PrvCreateRunResponse> {
  return prvRequest<PrvCreateRunResponse>(cfg, "/api/prv/runs", {
    method: "POST",
    body: input,
  });
}

export async function listPrvRuns(
  cfg: PrvClientConfig,
  sessionId?: string,
): Promise<PrvRunListResponse> {
  return prvRequest<PrvRunListResponse>(cfg, "/api/prv/runs", {
    method: "GET",
    query: { session_id: sessionId },
  });
}

export async function getPrvRun(
  cfg: PrvClientConfig,
  runId: string,
  sessionId?: string,
): Promise<PrvRunDetailResponse> {
  return prvRequest<PrvRunDetailResponse>(
    cfg,
    `/api/prv/runs/${encodeURIComponent(runId)}`,
    {
      method: "GET",
      query: { session_id: sessionId },
    },
  );
}

export async function appendPrvStep(
  cfg: PrvClientConfig,
  runId: string,
  payload: AppendPrvStepPayload,
): Promise<PrvAppendStepResponse> {
  return prvRequest<PrvAppendStepResponse>(
    cfg,
    `/api/prv/runs/${encodeURIComponent(runId)}/steps`,
    {
      method: "POST",
      body: payload,
    },
  );
}

export async function stopPrvRun(
  cfg: PrvClientConfig,
  runId: string,
  sessionId?: string,
): Promise<PrvStopRunResponse> {
  return prvRequest<PrvStopRunResponse>(
    cfg,
    `/api/prv/runs/${encodeURIComponent(runId)}/stop`,
    {
      method: "POST",
      body: sessionId ? { session_id: sessionId } : {},
    },
  );
}

export async function composePrvRun(
  cfg: PrvClientConfig,
  runId: string,
  input: ComposePrvRunInput = {},
): Promise<PrvComposeRunResponse> {
  return prvRequest<PrvComposeRunResponse>(
    cfg,
    `/api/prv/runs/${encodeURIComponent(runId)}/compose`,
    {
      method: "POST",
      body: input,
    },
  );
}

export async function comparePrvRuns(
  cfg: PrvClientConfig,
  input: ComparePrvRunsInput,
): Promise<PrvCompareRunResponse> {
  return prvRequest<PrvCompareRunResponse>(cfg, "/api/prv/compare", {
    method: "POST",
    body: input,
  });
}

export async function renamePrvRun(
  cfg: PrvClientConfig,
  runId: string,
  input: { session_id?: string; title: string },
): Promise<PrvCreateRunResponse> {
  return prvRequest<PrvCreateRunResponse>(
    cfg,
    `/api/prv/runs/${encodeURIComponent(runId)}`,
    {
      method: "PATCH",
      body: input,
    },
  );
}

export async function deletePrvRun(
  cfg: PrvClientConfig,
  runId: string,
  sessionId?: string,
): Promise<{ ok: boolean; deleted: string }> {
  const query = sessionId ? `?session_id=${encodeURIComponent(sessionId)}` : "";
  return prvRequest<{ ok: boolean; deleted: string }>(
    cfg,
    `/api/prv/runs/${encodeURIComponent(runId)}${query}`,
    { method: "DELETE" },
  );
}

export function prvArtifactUrl(apiBase: string, runId: string, kind: PrvArtifactKind | string): string {
  const base = normalizeBase(apiBase);
  return `${base}/api/prv/runs/${encodeURIComponent(runId)}/artifact/${kind}`;
}
