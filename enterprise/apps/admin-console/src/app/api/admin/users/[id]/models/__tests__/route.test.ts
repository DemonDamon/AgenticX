import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-051：PUT 分配必须同时写用户 id 键与小写 email 键，且以裁剪后的集合落第二键。
const requireAdminScopeMock = vi.fn();
const getAdminUserMock = vi.fn();
const setUserModelsMock = vi.fn();

vi.mock("../../../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScopeMock(...args),
}));

vi.mock("@agenticx/iam-core", () => ({
  getAdminUser: (...args: unknown[]) => getAdminUserMock(...args),
}));

vi.mock("../../../../../../../lib/user-models-store", () => ({
  getUserModels: vi.fn(async () => []),
  readUserEditPayload: vi.fn(async () => ({
    userId: "u-a",
    modelIds: [],
    parentAllowedIds: [],
    parentLabel: "",
    prunedModelIds: [],
    inheritedDeptModelIds: [],
  })),
  setUserModels: (...args: unknown[]) => setUserModelsMock(...args),
}));

describe("PUT /api/admin/users/:id/models", () => {
  beforeEach(() => {
    requireAdminScopeMock.mockReset();
    getAdminUserMock.mockReset();
    setUserModelsMock.mockReset();
    requireAdminScopeMock.mockResolvedValue({
      ok: true,
      session: { tenantId: "tenant-a", userId: "admin-a" },
    });
    getAdminUserMock.mockResolvedValue({
      id: "u-a",
      email: "UserA@Example.com",
      deptId: "dept-a",
    });
    setUserModelsMock.mockResolvedValue({
      modelIds: ["onprem/model-x"],
      prunedModelIds: ["onprem/model-y"],
    });
  });

  it("PUT writes both user id and email assignment keys with clipped ids", async () => {
    const { PUT } = await import("../route");
    const response = await PUT(
      new Request("https://admin.example.com/api/admin/users/u-a/models", {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ modelIds: ["onprem/model-x", "onprem/model-y"] }),
      }),
      { params: Promise.resolve({ id: "u-a" }) },
    );
    expect(response.status).toBe(200);
    expect(requireAdminScopeMock).toHaveBeenCalledWith(["user:update"]);
    expect(setUserModelsMock).toHaveBeenCalledTimes(2);
    expect(setUserModelsMock).toHaveBeenNthCalledWith(1, "u-a", ["onprem/model-x", "onprem/model-y"], "dept-a");
    // 第二键写入的是第一次裁剪后的集合，邮箱键须小写化。
    expect(setUserModelsMock).toHaveBeenNthCalledWith(2, "email:usera@example.com", ["onprem/model-x"], "dept-a");
    const body = (await response.json()) as {
      code?: string;
      data?: { userId?: string; modelIds?: string[]; prunedModelIds?: string[] };
    };
    expect(body.code).toBe("00000");
    expect(body.data).toEqual({
      userId: "u-a",
      modelIds: ["onprem/model-x"],
      prunedModelIds: ["onprem/model-y"],
    });
  });
});
