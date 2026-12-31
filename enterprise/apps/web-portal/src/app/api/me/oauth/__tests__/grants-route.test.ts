import { beforeEach, describe, expect, it, vi } from "vitest";

const getSessionFromCookies = vi.fn();
const listUserGrants = vi.fn();
const revokeUserGrant = vi.fn();

vi.mock("../../../../../lib/session", () => ({
  getSessionFromCookies: (...args: unknown[]) => getSessionFromCookies(...args),
}));

vi.mock("../../../../../lib/user-oauth-store", () => ({
  listUserGrants: (...args: unknown[]) => listUserGrants(...args),
  revokeUserGrant: (...args: unknown[]) => revokeUserGrant(...args),
}));

import { GET } from "../grants/route";
import { POST } from "../grants/revoke/route";

const SESSION = {
  userId: "u-oauth",
  tenantId: "t-oauth",
  email: "oauth@example.invalid",
  scopes: [],
};

describe("me oauth grants", () => {
  beforeEach(() => {
    getSessionFromCookies.mockReset().mockResolvedValue(SESSION);
    listUserGrants.mockReset();
    revokeUserGrant.mockReset().mockResolvedValue(true);
  });

  it("testRevokeRemovesGrantFromList", async () => {
    listUserGrants
      .mockResolvedValueOnce([
        { server: "docs", displayName: "Docs", expiresAt: "2026-12-31T00:00:00.000Z", scopes: "read" },
      ])
      .mockResolvedValueOnce([]);
    const listed = await GET();
    const listedBody = (await listed.json()) as { data?: { grants?: Array<{ server: string }> } };
    expect(listedBody.data?.grants?.[0]?.server).toBe("docs");
    const revoked = await POST(
      new Request("https://portal.example/api/me/oauth/grants/revoke", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ server: "docs" }),
      }),
    );
    expect(revoked.status).toBe(200);
    expect(revokeUserGrant).toHaveBeenCalledWith("t-oauth", "u-oauth", "docs");
    const after = await GET();
    const afterBody = (await after.json()) as { data?: { grants?: unknown[] } };
    expect(afterBody.data?.grants).toEqual([]);
  });
});
