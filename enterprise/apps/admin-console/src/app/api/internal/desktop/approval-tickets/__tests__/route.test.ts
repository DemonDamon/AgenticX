import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isGatewayInternalAuthorized: vi.fn(),
  verifyPat: vi.fn(),
  touchPatLastUsed: vi.fn(),
  getAdminUser: vi.fn(),
  hasEveryScope: vi.fn(),
  listDesktopApprovalTickets: vi.fn(),
  decideApprovalTicket: vi.fn(),
}));

vi.mock("../../../../../../lib/gateway-internal-auth", () => ({
  isGatewayInternalAuthorized: (...args: unknown[]) => mocks.isGatewayInternalAuthorized(...args),
  gatewayInternalUnauthorized: () => Response.json({ code: "40101", message: "unauthorized" }, { status: 401 }),
}));

vi.mock("@agenticx/iam-core", () => ({
  verifyPat: (...args: unknown[]) => mocks.verifyPat(...args),
  touchPatLastUsed: (...args: unknown[]) => mocks.touchPatLastUsed(...args),
  getAdminUser: (...args: unknown[]) => mocks.getAdminUser(...args),
  hasEveryScope: (...args: unknown[]) => mocks.hasEveryScope(...args),
}));

vi.mock("../../../../../../lib/approval-tickets-store", () => ({
  listDesktopApprovalTickets: (...args: unknown[]) => mocks.listDesktopApprovalTickets(...args),
  decideApprovalTicket: (...args: unknown[]) => mocks.decideApprovalTicket(...args),
}));

const PAT = "agx-pat-desktop-test";
const TENANT = "01J00000000000000000000001";

function request(headers: Record<string, string> = {}): Request {
  return new Request("https://admin.example/api/internal/desktop/approval-tickets", { headers });
}

function verified(overrides: Record<string, unknown> = {}) {
  return {
    id: 7,
    tenantId: TENANT,
    userId: "employee",
    deptId: null,
    scopes: ["workspace:chat", "desktop:managed"],
    status: "active",
    ...overrides,
  };
}

describe("GET /api/internal/desktop/approval-tickets", () => {
  beforeEach(() => {
    mocks.isGatewayInternalAuthorized.mockReset();
    mocks.verifyPat.mockReset();
    mocks.touchPatLastUsed.mockReset();
    mocks.getAdminUser.mockReset();
    mocks.hasEveryScope.mockReset();
    mocks.listDesktopApprovalTickets.mockReset();
    mocks.decideApprovalTicket.mockReset();
    mocks.isGatewayInternalAuthorized.mockReturnValue(true);
    mocks.touchPatLastUsed.mockResolvedValue(undefined);
    mocks.verifyPat.mockResolvedValue(verified());
    mocks.getAdminUser.mockResolvedValue({ id: "employee", status: "active", scopes: ["workspace:chat"] });
    mocks.hasEveryScope.mockReturnValue(false);
    mocks.listDesktopApprovalTickets.mockResolvedValue([]);
  });

  it("rejects missing internal token", async () => {
    mocks.isGatewayInternalAuthorized.mockReturnValue(false);
    const { GET } = await import("../route");
    const response = await GET(request({ "x-agx-pat": PAT }));
    expect(response.status).toBe(401);
    expect(mocks.listDesktopApprovalTickets).not.toHaveBeenCalled();
  });

  it("rejects pat without desktop managed", async () => {
    mocks.verifyPat.mockResolvedValue(verified({ scopes: ["workspace:chat"] }));
    const { GET } = await import("../route");
    const response = await GET(request({ authorization: "Bearer internal", "x-agx-pat": PAT }));
    expect(response.status).toBe(403);
    expect(mocks.listDesktopApprovalTickets).not.toHaveBeenCalled();
  });

  it("hides others tickets from employee", async () => {
    mocks.listDesktopApprovalTickets.mockResolvedValue([
      {
        id: "own",
        requesterId: "employee",
        resourceType: "tool",
        resourceValue: "demo/echo",
        paramsSha256: "b".repeat(64),
        status: "pending",
        allowSelfApprove: false,
        expiresAt: "2027-01-01T00:15:00.000Z",
      },
    ]);
    const { GET } = await import("../route");
    const response = await GET(request({ authorization: "Bearer internal", "x-agx-pat": PAT }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.tickets).toHaveLength(1);
    expect(body.data.tickets[0].id).toBe("own");
    expect(body.data.actor.canApprove).toBe(false);
    expect(JSON.stringify(body)).not.toContain(PAT);
    expect(mocks.listDesktopApprovalTickets).toHaveBeenCalledWith(TENANT, "employee", false);
  });

  it("approver sees others pending tickets", async () => {
    mocks.verifyPat.mockResolvedValue(verified({ userId: "approver" }));
    mocks.getAdminUser.mockResolvedValue({ id: "approver", status: "active", scopes: ["*"] });
    mocks.hasEveryScope.mockReturnValue(true);
    mocks.listDesktopApprovalTickets.mockResolvedValue([
      {
        id: "other",
        requesterId: "employee",
        resourceType: "tool",
        resourceValue: "demo/echo",
        paramsSha256: "c".repeat(64),
        status: "pending",
        allowSelfApprove: false,
        expiresAt: "2027-01-01T00:15:00.000Z",
      },
    ]);
    const { GET } = await import("../route");
    const response = await GET(request({ authorization: "Bearer internal", "x-agx-pat": PAT }));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.data.tickets[0].id).toBe("other");
    expect(body.data.actor.canApprove).toBe(true);
    expect(mocks.listDesktopApprovalTickets).toHaveBeenCalledWith(TENANT, "approver", true);
  });

  it("approve records desktop user", async () => {
    mocks.verifyPat.mockResolvedValue(verified({ userId: "approver" }));
    mocks.getAdminUser.mockResolvedValue({ id: "approver", status: "active", scopes: ["policy:publish"] });
    mocks.hasEveryScope.mockReturnValue(true);
    mocks.decideApprovalTicket.mockResolvedValue({
      id: "tick-1",
      requesterId: "employee",
      status: "approved",
      approverId: "approver",
    });
    const { POST } = await import("../[id]/route");
    const response = await POST(
      new Request("https://admin.example/api/internal/desktop/approval-tickets/tick-1", {
        method: "POST",
        headers: {
          authorization: "Bearer internal",
          "x-agx-pat": PAT,
          "content-type": "application/json",
        },
        body: JSON.stringify({ decision: "approve" }),
      }),
      { params: Promise.resolve({ id: "tick-1" }) },
    );
    expect(response.status).toBe(200);
    expect(mocks.decideApprovalTicket).toHaveBeenCalledWith(TENANT, "tick-1", "approver", "approve");
  });
});
