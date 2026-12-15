import { describe, expect, it } from "vitest";
import {
  ALL_REGISTERED_SCOPES,
  expandRoleScopes,
  hasEveryScope,
  hasSomeScope,
  mergeUserScopes,
} from "../scope-registry";

describe("scope registry", () => {
  it("expandRoleScopes filters unregistered scopes and expands wildcard", () => {
    const expanded = expandRoleScopes(["*"]);
    expect(expanded[0]).toBe("*");
    expect(expanded).toContain("*");
    for (const scope of ALL_REGISTERED_SCOPES) {
      expect(expanded).toContain(scope);
    }

    expect(expandRoleScopes(["user:read", "bogus:thing", "user:read"])).toEqual(["user:read"]);
    expect(expandRoleScopes([])).toEqual([]);
    expect(expandRoleScopes(null)).toEqual([]);
    expect(expandRoleScopes(undefined)).toEqual([]);
  });

  it("mergeUserScopes and scope predicates follow registry semantics", () => {
    const merged = mergeUserScopes([["user:read"], ["*"]]);
    expect(merged).toContain("*");
    expect(hasEveryScope(merged, ["role:create"])).toBe(true);

    const plain = mergeUserScopes([["user:read"], ["dept:read", "user:read"]]);
    expect(plain).toEqual(["user:read", "dept:read"]);
    expect(hasSomeScope(["user:read"], ["audit:read", "user:read"])).toBe(true);
    expect(hasSomeScope(["user:read"], ["audit:read"])).toBe(false);
    expect(hasEveryScope(["user:read"], ["user:read", "role:create"])).toBe(false);
  });
});
