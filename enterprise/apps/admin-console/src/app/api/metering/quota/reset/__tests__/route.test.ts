import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAdminScope: vi.fn(),
  auditConsoleEvent: vi.fn(),
  requireGatewayInternalToken: vi.fn(),
}));

vi.mock("../../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => mocks.requireAdminScope(...args),
}));
vi.mock("../../../../../../lib/console-audit", () => ({
  auditConsoleEvent: (...args: unknown[]) => mocks.auditConsoleEvent(...args),
}));
vi.mock("../../../../../../lib/gateway-internal-token", () => ({
  requireGatewayInternalToken: (...args: unknown[]) => mocks.requireGatewayInternalToken(...args),
}));
vi.mock("../../../../../../lib/gateway-internal-base", () => ({
  gatewayInternalBase: () => "http://gateway.test",
}));

describe("metering quota reset", () => {
  beforeEach(() => {
    mocks.requireAdminScope.mockReset();
    mocks.auditConsoleEvent.mockReset();
    mocks.requireGatewayInternalToken.mockReset();
    mocks.requireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "T1", userId: "admin-1", email: "admin@examplecorp.local" },
      scopes: ["metering:manage"],
    });
    mocks.auditConsoleEvent.mockResolvedValue(undefined);
    mocks.requireGatewayInternalToken.mockReturnValue("internal");
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ ok: true, before: { monthly_tokens: 40 } })),
    );
  });

  it("rejectsWithoutMeteringManage", async () => {
    mocks.requireAdminScope.mockResolvedValue({
      ok: false,
      response: Response.json({ code: "40300", message: "forbidden" }, { status: 403 }),
    });
    const { POST } = await import("../route");
    const response = await POST(
      new Request("http://localhost/api/metering/quota/reset", {
        method: "POST",
        body: JSON.stringify({ subject_kind: "user", subject_id: "U1" }),
      }),
    );
    expect(response.status).toBe(403);
    expect(mocks.requireAdminScope).toHaveBeenCalledWith(["metering:manage"]);
  });

  it("resets through the gateway for a managed subject", async () => {
    const { POST } = await import("../route");
    const response = await POST(
      new Request("http://localhost/api/metering/quota/reset", {
        method: "POST",
        body: JSON.stringify({ subject_kind: "user", subject_id: "U1" }),
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.auditConsoleEvent).toHaveBeenCalled();
  });
});
