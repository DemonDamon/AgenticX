import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalWorkflowError as MockApprovalWorkflowError } from "../../../../../../../lib/ecp-approval-store";
import { POST } from "../route";

const approveApprovalRequest = vi.fn();
const requireAdminScope = vi.fn();
const aggregateScopesForUser = vi.fn();
const getAdminUser = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("../../../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScope(...args),
}));
vi.mock("../../../../../../../lib/ecp-approval-store", () => ({
  approveApprovalRequest: (...args: unknown[]) => approveApprovalRequest(...args),
  ApprovalWorkflowError: class ApprovalWorkflowError extends Error {
    override name = "ApprovalWorkflowError";
  },
}));
vi.mock("@agenticx/iam-core", () => ({
  aggregateScopesForUser: (...args: unknown[]) => aggregateScopesForUser(...args),
  getAdminUser: (...args: unknown[]) => getAdminUser(...args),
}));

const params = Promise.resolve({ id: "req_1" });

function approveCall(): Request {
  return new Request("https://admin.example.com/api/admin/approval-requests/req_1/approve", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ note: "ok" }),
  });
}

describe("POST /api/admin/approval-requests/:id/approve (ED-115 actorDeptId)", () => {
  beforeEach(() => {
    approveApprovalRequest.mockReset();
    requireAdminScope.mockReset();
    aggregateScopesForUser.mockReset();
    getAdminUser.mockReset();
    requireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "tenant_1", userId: "u_1", email: "admin@example.com" },
    });
    aggregateScopesForUser.mockResolvedValue(["provider:update"]);
    getAdminUser.mockResolvedValue({ deptId: "dept-1" });
    approveApprovalRequest.mockResolvedValue({
      id: "req_1",
      resourceType: "agent",
      resourceId: "a1",
      status: "approved",
    });
  });

  it("passes the actor's real department as actorDeptId and returns the item", async () => {
    const res = await POST(approveCall(), { params });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      code: "00000",
      data: { item: { id: "req_1", status: "approved" } },
    });
    expect(getAdminUser).toHaveBeenCalledWith("tenant_1", "u_1");
    expect(approveApprovalRequest).toHaveBeenCalledTimes(1);
    expect(approveApprovalRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        requestId: "req_1",
        actorUserId: "u_1",
        actorEmail: "admin@example.com",
        actorTenantId: "tenant_1",
        actorScopes: ["provider:update"],
        actorDeptId: "dept-1",
        note: "ok",
      }),
    );
  });

  it("passes actorDeptId null when the actor has no department (non-dept steps unchanged)", async () => {
    getAdminUser.mockResolvedValue({ deptId: null });
    const res = await POST(approveCall(), { params });
    expect(res.status).toBe(200);
    expect(approveApprovalRequest).toHaveBeenCalledWith(
      expect.objectContaining({ actorDeptId: null }),
    );
  });

  it("passes actorDeptId null when the actor record is missing (dept steps fail closed in the store)", async () => {
    getAdminUser.mockResolvedValue(null);
    const res = await POST(approveCall(), { params });
    expect(res.status).toBe(200);
    expect(approveApprovalRequest).toHaveBeenCalledWith(
      expect.objectContaining({ actorDeptId: null }),
    );
  });

  it("maps a forbidden dept-step rejection (mismatched or missing dept) to 40300", async () => {
    getAdminUser.mockResolvedValue({ deptId: "dept-other" });
    approveApprovalRequest.mockRejectedValue(
      new MockApprovalWorkflowError("forbidden to approve this step"),
    );
    const res = await POST(approveCall(), { params });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({
      code: "40300",
      message: "forbidden to approve this step",
    });
    expect(approveApprovalRequest).toHaveBeenCalledWith(
      expect.objectContaining({ actorDeptId: "dept-other" }),
    );
  });

  it("never calls the store without the required scope", async () => {
    requireAdminScope.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "40101", message: "unauthorized" } },
        { status: 401 },
      ),
    });
    const res = await POST(approveCall(), { params });
    expect(res.status).toBe(401);
    expect(approveApprovalRequest).not.toHaveBeenCalled();
  });
});
