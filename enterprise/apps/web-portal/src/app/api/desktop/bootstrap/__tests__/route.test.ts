import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET } from "../route";

const resolveDesktopIdentity = vi.fn();
const listAvailableModelsForUser = vi.fn();
const loadDesktopManagedPolicy = vi.fn();
const listAvailableCapabilitiesForUser = vi.fn();
const loadDesktopAgentPolicy = vi.fn();

vi.mock("../../../../../lib/desktop-auth", () => ({
  resolveDesktopIdentity: (...args: unknown[]) => resolveDesktopIdentity(...args),
}));

vi.mock("../../../../../lib/admin-providers-reader", () => ({
  listAvailableModelsForUser: (...args: unknown[]) => listAvailableModelsForUser(...args),
}));

vi.mock("../../../../../lib/desktop-token-policy", () => ({
  loadDesktopManagedPolicy: (...args: unknown[]) => loadDesktopManagedPolicy(...args),
}));

vi.mock("../../../../../lib/capability-packs-reader", () => ({
  listAvailableCapabilitiesForUser: (...args: unknown[]) =>
    listAvailableCapabilitiesForUser(...args),
}));

vi.mock("../../../../../lib/desktop-agent-policy-reader", () => ({
  loadDesktopAgentPolicy: (...args: unknown[]) => loadDesktopAgentPolicy(...args),
}));

describe("GET /api/desktop/bootstrap", () => {
  beforeEach(() => {
    resolveDesktopIdentity.mockReset();
    listAvailableModelsForUser.mockReset().mockResolvedValue([{ id: "local/demo" }]);
    loadDesktopManagedPolicy.mockReset().mockResolvedValue({
      tokenLimits: {
        warningTokensPerSession: 500_000,
        maxTokensPerSession: 1_000_000,
      },
      capabilities: {
        allowLocalSkillInstall: true,
        allowLocalMcpInstall: true,
        allowMcpAutoDiscovery: true,
      },
    });
    listAvailableCapabilitiesForUser.mockReset().mockResolvedValue([]);
    loadDesktopAgentPolicy.mockReset().mockResolvedValue({
      deniedTools: [],
      alwaysAskTools: [],
      disableSessionAllow: false,
    });
  });

  it("returns 401 without a valid PAT", async () => {
    resolveDesktopIdentity.mockResolvedValue(null);
    const { GET } = await import("../route");
    const res = await GET(new Request("http://localhost/api/desktop/bootstrap"));
    expect(res.status).toBe(401);
    expect(listAvailableModelsForUser).not.toHaveBeenCalled();
  });

  it("returns user, models, and empty capabilities for a valid PAT", async () => {
    resolveDesktopIdentity.mockResolvedValue({
      userId: "u1",
      tenantId: "t1",
      deptId: "d1",
      email: "a@example.invalid",
      displayName: "A",
      tokenId: 1,
      scopes: ["workspace:chat", "desktop:managed"],
    });
    const { GET } = await import("../route");
    const res = await GET(new Request("http://localhost/api/desktop/bootstrap"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.user).toMatchObject({ userId: "u1", tenantId: "t1", email: "a@example.invalid" });
    expect(json.data.models).toEqual([{ id: "local/demo" }]);
    expect(json.data.capabilities).toEqual([]);
    expect(json.data.policy.tokenBudget).toEqual({
      warningTokensPerSession: 500_000,
      maxTokensPerSession: 1_000_000,
    });
    expect(listAvailableCapabilitiesForUser).toHaveBeenCalledWith(
      "u1",
      "a@example.invalid",
      "d1",
      "desktop",
    );
  });

  it("passes through a non-default agent action policy", async () => {
    resolveDesktopIdentity.mockResolvedValue({
      userId: "u1",
      tenantId: "t1",
      deptId: "d1",
      email: "a@example.invalid",
      displayName: "A",
      tokenId: 1,
      scopes: ["workspace:chat", "desktop:managed"],
    });
    loadDesktopAgentPolicy.mockResolvedValue({
      deniedTools: ["git:push"],
      alwaysAskTools: ["mcp:send_*"],
      disableSessionAllow: true,
      traceContent: true,
    });

    const { GET } = await import("../route");
    const res = await GET(new Request("http://localhost/api/desktop/bootstrap"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.policy.agentActions).toEqual({
      deniedTools: ["git:push"],
      alwaysAskTools: ["mcp:send_*"],
      disableSessionAllow: true,
      traceContent: true,
    });
    expect(loadDesktopAgentPolicy).toHaveBeenCalledWith("t1");
  });

  it("returns the default agent action policy when the policy table is missing", async () => {
    resolveDesktopIdentity.mockResolvedValue({
      userId: "u1",
      tenantId: "t1",
      deptId: "d1",
      email: "a@example.invalid",
      displayName: "A",
      tokenId: 1,
      scopes: ["workspace:chat"],
    });
    loadDesktopAgentPolicy.mockRejectedValue(
      new Error('relation "enterprise_desktop_agent_policies" does not exist'),
    );

    const { GET } = await import("../route");
    const res = await GET(new Request("http://localhost/api/desktop/bootstrap"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.policy.agentActions).toEqual({
      deniedTools: [],
      alwaysAskTools: [],
      disableSessionAllow: false,
      traceContent: false,
    });
    expect(json.data.models).toEqual([{ id: "local/demo" }]);
  });

  it("returns empty capabilities when the pack tables are not migrated yet", async () => {
    resolveDesktopIdentity.mockResolvedValue({
      userId: "u1",
      tenantId: "t1",
      deptId: "d1",
      email: "a@example.invalid",
      displayName: "A",
      tokenId: 1,
      scopes: ["workspace:chat"],
    });
    listAvailableCapabilitiesForUser.mockRejectedValue(
      new Error('relation "enterprise_capability_packs" does not exist'),
    );

    const { GET } = await import("../route");
    const res = await GET(new Request("http://localhost/api/desktop/bootstrap"));
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data.capabilities).toEqual([]);
    expect(json.data.models).toEqual([{ id: "local/demo" }]);
  });

  it("does not hide a real capability lookup failure behind an empty list", async () => {
    resolveDesktopIdentity.mockResolvedValue({
      userId: "u1",
      tenantId: "t1",
      deptId: null,
      email: "a@example.invalid",
      displayName: "A",
      tokenId: 1,
      scopes: ["workspace:chat"],
    });
    listAvailableCapabilitiesForUser.mockRejectedValue(new Error("connection refused"));

    const { GET } = await import("../route");
    await expect(GET(new Request("http://localhost/api/desktop/bootstrap"))).rejects.toThrow(
      /connection refused/,
    );
  });

  // ED-026 §5.1: this route must invoke the shared model reader with the
  // PAT-resolved identity and pass its result through unchanged, per request.
  it("calls the shared model reader with PAT identity and follows changed results (ED-026)", async () => {
    resolveDesktopIdentity.mockResolvedValue({
      userId: "u-ed026",
      tenantId: "t-ed026",
      deptId: "d-ed026",
      email: "ed026@example.invalid",
      displayName: "ED026",
      tokenId: 1,
      scopes: ["workspace:chat"],
    });
    const req = () => new Request("http://localhost/api/desktop/bootstrap");
    const first = await (await GET(req())).json();
    expect(first.data).not.toHaveProperty("deptDefaultModelId");
    expect(first.data.models).toEqual([{ id: "local/demo" }]);
    expect(listAvailableModelsForUser).toHaveBeenCalledTimes(1);
    expect(listAvailableModelsForUser).toHaveBeenCalledWith(
      "u-ed026",
      "ed026@example.invalid",
      "d-ed026",
    );
    listAvailableModelsForUser.mockResolvedValue([{ id: "m-x" }, { id: "m-y" }]);
    const second = await (await GET(req())).json();
    expect(second.data.models).toEqual([{ id: "m-x" }, { id: "m-y" }]);
    expect(listAvailableModelsForUser).toHaveBeenCalledTimes(2);
  });
});
