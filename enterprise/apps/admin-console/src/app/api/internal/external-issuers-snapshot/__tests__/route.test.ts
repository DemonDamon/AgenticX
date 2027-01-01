import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isGatewayInternalAuthorized: vi.fn(),
  listEnabledExternalIssuersInternal: vi.fn(),
}));

vi.mock("../../../../../lib/gateway-internal-auth", () => ({
  isGatewayInternalAuthorized: (...args: unknown[]) => mocks.isGatewayInternalAuthorized(...args),
  gatewayInternalUnauthorized: () => Response.json({ code: "40101", message: "unauthorized" }, { status: 401 }),
}));

vi.mock("../../../../../lib/external-issuers-store", () => ({
  listEnabledExternalIssuersInternal: (...args: unknown[]) => mocks.listEnabledExternalIssuersInternal(...args),
}));

describe("internal external issuers snapshot", () => {
  beforeEach(() => {
    mocks.isGatewayInternalAuthorized.mockReset();
    mocks.listEnabledExternalIssuersInternal.mockReset();
    mocks.isGatewayInternalAuthorized.mockReturnValue(true);
    mocks.listEnabledExternalIssuersInternal.mockResolvedValue([
      {
        id: "iss1",
        tenantId: "T1",
        name: "合作方",
        issuer: "https://idp.example",
        jwksUrl: "https://idp.example/jwks",
        audience: "agenticx-gateway",
        algorithms: ["RS256"],
        claims: { tenant_id: "tenant_id", user_id: "user_id" },
        enabled: true,
      },
    ]);
  });

  it("returns 401 before reading issuers", async () => {
    mocks.isGatewayInternalAuthorized.mockReturnValue(false);
    const { GET } = await import("../route");
    const response = await GET(new Request("https://admin.example/api/internal/external-issuers-snapshot"));
    expect(response.status).toBe(401);
    expect(mocks.listEnabledExternalIssuersInternal).not.toHaveBeenCalled();
  });

  it("returns enabled issuers in gateway snapshot shape", async () => {
    const { GET } = await import("../route");
    const response = await GET(new Request("https://admin.example/api/internal/external-issuers-snapshot"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { issuers: Array<Record<string, unknown>> };
    expect(body.issuers).toHaveLength(1);
    expect(body.issuers[0]?.jwks_url).toBe("https://idp.example/jwks");
    expect(body.issuers[0]?.issuer).toBe("https://idp.example");
    expect(body.issuers[0]).not.toHaveProperty("enabled");
    expect(body.issuers[0]).not.toHaveProperty("name");
  });
});
