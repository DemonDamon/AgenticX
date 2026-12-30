import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isGatewayInternalAuthorized: vi.fn(),
  listPublishedAccessRules: vi.fn(),
}));

vi.mock("../../../../../lib/gateway-internal-auth", () => ({
  isGatewayInternalAuthorized: (...args: unknown[]) => mocks.isGatewayInternalAuthorized(...args),
  gatewayInternalUnauthorized: () => Response.json({ code: "40101", message: "unauthorized" }, { status: 401 }),
}));

vi.mock("../../../../../lib/access-rules-store", () => ({
  listPublishedAccessRules: (...args: unknown[]) => mocks.listPublishedAccessRules(...args),
}));

describe("internal access rules snapshot", () => {
  beforeEach(() => {
    mocks.isGatewayInternalAuthorized.mockReset();
    mocks.listPublishedAccessRules.mockReset();
    mocks.isGatewayInternalAuthorized.mockReturnValue(true);
    mocks.listPublishedAccessRules.mockResolvedValue([
      {
        id: "PUB1",
        tenantId: "T1",
        name: "published",
        template: "all",
        subjectKind: "all",
        subjectValue: "all",
        agentChain: [],
        resourceType: "model",
        resourceValue: "gpt-x",
        effect: "allow",
        priority: 0,
        status: "published",
        createdBy: null,
        createdAt: "2026-12-30T00:00:00.000Z",
        updatedAt: "2026-12-30T00:00:00.000Z",
      },
    ]);
  });

  it("returns only published rules", async () => {
    const { GET } = await import("../route");
    const response = await GET(new Request("https://admin.example/api/internal/access-rules-snapshot"));
    expect(response.status).toBe(200);
    const body = await response.json();
    const ids = (body.rules as Array<{ id: string }>).map((rule) => rule.id);
    expect(ids).toEqual(["PUB1"]);
    expect(ids).not.toContain("DRAFT1");
  });
});
