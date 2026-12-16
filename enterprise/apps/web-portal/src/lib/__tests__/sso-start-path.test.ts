import { afterEach, describe, expect, it, vi } from "vitest";
import { buildSsoStartPath, parseSsoProviders, pickPreferredSsoProvider } from "../sso-provider-options";
import { resolveReturnToOrDefault } from "../sso-return-to";

const APPROVE_RETURN = "/auth/desktop?device=synthetic-device";

describe("sso start path", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("buildSsoStartPath keeps validated returnTo for oidc and saml", () => {
    expect(
      buildSsoStartPath({ id: "corp-oidc", name: "Corp OIDC", protocol: "oidc" }, APPROVE_RETURN),
    ).toBe(
      `/api/auth/sso/oidc/start?provider=corp-oidc&returnTo=${encodeURIComponent(APPROVE_RETURN)}`,
    );
    expect(
      buildSsoStartPath({ id: "corp-saml", name: "Corp SAML", protocol: "saml" }, APPROVE_RETURN),
    ).toBe(
      `/api/auth/sso/saml/start?provider=corp-saml&returnTo=${encodeURIComponent(APPROVE_RETURN)}`,
    );
    expect(buildSsoStartPath(undefined, "/workspace")).toBe(
      `/api/auth/sso/oidc/start?provider=default&returnTo=${encodeURIComponent("/workspace")}`,
    );
  });

  it("resolveReturnToOrDefault passes through allowlisted approve return", () => {
    vi.stubEnv("SSO_RETURN_TO_ALLOWLIST", APPROVE_RETURN);
    expect(resolveReturnToOrDefault(APPROVE_RETURN)).toBe(APPROVE_RETURN);
  });

  it("resolveReturnToOrDefault falls back when strict allowlist lacks query-bearing return", () => {
    vi.stubEnv("SSO_RETURN_TO_ALLOWLIST", "/auth/desktop");
    expect(resolveReturnToOrDefault(APPROVE_RETURN)).toBe("/workspace");
    expect(resolveReturnToOrDefault("//evil.example/steal")).toBe("/workspace");
    expect(resolveReturnToOrDefault(null)).toBe("/workspace");
  });

  // ED-073: mobile workspace deep link assembly + exact-string allowlist.
  it("buildSsoStartPath carries the mobile deep link; it resolves only when exactly allowlisted", () => {
    const mobileDeepLink = "/workspace?session=synthetic-session";
    expect(
      buildSsoStartPath({ id: "corp-oidc", name: "Corp OIDC", protocol: "oidc" }, mobileDeepLink),
    ).toBe(
      `/api/auth/sso/oidc/start?provider=corp-oidc&returnTo=${encodeURIComponent(mobileDeepLink)}`,
    );
    expect(buildSsoStartPath(undefined, mobileDeepLink)).toBe(
      `/api/auth/sso/oidc/start?provider=default&returnTo=${encodeURIComponent(mobileDeepLink)}`,
    );

    vi.stubEnv("SSO_RETURN_TO_ALLOWLIST", mobileDeepLink);
    expect(resolveReturnToOrDefault(mobileDeepLink)).toBe(mobileDeepLink);

    vi.stubEnv("SSO_RETURN_TO_ALLOWLIST", "/workspace");
    expect(resolveReturnToOrDefault(mobileDeepLink)).toBe("/workspace");
  });

  // ED-083 synthetic named-provider cases: `feishu-synthetic` is test-only.
  it("prefers the named synthetic oidc entry alongside a saml entry in the standard start path", () => {
    const providers = parseSsoProviders("corp-saml:Corp SAML:saml,feishu-synthetic:Feishu Synthetic:oidc");
    expect(buildSsoStartPath(pickPreferredSsoProvider(providers), "/workspace")).toBe(
      "/api/auth/sso/oidc/start?provider=feishu-synthetic&returnTo=%2Fworkspace",
    );
  });

  it("builds the standard start path when the named synthetic oidc entry stands alone", () => {
    const providers = parseSsoProviders("feishu-synthetic:Feishu Synthetic:oidc");
    expect(buildSsoStartPath(pickPreferredSsoProvider(providers), "/workspace")).toBe(
      "/api/auth/sso/oidc/start?provider=feishu-synthetic&returnTo=%2Fworkspace",
    );
  });
});
