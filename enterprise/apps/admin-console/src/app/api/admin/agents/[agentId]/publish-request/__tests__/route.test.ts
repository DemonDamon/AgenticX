import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ApprovalWorkflowError as MockApprovalWorkflowError } from "../../../../../../../lib/ecp-approval-store";
import { POST } from "../route";

const submitShelfPublishApprovalRequest = vi.fn();
const getTenantApprovalSettings = vi.fn();
const requireAdminScope = vi.fn();
const getAdminUser = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("../../../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScope(...args),
}));
vi.mock("../../../../../../../lib/ecp-approval-store", () => ({
  submitShelfPublishApprovalRequest: (...args: unknown[]) =>
    submitShelfPublishApprovalRequest(...args),
  getTenantApprovalSettings: (...args: unknown[]) => getTenantApprovalSettings(...args),
  ApprovalWorkflowError: class ApprovalWorkflowError extends Error {
    override name = "ApprovalWorkflowError";
  },
}));
vi.mock("@agenticx/iam-core", () => ({
  getAdminUser: (...args: unknown[]) => getAdminUser(...args),
}));

const params = Promise.resolve({ agentId: "a1" });

function publishRequestCall(body?: unknown): Request {
  return new Request("https://admin.example.com/api/admin/agents/a1/publish-request", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function settings(agentPublishPresetSlug: string | null) {
  return {
    tenantId: "tenant_1",
    skillPublishPresetSlug: null,
    platformIntroducePresetSlug: null,
    agentPublishPresetSlug,
  };
}

describe("POST /api/admin/agents/:agentId/publish-request (ED-115 dept stamp)", () => {
  beforeEach(() => {
    submitShelfPublishApprovalRequest.mockReset();
    getTenantApprovalSettings.mockReset();
    requireAdminScope.mockReset();
    getAdminUser.mockReset();
    requireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "tenant_1", userId: "u_1", email: "admin@example.com" },
    });
    getTenantApprovalSettings.mockResolvedValue(settings("enterprise_admin_only"));
    getAdminUser.mockResolvedValue({ deptId: "dept-1" });
    submitShelfPublishApprovalRequest.mockResolvedValue({
      id: "req_1",
      resourceType: "agent",
      resourceId: "a1",
      status: "pending",
    });
  });

  it("registers the request from the session identity without a dept stamp for a tenant preset", async () => {
    const res = await POST(publishRequestCall(), { params });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      code: "00000",
      data: { item: { id: "req_1", resourceType: "agent", resourceId: "a1", status: "pending" } },
    });
    expect(getTenantApprovalSettings).toHaveBeenCalledWith("tenant_1");
    expect(getAdminUser).not.toHaveBeenCalled();
    expect(submitShelfPublishApprovalRequest).toHaveBeenCalledTimes(1);
    const arg = submitShelfPublishApprovalRequest.mock.calls[0]?.[0] as {
      tenantId: string;
      resourceType: string;
      resourceId: string;
      requesterUserId: string;
      requesterEmail: string;
      contextJson?: Record<string, unknown>;
    };
    expect(arg).toMatchObject({
      tenantId: "tenant_1",
      resourceType: "agent",
      resourceId: "a1",
      requesterUserId: "u_1",
      requesterEmail: "admin@example.com",
    });
    expect(arg.contextJson).toBeUndefined();
  });

  it("dept_admin_only stamps the session user's real department and ignores any client-sent deptId", async () => {
    getTenantApprovalSettings.mockResolvedValue(settings("dept_admin_only"));
    getAdminUser.mockResolvedValue({ deptId: "dept-real" });
    const res = await POST(
      publishRequestCall({ deptId: "dept-forged", contextJson: { deptId: "dept-forged" } }),
      { params },
    );
    expect(res.status).toBe(200);
    expect(getAdminUser).toHaveBeenCalledWith("tenant_1", "u_1");
    expect(submitShelfPublishApprovalRequest).toHaveBeenCalledTimes(1);
    const arg = submitShelfPublishApprovalRequest.mock.calls[0]?.[0] as {
      contextJson?: Record<string, unknown>;
    };
    expect(arg.contextJson).toEqual({ deptId: "dept-real" });
  });

  it("dept_admin_only with no department rejects with 40000 and never submits", async () => {
    getTenantApprovalSettings.mockResolvedValue(settings("dept_admin_only"));
    getAdminUser.mockResolvedValue({ deptId: null });
    const res = await POST(publishRequestCall(), { params });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      code: "40000",
      message: "requester has no department; agent publish approval requires a direct department",
    });
    expect(submitShelfPublishApprovalRequest).not.toHaveBeenCalled();
  });

  it("dept_admin_only with a missing admin user also rejects with 40000 and never submits", async () => {
    getTenantApprovalSettings.mockResolvedValue(settings("dept_admin_only"));
    getAdminUser.mockResolvedValue(null);
    const res = await POST(publishRequestCall(), { params });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      code: "40000",
      message: "requester has no department; agent publish approval requires a direct department",
    });
    expect(submitShelfPublishApprovalRequest).not.toHaveBeenCalled();
  });

  it("null preset delegates to the store and maps its workflow error to 40000", async () => {
    getTenantApprovalSettings.mockResolvedValue(settings(null));
    submitShelfPublishApprovalRequest.mockRejectedValue(
      new MockApprovalWorkflowError("approval workflow is not enabled for this action"),
    );
    const res = await POST(publishRequestCall(), { params });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({
      code: "40000",
      message: "approval workflow is not enabled for this action",
    });
    expect(getAdminUser).not.toHaveBeenCalled();
    expect(submitShelfPublishApprovalRequest).toHaveBeenCalledTimes(1);
  });

  it("maps a duplicate-pending workflow rejection to 40000", async () => {
    submitShelfPublishApprovalRequest.mockRejectedValue(
      new MockApprovalWorkflowError("already pending"),
    );
    const res = await POST(publishRequestCall(), { params });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "40000", message: "already pending" });
    expect(submitShelfPublishApprovalRequest).toHaveBeenCalledTimes(1);
  });

  it("never calls the store without the required scope", async () => {
    requireAdminScope.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "40101", message: "unauthorized" } },
        { status: 401 },
      ),
    });
    const res = await POST(publishRequestCall(), { params });
    expect(res.status).toBe(401);
    expect(getTenantApprovalSettings).not.toHaveBeenCalled();
    expect(getAdminUser).not.toHaveBeenCalled();
    expect(submitShelfPublishApprovalRequest).not.toHaveBeenCalled();
  });
});
