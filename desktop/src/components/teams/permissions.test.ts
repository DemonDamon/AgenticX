import { describe, expect, it } from "vitest";
import { canEditCard, isAdmin, isMentor } from "./permissions";
import type { Team, TeamMember } from "./api";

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

describe("team permissions", () => {
  it("derivesAdminAndMentorPermissionsFromActor", () => {
    expect(isAdmin({ created_by: "local-owner" }, "local-owner")).toBe(true);
    expect(isAdmin({ created_by: "alice" }, "local-owner")).toBe(false);
    expect(isMentor({ mentor_user_id: "alice", co_mentors: ["carol"] }, "carol")).toBe(true);
    expect(isMentor({ mentor_user_id: "alice", co_mentors: ["carol"] }, "bob")).toBe(false);
    expect(canEditCard(memberA, "local-owner")).toBe(true);
    expect(canEditCard({ ...memberA, mentor_user_id: "alice" }, "local-owner")).toBe(false);
    expect(canEditCard({ ...memberA, member_kind: "human" }, "local-owner")).toBe(false);
    expect(canEditCard({ ...memberA, mentor_user_id: "alice", co_mentors: ["local-owner"] }, "local-owner")).toBe(
      true,
    );
  });
});
