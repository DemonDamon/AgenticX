import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// ED-051：setUserModels 按父级允许集裁剪并返回 prunedModelIds；裁剪后为空则只删不插。
const mockSelect = vi.fn();
const mockDelete = vi.fn();
const mockInsert = vi.fn();
const mockValues = vi.fn();
const mockOnConflictDoNothing = vi.fn();
const mockWhereDelete = vi.fn();

vi.mock("@agenticx/iam-core", () => ({
  resolveDatabaseConfig: () => ({ dialect: "postgresql" }),
  getIamDb: () => ({
    select: mockSelect,
    delete: mockDelete,
    insert: mockInsert,
  }),
  getDepartment: vi.fn(async (_tenantId: string, deptId: string) => ({
    id: deptId,
    name: deptId,
    path: `/${deptId}`,
  })),
  listDepartmentAncestorIds: vi.fn(async (_tenantId: string, deptId: string) => [deptId, "dept-parent"]),
  migrateLegacyUserVisibleModelsIfNeeded: vi.fn().mockResolvedValue({ action: "skipped", count: 0 }),
  resolveRuntimeAdminDir: () => "/tmp",
}));

vi.mock("../model-providers-store", () => ({
  listAllEnabledModelIds: vi.fn(async () => ["a/b", "c/d", "e/f"]),
}));

function selectChain(rows: unknown[]) {
  const where = vi.fn().mockResolvedValue(rows);
  const from = vi.fn().mockReturnValue({ where });
  return { from, where };
}

const PARENT_ASSIGNMENTS = [
  { assignmentKey: "dept:dept-parent", modelId: "a/b" },
  { assignmentKey: "dept:dept-parent", modelId: "c/d" },
];

describe("user-models-store", () => {
  beforeEach(() => {
    vi.resetModules();
    mockSelect.mockReset();
    mockDelete.mockReset();
    mockInsert.mockReset();
    mockWhereDelete.mockReset();
    mockValues.mockReset();
    mockOnConflictDoNothing.mockReset();
    process.env.DEFAULT_TENANT_ID = "01J00000000000000000000001";
    mockSelect.mockImplementation(() => selectChain(PARENT_ASSIGNMENTS));
    mockDelete.mockReturnValue({ where: mockWhereDelete.mockResolvedValue(undefined) });
    mockInsert.mockReturnValue({ values: mockValues });
    mockValues.mockReturnValue({ onConflictDoNothing: mockOnConflictDoNothing.mockResolvedValue(undefined) });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("setUserModels clips to parent allowed and returns pruned ids", async () => {
    const { setUserModels } = await import("../db-stores/postgresql/user-models-store");

    const saved = await setUserModels("u1", ["a/b", "e/f"], "dept-frontend");

    expect(saved.modelIds).toEqual(["a/b"]);
    expect(saved.prunedModelIds).toEqual(["e/f"]);
    expect(mockDelete).toHaveBeenCalled();
    expect(mockInsert).toHaveBeenCalled();
  });

  it("setUserModels with empty saved list skips insert", async () => {
    const { setUserModels } = await import("../db-stores/postgresql/user-models-store");

    const saved = await setUserModels("u1", ["e/f"], "dept-frontend");

    expect(saved.modelIds).toEqual([]);
    expect(saved.prunedModelIds).toEqual(["e/f"]);
    expect(mockDelete).toHaveBeenCalled();
    expect(mockInsert).not.toHaveBeenCalled();
  });
});
