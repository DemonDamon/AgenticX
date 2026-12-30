import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAdminScopeMock = vi.fn();
const getAgentEndpointMock = vi.fn();
const publishExternalAgentCardMock = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScopeMock(...args),
}));
vi.mock("@agenticx/iam-core", () => ({
  AgentValidationError: class AgentValidationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "AgentValidationError";
    }
  },
  AgentNotFoundError: class AgentNotFoundError extends Error {
    constructor(message = "智能体不存在") {
      super(message);
      this.name = "AgentNotFoundError";
    }
  },
  getAgentEndpoint: (...args: unknown[]) => getAgentEndpointMock(...args),
  publishExternalAgentCard: (...args: unknown[]) => publishExternalAgentCardMock(...args),
}));

const { POST } = await import("../[agentId]/card-publish/route");

describe("POST /api/admin/agents/:agentId/card-publish", () => {
  beforeEach(() => {
    requireAdminScopeMock.mockReset();
    getAgentEndpointMock.mockReset();
    publishExternalAgentCardMock.mockReset();
    process.env.DEFAULT_TENANT_ID = "tenant_test";
    requireAdminScopeMock.mockResolvedValue({ ok: true, session: { tenantId: "tenant_test" } });
  });

  it("publishes pending card only after confirm", async () => {
    getAgentEndpointMock.mockResolvedValue({
      agentId: "a-ext",
      cardDigest: "sha256:aaa",
      pendingCardDigest: "sha256:bbb",
    });
    publishExternalAgentCardMock.mockResolvedValue({
      agentId: "a-ext",
      cardDigest: "sha256:bbb",
      pendingCardDigest: null,
    });
    const before = await getAgentEndpointMock("tenant_test", "a-ext");
    expect(before.cardDigest).toBe("sha256:aaa");
    const response = await POST(new Request("http://localhost/api/admin/agents/a-ext/card-publish", { method: "POST" }), {
      params: Promise.resolve({ agentId: "a-ext" }),
    });
    expect(response.status).toBe(200);
    expect(publishExternalAgentCardMock).toHaveBeenCalledWith("tenant_test", "a-ext");
    const body = (await response.json()) as { data?: { endpoint?: { cardDigest?: string; pendingCardDigest?: string | null } } };
    expect(body.data?.endpoint?.cardDigest).toBe("sha256:bbb");
    expect(body.data?.endpoint?.pendingCardDigest ?? null).toBeNull();
  });
});
