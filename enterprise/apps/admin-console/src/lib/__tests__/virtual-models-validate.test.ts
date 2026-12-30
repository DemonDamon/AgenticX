import { describe, expect, it } from "vitest";

import { detectFallbackCycle, validateVirtualModelInput } from "../virtual-models-shared";

const valid = {
  name: "team-default",
  displayName: "团队默认",
  enabled: true,
  targets: [{ model: "gpt-4o-mini", weight: 1, priority: 0 }],
};

const defaults = {
  routeRule: "weight",
  sessionSticky: false,
  sessionIdleSeconds: 3600,
  sessionHeaders: [],
  fallbackVirtualName: "",
};

describe("validateVirtualModelInput", () => {
  it("accepts a name, display name, and weighted targets", () => {
    expect(validateVirtualModelInput(valid)).toEqual({ ...valid, ...defaults });
  });

  it("cost rule requires multiplier", () => {
    expect(() =>
      validateVirtualModelInput(
        {
          ...valid,
          routeRule: "cost",
        },
        {},
      ),
    ).toThrow(/cost rule requires billing multiplier/);
  });

  it("task scenes overlap rejected", () => {
    expect(() =>
      validateVirtualModelInput({
        ...valid,
        routeRule: "task",
        targets: [
          { model: "a", weight: 1, priority: 0, scenes: ["coding"] },
          { model: "b", weight: 1, priority: 0, scenes: ["coding"] },
        ],
      }),
    ).toThrow(/task scenes overlap/);
  });

  it("fallback cycle rejected", () => {
    expect(() =>
      detectFallbackCycle("a", "b", (name) => (name === "b" ? "a" : "")),
    ).toThrow(/fallback cycle/);
  });

  it("rejects a name that contains a slash", () => {
    expect(() => validateVirtualModelInput({ ...valid, name: "provider/model" })).toThrow(/name is invalid/);
  });

  it("rejects an empty target list and a non-positive weight", () => {
    expect(() => validateVirtualModelInput({ ...valid, targets: [] })).toThrow(/targets is invalid/);
    expect(() =>
      validateVirtualModelInput({
        ...valid,
        targets: [{ model: "gpt-4o-mini", weight: 0, priority: 0 }],
      }),
    ).toThrow(/targets is invalid/);
  });
});
