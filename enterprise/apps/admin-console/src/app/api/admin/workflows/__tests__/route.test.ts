import { beforeEach, describe, expect, it, vi } from "vitest";

const requireAdminScopeMock = vi.fn();
const listWorkflowsMock = vi.fn();
const getWorkflowMock = vi.fn();
const createWorkflowMock = vi.fn();
const updateWorkflowMock = vi.fn();

vi.mock("server-only", () => ({}));

vi.mock("../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScopeMock(...args),
}));

vi.mock("../../../../../lib/workflows-store", () => ({
  listWorkflows: (...args: unknown[]) => listWorkflowsMock(...args),
  getWorkflow: (...args: unknown[]) => getWorkflowMock(...args),
  createWorkflow: (...args: unknown[]) => createWorkflowMock(...args),
  updateWorkflow: (...args: unknown[]) => updateWorkflowMock(...args),
}));

const { GET, POST } = await import("../route");
const { GET: getWorkflowRoute, PATCH } = await import("../[id]/route");

const NORMALIZED = {
  version: "1.0.0",
  nodes: [
    { id: "collect", type: "prompt", config: { instruction: "收集" } },
    { id: "summarize", type: "prompt", config: { instruction: "总结" } },
  ],
  edges: [{ source: "collect", target: "summarize" }],
};

function jsonRequest(body: unknown): Request {
  return new Request("http://localhost/api/admin/workflows", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("admin workflows routes", () => {
  beforeEach(() => {
    requireAdminScopeMock.mockReset();
    listWorkflowsMock.mockReset();
    getWorkflowMock.mockReset();
    createWorkflowMock.mockReset();
    updateWorkflowMock.mockReset();
    requireAdminScopeMock.mockResolvedValue({
      ok: true,
      session: { tenantId: "tenant_1" },
    });
  });

  it("GET lists workflows under provider:read scope", async () => {
    listWorkflowsMock.mockResolvedValue([{ id: "w1", slug: "daily-report" }]);
    const response = await GET();
    expect(requireAdminScopeMock).toHaveBeenCalledWith(["provider:read"]);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      code: string;
      data?: { workflows?: Array<{ slug: string }> };
    };
    expect(body.code).toBe("00000");
    expect(body.data?.workflows?.[0]?.slug).toBe("daily-report");
  });

  it("GET returns 500 with a migrate hint when the table is missing", async () => {
    listWorkflowsMock.mockRejectedValue(
      new Error('relation "enterprise_workflows" does not exist'),
    );
    const response = await GET();
    expect(response.status).toBe(500);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("50000");
    expect(body.message).toMatch(/db:migrate/);
  });

  it("POST creates a workflow and returns the normalized definition", async () => {
    createWorkflowMock.mockResolvedValue({
      id: "w1",
      slug: "daily-report",
      definition: NORMALIZED,
      status: "active",
    });
    const response = await POST(
      jsonRequest({ slug: "daily-report", definition: NORMALIZED }),
    );
    expect(requireAdminScopeMock).toHaveBeenCalledWith(["provider:update"]);
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      code: string;
      data?: { workflow?: { definition?: unknown } };
    };
    expect(body.code).toBe("00000");
    expect(body.data?.workflow?.definition).toEqual(NORMALIZED);
    expect(createWorkflowMock).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "daily-report", definition: NORMALIZED }),
    );
  });

  it("POST requires a slug before calling the store", async () => {
    const response = await POST(jsonRequest({ definition: NORMALIZED }));
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string };
    expect(body.code).toBe("40000");
    expect(createWorkflowMock).not.toHaveBeenCalled();
  });

  it("POST maps a slug conflict to 400 with the fixed message", async () => {
    createWorkflowMock.mockRejectedValue(new Error("workflow slug already exists"));
    const response = await POST(
      jsonRequest({ slug: "daily-report", definition: NORMALIZED }),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("40000");
    expect(body.message).toBe("workflow slug already exists");
  });

  it("POST maps definition validation failures to 400 with the validator message", async () => {
    createWorkflowMock.mockRejectedValue(new Error("工作流定义版本不合法"));
    const response = await POST(
      jsonRequest({ slug: "daily-report", definition: { version: "2.0.0" } }),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("40000");
    expect(body.message).toBe("工作流定义版本不合法");
  });

  it("POST returns 500 with a migrate hint when the table is missing", async () => {
    createWorkflowMock.mockRejectedValue(
      new Error('relation "enterprise_workflows" does not exist'),
    );
    const response = await POST(
      jsonRequest({ slug: "daily-report", definition: NORMALIZED }),
    );
    expect(response.status).toBe(500);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("50000");
    expect(body.message).toMatch(/db:migrate/);
  });

  it("GET [id] returns one workflow and 404s with 工作流不存在 when missing", async () => {
    getWorkflowMock.mockResolvedValueOnce({ id: "w1", slug: "daily-report" });
    const found = await getWorkflowRoute(new Request("http://localhost"), {
      params: Promise.resolve({ id: "w1" }),
    });
    expect(found.status).toBe(200);

    getWorkflowMock.mockResolvedValueOnce(null);
    const missing = await getWorkflowRoute(new Request("http://localhost"), {
      params: Promise.resolve({ id: "nope" }),
    });
    expect(missing.status).toBe(404);
    const body = (await missing.json()) as { code: string; message: string };
    expect(body.code).toBe("40400");
    expect(body.message).toBe("工作流不存在");
  });

  it("PATCH updates fields and maps workflow-not-found to 404", async () => {
    updateWorkflowMock.mockResolvedValueOnce({
      id: "w1",
      slug: "daily-report",
      status: "disabled",
      definition: NORMALIZED,
    });
    const patched = await PATCH(
      jsonRequest({ status: "disabled" }),
      { params: Promise.resolve({ id: "w1" }) },
    );
    expect(patched.status).toBe(200);
    expect(updateWorkflowMock).toHaveBeenCalledWith(
      "w1",
      expect.objectContaining({ status: "disabled" }),
    );

    updateWorkflowMock.mockRejectedValueOnce(new Error("workflow not found"));
    const missing = await PATCH(
      jsonRequest({ status: "disabled" }),
      { params: Promise.resolve({ id: "nope" }) },
    );
    expect(missing.status).toBe(404);
    const body = (await missing.json()) as { code: string; message: string };
    expect(body.code).toBe("40400");
    expect(body.message).toBe("工作流不存在");
  });

  it("PATCH maps validation failures to 400", async () => {
    updateWorkflowMock.mockRejectedValue(new Error("slug is invalid"));
    const response = await PATCH(
      jsonRequest({ status: "paused" }),
      { params: Promise.resolve({ id: "w1" }) },
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("40000");
    expect(body.message).toBe("slug is invalid");
  });
});
