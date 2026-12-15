import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-101: product bulk-import route pinned at the routing layer only.
// All persistence collaborators are in-memory doubles; resubmission
// assertions cover routing-layer replay, never DB uniqueness.
const mockGetDefaultOrgId = vi.fn();
const mockFindOrCreateDepartmentPath = vi.fn();
const mockUpsert = vi.fn();
const mockTransaction = vi.fn();
const mockHashPassword = vi.fn(async (plain: string) => `hash:${plain}`);

vi.mock("../../../../../../lib/admin-auth", () => ({
  requireAdminScope: vi.fn(async () => ({
    ok: true,
    session: { tenantId: "t1", userId: "u1", scopes: ["user:create"] },
  })),
}));

vi.mock("@agenticx/iam-core", () => ({
  getDefaultOrgId: (...args: unknown[]) => mockGetDefaultOrgId(...args),
  getIamDb: () => ({ transaction: mockTransaction }),
  findOrCreateDepartmentPath: (...args: unknown[]) => mockFindOrCreateDepartmentPath(...args),
  upsertUserByEmailInTx: (...args: unknown[]) => mockUpsert(...args),
}));

vi.mock("@agenticx/auth", () => ({
  hashPassword: (plain: string) => mockHashPassword(plain),
}));

import { POST } from "../route";

const TX = { sentinel: "tx" };

function post(rows: unknown[]) {
  return POST(
    new Request("http://localhost/api/admin/iam/bulk-import", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rows }),
    }),
  );
}

const MIXED_ROWS = [
  { email: "alice@example.com", displayName: "Alice", deptPath: "总部/研发", roleCodes: ["member", "auditor"] },
  { email: "bob@example.com", displayName: "Bob" },
  { email: "not-an-email", displayName: "Bad" },
  { email: "alice@example.com", displayName: "Alice2", status: "disabled" },
];

describe("admin bulk-import route", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDefaultOrgId.mockResolvedValue("org1");
    mockTransaction.mockImplementation(async (cb: (tx: unknown) => Promise<void>) => cb(TX));
    mockFindOrCreateDepartmentPath.mockResolvedValue({ leafDeptId: "dept-rd" });
    mockUpsert.mockResolvedValue({ id: "u-x" });
    mockHashPassword.mockImplementation(async (plain: string) => `hash:${plain}`);
  });

  it("POST imports valid rows and reports invalid rows with snapshots", async () => {
    const res = await post(MIXED_ROWS);
    const body = await res.json();

    expect(body.code).toBe("40002");
    expect(body.data.success).toBe(3);
    expect(body.data.failed).toBe(1);
    expect(body.data.failures).toHaveLength(1);
    expect(body.data.failures[0]).toMatchObject({
      index: 2,
      email: "not-an-email",
      reason: "invalid email or displayName",
      displayName: "Bad",
    });

    expect(mockUpsert).toHaveBeenCalledTimes(3);
    const firstInput = mockUpsert.mock.calls[0][1];
    expect(firstInput.email).toBe("alice@example.com");
    expect(firstInput.deptId).toBe("dept-rd");
    expect(firstInput.roleCodes).toEqual(["member", "auditor"]);
    expect(mockFindOrCreateDepartmentPath).toHaveBeenCalledTimes(1);

    const secondInput = mockUpsert.mock.calls[1][1];
    expect(secondInput.email).toBe("bob@example.com");
    expect(secondInput.deptId).toBeNull();
    expect(secondInput.roleCodes).toEqual(["member"]);

    const thirdInput = mockUpsert.mock.calls[2][1];
    expect(thirdInput.email).toBe("alice@example.com");
    expect(thirdInput.status).toBe("disabled");
  });

  it("POST replays row upserts on resubmission and enforces row limits", async () => {
    const first = await post(MIXED_ROWS);
    expect(first.status).toBe(200);
    const firstBody = await first.json();
    expect(mockUpsert).toHaveBeenCalledTimes(3);

    const second = await post(MIXED_ROWS);
    const secondBody = await second.json();
    // Full business receipt (code/message/success/failed/failures incl.
    // snapshots) is identical across resubmission at the routing layer.
    expect(secondBody).toEqual(firstBody);
    expect(mockUpsert).toHaveBeenCalledTimes(6);
    const pickBusiness = (input: Record<string, unknown>) => ({
      tenantId: input.tenantId,
      email: input.email,
      displayName: input.displayName,
      deptId: input.deptId,
      phone: input.phone,
      employeeNo: input.employeeNo,
      jobTitle: input.jobTitle,
      status: input.status,
      roleCodes: input.roleCodes,
      defaultOrgId: input.defaultOrgId,
    });
    const firstInputs = mockUpsert.mock.calls.slice(0, 3).map((c) => pickBusiness(c[1]));
    const replayInputs = mockUpsert.mock.calls.slice(3, 6).map((c) => pickBusiness(c[1]));
    expect(replayInputs).toEqual(firstInputs);

    const tooMany = Array.from({ length: 5001 }, (_, i) => ({
      email: `u${i}@example.com`,
      displayName: `U${i}`,
    }));
    const limited = await post(tooMany);
    const limitedBody = await limited.json();
    expect(limited.status).toBe(400);
    expect(limitedBody.code).toBe("40000");
    expect(limitedBody.message).toContain("rows exceed limit");
    expect(mockTransaction).toHaveBeenCalledTimes(6);

    mockGetDefaultOrgId.mockResolvedValue(null);
    const noOrg = await post(MIXED_ROWS);
    const noOrgBody = await noOrg.json();
    expect(noOrg.status).toBe(400);
    expect(noOrgBody.code).toBe("40000");
    expect(noOrgBody.message).toContain("no organization for tenant");
  });
});
