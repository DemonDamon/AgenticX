import { normalizePortalBase, type CollabRoomClientDeps } from "./collab-room-client";
import type { DesktopShareArtifact } from "./desktop-share-artifacts";
import {
  listDesktopSharesForSession,
  removeDesktopShare,
} from "./desktop-share-registry";

export type { DesktopShareArtifact };

export type DesktopShareCreateInput = {
  granteeId: string;
  allowDownload?: boolean;
  title?: string;
  desktopSourceSessionId?: string;
  messages: Array<{ role: "user" | "assistant"; content: string; created_at?: string }>;
  /** 会话工作区文本制品（ED-131）；非空才进请求体，缺省纯对话分享。 */
  artifacts?: DesktopShareArtifact[];
};

export type DesktopShareReceipt = {
  shareId: string;
  granteeId: string;
  allowDownload: boolean;
  expiresAt: string;
  artifactCount: number;
  containsArtifacts: boolean;
  toolSummarySource: string;
  sourceSessionId: string;
  desktopSourceSessionId: string | null;
};

export type DesktopShareClientResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; error: string };

const LOGIN_EXPIRED = "企业登录已失效，请重新登录";
const UNAVAILABLE = "企业服务暂时不可用，请稍后重试";

function requestFetch(deps: CollabRoomClientDeps) {
  return deps.fetchImpl ?? ((input: string, init?: RequestInit) => fetch(input, init));
}

function fallbackError(status: number): string {
  if (status === 401) return LOGIN_EXPIRED;
  if (status === 403) return "desktop PAT scope required";
  if (status === 404) return "share not found";
  if (status === 400) return "请求无效，请稍后重试";
  return UNAVAILABLE;
}

/**
 * 状态保真错误解析：401 为顶层 {code,message}，403/400/404 为 {error:{code,message}}，
 * 两形都认。401 固定登录失效文案；其余透传服务端原文（上限/scope 对用户有行动含义），
 * 但含 PAT 的文本一律回退通用文案，确保错误永不泄露令牌与正文。
 */
async function readErrorMessage(resp: Response, status: number, token: string): Promise<string> {
  if (status === 401) return LOGIN_EXPIRED;
  let message = "";
  try {
    const body: unknown = await resp.json();
    if (body && typeof body === "object") {
      const nested = (body as { error?: { message?: unknown } }).error;
      if (nested && typeof nested.message === "string" && nested.message) {
        message = nested.message;
      } else if (typeof (body as { message?: unknown }).message === "string") {
        message = (body as { message: string }).message;
      }
    }
  } catch {
    /* 非 JSON 错误体落通用文案 */
  }
  if (message && !(token && message.includes(token))) return message;
  return fallbackError(status);
}

// 状态保真请求：成功解 {code,message,data} 信封；失败认两形错误体。错误文本永不含 PAT。
async function shareRequest<T>(
  deps: CollabRoomClientDeps,
  path: string,
  init: RequestInit = {},
  timeoutMs = 15_000,
): Promise<DesktopShareClientResult<T>> {
  const base = normalizePortalBase(deps.baseUrl);
  const token = String(deps.token ?? "").trim();
  if (!base || !token) return { ok: false, status: 0, error: UNAVAILABLE };
  let resp: Response;
  try {
    resp = await requestFetch(deps)(`${base}${path}`, {
      ...init,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/json",
        ...(init.headers ?? {}),
      },
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return { ok: false, status: 0, error: UNAVAILABLE };
  }
  if (!resp.ok) {
    return { ok: false, status: resp.status, error: await readErrorMessage(resp, resp.status, token) };
  }
  try {
    const json = (await resp.json()) as { data?: T };
    if (!json || typeof json !== "object" || json.data === undefined) {
      return { ok: false, status: resp.status, error: UNAVAILABLE };
    }
    return { ok: true, data: json.data };
  } catch {
    return { ok: false, status: resp.status, error: UNAVAILABLE };
  }
}

export async function createDesktopShare(
  deps: CollabRoomClientDeps,
  input: DesktopShareCreateInput,
): Promise<DesktopShareClientResult<DesktopShareReceipt>> {
  // 只挑五键组请求体（渲染层多传的字段如受授人显示名在此剥掉，永不发送）
  return shareRequest<DesktopShareReceipt>(deps, "/api/desktop/shares", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      granteeId: input.granteeId,
      allowDownload: input.allowDownload === true,
      title: input.title,
      desktopSourceSessionId: input.desktopSourceSessionId,
      messages: input.messages,
      ...(input.artifacts && input.artifacts.length > 0
        ? { artifacts: input.artifacts }
        : {}),
    }),
  });
}

export async function revokeDesktopShare(
  deps: CollabRoomClientDeps,
  shareId: string,
): Promise<DesktopShareClientResult<{ shareId: string; downloadedCopiesReclaimable: boolean }>> {
  return shareRequest(deps, `/api/desktop/shares/${encodeURIComponent(shareId)}`, { method: "DELETE" });
}

/**
 * 本地删会话后的尽力撤销：逐条撤销登记分享，成功或 404 即摘注册表，
 * 网络类失败保留条目等下次处理。逐条短超时，整体由调用方 fire-and-forget。
 */
export async function revokeSharesForLocalSessions(
  deps: CollabRoomClientDeps,
  sessionIds: readonly string[],
  home?: string,
): Promise<{ revoked: string[]; failed: string[] }> {
  const revoked: string[] = [];
  const failed: string[] = [];
  const seen = new Set<string>();
  for (const sessionId of sessionIds) {
    for (const entry of listDesktopSharesForSession(sessionId, home)) {
      if (seen.has(entry.shareId)) continue;
      seen.add(entry.shareId);
      const result = await shareRequest<{ shareId: string; downloadedCopiesReclaimable: boolean }>(
        deps,
        `/api/desktop/shares/${encodeURIComponent(entry.shareId)}`,
        { method: "DELETE" },
        5_000,
      );
      if (result.ok || result.status === 404) {
        removeDesktopShare(entry.shareId, home);
        revoked.push(entry.shareId);
      } else {
        failed.push(entry.shareId);
      }
    }
  }
  return { revoked, failed };
}
