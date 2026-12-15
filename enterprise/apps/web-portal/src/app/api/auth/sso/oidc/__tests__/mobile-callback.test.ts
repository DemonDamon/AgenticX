import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ED-073 mobile-web SSO callback chain (offline synthetic only).
 * Seams follow the existing audit.test.ts convention: next/headers cookie
 * read, SSO runtime config + OIDC client exchange, and auth-runtime login
 * are synthetic doubles driven through the REAL callback route. The
 * return-to resolver is the real function (no identity stub): the mobile
 * deep link passes only when its exact string is allowlisted.
 * Expectations below are independent literals, never derived from the
 * implementation's exported constants.
 */

const mocks = vi.hoisted(() => ({
  validateState: vi.fn(),
  exchangeCallback: vi.fn(),
  loginWithOidcClaims: vi.fn(),
  insertAuditEvent: vi.fn(async () => undefined),
  cookiesGet: vi.fn(),
}));

vi.mock("@agenticx/iam-core", () => ({
  insertAuditEvent: (...args: unknown[]) => mocks.insertAuditEvent(...args),
  sanitizeSsoAuditDetail: (detail: Record<string, unknown>) => ({ ...detail }),
}));

vi.mock("@agenticx/auth", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    validateStateFromCookie: (...args: unknown[]) => mocks.validateState(...args),
  };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => mocks.cookiesGet(name),
  }),
}));

vi.mock("../../../../../../lib/sso-runtime", async () => {
  const realReturnTo = await import("../../../../../../lib/sso-return-to");
  return {
    assertPortalSsoStrategyProtocol: () => ({ id: "oidc", protocol: "oidc" }),
    resolveReturnToOrDefault: realReturnTo.resolveReturnToOrDefault,
    getPortalSsoProviderConfigServer: vi.fn(async () => ({
      providerId: "corp-oidc",
      issuer: "https://identity.example.test",
      clientId: "synthetic-client",
      redirectUri: "https://portal.example.com/api/auth/sso/oidc/callback",
      scopes: ["openid"],
    })),
    getOidcClientService: () => ({
      exchangeCallback: (...args: unknown[]) => mocks.exchangeCallback(...args),
    }),
  };
});

vi.mock("../../../../../../lib/auth-runtime", () => ({
  loginWithOidcClaims: (...args: unknown[]) => mocks.loginWithOidcClaims(...args),
}));

vi.mock("../../../../../../lib/session", () => ({
  ACCESS_COOKIE: "agenticx_access_token",
  REFRESH_COOKIE: "agenticx_refresh_token",
  isAuthCookieSecure: () => false,
}));

import { GET } from "../callback/route";

const MOBILE_DEEP_LINK = "/workspace?session=synthetic-session";
const SYNTHETIC_ACCESS_VALUE = "synthetic-access-value";
const SYNTHETIC_REFRESH_VALUE = "synthetic-refresh-value";
const CALLBACK_URL =
  "https://portal.example.com/api/auth/sso/oidc/callback?state=synthetic-state&code=synthetic-code";

function arrangeSuccessfulExchange(returnTo: string): void {
  mocks.validateState.mockReturnValue({
    providerId: "corp-oidc",
    returnTo,
    state: "synthetic-state",
    nonce: "synthetic-nonce",
    codeVerifier: "synthetic-verifier",
  });
  mocks.exchangeCallback.mockResolvedValue({
    claims: { sub: "synthetic-subject" },
    mapped: {
      email: "synthetic@example.test",
      emailVerified: true,
      displayName: "Synthetic User",
      deptHint: null,
      roleCodeHints: [],
    },
  });
  mocks.loginWithOidcClaims.mockResolvedValue({
    tokens: {
      accessToken: SYNTHETIC_ACCESS_VALUE,
      refreshToken: SYNTHETIC_REFRESH_VALUE,
      tokenType: "Bearer",
      expiresInSeconds: 3600,
      mustChangePassword: false,
    },
    userId: "synthetic-user",
    tenantId: "synthetic-tenant",
    jitCreated: false,
  });
}

function findSetCookie(response: Response, name: string): string | undefined {
  return response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${name}=`));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SSO_STATE_SIGNING_SECRET", "x".repeat(32));
  delete process.env.SSO_RETURN_TO_ALLOWLIST;
  delete process.env.DEFAULT_TENANT_ID;
  delete process.env.DATABASE_URL;
  mocks.cookiesGet.mockImplementation((name: string) =>
    name === "agenticx_oidc_state_portal"
      ? { name, value: "synthetic-state-cookie" }
      : undefined,
  );
  mocks.insertAuditEvent.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("portal OIDC callback mobile deep link (ED-073)", () => {
  it("redirects to the allowlisted mobile deep link and writes both session cookies", async () => {
    vi.stubEnv("SSO_RETURN_TO_ALLOWLIST", MOBILE_DEEP_LINK);
    arrangeSuccessfulExchange(MOBILE_DEEP_LINK);

    const response = await GET(new Request(CALLBACK_URL));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://portal.example.com/workspace?session=synthetic-session",
    );

    const accessCookie = findSetCookie(response, "agenticx_access_token");
    const refreshCookie = findSetCookie(response, "agenticx_refresh_token");
    expect(accessCookie).toBeDefined();
    expect(accessCookie?.split(";")[0]).toBe(
      `agenticx_access_token=${SYNTHETIC_ACCESS_VALUE}`,
    );
    expect(accessCookie?.toLowerCase()).toContain("httponly");
    expect(accessCookie?.toLowerCase()).toContain("samesite=lax");
    expect(accessCookie?.toLowerCase()).toContain("path=/");
    expect(refreshCookie).toBeDefined();
    expect(refreshCookie?.split(";")[0]).toBe(
      `agenticx_refresh_token=${SYNTHETIC_REFRESH_VALUE}`,
    );
    expect(refreshCookie?.toLowerCase()).toContain("httponly");
    expect(refreshCookie?.toLowerCase()).toContain("samesite=lax");
    expect(refreshCookie?.toLowerCase()).toContain("path=/");

    const stateCookie = findSetCookie(response, "agenticx_oidc_state_portal");
    expect(stateCookie).toBeDefined();
    expect(stateCookie?.split(";")[0]).toBe("agenticx_oidc_state_portal=");
    expect(stateCookie?.toLowerCase()).toContain("max-age=0");

    expect(mocks.exchangeCallback).toHaveBeenCalledTimes(1);
    expect(mocks.loginWithOidcClaims).toHaveBeenCalledTimes(1);
    expect(mocks.loginWithOidcClaims).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: "corp-oidc",
        issuer: "https://identity.example.test",
        subject: "synthetic-subject",
        emailVerified: true,
        email: "synthetic@example.test",
        protocol: "oidc",
      }),
    );
  });

  it("falls back to /workspace when the mobile deep link string is not allowlisted", async () => {
    vi.stubEnv("SSO_RETURN_TO_ALLOWLIST", "/workspace");
    arrangeSuccessfulExchange(MOBILE_DEEP_LINK);

    const response = await GET(new Request(CALLBACK_URL));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://portal.example.com/workspace",
    );
    // Login still succeeds; only the landing falls back (strict allowlist).
    expect(mocks.loginWithOidcClaims).toHaveBeenCalledTimes(1);
    expect(findSetCookie(response, "agenticx_access_token")?.split(";")[0]).toBe(
      `agenticx_access_token=${SYNTHETIC_ACCESS_VALUE}`,
    );
    expect(findSetCookie(response, "agenticx_refresh_token")?.split(";")[0]).toBe(
      `agenticx_refresh_token=${SYNTHETIC_REFRESH_VALUE}`,
    );
  });

  it("issues no session on invalid state and redirects to the login page with the error code", async () => {
    mocks.validateState.mockImplementation(() => {
      throw new Error("oidc.invalid_state");
    });

    const response = await GET(new Request(CALLBACK_URL));

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://portal.example.com/auth?sso_error=oidc.invalid_state",
    );
    expect(mocks.exchangeCallback).not.toHaveBeenCalled();
    expect(mocks.loginWithOidcClaims).not.toHaveBeenCalled();
    expect(findSetCookie(response, "agenticx_access_token")).toBeUndefined();
    expect(findSetCookie(response, "agenticx_refresh_token")).toBeUndefined();
    const stateCookie = findSetCookie(response, "agenticx_oidc_state_portal");
    expect(stateCookie?.split(";")[0]).toBe("agenticx_oidc_state_portal=");
    expect(stateCookie?.toLowerCase()).toContain("max-age=0");
  });
});
