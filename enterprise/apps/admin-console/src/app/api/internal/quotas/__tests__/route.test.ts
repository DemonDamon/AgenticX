import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  isGatewayInternalAuthorized: vi.fn(),
  getQuotaConfig: vi.fn(),
  listTenantMaAgentQuotas: vi.fn(),
}));

vi.mock("../../../../../lib/gateway-internal-auth", () => ({
  isGatewayInternalAuthorized: (...args: unknown[]) => mocks.isGatewayInternalAuthorized(...args),
  gatewayInternalUnauthorized: () =>
    Response.json({ code: "40101", message: "unauthorized" }, { status: 401 }),
}));

vi.mock("../../../../../lib/token-quota-store", () => ({
  getQuotaConfig: (...args: unknown[]) => mocks.getQuotaConfig(...args),
}));

vi.mock("@agenticx/iam-core", async () => {
  const actual = await vi.importActual<typeof import("@agenticx/iam-core")>("@agenticx/iam-core");
  return {
    ...actual,
    listTenantMaAgentQuotas: (...args: unknown[]) => mocks.listTenantMaAgentQuotas(...args),
  };
});

vi.mock("../../../../../lib/metering-service", () => ({
  resolveTenantId: () => "tenant-a",
  quotaTimeZone: () => "Asia/Shanghai",
}));

const AGENT = "01ARZ3NDEKTSV4RRFFQ69G5FAV";

describe("internal quotas snapshot", () => {
  beforeEach(() => {
    mocks.isGatewayInternalAuthorized.mockReset();
    mocks.getQuotaConfig.mockReset();
    mocks.listTenantMaAgentQuotas.mockReset();
    mocks.isGatewayInternalAuthorized.mockReturnValue(true);
    mocks.getQuotaConfig.mockResolvedValue({
      defaults: { role: { staff: { monthlyTokens: 600000, action: "warn" } }, model: {} },
      users: {},
      departments: {},
      agentLimits: { [AGENT]: { monthlyTokens: 5000, action: "block" } },
      updatedAt: "2026-01-01T00:00:00.000Z",
    });
    mocks.listTenantMaAgentQuotas.mockResolvedValue([
      {
        id: "01ARZ3NDEKTSV4RRFFQ69G5FC0",
        tenantId: "tenant-a",
        agentId: AGENT,
        subject: "default",
        userId: null,
        dailyTokens: 100,
        weeklyTokens: 200,
        monthlyTokens: 300,
        createdBy: "admin",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      },
    ]);
  });

  it("aggregates consumerV1 while preserving legacy fields", async () => {
    const { GET } = await import("../route");
    const response = await GET(new Request("https://admin.example.com/api/internal/quotas"));
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body.defaults.role.staff.monthlyTokens).toBe(600000);
    expect(body.consumerV1.tenantId).toBe("tenant-a");
    expect(body.consumerV1.timeZone).toBe("Asia/Shanghai");
    expect(body.consumerV1.agentLimits[AGENT].monthlyTokens).toBe(5000);
    expect(body).not.toHaveProperty("agentLimits");
    expect(body.consumerV1.agentUserDefaults[AGENT]).toEqual({
      dailyTokens: 100,
      weeklyTokens: 200,
      monthlyTokens: 300,
    });
    expect(mocks.listTenantMaAgentQuotas).toHaveBeenCalledWith("tenant-a");
  });

  it("returns 500 when the MA quota source fails instead of an empty snapshot", async () => {
    mocks.listTenantMaAgentQuotas.mockRejectedValue(new Error("db down"));
    const { GET } = await import("../route");
    const response = await GET(new Request("https://admin.example.com/api/internal/quotas"));
    expect(response.status).toBe(500);
  });

  it("rejects unauthorized callers before reading config", async () => {
    mocks.isGatewayInternalAuthorized.mockReturnValue(false);
    const { GET } = await import("../route");
    const response = await GET(new Request("https://admin.example.com/api/internal/quotas"));
    expect(response.status).toBe(401);
    expect(mocks.getQuotaConfig).not.toHaveBeenCalled();
  });
});
