import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockSelect = vi.fn();
const mockInsert = vi.fn();
const mockValues = vi.fn();
const mockOnConflictDoNothing = vi.fn();

vi.mock("@agenticx/iam-core", () => ({
  resolveDatabaseConfig: () => ({
    dialect: "postgresql",
    url: "postgresql://postgres:postgres@127.0.0.1:5432/agenticx",
  }),
  createMysqlDb: vi.fn(async () => {
    throw new Error("createMysqlDb should not be called in PG unit tests");
  }),
  getIamDb: () => ({
    select: mockSelect,
    insert: mockInsert,
  }),
  migrateLegacyUserVisibleModelsIfNeeded: vi.fn().mockResolvedValue({ action: "skipped", count: 0 }),
  listDepartmentAncestorIds: vi.fn(async (_tenantId: string, deptId: string) => {
    if (deptId === "dept-frontend") return ["dept-frontend", "dept-rd"];
    return [deptId];
  }),
}));

vi.mock("../provider-api-key-crypto", () => ({
  decryptProviderApiKey: (v: string) => v,
}));

function chain(finalResult: unknown[]) {
  const where = vi.fn().mockResolvedValue(finalResult);
  const from = vi.fn().mockReturnValue({ where });
  return { from, where };
}

const OPENAI_PROVIDER = {
  providerId: "openai",
  displayName: "OpenAI",
  baseUrl: "https://example.com",
  apiKeyCipher: "",
  enabled: true,
  isDefault: false,
  route: "third-party",
  models: [
    { name: "gpt-4", label: "GPT-4", enabled: true },
    { name: "gpt-3.5", label: "GPT-3.5", enabled: true },
  ],
};

describe("listAvailableModelsForUser", () => {
  beforeEach(() => {
    vi.resetModules();
    mockSelect.mockReset();
    mockInsert.mockReset();
    process.env.DEFAULT_TENANT_ID = "01J00000000000000000000001";
    mockInsert.mockReturnValue({ values: mockValues });
    mockValues.mockReturnValue({ onConflictDoNothing: mockOnConflictDoNothing });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns user-assigned models intersected with all enabled when no dept", async () => {
    const providersRead = chain([OPENAI_PROVIDER]);
    const userModelsRead = chain([
      { assignmentKey: "email:admin@agenticx.local", modelId: "openai/gpt-4" },
    ]);

    mockSelect.mockReturnValueOnce(providersRead).mockReturnValueOnce(userModelsRead).mockReturnValueOnce(chain([]));

    const { listAvailableModelsForUser } = await import("../admin-providers-reader");
    const models = await listAvailableModelsForUser("01J00000000000000000000004", "admin@agenticx.local");

    expect(models).toEqual([
      expect.objectContaining({
        id: "openai/gpt-4",
        provider: "openai",
        model: "gpt-4",
      }),
    ]);
  });

  it("parent=AB child empty user empty → AB", async () => {
    const providersRead = chain([OPENAI_PROVIDER]);
    const userModelsRead = chain([
      { assignmentKey: "dept:dept-rd", modelId: "openai/gpt-4" },
      { assignmentKey: "dept:dept-rd", modelId: "openai/gpt-3.5" },
    ]);

    mockSelect.mockReturnValueOnce(providersRead).mockReturnValueOnce(userModelsRead).mockReturnValueOnce(chain([]));

    const { listAvailableModelsForUser } = await import("../admin-providers-reader");
    const models = await listAvailableModelsForUser("u_001", undefined, "dept-rd");

    expect(models.map((m) => m.id).sort()).toEqual(["openai/gpt-3.5", "openai/gpt-4"]);
  });

  it("parent=AB child=B user empty → B", async () => {
    const providersRead = chain([OPENAI_PROVIDER]);
    const userModelsRead = chain([
      { assignmentKey: "dept:dept-rd", modelId: "openai/gpt-4" },
      { assignmentKey: "dept:dept-rd", modelId: "openai/gpt-3.5" },
      { assignmentKey: "dept:dept-frontend", modelId: "openai/gpt-3.5" },
    ]);

    mockSelect.mockReturnValueOnce(providersRead).mockReturnValueOnce(userModelsRead).mockReturnValueOnce(chain([]));

    const { listAvailableModelsForUser } = await import("../admin-providers-reader");
    const models = await listAvailableModelsForUser("u_001", undefined, "dept-frontend");

    expect(models.map((m) => m.id)).toEqual(["openai/gpt-3.5"]);
  });

  it("parent=AB child=B user=AB → B (clamped)", async () => {
    const providersRead = chain([OPENAI_PROVIDER]);
    const userModelsRead = chain([
      { assignmentKey: "dept:dept-rd", modelId: "openai/gpt-4" },
      { assignmentKey: "dept:dept-rd", modelId: "openai/gpt-3.5" },
      { assignmentKey: "dept:dept-frontend", modelId: "openai/gpt-3.5" },
      { assignmentKey: "u_001", modelId: "openai/gpt-4" },
      { assignmentKey: "u_001", modelId: "openai/gpt-3.5" },
    ]);

    mockSelect.mockReturnValueOnce(providersRead).mockReturnValueOnce(userModelsRead).mockReturnValueOnce(chain([]));

    const { listAvailableModelsForUser } = await import("../admin-providers-reader");
    const models = await listAvailableModelsForUser("u_001", undefined, "dept-frontend");

    expect(models.map((m) => m.id)).toEqual(["openai/gpt-3.5"]);
  });

  it("parent=AB child=CD user any → empty", async () => {
    const providersRead = chain([OPENAI_PROVIDER]);
    const userModelsRead = chain([
      { assignmentKey: "dept:dept-rd", modelId: "openai/gpt-4" },
      { assignmentKey: "dept:dept-rd", modelId: "openai/gpt-3.5" },
      { assignmentKey: "dept:dept-frontend", modelId: "openai/gpt-4" },
      { assignmentKey: "u_001", modelId: "openai/gpt-3.5" },
    ]);

    mockSelect.mockReturnValueOnce(providersRead).mockReturnValueOnce(userModelsRead).mockReturnValueOnce(chain([]));

    const { listAvailableModelsForUser } = await import("../admin-providers-reader");
    const models = await listAvailableModelsForUser("u_001", undefined, "dept-frontend");

    expect(models).toEqual([]);
  });

  it("no assignments anywhere → all enabled models", async () => {
    const providersRead = chain([OPENAI_PROVIDER]);
    const userModelsRead = chain([]);

    mockSelect.mockReturnValueOnce(providersRead).mockReturnValueOnce(userModelsRead).mockReturnValueOnce(chain([]));

    const { listAvailableModelsForUser } = await import("../admin-providers-reader");
    const models = await listAvailableModelsForUser("u_new");

    expect(models.map((m) => m.id).sort()).toEqual(["openai/gpt-3.5", "openai/gpt-4"]);
  });

  it("shows a virtual model only when every target is visible", async () => {
    const providersRead = chain([OPENAI_PROVIDER]);
    const userModelsRead = chain([]);
    const virtualRead = chain([
      {
        name: "team-default",
        displayName: "团队默认",
        enabled: true,
        targets: [{ model: "gpt-4" }, { model: "openai/gpt-3.5" }],
      },
      {
        name: "partial",
        displayName: "缺目标",
        enabled: true,
        targets: [{ model: "gpt-4" }, { model: "missing-model" }],
      },
      { name: "retired", displayName: "已停用", enabled: false, targets: [{ model: "gpt-4" }] },
    ]);
    mockSelect
      .mockReturnValueOnce(providersRead)
      .mockReturnValueOnce(userModelsRead)
      .mockReturnValueOnce(virtualRead);

    const { listAvailableModelsForUser } = await import("../admin-providers-reader");
    const models = await listAvailableModelsForUser("u_new");
    const ids = models.map((m) => m.id);

    expect(ids).toContain("team-default");
    expect(ids).not.toContain("partial");
    expect(ids).not.toContain("retired");
    expect(models.find((m) => m.id === "team-default")).toEqual(
      expect.objectContaining({ model: "team-default", label: "团队默认", provider: "virtual" }),
    );
  });

  it("hides a virtual model when a prefixed target is outside the visible set", async () => {
    const providersRead = chain([OPENAI_PROVIDER]);
    const userModelsRead = chain([
      { assignmentKey: "u_001", modelId: "openai/gpt-4" },
    ]);
    const virtualRead = chain([
      { name: "only-gpt4", displayName: "只用四", enabled: true, targets: [{ model: "openai/gpt-4" }] },
      { name: "needs-3-5", displayName: "还要三点五", enabled: true, targets: [{ model: "gpt-3.5" }] },
    ]);
    mockSelect
      .mockReturnValueOnce(providersRead)
      .mockReturnValueOnce(userModelsRead)
      .mockReturnValueOnce(virtualRead);

    const { listAvailableModelsForUser } = await import("../admin-providers-reader");
    const ids = (await listAvailableModelsForUser("u_001")).map((m) => m.id);

    expect(ids).toContain("only-gpt4");
    expect(ids).not.toContain("needs-3-5");
  });

  it("两同级队列有效集与默认隔离", async () => {
    const provider = {
      ...OPENAI_PROVIDER,
      providerId: "p",
      models: [
        { name: "new", label: "New", enabled: true },
        { name: "old", label: "Old", enabled: true },
      ],
    };
    const userModelsRead = () =>
      chain([
        { assignmentKey: "dept:dept-a", modelId: "p/new" },
        { assignmentKey: "dept:dept-b", modelId: "p/old" },
      ]);
    // 每次 listAvailableModelsForUser 依次读 providers -> userModels -> virtualModels;
    // readDeptDefaultModelForUser 先重跑 list 再读 defaults 表 (共 3+1 次 select).
    mockSelect
      .mockReturnValueOnce(chain([provider]))
      .mockReturnValueOnce(userModelsRead())
      .mockReturnValueOnce(chain([]))
      .mockReturnValueOnce(chain([provider]))
      .mockReturnValueOnce(userModelsRead())
      .mockReturnValueOnce(chain([]))
      .mockReturnValueOnce(chain([{ assignmentKey: "dept:dept-a", modelId: "p/new" }]))
      .mockReturnValueOnce(chain([provider]))
      .mockReturnValueOnce(userModelsRead())
      .mockReturnValueOnce(chain([]))
      .mockReturnValueOnce(chain([provider]))
      .mockReturnValueOnce(userModelsRead())
      .mockReturnValueOnce(chain([]))
      .mockReturnValueOnce(chain([{ assignmentKey: "dept:dept-b", modelId: "p/old" }]));

    const { listAvailableModelsForUser, readDeptDefaultModelForUser } = await import(
      "../admin-providers-reader"
    );
    const aModels = await listAvailableModelsForUser("u-a", undefined, "dept-a");
    const aDefault = await readDeptDefaultModelForUser("u-a", undefined, "dept-a");
    const bModels = await listAvailableModelsForUser("u-b", undefined, "dept-b");
    const bDefault = await readDeptDefaultModelForUser("u-b", undefined, "dept-b");

    expect(aModels.map((m) => m.id)).toEqual(["p/new"]);
    expect(aDefault).toBe("p/new");
    expect(bModels.map((m) => m.id)).toEqual(["p/old"]);
    expect(bDefault).toBe("p/old");
  });

  it("虚拟模型任一目标不可见时整体隐藏", async () => {
    const providersRead = chain([OPENAI_PROVIDER]);
    const userModelsRead = chain([
      { assignmentKey: "u_001", modelId: "openai/gpt-4" },
    ]);
    const virtualRead = chain([
      { name: "only-gpt4", displayName: "只用四", enabled: true, targets: [{ model: "openai/gpt-4" }] },
      { name: "needs-3-5", displayName: "还要三点五", enabled: true, targets: [{ model: "gpt-3.5" }] },
    ]);
    mockSelect
      .mockReturnValueOnce(providersRead)
      .mockReturnValueOnce(userModelsRead)
      .mockReturnValueOnce(virtualRead);

    const { listAvailableModelsForUser } = await import("../admin-providers-reader");
    const ids = (await listAvailableModelsForUser("u_001")).map((m) => m.id);

    expect(ids).toContain("only-gpt4");
    expect(ids).not.toContain("needs-3-5");
  });

  it("includes private-cloud provider models by id", async () => {
    const privateProvider = {
      providerId: "onprem",
      displayName: "OnPrem",
      baseUrl: "http://10.0.0.8:8000/v1",
      apiKeyCipher: "",
      enabled: true,
      isDefault: false,
      route: "private-cloud",
      models: [
        { name: "llama-private-8b", label: "Llama Private 8B", enabled: true },
        { name: "llama-private-70b", label: "Llama Private 70B", enabled: true },
        { name: "llama-private-off", label: "Llama Private Off", enabled: false },
      ],
    };
    const providersRead = chain([privateProvider]);
    const userModelsRead = chain([]);
    const virtualRead = chain([]);
    mockSelect
      .mockReturnValueOnce(providersRead)
      .mockReturnValueOnce(userModelsRead)
      .mockReturnValueOnce(virtualRead);

    const { listAvailableModelsForUser } = await import("../admin-providers-reader");
    const models = await listAvailableModelsForUser("u_new");

    expect(models.map((m) => m.id).sort()).toEqual(["onprem/llama-private-70b", "onprem/llama-private-8b"]);
    expect(models.find((m) => m.id === "onprem/llama-private-8b")).toEqual(
      expect.objectContaining({ provider: "onprem", model: "llama-private-8b" }),
    );
  });
});
