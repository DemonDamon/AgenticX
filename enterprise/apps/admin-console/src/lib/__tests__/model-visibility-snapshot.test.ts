import { describe, expect, it } from "vitest";

import { buildModelVisibilitySnapshot } from "../model-visibility-snapshot";

describe("model visibility snapshot", () => {
  it("computesUserModelsWithEffectiveHelpers", () => {
    const snapshot = buildModelVisibilitySnapshot({
      tenantId: "T1",
      allEnabledIds: ["a/A", "a/B"],
      userVisibleMap: {
        "dept:D1": ["a/A"],
        U1: ["a/A", "a/B"],
      },
      departments: [{ id: "D1" }],
      users: [{ id: "U1", email: "u1@examplecorp.local", deptId: "D1" }],
      ancestorChainByDept: { D1: ["D1"] },
      virtualModels: [],
      now: new Date("2027-01-01T00:00:00.000Z"),
    });
    expect(snapshot.users.U1?.models).toEqual(["a/A"]);
    expect(snapshot.departments.D1).toEqual(["a/A"]);
  });
});
