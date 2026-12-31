import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAdminScopeMock = vi.fn();
const getUserOauthClient = vi.fn();
const upsertUserOauthClient = vi.fn();
const getMcpServer = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("../../../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScopeMock(...args),
}));
vi.mock("../../../../../../../lib/mcp-servers-store", () => ({
  getMcpServer: (...args: unknown[]) => getMcpServer(...args),
}));
vi.mock("../../../../../../../lib/user-oauth-clients", () => ({
  getUserOauthClient: (...args: unknown[]) => getUserOauthClient(...args),
  upsertUserOauthClient: (...args: unknown[]) => upsertUserOauthClient(...args),
}));

import { GET, PUT } from "../route";

describe("admin mcp user-oauth", () => {
  beforeEach(() => {
    requireAdminScopeMock.mockReset().mockResolvedValue({
      ok: true,
      session: { tenantId: "t-admin", userId: "admin-1" },
    });
    getMcpServer.mockReset().mockResolvedValue({ id: "srv1", name: "docs" });
    upsertUserOauthClient.mockReset().mockResolvedValue(undefined);
    getUserOauthClient.mockReset().mockResolvedValue({
      authorizationEndpoint: "https://auth.example/authorize",
      tokenEndpoint: "https://auth.example/token",
      clientId: "cid",
      scopes: "read",
      hasClientSecret: true,
    });
  });

  it("testGetDoesNotReturnClientSecret", async () => {
    const put = await PUT(
      new Request("https://admin.example/api/admin/mcp-servers/srv1/user-oauth", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          authorizationEndpoint: "https://auth.example/authorize",
          tokenEndpoint: "https://auth.example/token",
          clientId: "cid",
          scopes: "read",
        }),
      }),
      { params: Promise.resolve({ id: "srv1" }) },
    );
    expect(put.status).toBe(200);
    const got = await GET(new Request("https://admin.example/api/admin/mcp-servers/srv1/user-oauth"), {
      params: Promise.resolve({ id: "srv1" }),
    });
    const body = (await got.json()) as { data?: Record<string, unknown> };
    expect(body.data).not.toHaveProperty("clientSecret");
    expect(body.data).not.toHaveProperty("client_secret");
    expect(body.data?.hasClientSecret).toBe(true);
  });
});
