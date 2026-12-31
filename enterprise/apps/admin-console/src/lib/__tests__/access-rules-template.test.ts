import { describe, expect, it } from "vitest";

import { applyTemplate } from "../access-rules-shared";

describe("access rule templates", () => {
  it("maps four templates to subject and effect", () => {
    expect(applyTemplate({ name: "a", template: "all", resourceType: "model", resourceValue: "m" })).toEqual({
      template: "all",
      subjectKind: "all",
      subjectValue: "all",
      effect: "allow",
    });
    expect(
      applyTemplate({ name: "d", template: "dept", subjectValue: "D1", resourceType: "model", resourceValue: "m" }),
    ).toEqual({ template: "dept", subjectKind: "dept", subjectValue: "D1", effect: "allow" });
    expect(
      applyTemplate({ name: "u", template: "user", subjectValue: "U1", resourceType: "tool", resourceValue: "s/t" }),
    ).toEqual({ template: "user", subjectKind: "user", subjectValue: "U1", effect: "allow" });
    expect(
      applyTemplate({
        name: "x",
        template: "deny_user",
        subjectValue: "U2",
        resourceType: "model",
        resourceValue: "m",
      }),
    ).toEqual({ template: "deny_user", subjectKind: "user", subjectValue: "U2", effect: "deny" });
  });
});
