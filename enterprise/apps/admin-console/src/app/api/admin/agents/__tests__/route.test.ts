import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAdminScopeMock = vi.fn();
const listAgentsMock = vi.fn();
const listAgentsWithMaMock = vi.fn();
const createAgentMock = vi.fn();
const getAgentMock = vi.fn();
const updateAgentMock = vi.fn();
const deleteAgentMock = vi.fn();
const assertShelfPublishApprovalMock = vi.fn();
const consumeApprovalRequestMock = vi.fn();

vi.mock("server-only", () => ({}));

vi.mock("../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScopeMock(...args),
}));

vi.mock("../../../../../lib/capability-packs-store", () => ({
  assertCapabilityIds(ids: readonly string[], opts?: { allowWorkflow?: boolean }) {
    const pattern = /^(mcp|skill|workflow):(?:[0-9A-HJKMNP-TV-Z]{26}|[A-Z2-7]{26})$/;
    const cleaned: string[] = [];
    for (const raw of ids) {
      const id = String(raw ?? "").trim();
      if (!id) continue;
      if (!pattern.test(id)) throw new Error(`invalid capability id: ${id}`);
      if (id.startsWith("workflow:") && !opts?.allowWorkflow) {
        throw new Error(`workflow capability ids are agent-bound only, not pack members: ${id}`);
      }
      if (!cleaned.includes(id)) cleaned.push(id);
    }
    return cleaned;
  },
  normalizeAssignmentKeys(keys: readonly string[]) {
    const cleaned: string[] = [];
    for (const raw of keys) {
      const key = String(raw ?? "").trim();
      if (key && !cleaned.includes(key)) cleaned.push(key);
    }
    return cleaned;
  },
}));

// ED-115: publish-entry gate lives in lib/ecp-approval-store (dual-dialect wrapper).
vi.mock("../../../../../lib/ecp-approval-store", () => ({
  assertShelfPublishApproval: (...args: unknown[]) => assertShelfPublishApprovalMock(...args),
  consumeApprovalRequest: (...args: unknown[]) => consumeApprovalRequestMock(...args),
  ApprovalRequiredError: class ApprovalRequiredError extends Error {
    readonly code = "approval_required" as const;
    constructor(message = "publish requires a completed approval") {
      super(message);
      this.name = "ApprovalRequiredError";
    }
  },
  ApprovalWorkflowError: class ApprovalWorkflowError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "ApprovalWorkflowError";
    }
  },
}));

vi.mock("@agenticx/iam-core", () => {
  class AgentValidationError extends Error {
    constructor(message: string) {
      super(message);
      this.name = "AgentValidationError";
    }
  }
  class AgentSlugConflictError extends Error {
    constructor(message = "标识已存在") {
      super(message);
      this.name = "AgentSlugConflictError";
    }
  }
  class AgentNotFoundError extends Error {
    constructor(message = "智能体不存在") {
      super(message);
      this.name = "AgentNotFoundError";
    }
  }
  const slugPattern = /^[a-z0-9][a-z0-9-]{1,62}$/;
  function validateAgentInput(input: {
    slug?: string;
    displayName?: string;
    model?: string;
    runtime?: string;
    assignmentKeys?: string[];
  }) {
    if (!slugPattern.test(String(input.slug ?? "").trim())) throw new AgentValidationError("标识不合法");
    if (!String(input.displayName ?? "").trim()) throw new AgentValidationError("名称不能为空");
    if (!String(input.model ?? "").trim()) throw new AgentValidationError("模型不能为空");
    if (input.runtime !== undefined && input.runtime !== "cloud" && input.runtime !== "desktop_worker") {
      throw new AgentValidationError("运行方式不合法");
    }
    if (input.assignmentKeys !== undefined && input.assignmentKeys.filter((key) => key.trim()).length === 0) {
      throw new AgentValidationError("可见范围不能为空");
    }
  }
  return {
    AgentValidationError,
    AgentSlugConflictError,
    AgentNotFoundError,
    validateAgentInput,
    listAgents: (...args: unknown[]) => listAgentsMock(...args),
    listAgentsWithMa: (...args: unknown[]) => listAgentsWithMaMock(...args),
    listAgentEndpoints: async () => [],
    searchAgentsForAdmin: (...args: unknown[]) => listAgentsMock(...args),
    createAgent: (...args: unknown[]) => createAgentMock(...args),
    getAgent: (...args: unknown[]) => getAgentMock(...args),
    updateAgent: (...args: unknown[]) => updateAgentMock(...args),
    deleteAgent: (...args: unknown[]) => deleteAgentMock(...args),
  };
});

const CAPABILITY_ID = "skill:01ARZ3NDEKTSV4RRFFQ69G5FAV";
// ED-112 phase 1: connector dimension travels as an mcp: capability ref.
const MCP_CAPABILITY_ID = "mcp:01BRZ3NDEKTSV4RRFFQ69G5FAW";
const WORKFLOW_CAPABILITY_ID = "workflow:01ARZ3NDEKTSV4RRFFQ69G5FAV";

const { GET, POST } = await import("../route");
const { GET: getAgentRoute, PATCH, DELETE } = await import("../[agentId]/route");

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/api/admin/agents", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("admin agents routes", () => {
  beforeEach(() => {
    requireAdminScopeMock.mockReset();
    listAgentsMock.mockReset();
    listAgentsWithMaMock.mockReset();
    listAgentsWithMaMock.mockImplementation((...args: unknown[]) => listAgentsMock(...args));
    createAgentMock.mockReset();
    getAgentMock.mockReset();
    updateAgentMock.mockReset();
    deleteAgentMock.mockReset();
    assertShelfPublishApprovalMock.mockReset();
    assertShelfPublishApprovalMock.mockResolvedValue(null);
    consumeApprovalRequestMock.mockReset();
    consumeApprovalRequestMock.mockResolvedValue(undefined);
    process.env.DEFAULT_TENANT_ID = "tenant_test";
    requireAdminScopeMock.mockResolvedValue({ ok: true, session: { tenantId: "tenant_test" } });
  });

  it("GET returns agents with the success envelope", async () => {
    listAgentsWithMaMock.mockResolvedValue([{ id: "a1", slug: "report-bot", effectiveVersion: 2 }]);
    const response = await GET(new Request("http://localhost/api/admin/agents"));
    expect(requireAdminScopeMock).toHaveBeenCalledWith(["provider:read"]);
    expect(listAgentsWithMaMock).toHaveBeenCalledWith("tenant_test");
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      code: string;
      data?: { agents?: Array<{ slug: string; effectiveVersion?: number }> };
    };
    expect(body.code).toBe("00000");
    expect(body.data?.agents?.[0]?.slug).toBe("report-bot");
    expect(body.data?.agents?.[0]?.effectiveVersion).toBe(2);
  });

  it("GET returns 500 with a migrate hint when the table is missing", async () => {
    listAgentsMock.mockRejectedValue(new Error('relation "enterprise_agents" does not exist'));
    const response = await GET(new Request("http://localhost/api/admin/agents"));
    expect(response.status).toBe(500);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("50000");
    expect(body.message).toMatch(/db:migrate/);
  });

  it("POST maps validation failures to 400", async () => {
    const response = await POST(jsonRequest({ slug: "Report_Bot", displayName: "报告", model: "openai/gpt-4o" }));
    expect(requireAdminScopeMock).toHaveBeenCalledWith(["provider:update"]);
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("40000");
    expect(createAgentMock).not.toHaveBeenCalled();
  });

  it("POST maps slug conflicts to 409 and returns the created agent", async () => {
    const { AgentSlugConflictError } = await import("@agenticx/iam-core");
    createAgentMock.mockRejectedValueOnce(new AgentSlugConflictError("标识已存在"));
    const conflict = await POST(
      jsonRequest({
        slug: "report-bot",
        displayName: "报告助手",
        model: "openai/gpt-4o",
        capabilityIds: [CAPABILITY_ID],
        assignmentKeys: ["all"],
      }),
    );
    expect(conflict.status).toBe(409);
    const conflictBody = (await conflict.json()) as { code: string };
    expect(conflictBody.code).toBe("40900");

    createAgentMock.mockResolvedValueOnce({ id: "a1", slug: "report-bot" });
    const created = await POST(
      jsonRequest({
        slug: "report-bot",
        displayName: "报告助手",
        model: "openai/gpt-4o",
        capabilityIds: [CAPABILITY_ID],
        assignmentKeys: ["all"],
      }),
    );
    expect(created.status).toBe(200);
    const createdBody = (await created.json()) as { code: string; data?: { agent?: { slug: string } } };
    expect(createdBody.code).toBe("00000");
    expect(createdBody.data?.agent?.slug).toBe("report-bot");
  });

  // ED-115 seams: direct create-as-published is rejected (no approval can key
  // on a not-yet-generated agent id); draft/recalled creation stays ungated.
  it("POST rejects lifecycle published with 40000 and never calls createAgent", async () => {
    const response = await POST(
      jsonRequest({
        slug: "report-bot",
        displayName: "报告助手",
        model: "openai/gpt-4o",
        lifecycle: "published",
      }),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("40000");
    expect(body.message).toBe("智能体须先以草稿创建，再经发布审批转为已发布");
    expect(createAgentMock).not.toHaveBeenCalled();
    expect(assertShelfPublishApprovalMock).not.toHaveBeenCalled();
  });

  it("POST still creates draft and recalled agents", async () => {
    createAgentMock.mockResolvedValueOnce({ id: "a1", slug: "report-bot", lifecycle: "draft" });
    const draft = await POST(
      jsonRequest({
        slug: "report-bot",
        displayName: "报告助手",
        model: "openai/gpt-4o",
        lifecycle: "draft",
      }),
    );
    expect(draft.status).toBe(200);
    expect(createAgentMock).toHaveBeenCalledWith(
      "tenant_test",
      expect.objectContaining({ lifecycle: "draft" }),
    );

    createAgentMock.mockResolvedValueOnce({ id: "a2", slug: "report-bot", lifecycle: "recalled" });
    const recalled = await POST(
      jsonRequest({
        slug: "report-bot",
        displayName: "报告助手",
        model: "openai/gpt-4o",
        lifecycle: "recalled",
      }),
    );
    expect(recalled.status).toBe(200);
    expect(createAgentMock).toHaveBeenCalledWith(
      "tenant_test",
      expect.objectContaining({ lifecycle: "recalled" }),
    );
  });

  it("POST forwards skill and mcp capabilityIds to createAgent (ED-112 phase 1)", async () => {
    createAgentMock.mockResolvedValueOnce({
      id: "a1",
      slug: "composed-agent",
      capabilityIds: [CAPABILITY_ID, MCP_CAPABILITY_ID],
    });
    const response = await POST(
      jsonRequest({
        slug: "composed-agent",
        displayName: "组合智能体",
        model: "openai/gpt-4o",
        capabilityIds: [CAPABILITY_ID, MCP_CAPABILITY_ID],
        assignmentKeys: ["all"],
      }),
    );
    expect(response.status).toBe(200);
    expect(createAgentMock).toHaveBeenCalledWith(
      "tenant_test",
      expect.objectContaining({ capabilityIds: [CAPABILITY_ID, MCP_CAPABILITY_ID] }),
    );
    const body = (await response.json()) as {
      data?: { agent?: { capabilityIds?: string[] } };
    };
    expect(body.data?.agent?.capabilityIds).toEqual([CAPABILITY_ID, MCP_CAPABILITY_ID]);
  });

  it("POST forwards a workflow capabilityId to createAgent via the agent-bound path (ED-112)", async () => {
    createAgentMock.mockResolvedValueOnce({
      id: "a1",
      slug: "workflow-agent",
      capabilityIds: [WORKFLOW_CAPABILITY_ID],
    });
    const response = await POST(
      jsonRequest({
        slug: "workflow-agent",
        displayName: "工作流智能体",
        model: "openai/gpt-4o",
        capabilityIds: [WORKFLOW_CAPABILITY_ID],
        assignmentKeys: ["all"],
      }),
    );
    expect(response.status).toBe(200);
    expect(createAgentMock).toHaveBeenCalledWith(
      "tenant_test",
      expect.objectContaining({ capabilityIds: [WORKFLOW_CAPABILITY_ID] }),
    );
  });

  it("POST forwards workerKeys and rejects a blank entry", async () => {
    const blank = await POST(
      jsonRequest({
        slug: "report-bot",
        displayName: "报告助手",
        model: "openai/gpt-4o",
        workerKeys: [" "],
      }),
    );
    expect(blank.status).toBe(400);
    expect(createAgentMock).not.toHaveBeenCalled();

    createAgentMock.mockResolvedValueOnce({ id: "a1", slug: "report-bot" });
    const created = await POST(
      jsonRequest({
        slug: "report-bot",
        displayName: "报告助手",
        model: "openai/gpt-4o",
        workerKeys: ["all", "all"],
      }),
    );
    expect(created.status).toBe(200);
    expect(createAgentMock).toHaveBeenCalledWith(
      "tenant_test",
      expect.objectContaining({ workerKeys: ["all"] }),
    );
  });

  it("PATCH forwards workerKeys", async () => {
    updateAgentMock.mockResolvedValueOnce({ id: "a1" });
    const response = await PATCH(jsonRequest({ workerKeys: ["01USERAAAAAAAAAAAAAAAAAAAA"] }), {
      params: Promise.resolve({ agentId: "a1" }),
    });
    expect(response.status).toBe(200);
    expect(updateAgentMock).toHaveBeenCalledWith(
      "tenant_test",
      "a1",
      expect.objectContaining({ workerKeys: ["01USERAAAAAAAAAAAAAAAAAAAA"] }),
    );
  });

  // ED-115: lifecycle transition to `published` is gated; draft/no-op patches are not.
  it("PATCH blocks draft -> published without an approved request (40901, no update, no consume)", async () => {
    const { ApprovalRequiredError } = await import("../../../../../lib/ecp-approval-store");
    getAgentMock.mockResolvedValueOnce({ id: "a1", lifecycle: "draft" });
    assertShelfPublishApprovalMock.mockRejectedValueOnce(new ApprovalRequiredError());
    const response = await PATCH(jsonRequest({ lifecycle: "published" }), {
      params: Promise.resolve({ agentId: "a1" }),
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("40901");
    expect(assertShelfPublishApprovalMock).toHaveBeenCalledWith({
      tenantId: "tenant_test",
      resourceType: "agent",
      resourceId: "a1",
    });
    expect(updateAgentMock).not.toHaveBeenCalled();
    expect(consumeApprovalRequestMock).not.toHaveBeenCalled();
  });

  it("PATCH allows draft -> published with an approved request and consumes it after update", async () => {
    getAgentMock.mockResolvedValueOnce({ id: "a1", lifecycle: "draft" });
    assertShelfPublishApprovalMock.mockResolvedValueOnce({
      id: "appr_1",
      status: "approved",
      consumedAt: null,
    });
    updateAgentMock.mockResolvedValueOnce({ id: "a1", lifecycle: "published" });
    const response = await PATCH(jsonRequest({ lifecycle: "published" }), {
      params: Promise.resolve({ agentId: "a1" }),
    });
    expect(response.status).toBe(200);
    expect(updateAgentMock).toHaveBeenCalledWith(
      "tenant_test",
      "a1",
      expect.objectContaining({ lifecycle: "published" }),
    );
    expect(consumeApprovalRequestMock).toHaveBeenCalledWith("appr_1");
    const updateOrder = updateAgentMock.mock.invocationCallOrder[0] ?? 0;
    const consumeOrder = consumeApprovalRequestMock.mock.invocationCallOrder[0] ?? 0;
    expect(updateOrder).toBeLessThan(consumeOrder);
  });

  it("PATCH gates recalled -> published as a publish transition", async () => {
    const { ApprovalRequiredError } = await import("../../../../../lib/ecp-approval-store");
    getAgentMock.mockResolvedValueOnce({ id: "a1", lifecycle: "recalled" });
    assertShelfPublishApprovalMock.mockRejectedValueOnce(new ApprovalRequiredError());
    const response = await PATCH(jsonRequest({ lifecycle: "published" }), {
      params: Promise.resolve({ agentId: "a1" }),
    });
    expect(response.status).toBe(409);
    expect(((await response.json()) as { code: string }).code).toBe("40901");
    expect(updateAgentMock).not.toHaveBeenCalled();
    expect(consumeApprovalRequestMock).not.toHaveBeenCalled();
  });

  it("PATCH does not gate patches that do not transition to published", async () => {
    updateAgentMock.mockResolvedValue({ id: "a1", lifecycle: "draft" });
    const draftPatch = await PATCH(jsonRequest({ lifecycle: "draft", description: "草稿更新" }), {
      params: Promise.resolve({ agentId: "a1" }),
    });
    expect(draftPatch.status).toBe(200);
    const plainPatch = await PATCH(jsonRequest({ description: "说明更新" }), {
      params: Promise.resolve({ agentId: "a1" }),
    });
    expect(plainPatch.status).toBe(200);
    expect(assertShelfPublishApprovalMock).not.toHaveBeenCalled();
    expect(consumeApprovalRequestMock).not.toHaveBeenCalled();
  });

  it("PATCH does not gate an already-published agent re-setting published", async () => {
    getAgentMock.mockResolvedValueOnce({ id: "a1", lifecycle: "published" });
    updateAgentMock.mockResolvedValueOnce({ id: "a1", lifecycle: "published" });
    const response = await PATCH(jsonRequest({ lifecycle: "published", description: "更新" }), {
      params: Promise.resolve({ agentId: "a1" }),
    });
    expect(response.status).toBe(200);
    expect(assertShelfPublishApprovalMock).not.toHaveBeenCalled();
    expect(consumeApprovalRequestMock).not.toHaveBeenCalled();
  });

  it("PATCH does not consume the approval when the update fails", async () => {
    getAgentMock.mockResolvedValueOnce({ id: "a1", lifecycle: "draft" });
    assertShelfPublishApprovalMock.mockResolvedValueOnce({
      id: "appr_1",
      status: "approved",
      consumedAt: null,
    });
    updateAgentMock.mockRejectedValueOnce(new Error("update failed"));
    const response = await PATCH(jsonRequest({ lifecycle: "published" }), {
      params: Promise.resolve({ agentId: "a1" }),
    });
    expect(response.status).toBe(500);
    expect(consumeApprovalRequestMock).not.toHaveBeenCalled();
  });

  it("PATCH maps a missing agent on a publish transition to 404 without gating or updating", async () => {
    const { AgentNotFoundError } = await import("@agenticx/iam-core");
    getAgentMock.mockRejectedValueOnce(new AgentNotFoundError());
    const response = await PATCH(jsonRequest({ lifecycle: "published" }), {
      params: Promise.resolve({ agentId: "missing" }),
    });
    expect(response.status).toBe(404);
    expect(((await response.json()) as { code: string }).code).toBe("40400");
    expect(assertShelfPublishApprovalMock).not.toHaveBeenCalled();
    expect(updateAgentMock).not.toHaveBeenCalled();
    expect(consumeApprovalRequestMock).not.toHaveBeenCalled();
  });

  it("item routes map a missing agent to 404", async () => {
    const { AgentNotFoundError } = await import("@agenticx/iam-core");
    getAgentMock.mockRejectedValue(new AgentNotFoundError());
    updateAgentMock.mockRejectedValue(new AgentNotFoundError());
    deleteAgentMock.mockRejectedValue(new AgentNotFoundError());
    const context = { params: Promise.resolve({ agentId: "missing" }) };

    const loaded = await getAgentRoute(new Request("http://localhost"), context);
    expect(loaded.status).toBe(404);
    expect(((await loaded.json()) as { code: string }).code).toBe("40400");

    const patched = await PATCH(jsonRequest({ description: "更新" }), context);
    expect(patched.status).toBe(404);
    expect(((await patched.json()) as { code: string }).code).toBe("40400");

    const removed = await DELETE(new Request("http://localhost"), context);
    expect(removed.status).toBe(404);
    expect(((await removed.json()) as { code: string }).code).toBe("40400");
  });

  it("returns the auth response when the scope check fails", async () => {
    const denied = NextResponse.json({ code: "40300", message: "forbidden" }, { status: 403 });
    requireAdminScopeMock.mockResolvedValue({ ok: false, response: denied });
    const response = await GET(new Request("http://localhost/api/admin/agents"));
    expect(response.status).toBe(403);
    expect(listAgentsMock).not.toHaveBeenCalled();
  });
});
