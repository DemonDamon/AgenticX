import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdminSession: vi.fn(),
  requireAdminScope: vi.fn(),
  submit: vi.fn(),
  approve: vi.fn(),
  reject: vi.fn(),
  list: vi.fn(),
  reclaim: vi.fn(),
  QuotaIncrementError: class QuotaIncrementError extends Error {
    status: number;
    constructor(status: number, message: string) {
      super(message);
      this.name = "QuotaIncrementError";
      this.status = status;
    }
  },
}));

vi.mock("../../../../../../lib/admin-auth", () => ({
  requireAdminSession: mocks.requireAdminSession,
  requireAdminScope: mocks.requireAdminScope,
}));
vi.mock("../../../../../../lib/quota-increment-service", () => ({
  QuotaIncrementError: mocks.QuotaIncrementError,
  submitQuotaIncrementRequest: mocks.submit,
  approveQuotaIncrementRequest: mocks.approve,
  rejectQuotaIncrementRequest: mocks.reject,
}));
vi.mock("../../../../../../lib/quota-increment-store", () => ({
  listQuotaIncrementRequests: mocks.list,
  reclaimExpiredQuotaIncrements: mocks.reclaim,
}));

import { GET, POST } from "../route";
import { POST as approvePOST } from "../[id]/approve/route";
import { POST as rejectPOST } from "../[id]/reject/route";
import { POST as reclaimPOST } from "../reclaim/route";

function postRequest(body: unknown): Request {
  return new Request("http://localhost/api/metering/quota/increment-requests", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("ED-111 quota increment routes", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.requireAdminSession.mockResolvedValue({
      ok: true,
      session: { tenantId: "tenant-1", userId: "user-1", email: "user-1@example.test" },
    });
    mocks.requireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "tenant-1", userId: "admin-1", email: "admin@example.test" },
      scopes: ["metering:manage"],
    });
  });

  it("submit derives the applicant from the session, ignoring body identity (D1)", async () => {
    mocks.submit.mockResolvedValue({
      quotaRequest: { id: "qinc-1", status: "pending" },
      approvalRequestId: "appr-1",
    });
    const response = await POST(
      postRequest({
        requesterUserId: "someone-else",
        incrementTokens: 50000,
        expiresAt: "2026-12-31T00:00:00.000Z",
        reason: "release crunch",
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.submit).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId: "tenant-1",
        requesterUserId: "user-1",
        incrementTokens: 50000,
      }),
    );
  });

  it("submit maps service validation errors to their status", async () => {
    mocks.submit.mockRejectedValue(new mocks.QuotaIncrementError(400, "incrementTokens must be a positive integer"));
    const response = await POST(postRequest({ incrementTokens: 0, expiresAt: "2026-12-31T00:00:00.000Z" }));
    expect(response.status).toBe(400);
  });

  it("list returns only the caller's requests", async () => {
    mocks.list.mockResolvedValue([{ id: "qinc-1" }]);
    const response = await GET();
    expect(response.status).toBe(200);
    expect(mocks.list).toHaveBeenCalledWith({ tenantId: "tenant-1", requesterUserId: "user-1" });
  });

  it("approve delegates with the session actor", async () => {
    mocks.approve.mockResolvedValue({ id: "qinc-1", status: "active" });
    const response = await approvePOST(postRequest({ note: "ok" }), {
      params: Promise.resolve({ id: "qinc-1" }),
    });
    expect(response.status).toBe(200);
    expect(mocks.approve).toHaveBeenCalledWith(
      expect.objectContaining({ tenantId: "tenant-1", quotaRequestId: "qinc-1", actorUserId: "user-1" }),
    );
  });

  it("reject without a reason surfaces the service 400", async () => {
    mocks.reject.mockRejectedValue(new mocks.QuotaIncrementError(400, "rejection reason is required"));
    const response = await rejectPOST(postRequest({}), { params: Promise.resolve({ id: "qinc-1" }) });
    expect(response.status).toBe(400);
    expect(mocks.reject).toHaveBeenCalled();
  });

  it("reclaim requires metering:manage", async () => {
    mocks.reclaim.mockResolvedValue({ expiredIds: ["qinc-1"] });
    const response = await reclaimPOST();
    expect(response.status).toBe(200);
    expect(mocks.requireAdminScope).toHaveBeenCalledWith(["metering:manage"]);
    expect(mocks.reclaim).toHaveBeenCalledWith("tenant-1");
  });
});
