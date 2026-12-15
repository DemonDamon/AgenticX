import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalWorkflowError as MockApprovalWorkflowError } from "../../../../../../../lib/ecp-approval-store";
import { POST } from "../route";

const submitShelfPublishApprovalRequest = vi.fn();
const requireAdminScope = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("../../../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScope(...args),
}));
vi.mock("../../../../../../../lib/ecp-approval-store", () => ({
  submitShelfPublishApprovalRequest: (...args: unknown[]) =>
    submitShelfPublishApprovalRequest(...args),
  ApprovalWorkflowError: class ApprovalWorkflowError extends Error {
    override name = "ApprovalWorkflowError";
  },
}));

const params = Promise.resolve({ id: "sk_1" });

function publishRequestCall(): Request {
  return new Request("https://admin.example.com/api/admin/skills/sk_1/publish-request", {
    method: "POST",
  });
}

describe("POST /api/admin/skills/:id/publish-request (layer R: pending registration only)", () => {
  beforeEach(() => {
    submitShelfPublishApprovalRequest.mockReset();
    requireAdminScope.mockReset();
    requireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "tenant_1", userId: "u_1", email: "admin@example.com" },
    });
    submitShelfPublishApprovalRequest.mockResolvedValue({
      id: "req_1",
      resourceType: "enterprise_skill",
      resourceId: "sk_1",
      status: "pending",
    });
  });

  it("registers the request from the session identity, without claiming approval", async () => {
    const res = await POST(publishRequestCall(), { params });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      code: "00000",
      data: { item: { id: "req_1", resourceId: "sk_1", status: "pending" } },
    });
    expect(submitShelfPublishApprovalRequest).toHaveBeenCalledTimes(1);
    expect(submitShelfPublishApprovalRequest).toHaveBeenCalledWith({
      tenantId: "tenant_1",
      resourceType: "enterprise_skill",
      resourceId: "sk_1",
      requesterUserId: "u_1",
      requesterEmail: "admin@example.com",
    });
  });

  it("maps a workflow rejection to 40000", async () => {
    submitShelfPublishApprovalRequest.mockRejectedValue(new MockApprovalWorkflowError("already pending"));
    const res = await POST(publishRequestCall(), { params });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "40000", message: "already pending" });
    expect(submitShelfPublishApprovalRequest).toHaveBeenCalledTimes(1);
  });

  it("never calls the business function without the required scope", async () => {
    requireAdminScope.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "40101", message: "unauthorized" } },
        { status: 401 },
      ),
    });
    const res = await POST(publishRequestCall(), { params });
    expect(res.status).toBe(401);
    expect(submitShelfPublishApprovalRequest).not.toHaveBeenCalled();
  });
});
