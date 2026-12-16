import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * ED-073 follow-up: mobile / Feishu WebView SSO roundtrip (offline synthetic).
 * Drives the REAL start route and REAL callback route back to back through
 * the REAL @agenticx/auth signing layer (buildStateCookieValue /
 * validateStateFromCookie / resolveOidcIdentitySubject are not mocked).
 * The signing secret must be high-entropy: the real layer rejects low-entropy
 * keys, so a repeated-character secret would fail here by design.
 * Seams (same shape as the planner probe): next/headers cookie read,
 * lib/sso-runtime config + OIDC client exchange (return-to resolver is the
 * real function), lib/auth-runtime login, lib/session constants + secure
 * switch pinned to true, @agenticx/iam-core audit passthrough.
 * Expectations below are independent literals, never derived from the
 * implementation's exported constants.
 */

const mocks = vi.hoisted(() => ({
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
  return { ...actual };
});

vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) => mocks.cookiesGet(name),
  }),
}));

vi.mock("../../../../../../lib/sso-runtime", async () => {
  const realReturnTo = await import("../../../../../../lib/sso-return-to");
  return {
    assertPortalSsoStrategyProtocol: () => ({ id: "feishu-synthetic", protocol: "oidc" }),
    resolveReturnToOrDefault: realReturnTo.resolveReturnToOrDefault,
    getPortalSsoProviderOptions: () => [
      { id: "feishu-synthetic", name: "Feishu Synthetic", protocol: "oidc" as const },
    ],
    getPortalSsoProviderConfigServer: vi.fn(async () => ({
      providerId: "feishu-synthetic",
      issuer: "https://identity.example.test/feishu",
      clientId: "feishu-synthetic-client",
      redirectUri: "https://portal.example.com/api/auth/sso/oidc/callback",
      scopes: ["openid", "profile", "email"],
    })),
    getOidcClientService: () => ({
      createCodeVerifier: () => "synthetic-code-verifier-value",
      buildAuthorizationUrl: async (input: {
        provider: { providerId: string; issuer: string };
        state: string;
        nonce: string;
        codeVerifier: string;
        returnTo: string;
      }) => {
        const url = new URL("/feishu/authorize", input.provider.issuer);
        url.searchParams.set("provider", input.provider.providerId);
        url.searchParams.set("state", input.state);
        url.searchParams.set("nonce", input.nonce);
        url.searchParams.set("code_verifier", input.codeVerifier);
        url.searchParams.set("returnTo", input.returnTo);
        return url.toString();
      },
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
  isAuthCookieSecure: () => true,
}));

import { GET as startGET } from "../start/route";
import { GET as callbackGET } from "../callback/route";

const MOBILE_UA =
  "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 Lark/7.0 feishu-synthetic-webview";
const START_URL =
  "https://portal.example.com/api/auth/sso/oidc/start?provider=feishu-synthetic&returnTo=%2Fworkspace";
const SYNTHETIC_ACCESS_VALUE = "synthetic-access-value";
const SYNTHETIC_REFRESH_VALUE = "synthetic-refresh-value";

let capturedStateCookieValue: string | undefined;

function findSetCookie(response: Response, name: string): string | undefined {
  return response.headers
    .getSetCookie()
    .find((cookie) => cookie.startsWith(`${name}=`));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("SSO_STATE_SIGNING_SECRET", "SyntheticStateSecret-0123456789-AbCdEfGhIjKlMnOp");
  vi.stubEnv("SSO_RETURN_TO_ALLOWLIST", "/workspace");
  delete process.env.DATABASE_URL;
  delete process.env.DEFAULT_TENANT_ID;
  capturedStateCookieValue = undefined;
  mocks.cookiesGet.mockImplementation((name: string) =>
    name === "agenticx_oidc_state_portal" && capturedStateCookieValue !== undefined
      ? { name, value: capturedStateCookieValue }
      : undefined,
  );
  mocks.insertAuditEvent.mockResolvedValue(undefined);
  mocks.exchangeCallback.mockResolvedValue({
    claims: { sub: "union-synth-1" },
    mapped: {
      email: "feishu.user@example.test",
      emailVerified: true,
      displayName: "Feishu Synthetic User",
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
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("portal OIDC mobile Feishu roundtrip (ED-073 follow-up)", () => {
  it("roundtrips a real signed state from start to callback under a mobile UA and lands on /workspace", async () => {
    const startResponse = await startGET(
      new Request(START_URL, { headers: { "User-Agent": MOBILE_UA } }),
    );

    expect(startResponse.status).toBeGreaterThanOrEqual(300);
    expect(startResponse.status).toBeLessThan(400);
    const authorizationUrl = new URL(startResponse.headers.get("location")!);
    expect(authorizationUrl.origin).toBe("https://identity.example.test");
    expect(authorizationUrl.pathname).toBe("/feishu/authorize");
    expect(authorizationUrl.searchParams.get("provider")).toBe("feishu-synthetic");
    expect(authorizationUrl.searchParams.get("returnTo")).toBe("/workspace");
    const capturedState = authorizationUrl.searchParams.get("state");
    expect(capturedState).toBeTruthy();

    const stateCookie = findSetCookie(startResponse, "agenticx_oidc_state_portal");
    expect(stateCookie).toBeDefined();
    expect(stateCookie?.toLowerCase()).toContain("httponly");
    expect(stateCookie?.toLowerCase()).toContain("samesite=lax");
    expect(stateCookie?.toLowerCase()).toContain("secure");
    expect(stateCookie?.toLowerCase()).toContain("path=/api/auth/sso/oidc");
    expect(stateCookie?.toLowerCase()).toContain("max-age=600");
    capturedStateCookieValue = stateCookie!
      .split(";")[0]!
      .slice("agenticx_oidc_state_portal=".length);

    const callbackUrl = `https://portal.example.com/api/auth/sso/oidc/callback?state=${encodeURIComponent(
      capturedState!,
    )}&code=synthetic-code`;
    const callbackResponse = await callbackGET(
      new Request(callbackUrl, { headers: { "User-Agent": MOBILE_UA } }),
    );

    expect(callbackResponse.status).toBe(307);
    expect(callbackResponse.headers.get("location")).toBe(
      "https://portal.example.com/workspace",
    );

    const accessCookie = findSetCookie(callbackResponse, "agenticx_access_token");
    const refreshCookie = findSetCookie(callbackResponse, "agenticx_refresh_token");
    expect(accessCookie).toBeDefined();
    expect(accessCookie?.split(";")[0]).toBe(
      `agenticx_access_token=${SYNTHETIC_ACCESS_VALUE}`,
    );
    expect(accessCookie?.toLowerCase()).toContain("httponly");
    expect(accessCookie?.toLowerCase()).toContain("samesite=lax");
    expect(accessCookie?.toLowerCase()).toContain("secure");
    expect(accessCookie?.toLowerCase()).toContain("path=/");
    expect(refreshCookie).toBeDefined();
    expect(refreshCookie?.split(";")[0]).toBe(
      `agenticx_refresh_token=${SYNTHETIC_REFRESH_VALUE}`,
    );
    expect(refreshCookie?.toLowerCase()).toContain("httponly");
    expect(refreshCookie?.toLowerCase()).toContain("samesite=lax");
    expect(refreshCookie?.toLowerCase()).toContain("secure");
    expect(refreshCookie?.toLowerCase()).toContain("path=/");

    const clearedStateCookie = findSetCookie(callbackResponse, "agenticx_oidc_state_portal");
    expect(clearedStateCookie).toBeDefined();
    expect(clearedStateCookie?.split(";")[0]).toBe("agenticx_oidc_state_portal=");
    expect(clearedStateCookie?.toLowerCase()).toContain("max-age=0");

    expect(mocks.exchangeCallback).toHaveBeenCalledTimes(1);
    expect(mocks.loginWithOidcClaims).toHaveBeenCalledTimes(1);
    expect(mocks.loginWithOidcClaims).toHaveBeenCalledWith(
      expect.objectContaining({
        providerId: "feishu-synthetic",
        subject: "union-synth-1",
        email: "feishu.user@example.test",
        emailVerified: true,
        protocol: "oidc",
      }),
    );
  });

  it("starts identically without any User-Agent header (UA invariance)", async () => {
    const mobileResponse = await startGET(
      new Request(START_URL, { headers: { "User-Agent": MOBILE_UA } }),
    );
    const noUaResponse = await startGET(new Request(START_URL));

    for (const response of [mobileResponse, noUaResponse]) {
      expect(response.status).toBeGreaterThanOrEqual(300);
      expect(response.status).toBeLessThan(400);
    }

    const mobileUrl = new URL(mobileResponse.headers.get("location")!);
    const noUaUrl = new URL(noUaResponse.headers.get("location")!);

    expect(`${noUaUrl.origin}${noUaUrl.pathname}`).toBe(
      `${mobileUrl.origin}${mobileUrl.pathname}`,
    );
    expect(noUaUrl.searchParams.get("provider")).toBe(
      mobileUrl.searchParams.get("provider"),
    );
    expect(noUaUrl.searchParams.get("returnTo")).toBe(
      mobileUrl.searchParams.get("returnTo"),
    );

    expect(`${noUaUrl.origin}${noUaUrl.pathname}`).toBe(
      "https://identity.example.test/feishu/authorize",
    );
    expect(noUaUrl.searchParams.get("provider")).toBe("feishu-synthetic");
    expect(noUaUrl.searchParams.get("returnTo")).toBe("/workspace");
    expect(noUaUrl.searchParams.get("state")).toBeTruthy();
  });
});
