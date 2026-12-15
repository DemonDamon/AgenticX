import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ED-101: disabled-account session behavior through the PUBLIC entry
// getSessionAuthFromCookies(). The unexported hydrate helper is never
// imported or exported for tests; all collaborators are synthetic
// in-memory doubles (no real session, cookie, or credential).
const mockLoadAuthUserByEmail = vi.fn();
const mockVerifyAccessToken = vi.fn();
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
}));

vi.mock("@agenticx/iam-core", () => ({
  loadAuthUserByEmail: (...args: unknown[]) => mockLoadAuthUserByEmail(...args),
}));

import { getSessionAuthFromCookies } from "../session";

const CONTEXT = {
  userId: "u1",
  tenantId: "t1",
  email: "u@example.com",
  scopes: ["user:read"],
  deptId: "d1",
};

describe("session disabled account handling", () => {
  const previousDatabaseUrl = process.env.DATABASE_URL;

  beforeEach(() => {
    vi.clearAllMocks();
    process.env.DATABASE_URL = "postgresql://synthetic-offline-only";
    mockCookiesGet.mockImplementation((name: string) =>
      name === "agenticx_access_token" ? { value: "synthetic-token" } : undefined,
    );
    mockVerifyAccessToken.mockResolvedValue({ ...CONTEXT });
  });

  afterEach(() => {
    if (previousDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = previousDatabaseUrl;
  });

  it("disabled or locked live user yields no session", async () => {
    mockLoadAuthUserByEmail.mockResolvedValue({
      id: "u1",
      status: "disabled",
      scopes: ["user:read"],
      deptId: "d1",
      mustChangePassword: false,
    });
    expect(await getSessionAuthFromCookies()).toBeNull();

    mockLoadAuthUserByEmail.mockResolvedValue({
      id: "u1",
      status: "active",
      lockedUntil: new Date(Date.now() + 60_000),
      scopes: ["user:read"],
      deptId: "d1",
      mustChangePassword: false,
    });
    expect(await getSessionAuthFromCookies()).toBeNull();

    mockLoadAuthUserByEmail.mockResolvedValue({
      id: "u1",
      status: "locked",
      lockedUntil: null,
      scopes: ["user:read"],
      deptId: "d1",
      mustChangePassword: false,
    });
    expect(await getSessionAuthFromCookies()).toBeNull();

    mockLoadAuthUserByEmail.mockResolvedValue({
      id: "u1",
      status: "active",
      lockedUntil: null,
      scopes: ["user:read", "dept:read"],
      deptId: "d2",
      mustChangePassword: false,
    });
    const active = await getSessionAuthFromCookies();
    expect(active?.session.userId).toBe("u1");
    expect(active?.session.scopes).toEqual(["user:read", "dept:read"]);
    expect(active?.session.deptId).toBe("d2");
    expect(active?.accessToken).toBe("synthetic-token");
  });

  // ED-073: mobile-web reopen direct hit through the same public entry.
  it("valid synthetic cookie resolves to the same principal on reopen", async () => {
    mockVerifyAccessToken.mockResolvedValue({
      userId: "mobile-user",
      tenantId: "mobile-tenant",
      email: "mobile@example.com",
      scopes: ["user:read"],
      deptId: "mobile-dept",
    });
    mockLoadAuthUserByEmail.mockResolvedValue({
      id: "mobile-user",
      status: "active",
      lockedUntil: null,
      scopes: ["user:read"],
      deptId: "mobile-dept",
      mustChangePassword: false,
    });

    const direct = await getSessionAuthFromCookies();
    expect(direct?.session.userId).toBe("mobile-user");
    expect(direct?.session.tenantId).toBe("mobile-tenant");
    expect(direct?.session.email).toBe("mobile@example.com");
    expect(direct?.session.scopes).toEqual(["user:read"]);
    expect(direct?.session.deptId).toBe("mobile-dept");
    expect(direct?.accessToken).toBe("synthetic-token");
    expect(mockVerifyAccessToken).toHaveBeenCalledWith("synthetic-token");
  });
});
