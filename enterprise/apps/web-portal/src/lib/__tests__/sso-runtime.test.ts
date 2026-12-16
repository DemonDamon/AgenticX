import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { parseSsoProviders } from "../sso-provider-options";
import { resolveReturnToOrDefault } from "../sso-return-to";

vi.mock("server-only", () => ({}));
const getSsoProviderByProviderIdMock = vi.fn<(tenantId: string, providerId: string) => Promise<any>>();
vi.mock("@agenticx/iam-core", () => ({
  getSsoProviderByProviderId: getSsoProviderByProviderIdMock,
  insertAuditEvent: vi.fn(),
}));

const ENV_BACKUP = { ...process.env };

function restoreEnv(): void {
  for (const key of Object.keys(process.env)) {
    if (!(key in ENV_BACKUP)) delete process.env[key];
  }
  for (const [key, value] of Object.entries(ENV_BACKUP)) {
    process.env[key] = value;
  }
}

beforeEach(() => {
  vi.resetModules();
  restoreEnv();
  getSsoProviderByProviderIdMock.mockReset();
  getSsoProviderByProviderIdMock.mockResolvedValue(null);
});

afterEach(() => {
  restoreEnv();
});

describe("parseSsoProviders", () => {
  it("parses provider list from env-like string", () => {
    const providers = parseSsoProviders("default:Keycloak, azure:Azure AD:saml");
    expect(providers).toEqual([
      { id: "default", name: "Keycloak", protocol: "oidc" },
      { id: "azure", name: "Azure AD", protocol: "saml" },
    ]);
  });

  it("returns empty list for blank source", () => {
    expect(parseSsoProviders("")).toEqual([]);
    expect(parseSsoProviders(undefined)).toEqual([]);
  });
});

describe("resolveReturnToOrDefault", () => {
  it("falls back for unsafe or missing returnTo", () => {
    expect(resolveReturnToOrDefault(null)).toBe("/workspace");
    expect(resolveReturnToOrDefault("https://evil.example.com")).toBe("/workspace");
    expect(resolveReturnToOrDefault("//evil")).toBe("/workspace");
  });
});

describe("getPortalSsoProviderConfigServer", () => {
  it("rejects example issuer placeholders before OIDC discovery", async () => {
    process.env.DEFAULT_TENANT_ID = "01J00000000000000000000001";
    process.env.SSO_OIDC_DEFAULT_ISSUER = "https://idp.example.com/realms/agenticx";
    process.env.SSO_OIDC_DEFAULT_CLIENT_ID = "agenticx-portal";
    process.env.SSO_OIDC_DEFAULT_REDIRECT_URI = "http://localhost:3000/api/auth/sso/oidc/callback";

    const { getPortalSsoProviderConfigServer } = await import("../sso-runtime");

    await expect(getPortalSsoProviderConfigServer("default")).rejects.toThrow("oidc.provider_not_configured");
  });

  it("rejects db provider using example issuer placeholder", async () => {
    process.env.DEFAULT_TENANT_ID = "01J00000000000000000000001";
    getSsoProviderByProviderIdMock.mockResolvedValueOnce({
      providerId: "default",
      protocol: "oidc",
      enabled: true,
      issuer: "https://idp.example.com/realms/agenticx",
      clientId: "agenticx-portal",
      redirectUri: "http://localhost:3000/api/auth/sso/oidc/callback",
      clientSecretEncrypted: null,
      scopes: ["openid", "profile", "email"],
      claimMapping: {},
    });

    const { getPortalSsoProviderConfigServer } = await import("../sso-runtime");

    await expect(getPortalSsoProviderConfigServer("default")).rejects.toThrow("oidc.provider_not_configured");
  });
});

// ED-083 synthetic named-provider cases: `feishu-synthetic` is a test-only
// identifier with synthetic values; it must never be taken as a production id.
describe("ED-083 named feishu-synthetic provider config (synthetic only)", () => {
  it("resolves env fallback for the named synthetic provider with default scopes and claim mapping", async () => {
    process.env.DEFAULT_TENANT_ID = "01J00000000000000000000001";
    process.env.SSO_OIDC_FEISHU_SYNTHETIC_ISSUER = "https://identity.example.test/feishu";
    process.env.SSO_OIDC_FEISHU_SYNTHETIC_CLIENT_ID = "feishu-synthetic-client";
    process.env.SSO_OIDC_FEISHU_SYNTHETIC_REDIRECT_URI = "https://portal.example.com/api/auth/sso/oidc/callback";

    const { getPortalSsoProviderConfigServer } = await import("../sso-runtime");

    const config = await getPortalSsoProviderConfigServer("feishu-synthetic");
    expect(config.providerId).toBe("feishu-synthetic");
    expect(config.issuer).toBe("https://identity.example.test/feishu");
    expect(config.clientId).toBe("feishu-synthetic-client");
    expect(config.redirectUri).toBe("https://portal.example.com/api/auth/sso/oidc/callback");
    expect(config.scopes).toEqual(["openid", "profile", "email"]);
    expect(config.claimMapping.email).toBe("email");
    expect(config.claimMapping.name).toBe("name");
    expect(config.claimMapping.dept).toBe("department");
    expect(config.claimMapping.roles).toBe("roles");
    expect(config.claimMapping.externalId).toBe("sub");
    expect(config.claimMapping.emailVerified).toBeUndefined();
  });

  it("prefers the enabled db row for the named synthetic provider and passes through its claim mapping", async () => {
    process.env.DEFAULT_TENANT_ID = "01J00000000000000000000001";
    process.env.SSO_OIDC_FEISHU_SYNTHETIC_ISSUER = "https://identity.example.test/env-fallback";
    process.env.SSO_OIDC_FEISHU_SYNTHETIC_CLIENT_ID = "env-fallback-client";
    process.env.SSO_OIDC_FEISHU_SYNTHETIC_REDIRECT_URI = "https://portal.example.com/env-fallback/callback";
    process.env.SSO_OIDC_FEISHU_SYNTHETIC_SCOPES = "openid profile email";
    process.env.SSO_OIDC_FEISHU_SYNTHETIC_CLAIM_EMAIL = "env_fallback_email";
    getSsoProviderByProviderIdMock.mockResolvedValueOnce({
      providerId: "feishu-synthetic",
      protocol: "oidc",
      enabled: true,
      issuer: "https://identity.example.test/feishu",
      clientId: "feishu-synthetic-client",
      redirectUri: "https://portal.example.com/api/auth/sso/oidc/callback",
      clientSecretEncrypted: null,
      scopes: ["openid"],
      claimMapping: {
        email: "enterprise_email",
        emailVerified: "enterprise_email_verified",
        name: "name",
        dept: "department",
        roles: "roles",
        externalId: "union_id",
      },
    });

    const { getPortalSsoProviderConfigServer } = await import("../sso-runtime");

    const config = await getPortalSsoProviderConfigServer("feishu-synthetic");
    expect(config.providerId).toBe("feishu-synthetic");
    expect(config.issuer).toBe("https://identity.example.test/feishu");
    expect(config.clientId).toBe("feishu-synthetic-client");
    expect(config.redirectUri).toBe("https://portal.example.com/api/auth/sso/oidc/callback");
    expect(config.scopes).toEqual(["openid"]);
    expect(config.claimMapping.email).toBe("enterprise_email");
    expect(config.claimMapping.emailVerified).toBe("enterprise_email_verified");
    expect(config.claimMapping.name).toBe("name");
    expect(config.claimMapping.dept).toBe("department");
    expect(config.claimMapping.roles).toBe("roles");
    expect(config.claimMapping.externalId).toBe("union_id");
  });

  it("rejects the named synthetic provider when its issuer is the example placeholder host", async () => {
    process.env.DEFAULT_TENANT_ID = "01J00000000000000000000001";
    process.env.SSO_OIDC_FEISHU_SYNTHETIC_ISSUER = "https://idp.example.com/feishu";
    process.env.SSO_OIDC_FEISHU_SYNTHETIC_CLIENT_ID = "feishu-synthetic-client";
    process.env.SSO_OIDC_FEISHU_SYNTHETIC_REDIRECT_URI = "https://portal.example.com/api/auth/sso/oidc/callback";

    const { getPortalSsoProviderConfigServer } = await import("../sso-runtime");

    await expect(getPortalSsoProviderConfigServer("feishu-synthetic")).rejects.toThrow("oidc.provider_not_configured");
  });
});

describe("AuthStrategyRegistry wiring", () => {
  it("builds keycloak issuer from BASE_URL+REALM when STRATEGY=keycloak", async () => {
    process.env.SSO_OIDC_KC_STRATEGY = "keycloak";
    process.env.SSO_OIDC_KC_BASE_URL = "https://idp.corp.example";
    process.env.SSO_OIDC_KC_REALM = "agenticx";
    process.env.SSO_OIDC_KC_CLIENT_ID = "agenticx-portal";
    process.env.SSO_OIDC_KC_REDIRECT_URI = "http://localhost:3000/api/auth/sso/oidc/callback";

    const { getPortalSsoProviderConfig, getPortalAuthStrategy } = await import("../sso-runtime");
    expect(getPortalAuthStrategy("kc").id).toBe("keycloak");
    expect(getPortalSsoProviderConfig("kc").issuer).toBe("https://idp.corp.example/realms/agenticx");
  });

  it("rejects oidc when STRATEGY forces saml", async () => {
    process.env.SSO_OIDC_X_STRATEGY = "saml";
    const { assertPortalSsoStrategyProtocol } = await import("../sso-runtime");
    expect(() => assertPortalSsoStrategyProtocol("x", "oidc")).toThrow("oidc.provider_not_configured");
  });

  it("normalizes unknown strategy to provider_not_configured", async () => {
    process.env.SSO_OIDC_X_STRATEGY = "nope";
    const { assertPortalSsoStrategyProtocol } = await import("../sso-runtime");
    expect(() => assertPortalSsoStrategyProtocol("x", "oidc")).toThrow("oidc.provider_not_configured");
  });

  it("fake-customer-iam is rejected for oidc expectation (pluggable custom)", async () => {
    process.env.SSO_OIDC_X_STRATEGY = "fake-customer-iam";
    const { assertPortalSsoStrategyProtocol } = await import("../sso-runtime");
    expect(() => assertPortalSsoStrategyProtocol("x", "oidc")).toThrow("oidc.provider_not_configured");
  });
});
