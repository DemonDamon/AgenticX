import type { Team, TeamMember } from "./api";

export function isAdmin(team: Pick<Team, "created_by">, actor: string): boolean {
  return team.created_by === actor;
}

export function isMentor(
  member: Pick<TeamMember, "mentor_user_id" | "co_mentors">,
  actor: string,
): boolean {
  return member.mentor_user_id === actor || member.co_mentors.includes(actor);
}

export function canEditCard(
  member: Pick<TeamMember, "member_kind" | "mentor_user_id" | "co_mentors">,
  actor: string,
): boolean {
  return member.member_kind === "agent" && isMentor(member, actor);
}
