import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-101: user PATCH/DELETE routing layer only. Guard errors are
// simulated by stubs and prove the error mapping, not guard internals.
const mockUpdateAdminUser = vi.fn();
const mockSoftDeleteUser = vi.fn();

vi.mock("../../../../../../lib/admin-auth", () => ({
  requireAdminScope: vi.fn(async () => ({
    ok: true,
    session: { tenantId: "t1", userId: "u1", scopes: ["user:update", "user:delete"] },
  })),
}));

vi.mock("@agenticx/iam-core", () => ({
  getAdminUser: vi.fn(),
  softDeleteUser: (...args: unknown[]) => mockSoftDeleteUser(...args),
  updateAdminUser: (...args: unknown[]) => mockUpdateAdminUser(...args),
}));

vi.mock("../../../../../../lib/admin-pg-auth", () => ({
  getDefaultOrgId: vi.fn(async () => "org1"),
}));

import { DELETE, PATCH } from "../route";

const ctx = { params: Promise.resolve({ id: "u-target" }) };

function patch(body: unknown) {
  return PATCH(
    new Request("http://localhost/api/admin/users/u-target", {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
    ctx,
  );
}

function escalationError(): Error {
  const err = new Error("forbidden: target privileges exceed your own");
  err.name = "PrivilegeEscalationError";
  return err;
}

describe("admin user dynamic route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUpdateAdminUser.mockResolvedValue({ id: "u-target", status: "disabled" });
    mockSoftDeleteUser.mockResolvedValue(undefined);
  });

  it("PATCH forwards status and roleCodes and maps errors", async () => {
    const res = await patch({ status: "disabled", roleCodes: ["member"] });
    expect((await res.json()).code).toBe("00000");
    const patchArg = mockUpdateAdminUser.mock.calls[0][2];
    expect(patchArg).toMatchObject({ status: "disabled", roleCodes: ["member"] });
    expect(mockUpdateAdminUser.mock.calls[0][3]).toMatchObject({
      actor: expect.objectContaining({ kind: "user", tenantId: "t1", userId: "u1" }),
    });

    const bogus = await patch({ status: "bogus" });
    expect((await bogus.json()).code).toBe("00000");
    const bogusPatch = mockUpdateAdminUser.mock.calls[1][2];
    expect(bogusPatch).not.toHaveProperty("status");

    const restored = await patch({ status: "active" });
    expect((await restored.json()).code).toBe("00000");
    expect(mockUpdateAdminUser.mock.calls.at(-1)[2]).toMatchObject({ status: "active" });

    const locked = await patch({ status: "locked" });
    expect((await locked.json()).code).toBe("00000");
    expect(mockUpdateAdminUser.mock.calls.at(-1)[2]).toMatchObject({ status: "locked" });

    mockUpdateAdminUser.mockRejectedValueOnce(escalationError());
    const denied = await patch({ status: "active" });
    expect(denied.status).toBe(403);
    expect((await denied.json()).code).toBe("40300");

    mockUpdateAdminUser.mockRejectedValueOnce(new Error("user not found"));
    const missing = await patch({ status: "active" });
    expect(missing.status).toBe(404);
    expect((await missing.json()).code).toBe("40400");

    mockSoftDeleteUser.mockRejectedValueOnce(escalationError());
    const del = await DELETE(new Request("http://localhost/api/admin/users/u-target"), ctx);
    expect(del.status).toBe(403);
    expect((await del.json()).code).toBe("40300");
  });
});
