import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-101: collection role route (GET/POST only). PATCH/DELETE for a
// single role live in the sibling [id] route and are tested there.
const mockCreateCustomRole = vi.fn();
const mockDuplicateRole = vi.fn();

vi.mock("../../../../../lib/admin-auth", () => ({
  requireAdminScope: vi.fn(async () => ({
    ok: true,
    session: { tenantId: "t1", userId: "u1", scopes: ["role:create", "role:read"] },
  })),
}));

vi.mock("@agenticx/iam-core", () => ({
  createCustomRole: (...args: unknown[]) => mockCreateCustomRole(...args),
  deleteRole: vi.fn(),
  duplicateRole: (...args: unknown[]) => mockDuplicateRole(...args),
  ensureSystemRoles: vi.fn(async () => undefined),
  listRoles: vi.fn(async () => []),
  updateRole: vi.fn(),
}));

import { POST } from "../route";

function post(body: unknown) {
  return POST(
    new Request("http://localhost/api/admin/roles", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

function escalationError(): Error {
  const err = new Error("forbidden: target privileges exceed your own");
  err.name = "PrivilegeEscalationError";
  return err;
}

describe("admin roles collection route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDuplicateRole.mockResolvedValue({ id: "r2", code: "ops" });
    mockCreateCustomRole.mockResolvedValue({ id: "r3", code: "ops_lead" });
  });

  it("POST routes duplicate mode and maps escalation to 40300", async () => {
    const dup = await post({ mode: "duplicate", sourceId: "r1", newCode: "ops", newName: "Ops" });
    expect((await dup.json()).code).toBe("00000");
    expect(mockDuplicateRole).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "t1", sourceId: "r1", newCode: "ops", newName: "Ops" }),
    );
    expect(mockCreateCustomRole).not.toHaveBeenCalled();

    const created = await post({ code: "Ops Lead", name: "Ops", scopes: ["user:read", "bogus:thing"] });
    expect((await created.json()).code).toBe("00000");
    expect(mockCreateCustomRole).toHaveBeenCalledWith(
      expect.objectContaining({ code: "Ops Lead", scopes: ["user:read", "bogus:thing"] }),
    );

    mockCreateCustomRole.mockRejectedValueOnce(escalationError());
    const denied = await post({ code: "ops2", name: "Ops2", scopes: ["role:create"] });
    expect(denied.status).toBe(403);
    expect((await denied.json()).code).toBe("40300");
  });
});
