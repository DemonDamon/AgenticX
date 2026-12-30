import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdminScope: vi.fn(),
  getAdminUser: vi.fn(),
  resolveAssignmentKeysForUser: vi.fn(),
  listAccessRules: vi.fn(),
}));

vi.mock("../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => mocks.requireAdminScope(...args),
}));

vi.mock("@agenticx/iam-core", () => ({
  getAdminUser: (...args: unknown[]) => mocks.getAdminUser(...args),
  resolveAssignmentKeysForUser: (...args: unknown[]) => mocks.resolveAssignmentKeysForUser(...args),
}));

vi.mock("../../../../../lib/access-rules-store", () => ({
  listAccessRules: (...args: unknown[]) => mocks.listAccessRules(...args),
}));

describe("access rules simulate", () => {
  beforeEach(() => {
    mocks.requireAdminScope.mockReset();
    mocks.getAdminUser.mockReset();
    mocks.resolveAssignmentKeysForUser.mockReset();
    mocks.listAccessRules.mockReset();
    mocks.requireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "T1", userId: "ADMIN", email: "a@example.com" },
      scopes: ["policy:read"],
    });
    mocks.getAdminUser.mockResolvedValue({
      id: "U2",
      tenantId: "T1",
      email: "u2@example.com",
      deptId: null,
    });
    mocks.resolveAssignmentKeysForUser.mockResolvedValue(["all", "U2"]);
    mocks.listAccessRules.mockResolvedValue([
      {
        id: "R-deny-u2",
        tenantId: "T1",
        subjectKind: "user",
        subjectValue: "U2",
        agentChain: [],
        resourceType: "model",
        resourceValue: "gpt-x",
        effect: "deny",
        priority: 0,
        status: "published",
      },
      {
        id: "DRAFT",
        tenantId: "T1",
        subjectKind: "all",
        subjectValue: "all",
        agentChain: [],
        resourceType: "model",
        resourceValue: "gpt-x",
        effect: "allow",
        priority: 0,
        status: "draft",
      },
    ]);
  });

  it("returns deny and hit rule", async () => {
    const { POST } = await import("../route");
    const response = await POST(
      new Request("https://admin.example/api/access-rules/simulate", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          userId: "U2",
          agentChain: [],
          resourceType: "model",
          resourceValue: "gpt-x",
        }),
      }),
    );
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.allowed).toBe(false);
    expect(body.data.hitRuleId).toBe("R-deny-u2");
  });
});
