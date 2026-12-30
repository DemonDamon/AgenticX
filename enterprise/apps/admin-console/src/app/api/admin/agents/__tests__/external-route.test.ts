import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAdminScopeMock = vi.fn();
const importExternalAgentMock = vi.fn();
const fetchAgentCardMock = vi.fn();
const parseAgentCardMock = vi.fn();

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
  importExternalAgent: (...args: unknown[]) => importExternalAgentMock(...args),
  parseAgentCard: (...args: unknown[]) => parseAgentCardMock(...args),
}));
vi.mock("../../../../../lib/agent-card-fetch", () => ({
  fetchAgentCard: (...args: unknown[]) => fetchAgentCardMock(...args),
}));

const { POST } = await import("../external/route");

describe("POST /api/admin/agents/external", () => {
  beforeEach(() => {
    requireAdminScopeMock.mockReset();
    importExternalAgentMock.mockReset();
    fetchAgentCardMock.mockReset();
    parseAgentCardMock.mockReset();
    process.env.DEFAULT_TENANT_ID = "tenant_test";
    requireAdminScopeMock.mockResolvedValue({ ok: true, session: { tenantId: "tenant_test" } });
  });

  it("imports from card url after fetch", async () => {
    fetchAgentCardMock.mockResolvedValue({
      name: "合同审阅",
      description: "审阅合同",
      url: "https://agents.example.com/contract",
      protocolVersion: "1.0",
    });
    parseAgentCardMock.mockReturnValue({
      name: "合同审阅",
      description: "审阅合同",
    });
    importExternalAgentMock.mockResolvedValue({ id: "a-ext", slug: "contract-review", origin: "external" });
    const response = await POST(
      new Request("http://localhost/api/admin/agents/external", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          source: "url",
          cardUrl: "https://agents.example.com/.well-known/agent-card.json",
          slug: "contract-review",
        }),
      }),
    );
    expect(response.status).toBe(200);
    expect(fetchAgentCardMock).toHaveBeenCalled();
    expect(importExternalAgentMock).toHaveBeenCalled();
  });
});
