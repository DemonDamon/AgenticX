import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ED-132: authz_version 漂移触发既有重签链路。synthetic doubles only（同 session-disabled.test 范式）。
const mockLoadAuthUserByEmail = vi.fn();
const mockVerifyAccessToken = vi.fn();
const mockSignAccessTokenForContext = vi.fn();
const mockCookiesGet = vi.fn();

vi.mock("next/headers", () => ({
  cookies: vi.fn(async () => ({
    get: (name: string) => mockCookiesGet(name),
    set: vi.fn(),
  })),
}));

vi.mock("../auth-runtime", () => ({
  refreshTokens: vi.fn(async () => {
    throw new Error("refresh must not be reached in this synthetic check");
  }),
  verifyAccessToken: (...args: unknown[]) => mockVerifyAccessToken(...args),
  signAccessTokenForContext: (...args: unknown[]) => mockSignAccessTokenForContext(...args),
}));

vi.mock("@agenticx/iam-core", () => ({
  loadAuthUserByEmail: (...args: unknown[]) => mockLoadAuthUserByEmail(...args),
}));

import { getSessionAuthFromCookies } from "../session";

const FRESH_BEARER = "resigned-token";

function jwtContext(authzVersion?: number) {
  return {
    userId: "u1",
    tenantId: "t1",
    email: "u@example.com",
    scopes: ["user:read"],
    deptId: "d1",
    mustChangePassword: false,
    sessionId: "s1",
    ...(authzVersion === undefined ? {} : { authzVersion }),
  };
}

function liveUser(authzVersion: number) {
  return {
    id: "u1",
    status: "active",
    lockedUntil: null,
    scopes: ["user:read"],
    deptId: "d1",
    mustChangePassword: false,
    authzVersion,
  };
}

describe("session authz_version drift (ED-132)", () => {
  const previousDatabaseUrl = process.env.DATABASE_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DATABASE_URL = "postgresql://synthetic-offline-only";
    mockCookiesGet.mockImplementation((name: string) =>
      name === "agenticx_access_token" ? { value: "synthetic-token" } : undefined,
    );
    mockSignAccessTokenForContext.mockResolvedValue({
      accessToken: FRESH_BEARER,
      expiresInSeconds: 3600,
    });
  });

  afterEach(() => {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
  });

  it("azv drift alone triggers re-sign and returns the fresh bearer", async () => {
    mockVerifyAccessToken.mockResolvedValue(jwtContext(1));
    mockLoadAuthUserByEmail.mockResolvedValue(liveUser(2));

    const active = await getSessionAuthFromCookies();
    expect(active?.accessToken).toBe(FRESH_BEARER);
    expect(active?.session.authzVersion).toBe(2);
    expect(mockSignAccessTokenForContext).toHaveBeenCalledTimes(1);
    expect(mockSignAccessTokenForContext.mock.calls[0]?.[0]).toMatchObject({
      authzVersion: 2,
    });
  });

  it("matching azv keeps the original bearer without re-signing", async () => {
    mockVerifyAccessToken.mockResolvedValue(jwtContext(2));
    mockLoadAuthUserByEmail.mockResolvedValue(liveUser(2));

    const active = await getSessionAuthFromCookies();
    expect(active?.accessToken).toBe("synthetic-token");
    expect(active?.session.authzVersion).toBe(2);
    expect(mockSignAccessTokenForContext).not.toHaveBeenCalled();
  });

  it("legacy token without azv against azv=0 user does not re-sign", async () => {
    mockVerifyAccessToken.mockResolvedValue(jwtContext(undefined));
    mockLoadAuthUserByEmail.mockResolvedValue(liveUser(0));

    const active = await getSessionAuthFromCookies();
    expect(active?.accessToken).toBe("synthetic-token");
    expect(mockSignAccessTokenForContext).not.toHaveBeenCalled();
  });
});
