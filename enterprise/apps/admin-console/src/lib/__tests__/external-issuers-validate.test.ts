import { describe, expect, it } from "vitest";

import { validateExternalIssuerInput } from "../external-issuers-shared";

const valid = {
  name: "合作方签发方",
  issuer: "https://idp.example",
  jwksUrl: "https://idp.example/jwks",
  audience: "agenticx-gateway",
  algorithms: ["RS256"],
  claims: {},
  enabled: true,
};

describe("validateExternalIssuerInput", () => {
  it("rejects portal issuer", () => {
    expect(() =>
      validateExternalIssuerInput({
        ...valid,
        issuer: "agenticx-enterprise-web-portal",
      }),
    ).toThrow();
  });

  it("fills default claim names and RS256 when algorithms are empty", () => {
    const got = validateExternalIssuerInput({ ...valid, algorithms: [], claims: {} });
    expect(got.algorithms).toEqual(["RS256"]);
    expect(got.claims.tenant_id).toBe("tenant_id");
    expect(got.claims.auth_subject).toBe("sub");
    expect(got.claims.token_id).toBe("jti");
  });
});
