import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isGatewayInternalAuthorized: vi.fn(),
  verifyPat: vi.fn(),
  touchPatLastUsed: vi.fn(),
  getAdminUser: vi.fn(),
  hasEveryScope: vi.fn(),
  decideApprovalTicket: vi.fn(),
}));

vi.mock("../../../../../../../lib/gateway-internal-auth", () => ({
  isGatewayInternalAuthorized: (...args: unknown[]) => mocks.isGatewayInternalAuthorized(...args),
  gatewayInternalUnauthorized: () => Response.json({ code: "40101", message: "unauthorized" }, { status: 401 }),
}));

vi.mock("@agenticx/iam-core", () => ({
  verifyPat: (...args: unknown[]) => mocks.verifyPat(...args),
  touchPatLastUsed: (...args: unknown[]) => mocks.touchPatLastUsed(...args),
  getAdminUser: (...args: unknown[]) => mocks.getAdminUser(...args),
  hasEveryScope: (...args: unknown[]) => mocks.hasEveryScope(...args),
}));

vi.mock("../../../../../../../lib/approval-tickets-store", () => ({
  decideApprovalTicket: (...args: unknown[]) => mocks.decideApprovalTicket(...args),
}));

const PAT = "agx-pat-desktop-test";
const TENANT = "01J00000000000000000000001";

function decideRequest(decision: "approve" | "reject"): Request {
  return new Request("https://admin.example/api/internal/desktop/approval-tickets/tick-1", {
    method: "POST",
    headers: {
      authorization: "Bearer internal",
      "x-agx-pat": PAT,
      "content-type": "application/json",
    },
    body: JSON.stringify({ decision }),
  });
}

describe("POST /api/internal/desktop/approval-tickets/[id]", () => {
  beforeEach(() => {
    mocks.isGatewayInternalAuthorized.mockReset();
    mocks.verifyPat.mockReset();
    mocks.touchPatLastUsed.mockReset();
    mocks.getAdminUser.mockReset();
    mocks.hasEveryScope.mockReset();
    mocks.decideApprovalTicket.mockReset();
    mocks.isGatewayInternalAuthorized.mockReturnValue(true);
    mocks.touchPatLastUsed.mockResolvedValue(undefined);
  });

  it("employee cannot decide", async () => {
    mocks.verifyPat.mockResolvedValue({
      id: 7,
      tenantId: TENANT,
      userId: "employee",
      deptId: null,
      scopes: ["workspace:chat", "desktop:managed"],
      status: "active",
    });
    mocks.getAdminUser.mockResolvedValue({ id: "employee", status: "active", scopes: ["workspace:chat"] });
    mocks.hasEveryScope.mockReturnValue(false);
    const { POST } = await import("../route");
    const response = await POST(decideRequest("approve"), { params: Promise.resolve({ id: "tick-1" }) });
    expect(response.status).toBe(403);
    expect(mocks.decideApprovalTicket).not.toHaveBeenCalled();
  });

  it("self approve denied", async () => {
    mocks.verifyPat.mockResolvedValue({
      id: 8,
      tenantId: TENANT,
      userId: "employee",
      deptId: null,
      scopes: ["workspace:chat", "desktop:managed"],
      status: "active",
    });
    mocks.getAdminUser.mockResolvedValue({ id: "employee", status: "active", scopes: ["*"] });
    mocks.hasEveryScope.mockReturnValue(true);
    mocks.decideApprovalTicket.mockRejectedValue(new Error("不能批准自己发起的请求"));
    const { POST } = await import("../route");
    const response = await POST(decideRequest("approve"), { params: Promise.resolve({ id: "tick-1" }) });
    expect(response.status).toBe(409);
    const body = await response.json();
    expect(body.message).toContain("不能批准自己发起的请求");
  });
});
