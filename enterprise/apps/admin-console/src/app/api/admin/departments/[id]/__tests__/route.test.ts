import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-101: dynamic department route (GET/PATCH/DELETE). Stub errors
// prove only the routing-layer error mapping.
const mockGetDepartment = vi.fn();
const mockMoveDepartment = vi.fn();
const mockUpdateDepartmentName = vi.fn();
const mockDeleteDepartment = vi.fn();
const mockDeleteDeptAssignment = vi.fn();

vi.mock("../../../../../../lib/admin-auth", () => ({
  requireAdminScope: vi.fn(async () => ({
    ok: true,
    session: { tenantId: "t1", userId: "u1", scopes: ["dept:update", "dept:delete"] },
  })),
}));

vi.mock("@agenticx/iam-core", () => ({
  deleteDepartment: (...args: unknown[]) => mockDeleteDepartment(...args),
  getDepartment: (...args: unknown[]) => mockGetDepartment(...args),
  moveDepartment: (...args: unknown[]) => mockMoveDepartment(...args),
  updateDepartmentName: (...args: unknown[]) => mockUpdateDepartmentName(...args),
}));

vi.mock("../../../../../../lib/dept-models-store", () => ({
  deleteDeptAssignment: (...args: unknown[]) => mockDeleteDeptAssignment(...args),
}));

import { DELETE, PATCH } from "../route";

const ctx = { params: Promise.resolve({ id: "d1" }) };

function patch(body: unknown) {
  return PATCH(
    new Request("http://localhost/api/admin/departments/d1", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    ctx,
  );
}

describe("admin department dynamic route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDepartment.mockResolvedValue({ id: "d1", name: "旧名", parentId: "p1" });
    mockMoveDepartment.mockResolvedValue({ id: "d1", name: "旧名", parentId: "p2" });
    mockUpdateDepartmentName.mockResolvedValue({ id: "d1", name: "新名", parentId: "p2" });
    mockDeleteDepartment.mockResolvedValue(undefined);
    mockDeleteDeptAssignment.mockResolvedValue(undefined);
  });

  it("PATCH and DELETE map constraint errors verbatim", async () => {
    const moved = await patch({ parentId: "p2" });
    expect((await moved.json()).code).toBe("00000");
    expect(mockMoveDepartment).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "t1", id: "d1", newParentId: "p2" }),
    );

    const renamed = await patch({ name: "新名" });
    expect((await renamed.json()).code).toBe("00000");
    expect(mockUpdateDepartmentName).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "t1", id: "d1", name: "新名" }),
    );

    mockGetDepartment.mockResolvedValueOnce(null);
    const missing = await patch({ parentId: "p2" });
    expect(missing.status).toBe(404);
    expect((await missing.json()).code).toBe("40400");

    mockMoveDepartment.mockRejectedValueOnce(new Error("不能移动到子部门下"));
    const cycle = await patch({ parentId: "child-1" });
    const cycleBody = await cycle.json();
    expect(cycle.status).toBe(400);
    expect(cycleBody.code).toBe("40000");
    expect(cycleBody.message).toBe("不能移动到子部门下");

    mockDeleteDepartment.mockRejectedValueOnce(new Error("dept_has_children"));
    const blocked = await DELETE(new Request("http://localhost/api/admin/departments/d1"), ctx);
    const blockedBody = await blocked.json();
    expect(blocked.status).toBe(409);
    expect(blockedBody.code).toBe("40900");
    expect(blockedBody.message).toBe("dept_has_children");

    mockDeleteDepartment.mockRejectedValueOnce(new Error("dept_has_members"));
    const members = await DELETE(new Request("http://localhost/api/admin/departments/d1"), ctx);
    const membersBody = await members.json();
    expect(members.status).toBe(409);
    expect(membersBody.code).toBe("40900");
    expect(membersBody.message).toBe("dept_has_members");

    const ok = await DELETE(new Request("http://localhost/api/admin/departments/d1"), ctx);
    expect((await ok.json()).code).toBe("00000");
    expect(mockDeleteDeptAssignment).toHaveBeenCalledWith("d1");
  });
});
