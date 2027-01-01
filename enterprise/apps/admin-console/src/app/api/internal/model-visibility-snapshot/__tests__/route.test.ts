import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isGatewayInternalAuthorized: vi.fn(),
  listAllEnabledModelIds: vi.fn(),
  listAllAssignments: vi.fn(),
  listDepartmentsFlat: vi.fn(),
  listAdminUsers: vi.fn(),
  listDepartmentAncestorIds: vi.fn(),
  listVirtualModelsInternal: vi.fn(),
}));

vi.mock("../../../../../lib/gateway-internal-auth", () => ({
  isGatewayInternalAuthorized: (...args: unknown[]) => mocks.isGatewayInternalAuthorized(...args),
  gatewayInternalUnauthorized: () => Response.json({ code: "40101", message: "unauthorized" }, { status: 401 }),
}));
vi.mock("../../../../../lib/model-providers-store", () => ({
  listAllEnabledModelIds: (...args: unknown[]) => mocks.listAllEnabledModelIds(...args),
}));
vi.mock("../../../../../lib/user-models-store", () => ({
  listAllAssignments: (...args: unknown[]) => mocks.listAllAssignments(...args),
}));
vi.mock("../../../../../lib/virtual-models-store", () => ({
  listVirtualModelsInternal: (...args: unknown[]) => mocks.listVirtualModelsInternal(...args),
}));
vi.mock("../../../../../lib/metering-service", () => ({
  resolveTenantId: () => "T1",
}));
vi.mock("@agenticx/iam-core", () => ({
  listDepartmentsFlat: (...args: unknown[]) => mocks.listDepartmentsFlat(...args),
  listAdminUsers: (...args: unknown[]) => mocks.listAdminUsers(...args),
  listDepartmentAncestorIds: (...args: unknown[]) => mocks.listDepartmentAncestorIds(...args),
}));

describe("internal model visibility snapshot", () => {
  beforeEach(() => {
    mocks.isGatewayInternalAuthorized.mockReset();
    mocks.listAllEnabledModelIds.mockReset();
    mocks.listAllAssignments.mockReset();
    mocks.listDepartmentsFlat.mockReset();
    mocks.listAdminUsers.mockReset();
    mocks.listDepartmentAncestorIds.mockReset();
    mocks.listVirtualModelsInternal.mockReset();
    mocks.isGatewayInternalAuthorized.mockReturnValue(true);
    mocks.listAllEnabledModelIds.mockResolvedValue(["a/A", "a/B"]);
    mocks.listAllAssignments.mockResolvedValue({ "dept:D1": ["a/A"], U1: ["a/A", "a/B"] });
    mocks.listDepartmentsFlat.mockResolvedValue([{ id: "D1" }]);
    mocks.listAdminUsers.mockResolvedValue({
      items: [{ id: "U1", email: "u1@examplecorp.local", deptId: "D1" }],
      total: 1,
    });
    mocks.listDepartmentAncestorIds.mockResolvedValue(["D1"]);
    mocks.listVirtualModelsInternal.mockResolvedValue([]);
  });

  it("returns unauthorized without internal token", async () => {
    mocks.isGatewayInternalAuthorized.mockReturnValue(false);
    const { GET } = await import("../route");
    const response = await GET(new Request("https://admin.example/api/internal/model-visibility-snapshot"));
    expect(response.status).toBe(401);
  });

  it("exports user models using effective helpers", async () => {
    const { GET } = await import("../route");
    const response = await GET(new Request("https://admin.example/api/internal/model-visibility-snapshot"));
    expect(response.status).toBe(200);
    const body = (await response.json()) as { users: { U1: { models: string[] } } };
    expect(body.users.U1.models).toEqual(["a/A"]);
  });
});
