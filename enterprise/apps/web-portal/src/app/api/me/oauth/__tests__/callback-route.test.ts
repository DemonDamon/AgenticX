import { beforeEach, describe, expect, it, vi } from "vitest";

const getSessionFromCookies = vi.fn();
const completeUserOAuth = vi.fn();

vi.mock("../../../../../lib/session", () => ({
  getSessionFromCookies: (...args: unknown[]) => getSessionFromCookies(...args),
}));

vi.mock("../../../../../lib/user-oauth", () => ({
  completeUserOAuth: (...args: unknown[]) => completeUserOAuth(...args),
}));

import { GET } from "../callback/route";

const SESSION = {
  userId: "u-oauth",
  tenantId: "t-oauth",
  email: "oauth@example.invalid",
  scopes: [],
};

describe("GET /api/me/oauth/callback", () => {
  beforeEach(() => {
    getSessionFromCookies.mockReset().mockResolvedValue(SESSION);
    completeUserOAuth.mockReset();
  });

  it("testCallbackRejectsReplayedState", async () => {
    completeUserOAuth.mockRejectedValueOnce(new Error("oauth_state_invalid"));
    const res = await GET(
      new Request("https://portal.example/api/me/oauth/callback?code=c1&state=replayed"),
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error?: string };
    expect(body.error).toBe("oauth_state_invalid");
  });

  it("testCallbackSuccessRedirectsWith302", async () => {
    completeUserOAuth.mockResolvedValueOnce(undefined);
    const res = await GET(
      new Request("https://portal.example/api/me/oauth/callback?code=c1&state=s1"),
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toContain("/workspace/authorizations?authorized=1");
  });
});
