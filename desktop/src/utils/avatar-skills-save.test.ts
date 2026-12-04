import { describe, expect, it } from "vitest";
import { buildAvatarSkillsSavePayload } from "./avatar-skills-save";

describe("buildAvatarSkillsSavePayload", () => {
  it("includes resident_skills in the save payload", () => {
    const payload = buildAvatarSkillsSavePayload({ demo: false }, ["using-mini-power"]);
    expect(payload.resident_skills).toEqual(["using-mini-power"]);
    expect(payload.skills_enabled).toEqual({ demo: false });
  });
});
