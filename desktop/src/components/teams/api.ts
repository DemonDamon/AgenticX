import { studioFetch } from "../../utils/studio-fetch";

/** 与后端 DEFAULT_ACTOR 相同：桌面端始终以本机所有者身份发起变更请求。 */
export const TEAM_SPACE_ACTOR = "local-owner";

export type Team = {
  id: string;
  scope: "local" | "tenant";
  name: string;
  description: string;
  norms: string;
  repo_bindings: Array<{ path: string; kind: string }>;
  cloud_env: Record<string, unknown>;
  created_by: string;
  created_at: string;
  updated_at: string;
};

export type RoleCard = { prompt: string; tools: string[]; skills: string[]; brains: string[] };

export type CardHistoryEntry = {
  version: number;
  card: RoleCard;
  updated_by: string;
  updated_at: string;
};

export type TeamMember = {
  team_id: string;
  member_id: string;
  member_kind: "agent" | "human";
  avatar_id: string;
  user_id: string;
  role_key: string;
  role_name: string;
  mentor_user_id: string;
  co_mentors: string[];
  card_version: number;
  card: RoleCard;
  card_history: CardHistoryEntry[];
};

export type CardField = "prompt" | "tools" | "skills" | "brains";

export type CardDiffChange = { field: CardField; before: unknown; after: unknown };

export type CardDiff = { from_version: number; to_version: number; changes: CardDiffChange[] };

export type AvatarSync = {
  status: "applied" | "skipped" | "disabled" | "avatar_not_found";
  avatar_id: string;
  card_version: number;
};

export type TeamDetail = { team: Team; members: TeamMember[] };

export class TeamApiError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(status: number, detail: string) {
    super(`HTTP ${status}: ${detail}`);
    this.name = "TeamApiError";
    this.status = status;
    this.detail = detail;
  }
}

export function isTeamApiError(x: unknown): x is TeamApiError {
  return x instanceof TeamApiError;
}

const DATA_NOT_FOUND_DETAILS = new Set(["team_not_found", "team_member_not_found", "card_version_not_found"]);

/** 路由未注册（AGX_TEAM_SPACE 关闭或 Studio 版本不含团队接口）时返回的 404，区别于数据不存在。 */
export function isTeamRouteMissing(x: unknown): boolean {
  return isTeamApiError(x) && x.status === 404 && !DATA_NOT_FOUND_DETAILS.has(x.detail);
}

export function isTeamNotFound(x: unknown): boolean {
  return isTeamApiError(x) && x.detail === "team_not_found";
}

export function isMemberNotFound(x: unknown): boolean {
  return isTeamApiError(x) && x.detail === "team_member_not_found";
}

export function isCardVersionNotFound(x: unknown): boolean {
  return isTeamApiError(x) && x.detail === "card_version_not_found";
}

export function isTeamForbidden(x: unknown): boolean {
  return isTeamApiError(x) && x.status === 403 && x.detail === "mentor_permission_denied";
}

export function isTeamNameConflict(x: unknown): boolean {
  return isTeamApiError(x) && x.status === 409 && x.detail === "team_name_conflict";
}

/** 面板内直接展示的后端错误文本；非接口错误（如网络异常）回退到 Error.message。 */
export function errorDetail(x: unknown): string {
  if (isTeamApiError(x)) return x.detail;
  return x instanceof Error ? x.message : String(x);
}

async function authHeaders(apiToken: string): Promise<HeadersInit> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  const token = apiToken || (await window.agenticxDesktop.getApiAuthToken()) || "";
  if (token) headers["x-agx-desktop-token"] = token;
  return headers;
}

async function readErrorDetail(resp: Response): Promise<string> {
  try {
    const body = (await resp.json()) as { detail?: unknown; error?: unknown };
    const detail = body.detail ?? body.error;
    if (typeof detail === "string" && detail.trim()) return detail.trim();
    if (Array.isArray(detail)) {
      const parts = detail
        .map((item) => {
          if (typeof item === "string") return item;
          if (item && typeof item === "object" && "msg" in item) {
            return String((item as { msg: unknown }).msg);
          }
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

async function request<T>(apiToken: string, path: string, init: RequestInit = {}): Promise<T> {
  const resp = await studioFetch(path, { ...init, apiToken, headers: await authHeaders(apiToken) });
  if (!resp.ok) throw new TeamApiError(resp.status, await readErrorDetail(resp));
  return (await resp.json()) as T;
}

function teamPath(teamId: string): string {
  return `/api/teams/${encodeURIComponent(teamId)}`;
}

function memberPath(teamId: string, memberId: string): string {
  return `${teamPath(teamId)}/members/${encodeURIComponent(memberId)}`;
}

export async function listTeams(apiToken: string): Promise<Team[]> {
  const body = await request<{ teams?: Team[] }>(apiToken, "/api/teams");
  return body.teams ?? [];
}

export async function createTeam(
  apiToken: string,
  body: { name: string; description?: string; norms?: string },
): Promise<Team> {
  const response = await request<{ team: Team }>(apiToken, "/api/teams", {
    method: "POST",
    body: JSON.stringify({ ...body, actor: TEAM_SPACE_ACTOR }),
  });
  return response.team;
}

export async function getTeam(apiToken: string, teamId: string): Promise<TeamDetail> {
  return request<TeamDetail>(apiToken, teamPath(teamId));
}

export async function updateTeam(
  apiToken: string,
  teamId: string,
  patch: { name?: string; description?: string; norms?: string },
): Promise<Team> {
  const response = await request<{ team: Team }>(apiToken, teamPath(teamId), {
    method: "PATCH",
    body: JSON.stringify({ ...patch, actor: TEAM_SPACE_ACTOR }),
  });
  return response.team;
}

export async function deleteTeam(apiToken: string, teamId: string): Promise<void> {
  await request<{ ok: boolean }>(apiToken, `${teamPath(teamId)}?actor=${TEAM_SPACE_ACTOR}`, {
    method: "DELETE",
  });
}

export type CreateMemberBody = {
  member_kind: "agent" | "human";
  avatar_id?: string;
  user_id?: string;
  role_key?: string;
  role_name?: string;
  mentor_user_id?: string;
  co_mentors?: string[];
};

export async function createMember(apiToken: string, teamId: string, body: CreateMemberBody): Promise<TeamMember> {
  const response = await request<{ member: TeamMember }>(apiToken, `${teamPath(teamId)}/members`, {
    method: "POST",
    body: JSON.stringify({ ...body, actor: TEAM_SPACE_ACTOR }),
  });
  return response.member;
}

export type UpdateMemberPatch = {
  card?: RoleCard;
  role_key?: string;
  role_name?: string;
  mentor_user_id?: string;
  co_mentors?: string[];
};

export async function updateMember(
  apiToken: string,
  teamId: string,
  memberId: string,
  patch: UpdateMemberPatch,
): Promise<{ member: TeamMember; avatar_sync?: AvatarSync }> {
  return request<{ member: TeamMember; avatar_sync?: AvatarSync }>(apiToken, memberPath(teamId, memberId), {
    method: "PATCH",
    body: JSON.stringify({ ...patch, actor: TEAM_SPACE_ACTOR }),
  });
}

export async function diffMemberCard(
  apiToken: string,
  teamId: string,
  memberId: string,
  version: number,
): Promise<CardDiff> {
  return request<CardDiff>(apiToken, `${memberPath(teamId, memberId)}/card/diff?version=${version}`);
}

export async function rollbackMemberCard(
  apiToken: string,
  teamId: string,
  memberId: string,
  version: number,
): Promise<{ member: TeamMember; avatar_sync: AvatarSync }> {
  return request<{ member: TeamMember; avatar_sync: AvatarSync }>(
    apiToken,
    `${memberPath(teamId, memberId)}/card/rollback`,
    { method: "POST", body: JSON.stringify({ version, actor: TEAM_SPACE_ACTOR }) },
  );
}

export async function deleteMember(apiToken: string, teamId: string, memberId: string): Promise<void> {
  await request<{ ok: boolean }>(apiToken, `${memberPath(teamId, memberId)}?actor=${TEAM_SPACE_ACTOR}`, {
    method: "DELETE",
  });
}
