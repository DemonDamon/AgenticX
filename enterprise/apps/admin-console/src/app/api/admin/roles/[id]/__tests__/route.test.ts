import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-101: dynamic role route. Stub errors prove only the mapping;
// immutable/in-use decisions themselves live in the repository.
const mockUpdateRole = vi.fn();
const mockDeleteRole = vi.fn();

vi.mock("../../../../../../lib/admin-auth", () => ({
  requireAdminScope: vi.fn(async () => ({
    ok: true,
    session: { tenantId: "t1", userId: "u1", scopes: ["role:update", "role:delete"] },
  })),
}));

vi.mock("@agenticx/iam-core", () => ({
  deleteRole: (...args: unknown[]) => mockDeleteRole(...args),
  getRoleById: vi.fn(),
  listUsersForRole: vi.fn(async () => []),
  updateRole: (...args: unknown[]) => mockUpdateRole(...args),
}));

import { DELETE, PATCH } from "../route";

const ctx = { params: Promise.resolve({ id: "r1" }) };

function escalationError(): Error {
  const err = new Error("forbidden: target privileges exceed your own");
  err.name = "PrivilegeEscalationError";
  return err;
}

describe("admin role dynamic route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateRole.mockResolvedValue({ id: "r1", code: "ops" });
    mockDeleteRole.mockResolvedValue(undefined);
  });

  it("PATCH and DELETE map immutable and in-use role errors", async () => {
    const patched = await PATCH(
      new Request("http://localhost/api/admin/roles/r1", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Ops Renamed", scopes: ["user:read"] }),
      }),
      ctx,
    );
    expect((await patched.json()).code).toBe("00000");
    expect(mockUpdateRole).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "t1", id: "r1", name: "Ops Renamed", scopes: ["user:read"] }),
    );

    mockUpdateRole.mockRejectedValueOnce(new Error("系统内置角色不可编辑"));
    const immutablePatch = await PATCH(
      new Request("http://localhost/api/admin/roles/r1", {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "X" }),
      }),
      ctx,
    );
    const immutableBody = await immutablePatch.json();
    expect(immutablePatch.status).toBe(400);
    expect(immutableBody.code).toBe("40000");
    expect(immutableBody.message).toBe("系统内置角色不可编辑");

    mockDeleteRole.mockRejectedValueOnce(new Error("role_in_use"));
    const inUse = await DELETE(new Request("http://localhost/api/admin/roles/r1"), ctx);
    expect(inUse.status).toBe(409);
    expect((await inUse.json()).code).toBe("40900");

    mockDeleteRole.mockRejectedValueOnce(new Error("系统内置角色不可删除"));
    const immutableDelete = await DELETE(new Request("http://localhost/api/admin/roles/r1"), ctx);
    const deleteBody = await immutableDelete.json();
    expect(immutableDelete.status).toBe(400);
    expect(deleteBody.code).toBe("40000");
    expect(deleteBody.message).toBe("系统内置角色不可删除");

    mockDeleteRole.mockRejectedValueOnce(escalationError());
    const denied = await DELETE(new Request("http://localhost/api/admin/roles/r1"), ctx);
    expect(denied.status).toBe(403);
    expect((await denied.json()).code).toBe("40300");

    const deleted = await DELETE(new Request("http://localhost/api/admin/roles/r1"), ctx);
    expect((await deleted.json()).code).toBe("00000");
    expect(mockDeleteRole).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "t1",
        id: "r1",
        actorUserId: "u1",
        actor: expect.objectContaining({ kind: "user", tenantId: "t1", userId: "u1" }),
      }),
    );
  });
});
