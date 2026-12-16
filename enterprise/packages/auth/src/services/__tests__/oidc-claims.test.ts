import { describe, expect, it } from "vitest";
import { mapClaimsToAuthUser, OidcClaimError, resolveOidcIdentitySubject } from "../oidc-claims";

describe("mapClaimsToAuthUser", () => {
  it("maps default claims with role array", () => {
    const mapped = mapClaimsToAuthUser({
      sub: "oidc-sub-1",
      email: "Owner@AgenticX.Local",
      name: "Seed Owner",
      roles: ["member", "admin"],
    });

    expect(mapped.email).toBe("owner@agenticx.local");
    expect(mapped.displayName).toBe("Seed Owner");
    expect(mapped.externalId).toBe("oidc-sub-1");
    expect(mapped.roleCodeHints).toEqual(["member", "admin"]);
  });

  it("supports nested and custom claim paths", () => {
    const mapped = mapClaimsToAuthUser(
      {
        sub: "oidc-sub-2",
        profile: { primaryEmail: "ops@agenticx.local", nickname: "Ops Team" },
        "https://schemas.example.com/roles": "auditor,policy_admin",
      },
      {
        email: "profile.primaryEmail",
        name: "profile.nickname",
        roles: "https://schemas.example.com/roles",
      }
    );

    expect(mapped.email).toBe("ops@agenticx.local");
    expect(mapped.displayName).toBe("Ops Team");
    expect(mapped.roleCodeHints).toEqual(["auditor", "policy_admin"]);
  });

  it("throws when email claim missing", () => {
    expect(() =>
      mapClaimsToAuthUser({
        sub: "oidc-sub-3",
      })
    ).toThrow(OidcClaimError);
  });

  it("throws when email claim is not a string (FR-C1.2)", () => {
    expect(() =>
      mapClaimsToAuthUser({
        sub: "oidc-sub-4",
        email: 12345,
      })
    ).toThrow(OidcClaimError);
  });
});


describe("verified OIDC identity evidence", () => {
  it.each([[true, true], [false, false], ["TRUE", true], ["false", false], [null, null], [1, null], ["yes", null], [undefined, null]])("maps explicit email verification %j", (value, expected) => {
    expect(mapClaimsToAuthUser({ sub: "stable", email: "one@example.test", email_verified: value }).emailVerified).toBe(expected);
  });
  it("does not apply standard email verification to a custom email mapping", () => {
    const claims = { sub: "stable", email: "owner@example.test", email_verified: true, profile: { login: "other@example.test", verified: true } };
    expect(mapClaimsToAuthUser(claims, { email: "profile.login" }).emailVerified).toBeNull();
    expect(mapClaimsToAuthUser(claims, { email: "profile.login", emailVerified: "profile.verified" }).emailVerified).toBe(true);
  });
  it("does not verify a fallback email absent from the asserted claim", () => {
    expect(mapClaimsToAuthUser({ sub: "stable", email_verified: true }, {}, { email: "fallback@example.test" }).emailVerified).toBeNull();
  });
  it("takes stable subject from the raw token independently of externalId mapping", () => {
    const claims = { sub: "Stable", employee: "variable", email: "one@example.test" };
    expect(mapClaimsToAuthUser(claims, { externalId: "employee" }).externalId).toBe("variable");
    expect(resolveOidcIdentitySubject(claims)).toBe("Stable");
    for (const sub of [null, undefined, "", " Stable", "Stable ", 42, "x".repeat(256)]) {
      expect(() => resolveOidcIdentitySubject({ sub })).toThrow("oidc.invalid_subject");
    }
  });
});

// ED-083 synthetic Feishu-shaped claim forms (probe V1-V6, synthetic values only).
describe("ED-083 Feishu-shaped claim forms (synthetic)", () => {
  it("V1 provisions when sub carries the stable id and email is verified under the default mapping", () => {
    const claims = { sub: "union-synth-1", union_id: "union-synth-1", email: "feishu.user@example.test", email_verified: true, name: "Feishu User" };
    const mapped = mapClaimsToAuthUser(claims);
    expect(resolveOidcIdentitySubject(claims)).toBe("union-synth-1");
    expect(mapped.email).toBe("feishu.user@example.test");
    expect(mapped.emailVerified).toBe(true);
    expect(mapped.externalId).toBe("union-synth-1");
  });

  it("V2 rejects with oidc.claim.email_missing when email is absent but union_id is present", () => {
    expect(() =>
      mapClaimsToAuthUser({ sub: "union-synth-1", union_id: "union-synth-1" })
    ).toThrow("oidc.claim.email_missing");
  });

  it("V3/V6 reject the subject even when externalId mapping succeeds from union_id or open_id alone", () => {
    const unionClaims = { union_id: "union-synth-1", email: "feishu.user@example.test", email_verified: true };
    expect(mapClaimsToAuthUser(unionClaims, { externalId: "union_id" }).externalId).toBe("union-synth-1");
    expect(() => resolveOidcIdentitySubject(unionClaims)).toThrow("oidc.invalid_subject");

    const openClaims = { open_id: "ou-synth-1", email: "feishu.user@example.test", email_verified: true };
    expect(() => resolveOidcIdentitySubject(openClaims)).toThrow("oidc.invalid_subject");
  });

  it("V4 leaves emailVerified null for a custom email claim without an explicit verified mapping", () => {
    const mapped = mapClaimsToAuthUser(
      { sub: "union-synth-1", enterprise_email: "feishu.user@example.test", email_verified: true },
      { email: "enterprise_email" },
    );
    expect(mapped.email).toBe("feishu.user@example.test");
    expect(mapped.emailVerified).toBeNull();
  });

  it("V5 provisions custom-email verification when the verified claim is explicitly mapped", () => {
    const mapped = mapClaimsToAuthUser(
      { sub: "union-synth-1", enterprise_email: "feishu.user@example.test", enterprise_email_verified: true },
      { email: "enterprise_email", emailVerified: "enterprise_email_verified" },
    );
    expect(mapped.email).toBe("feishu.user@example.test");
    expect(mapped.emailVerified).toBe(true);
  });
});
