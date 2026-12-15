import { describe, expect, it } from "vitest";
import { parseSsoProviders, pickPreferredSsoProvider } from "../sso-provider-options";

describe("web portal sso provider selection", () => {
  it("prefers oidc provider when available", () => {
    const selected = pickPreferredSsoProvider([
      { id: "saml-1", name: "SAML", protocol: "saml" },
      { id: "oidc-1", name: "OIDC", protocol: "oidc" },
    ]);

    expect(selected?.id).toBe("oidc-1");
    expect(selected?.protocol).toBe("oidc");
  });

  // ED-073 route A (2026-12-15 batch-2 decision): a passwordless-login
  // provider onboarded as a generic OIDC entry needs no dedicated strategy;
  // the real tenant registration itself stays an onsite ops config step.
  it("parses a synthetic route-A provider entry as oidc and prefers it when no other oidc entry exists", () => {
    const parsed = parseSsoProviders(
      "corp-saml:Corp SAML:saml,feishu-synthetic:Feishu Synthetic:oidc",
    );

    expect(parsed).toEqual([
      { id: "corp-saml", name: "Corp SAML", protocol: "saml" },
      { id: "feishu-synthetic", name: "Feishu Synthetic", protocol: "oidc" },
    ]);

    const selected = pickPreferredSsoProvider(parsed);
    expect(selected?.id).toBe("feishu-synthetic");
    expect(selected?.protocol).toBe("oidc");
  });

  it("falls back to the first provider when no oidc provider exists", () => {
    const selected = pickPreferredSsoProvider([
      { id: "saml-1", name: "SAML 1", protocol: "saml" },
      { id: "saml-2", name: "SAML 2", protocol: "saml" },
    ]);

    expect(selected?.id).toBe("saml-1");
    expect(selected?.protocol).toBe("saml");
  });
});
