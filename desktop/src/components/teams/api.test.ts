import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  TEAM_SPACE_ACTOR,
  TeamApiError,
  createMember,
  createTeam,
  deleteMember,
  deleteTeam,
  diffMemberCard,
  getTeam,
  isCardVersionNotFound,
  isMemberNotFound,
  isTeamApiError,
  isTeamForbidden,
  isTeamNameConflict,
  isTeamNotFound,
  isTeamRouteMissing,
  listTeams,
  rollbackMemberCard,
  updateMember,
  updateTeam,
  type AvatarSync,
  type Team,
  type TeamMember,
} from "./api";

const { studioFetchMock } = vi.hoisted(() => ({
  studioFetchMock: vi.fn(),
}));

vi.mock("../../utils/studio-fetch", () => ({
  studioFetch: (...args: unknown[]) => studioFetchMock(...args),
}));

const teamA: Team = {
  id: "t1",
  scope: "local",
  name: "研发组",
  description: "负责交付",
  norms: "先写测试",
  repo_bindings: [],
  cloud_env: {},
  created_by: "local-owner",
  created_at: "2026-12-18T08:00:00+00:00",
  updated_at: "2026-12-18T08:00:00+00:00",
};

const memberA: TeamMember = {
  team_id: "t1",
  member_id: "m1",
  member_kind: "agent",
  avatar_id: "av-1",
  user_id: "",
  role_key: "dev",
  role_name: "开发",
  mentor_user_id: "local-owner",
  co_mentors: [],
  card_version: 2,
  card: { prompt: "v2", tools: ["a"], skills: [], brains: [] },
  card_history: [
    {
      version: 1,
      card: { prompt: "v1", tools: [], skills: [], brains: [] },
      updated_by: "local-owner",
      updated_at: "2026-12-18T08:00:00+00:00",
    },
    {
      version: 2,
      card: { prompt: "v2", tools: ["a"], skills: [], brains: [] },
      updated_by: "local-owner",
      updated_at: "2026-12-18T09:00:00+00:00",
    },
  ],
};

const syncApplied: AvatarSync = { status: "applied", avatar_id: "av-1", card_version: 3 };

type Call = [string, (RequestInit & { apiToken?: string; headers?: Record<string, string> })?];

function okJson(body: unknown) {
  return {
    ok: true,
    status: 200,
    statusText: "OK",
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function errJson(status: number, statusText: string, body: unknown) {
  return {
    ok: false,
    status,
    statusText,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function notJson(status: number, statusText: string) {
  return {
    ok: false,
    status,
    statusText,
    json: async () => {
      throw new SyntaxError("Unexpected token");
    },
    text: async () => "not json",
  };
}

function callsAsPathAndMethod(): Array<[string, string]> {
  return (studioFetchMock.mock.calls as Call[]).map(
    (call) => [call[0], call[1]?.method ?? "GET"],
  );
}

describe("teams api", () => {
  beforeEach(() => {
    studioFetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("teamApiSendsTokenAndActorOnEveryMutation", async () => {
    studioFetchMock.mockImplementation(async (path: string, init?: RequestInit) => {
      const method = init?.method ?? "GET";
      if (path === "/api/teams" && method === "GET") return okJson({ teams: [teamA] });
      if (path === "/api/teams" && method === "POST") return okJson({ team: teamA });
      if (path === "/api/teams/t1" && method === "GET") {
        return okJson({ team: teamA, members: [memberA] });
      }
      if (path === "/api/teams/t1" && method === "PATCH") return okJson({ team: teamA });
      if (path === "/api/teams/t1?actor=local-owner") return okJson({ ok: true });
      if (path === "/api/teams/t1/members" && method === "POST") {
        return okJson({ member: memberA });
      }
      if (path === "/api/teams/t1/members/m1" && method === "PATCH") {
        return okJson({ member: memberA, avatar_sync: syncApplied });
      }
      if (path.startsWith("/api/teams/t1/members/m1/card/diff")) {
        return okJson({ from_version: 2, to_version: 1, changes: [] });
      }
      if (path === "/api/teams/t1/members/m1/card/rollback") {
        return okJson({ member: memberA, avatar_sync: syncApplied });
      }
      if (path === "/api/teams/t1/members/m1?actor=local-owner") return okJson({ ok: true });
      throw new Error(`unexpected request ${method} ${path}`);
    });

    const listed = await listTeams("tok");
    const created = await createTeam("tok", {
      name: "研发组",
      description: "负责交付",
      norms: "先写测试",
    });
    const detail = await getTeam("tok", "t1");
    const updated = await updateTeam("tok", "t1", { name: "研发组" });
    const teamDeleted = await deleteTeam("tok", "t1");
    const member = await createMember("tok", "t1", { member_kind: "agent", avatar_id: "av-1" });
    const patched = await updateMember("tok", "t1", "m1", { card: memberA.card });
    const diff = await diffMemberCard("tok", "t1", "m1", 1);
    const rolled = await rollbackMemberCard("tok", "t1", "m1", 1);
    const memberDeleted = await deleteMember("tok", "t1", "m1");

    expect(TEAM_SPACE_ACTOR).toBe("local-owner");
    expect(callsAsPathAndMethod()).toEqual([
      ["/api/teams", "GET"],
      ["/api/teams", "POST"],
      ["/api/teams/t1", "GET"],
      ["/api/teams/t1", "PATCH"],
      ["/api/teams/t1?actor=local-owner", "DELETE"],
      ["/api/teams/t1/members", "POST"],
      ["/api/teams/t1/members/m1", "PATCH"],
      ["/api/teams/t1/members/m1/card/diff?version=1", "GET"],
      ["/api/teams/t1/members/m1/card/rollback", "POST"],
      ["/api/teams/t1/members/m1?actor=local-owner", "DELETE"],
    ]);
    for (const call of studioFetchMock.mock.calls as Call[]) {
      expect(call[1]?.apiToken).toBe("tok");
      expect(call[1]?.headers?.["x-agx-desktop-token"]).toBe("tok");
    }
    const requestCalls = studioFetchMock.mock.calls as Call[];
    const bodiesWithCard = requestCalls
      .filter(
        (call) =>
          call[1]?.body !== undefined &&
          (call[0] === "/api/teams" || call[0].startsWith("/api/teams/t1/members")),
      )
      .map((call) => JSON.parse(String(call[1]?.body)) as Record<string, unknown>);
    expect(bodiesWithCard).toEqual([
      { name: "研发组", description: "负责交付", norms: "先写测试", actor: "local-owner" },
      { member_kind: "agent", avatar_id: "av-1", actor: "local-owner" },
      { card: memberA.card, actor: "local-owner" },
      { version: 1, actor: "local-owner" },
    ]);
    const updateTeamBody = JSON.parse(String(requestCalls[3][1]?.body)) as Record<string, unknown>;
    expect(updateTeamBody).toEqual({ name: "研发组", actor: "local-owner" });

    expect(listed).toEqual([teamA]);
    expect(created).toEqual(teamA);
    expect(detail).toEqual({ team: teamA, members: [memberA] });
    expect(updated).toEqual(teamA);
    expect(teamDeleted).toBeUndefined();
    expect(member).toEqual(memberA);
    expect(patched).toEqual({ member: memberA, avatar_sync: syncApplied });
    expect(diff).toEqual({ from_version: 2, to_version: 1, changes: [] });
    expect(rolled).toEqual({ member: memberA, avatar_sync: syncApplied });
    expect(memberDeleted).toBeUndefined();
  });

  it("teamApiClassifiesNotFoundVariants", async () => {
    const cases = [
      { response: errJson(404, "Not Found", { detail: "Not Found" }), status: 404, detail: "Not Found" },
      {
        response: errJson(404, "Not Found", { detail: "team_not_found" }),
        status: 404,
        detail: "team_not_found",
      },
      {
        response: errJson(404, "Not Found", { detail: "team_member_not_found" }),
        status: 404,
        detail: "team_member_not_found",
      },
      {
        response: errJson(404, "Not Found", { detail: "card_version_not_found" }),
        status: 404,
        detail: "card_version_not_found",
      },
      {
        response: errJson(403, "Forbidden", { detail: "mentor_permission_denied" }),
        status: 403,
        detail: "mentor_permission_denied",
      },
      {
        response: errJson(409, "Conflict", { detail: "team_name_conflict" }),
        status: 409,
        detail: "team_name_conflict",
      },
      {
        response: errJson(422, "Unprocessable Entity", {
          detail: [{ msg: "name must be a non-empty string" }, { msg: "second" }],
        }),
        status: 422,
        detail: "name must be a non-empty string；second",
      },
      { response: notJson(400, "Bad Request"), status: 400, detail: "Bad Request" },
    ];

    const errors: unknown[] = [];
    for (const testCase of cases) {
      studioFetchMock.mockReset();
      studioFetchMock.mockResolvedValueOnce(testCase.response);
      try {
        await listTeams("tok");
        throw new Error("expected listTeams to reject");
      } catch (err) {
        errors.push(err);
      }
    }

    expect(errors.map((err) => isTeamApiError(err))).toEqual(cases.map(() => true));
    expect(errors.map((err) => (isTeamApiError(err) ? [err.status, err.detail] : null))).toEqual(
      cases.map((testCase) => [testCase.status, testCase.detail]),
    );
    const flagsFor = (predicate: (err: unknown) => boolean) => errors.map((err) => predicate(err));
    expect(flagsFor(isTeamRouteMissing)).toEqual([true, false, false, false, false, false, false, false]);
    expect(flagsFor(isTeamNotFound)).toEqual([false, true, false, false, false, false, false, false]);
    expect(flagsFor(isMemberNotFound)).toEqual([false, false, true, false, false, false, false, false]);
    expect(flagsFor(isCardVersionNotFound)).toEqual([false, false, false, true, false, false, false, false]);
    expect(flagsFor(isTeamForbidden)).toEqual([false, false, false, false, true, false, false, false]);
    expect(flagsFor(isTeamNameConflict)).toEqual([false, false, false, false, false, true, false, false]);
  });

  it("teamApiErrorCarriesStatusAndDetail", () => {
    const err = new TeamApiError(404, "Not Found");
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe("TeamApiError");
    expect(err.status).toBe(404);
    expect(err.detail).toBe("Not Found");
    expect(isTeamApiError(err)).toBe(true);
    expect(isTeamApiError(new Error("Not Found"))).toBe(false);
    expect(isTeamApiError(null)).toBe(false);
    expect(isTeamRouteMissing(new TeamApiError(500, "Not Found"))).toBe(false);
    expect(isTeamNameConflict(new TeamApiError(409, "other"))).toBe(false);
  });

  it("teamApiEncodesTeamAndMemberIds", async () => {
    studioFetchMock.mockImplementation(async (path: string) => {
      if (path.endsWith("/card/diff?version=1")) return okJson({ from_version: 1, to_version: 1, changes: [] });
      if (path.startsWith("/api/teams/a%2Fb%20c/members/m%3F1")) return okJson({ member: memberA });
      return okJson({ team: teamA, members: [] });
    });
    await getTeam("tok", "a/b c");
    await deleteTeam("tok", "a/b c");
    await deleteMember("tok", "a/b c", "m?1");
    await diffMemberCard("tok", "a/b c", "m?1", 1);
    expect(callsAsPathAndMethod()).toEqual([
      ["/api/teams/a%2Fb%20c", "GET"],
      ["/api/teams/a%2Fb%20c?actor=local-owner", "DELETE"],
      ["/api/teams/a%2Fb%20c/members/m%3F1?actor=local-owner", "DELETE"],
      ["/api/teams/a%2Fb%20c/members/m%3F1/card/diff?version=1", "GET"],
    ]);
  });

  it("teamApiFallsBackToBridgeTokenWhenStoreTokenIsEmpty", async () => {
    vi.stubGlobal("window", {
      agenticxDesktop: { getApiAuthToken: async () => "bridge-tok" },
    });
    studioFetchMock.mockResolvedValue(okJson({ teams: [] }));
    await listTeams("");
    const call = studioFetchMock.mock.calls[0] as Call;
    expect(call[1]?.apiToken).toBe("");
    expect(call[1]?.headers?.["x-agx-desktop-token"]).toBe("bridge-tok");
  });
});
