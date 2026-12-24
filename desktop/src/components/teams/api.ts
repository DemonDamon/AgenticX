import type { WorkItem } from "../../utils/work-items";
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
  group_id?: string;
  avatar_url?: string;
  assistant?: TeamAssistantConfig;
};

export type TeamArtifact = {
  team_id: string;
  artifact_id: string;
  path: string;
  title: string;
  mime: string;
  digest: string;
  version: number;
  source_kind: string;
  source_run: string;
  source_member: string;
  source_session?: string;
  created_at: string;
  history_count?: number;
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
  body: {
    name: string;
    description?: string;
    norms?: string;
    auto_create_group?: boolean;
    group_id?: string;
    avatar_url?: string;
  },
): Promise<Team> {
  const response = await request<{ team: Team }>(apiToken, "/api/teams", {
    method: "POST",
    body: JSON.stringify({ ...body, actor: TEAM_SPACE_ACTOR }),
  });
  return response.team;
}

export type ProjectGroup = {
  id: string;
  name: string;
  avatar_ids: string[];
  routing: string;
  team_id?: string;
  group_kind?: string;
  created_at?: string;
  updated_at?: string;
};

export async function ensureTeamGroup(
  apiToken: string,
  teamId: string,
): Promise<{ team: Team; group: ProjectGroup }> {
  return request<{ team: Team; group: ProjectGroup }>(
    apiToken,
    `${teamPath(teamId)}/ensure-group`,
    {
      method: "POST",
      body: JSON.stringify({ actor: TEAM_SPACE_ACTOR }),
    },
  );
}

export async function listTeamGroups(apiToken: string, teamId: string): Promise<ProjectGroup[]> {
  const response = await request<{ groups?: ProjectGroup[] }>(apiToken, `${teamPath(teamId)}/groups`);
  return Array.isArray(response.groups) ? response.groups : [];
}

export async function createTeamGroup(
  apiToken: string,
  teamId: string,
  body: { name: string; avatar_ids: string[] },
): Promise<ProjectGroup> {
  const response = await request<{ group: ProjectGroup }>(apiToken, `${teamPath(teamId)}/groups`, {
    method: "POST",
    body: JSON.stringify({ ...body, actor: TEAM_SPACE_ACTOR }),
  });
  return response.group;
}

export async function adoptGroupToTeam(
  apiToken: string,
  teamId: string,
  groupId: string,
): Promise<ProjectGroup> {
  const response = await request<{ group: ProjectGroup }>(apiToken, `${teamPath(teamId)}/groups/adopt`, {
    method: "POST",
    body: JSON.stringify({ group_id: groupId, actor: TEAM_SPACE_ACTOR }),
  });
  return response.group;
}

export async function promoteGroupToTeam(
  apiToken: string,
  groupId: string,
): Promise<{ team: Team; group: ProjectGroup }> {
  return request<{ team: Team; group: ProjectGroup }>(apiToken, "/api/teams/from-group", {
    method: "POST",
    body: JSON.stringify({ group_id: groupId, actor: TEAM_SPACE_ACTOR }),
  });
}

export async function listTeamArtifacts(apiToken: string, teamId: string): Promise<TeamArtifact[]> {
  const body = await request<{ artifacts?: TeamArtifact[] }>(apiToken, `${teamPath(teamId)}/artifacts`);
  return Array.isArray(body.artifacts) ? body.artifacts : [];
}

export type UnifiedTaskRow = {
  kind: "task";
  source: "work_item" | "flow_run" | "graph_run" | "chat_session" | "expert_session";
  id: string;
  title: string;
  status: "in_progress" | "review" | "done" | "stopped";
  raw_status: string;
  initiator_kind: "human" | "agent" | "system";
  initiator_id: string;
  initiator_name: string;
  owner_kind: "human" | "avatar" | "meta";
  owner_id: string;
  owner_name: string;
  group_id: string;
  group_name: string;
  group_kind: "main" | "sub" | "";
  session_id: string;
  created_at_ts: number;
  updated_at_ts: number;
  artifact_paths: string[];
  source_preview: string;
  version?: number;
};

export type OverviewGroup = {
  group_id: string;
  name: string;
  group_kind: "main" | "sub" | "";
  avatar_ids: string[];
  running_agents: Array<{ agent_id: string; avatar_name: string }>;
  running_session_ids: string[];
  last_sender?: string;
  last_preview?: string;
  last_activity_ts?: number;
};

export type OverviewChatPreview = {
  preview: string;
  last_activity_ts: number;
  running: boolean;
};

export type OverviewArtifact = {
  artifact_id: string;
  path: string;
  title: string;
  mime: string;
  source_kind: string;
  source_run: string;
  source_member: string;
  source_session: string;
  created_at_ts: number;
};

export type TeamOverview = {
  ok: true;
  team: { id: string; name: string; description: string; norms: string; group_id: string; scope: string };
  groups: OverviewGroup[];
  tasks: UnifiedTaskRow[];
  running_tasks: UnifiedTaskRow[];
  recent_artifacts: OverviewArtifact[];
  stats: {
    member_count: number;
    group_count: number;
    task_count: number;
    in_progress_count: number;
    review_count: number;
    done_count: number;
    artifact_count: number;
  };
  degraded: string[];
  assistant_preview?: OverviewChatPreview;
  member_previews?: Record<string, OverviewChatPreview>;
};

export async function getTeamOverview(
  apiToken: string,
  teamId: string,
  limit = 30,
): Promise<TeamOverview> {
  return request<TeamOverview>(apiToken, `${teamPath(teamId)}/overview?limit=${limit}`);
}

export async function getTeamArtifactContent(
  apiToken: string,
  teamId: string,
  artifactId: string,
): Promise<string> {
  const resp = await studioFetch(
    `${teamPath(teamId)}/artifacts/${encodeURIComponent(artifactId)}/content`,
    { apiToken, headers: await authHeaders(apiToken) },
  );
  if (!resp.ok) throw new TeamApiError(resp.status, await readErrorDetail(resp));
  return resp.text();
}

export async function getTeam(apiToken: string, teamId: string): Promise<TeamDetail> {
  return request<TeamDetail>(apiToken, teamPath(teamId));
}

export type TeamAssistantConfig = {
  name?: string;
  session_id?: string;
  model?: string;
  capability_registry?: Array<Record<string, unknown>>;
  entry_bindings?: Array<Record<string, unknown>>;
};

export type ProposedRole = {
  role_key: string;
  role_name: string;
  deliverables: string[];
  tools: string[];
  skills: string[];
  avatar_id?: string;
};

export async function updateTeam(
  apiToken: string,
  teamId: string,
  patch: {
    name?: string;
    description?: string;
    norms?: string;
    repo_bindings?: Array<{ path: string; kind: string }>;
    cloud_env?: Record<string, unknown>;
    avatar_url?: string;
  },
): Promise<Team> {
  const response = await request<{ team: Team }>(apiToken, teamPath(teamId), {
    method: "PATCH",
    body: JSON.stringify({ ...patch, actor: TEAM_SPACE_ACTOR }),
  });
  return response.team;
}

export async function getTeamAssistant(
  apiToken: string,
  teamId: string,
): Promise<TeamAssistantConfig> {
  const response = await request<{ assistant?: TeamAssistantConfig }>(
    apiToken,
    `${teamPath(teamId)}/assistant`,
  );
  return response.assistant ?? {};
}

export async function updateTeamAssistant(
  apiToken: string,
  teamId: string,
  payload: TeamAssistantConfig,
): Promise<TeamAssistantConfig> {
  const response = await request<{ assistant?: TeamAssistantConfig }>(
    apiToken,
    `${teamPath(teamId)}/assistant`,
    {
      method: "PUT",
      body: JSON.stringify({ ...payload, actor: TEAM_SPACE_ACTOR }),
    },
  );
  return response.assistant ?? {};
}

export type TeamAssistantSessionResult = {
  ok: boolean;
  session_id: string;
  assistant_name: string;
  created: boolean;
};

export async function ensureTeamAssistantSession(
  apiToken: string,
  teamId: string,
): Promise<TeamAssistantSessionResult> {
  return request<TeamAssistantSessionResult>(apiToken, `${teamPath(teamId)}/assistant/session`, {
    method: "POST",
    body: JSON.stringify({ actor: TEAM_SPACE_ACTOR }),
  });
}

export async function proposeTeamRoles(
  apiToken: string,
  teamId: string,
  body: { goal: string; repo_path?: string },
): Promise<ProposedRole[]> {
  const response = await request<{ roles?: ProposedRole[] }>(
    apiToken,
    `${teamPath(teamId)}/assistant/propose`,
    {
      method: "POST",
      body: JSON.stringify({ ...body, actor: TEAM_SPACE_ACTOR }),
    },
  );
  return Array.isArray(response.roles) ? response.roles : [];
}

export async function applyTeamRoles(
  apiToken: string,
  teamId: string,
  roles: ProposedRole[],
): Promise<TeamMember[]> {
  const response = await request<{ members?: TeamMember[] }>(
    apiToken,
    `${teamPath(teamId)}/assistant/apply`,
    {
      method: "POST",
      body: JSON.stringify({ roles, actor: TEAM_SPACE_ACTOR }),
    },
  );
  return Array.isArray(response.members) ? response.members : [];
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
  syncToAvatar?: boolean,
): Promise<{ member: TeamMember; avatar_sync?: AvatarSync }> {
  return request<{ member: TeamMember; avatar_sync?: AvatarSync }>(apiToken, memberPath(teamId, memberId), {
    method: "PATCH",
    body: JSON.stringify({
      ...patch,
      ...(syncToAvatar ? { sync_to_avatar: true } : {}),
      actor: TEAM_SPACE_ACTOR,
    }),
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
  syncToAvatar?: boolean,
): Promise<{ member: TeamMember; avatar_sync: AvatarSync }> {
  return request<{ member: TeamMember; avatar_sync: AvatarSync }>(
    apiToken,
    `${memberPath(teamId, memberId)}/card/rollback`,
    {
      method: "POST",
      body: JSON.stringify({
        version,
        ...(syncToAvatar ? { sync_to_avatar: true } : {}),
        actor: TEAM_SPACE_ACTOR,
      }),
    },
  );
}

export async function deleteMember(apiToken: string, teamId: string, memberId: string): Promise<void> {
  await request<{ ok: boolean }>(apiToken, `${memberPath(teamId, memberId)}?actor=${TEAM_SPACE_ACTOR}`, {
    method: "DELETE",
  });
}

export async function listGroupWorkItems(apiToken: string, groupId: string): Promise<WorkItem[]> {
  const body = await request<{ items?: WorkItem[] }>(
    apiToken,
    `/api/groups/${encodeURIComponent(groupId)}/work-items`,
  );
  return Array.isArray(body.items) ? body.items : [];
}

export async function createGroupWorkItem(
  apiToken: string,
  groupId: string,
  body: { title: string; owner_kind: WorkItem["owner_kind"]; owner_id: string },
): Promise<WorkItem> {
  const response = await request<{ item: WorkItem }>(
    apiToken,
    `/api/groups/${encodeURIComponent(groupId)}/work-items`,
    {
      method: "POST",
      body: JSON.stringify(body),
    },
  );
  return response.item;
}

export async function actOnGroupWorkItem(
  apiToken: string,
  groupId: string,
  itemId: string,
  action: "accept" | "pause" | "resume",
  expectedVersion: number,
): Promise<WorkItem> {
  const response = await request<{ item: WorkItem }>(
    apiToken,
    `/api/groups/${encodeURIComponent(groupId)}/work-items/${encodeURIComponent(itemId)}/${action}`,
    {
      method: "POST",
      body: JSON.stringify({ expected_version: expectedVersion }),
    },
  );
  return response.item;
}
