import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-101: collection route (GET/POST only). PATCH/DELETE live in the
// sibling [id] route and are tested there.
const mockCreateDepartment = vi.fn();
const mockGetDefaultOrgId = vi.fn();
const mockRequireAdminScope = vi.fn();

vi.mock("../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => mockRequireAdminScope(...args),
}));

vi.mock("@agenticx/iam-core", () => ({
  createDepartment: (...args: unknown[]) => mockCreateDepartment(...args),
  deleteDepartment: vi.fn(),
  getDefaultOrgId: (...args: unknown[]) => mockGetDefaultOrgId(...args),
  getDepartment: vi.fn(),
  listDepartmentsFlat: vi.fn(async () => []),
  listDepartmentsTree: vi.fn(async () => []),
  moveDepartment: vi.fn(),
  updateDepartmentName: vi.fn(),
}));

import { POST } from "../route";

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/admin/departments", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

describe("admin departments collection route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDefaultOrgId.mockResolvedValue("org1");
    mockCreateDepartment.mockResolvedValue({ id: "d1", name: "研发", parentId: null });
  });

  it("POST forwards create and rejects without dept:create scope", async () => {
    mockRequireAdminScope.mockResolvedValue({
      ok: false,
      response: new Response(JSON.stringify({ code: "40300" }), { status: 403 }),
    });
    const denied = await post({ name: "研发", parentId: null });
    expect(denied.status).toBe(403);
    expect(mockCreateDepartment).not.toHaveBeenCalled();

    mockRequireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "t1", userId: "u1", scopes: ["dept:create"] },
    });
    const res = await post({ name: "研发", parentId: null });
    const body = await res.json();
    expect(body.code).toBe("00000");
    expect(body.data.department).toMatchObject({ id: "d1", name: "研发" });
    expect(mockCreateDepartment).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "t1", orgId: "org1", name: "研发", parentId: null }),
    );
  });
});
