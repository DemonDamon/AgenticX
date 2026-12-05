export function buildAvatarSkillsSavePayload(
  skillsEnabledDraft: Record<string, boolean>,
  residentSkills: string[],
): { skills_enabled: Record<string, boolean>; resident_skills: string[] } {
  const onlyFalse = Object.fromEntries(
    Object.entries(skillsEnabledDraft).filter(([, value]) => value === false),
  );
  return {
    skills_enabled: Object.keys(onlyFalse).length > 0 ? onlyFalse : {},
    resident_skills: residentSkills,
  };
}
