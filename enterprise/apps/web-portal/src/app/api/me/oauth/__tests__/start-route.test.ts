import { beforeEach, describe, expect, it, vi } from "vitest";

const getSessionFromCookies = vi.fn();
const startUserOAuth = vi.fn();

vi.mock("../../../../../lib/session", () => ({
  getSessionFromCookies: (...args: unknown[]) => getSessionFromCookies(...args),
}));

vi.mock("../../../../../lib/user-oauth", () => ({
  startUserOAuth: (...args: unknown[]) => startUserOAuth(...args),
}));

import { GET } from "../start/route";

const SESSION = {
  userId: "u-oauth",
  tenantId: "t-oauth",
  email: "oauth@example.invalid",
  scopes: [],
};

describe("GET /api/me/oauth/start", () => {
  beforeEach(() => {
    getSessionFromCookies.mockReset().mockResolvedValue(SESSION);
    startUserOAuth.mockReset().mockResolvedValue({
      authorizeUrl:
        "https://auth.example/authorize?response_type=code&code_challenge_method=S256&redirect_uri=" +
        encodeURIComponent("https://portal.example/api/me/oauth/callback") +
        "&code_challenge=abc",
    });
    process.env.WEB_PORTAL_PUBLIC_BASE_URL = "https://portal.example";
  });

  it("testStartRedirectUsesS256AndFixedCallback", async () => {
    const res = await GET(new Request("https://portal.example/api/me/oauth/start?server=docs"));
    expect(res.status).toBe(302);
    const location = res.headers.get("location") ?? "";
    expect(location).toContain("code_challenge_method=S256");
    expect(location).toContain(encodeURIComponent("https://portal.example/api/me/oauth/callback"));
    expect(location).not.toContain("code_verifier");
    expect(startUserOAuth).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "t-oauth", userId: "u-oauth", serverName: "docs" }),
    );
  });
});
