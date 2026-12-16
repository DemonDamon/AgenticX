import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-088: organization-sync preview/apply routes pinned at the routing
// layer. Store collaborators are in-memory doubles; preview-must-not-write
// is asserted here by the apply double never being called (the store-level
// zero-write guarantee is covered in iam-core organization-sync-store).
const mockRequireAdminScope = vi.fn();
const mockPreview = vi.fn();
const mockApply = vi.fn();

vi.mock("../../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => mockRequireAdminScope(...args),
}));

vi.mock("@agenticx/iam-core", () => ({
  previewOrganizationSync: (...args: unknown[]) => mockPreview(...args),
  applyOrganizationSync: (...args: unknown[]) => mockApply(...args),
}));

import { POST as previewPOST } from "../preview/route";
import { POST as applyPOST } from "../apply/route";

function postTo(handler: (req: Request) => Promise<Response>, url: string, body: unknown) {
  return handler(
    new Request(url, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  );
}

const SNAPSHOT = {
  source: "feishu-snapshot",
  departments: [{ externalId: "ext-rd", name: "研发中心", parentExternalId: "ext-root" }],
  users: [
    { externalId: "ext-bob", email: "bob@example.com", displayName: "Bob", deptExternalId: "ext-rd" },
  ],
};

const PLAN = {
  summary: {
    departmentsCreated: 0,
    departmentsUpdated: 1,
    departmentsDisabled: 0,
    usersCreated: 1,
    usersUpdated: 0,
    usersDisabled: 0,
    mappingsWritten: 2,
    conflicts: 0,
    skippedUnmappedDepartments: 0,
    skippedUnmappedUsers: 0,
  },
  operations: [
    { kind: "department", action: "update", externalId: "ext-rd", localId: "d-rd", changes: {} },
  ],
  mappingWrites: [],
  conflicts: [],
};

describe("admin organization-sync routes", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockRequireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "t1", userId: "u1", email: "admin@example.com" },
      scopes: ["user:create"],
    });
    mockPreview.mockResolvedValue(PLAN);
    mockApply.mockResolvedValue({ runId: "run-1", summary: PLAN.summary, plan: PLAN, preimage: [] });
  });

  it("preview returns the plan and never calls apply (zero writes at routing layer)", async () => {
    const res = await postTo(previewPOST, "http://localhost/api/admin/iam/organization-sync/preview", SNAPSHOT);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.code).toBe("00000");
    expect(body.data.summary).toMatchObject({ departmentsUpdated: 1, usersCreated: 1 });
    expect(body.data.operations).toHaveLength(1);
    expect(mockPreview).toHaveBeenCalledTimes(1);
    expect(mockPreview.mock.calls[0]![0]).toBe("t1");
    expect(mockApply).not.toHaveBeenCalled();

    const parsedSnapshot = mockPreview.mock.calls[0]![1];
    expect(parsedSnapshot.departments).toEqual(SNAPSHOT.departments);
    expect(parsedSnapshot.users[0].phone).toBeUndefined();
  });

  it("preview rejects invalid snapshot rows without touching the store", async () => {
    const res = await postTo(previewPOST, "http://localhost/api/admin/iam/organization-sync/preview", {
      departments: [{ externalId: "", name: "X", parentExternalId: null }],
      users: [{ externalId: "ext-bad", email: "not-an-email", displayName: "Bad", deptExternalId: null }],
    });
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.code).toBe("40000");
    expect(body.data.failures).toEqual([
      { kind: "department", index: 0, reason: "invalid externalId or name" },
      { kind: "user", index: 0, reason: "invalid externalId, email or displayName" },
    ]);
    expect(mockPreview).not.toHaveBeenCalled();
    expect(mockApply).not.toHaveBeenCalled();
  });

  it("apply returns run id + counts and forwards the tenant-admin actor", async () => {
    const res = await postTo(applyPOST, "http://localhost/api/admin/iam/organization-sync/apply", SNAPSHOT);
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.code).toBe("00000");
    expect(body.data.runId).toBe("run-1");
    expect(body.data.summary).toMatchObject({ departmentsUpdated: 1, usersCreated: 1 });
    expect(mockApply).toHaveBeenCalledTimes(1);
    expect(mockPreview).not.toHaveBeenCalled();
    const [tenantId, , input] = mockApply.mock.calls[0]!;
    expect(tenantId).toBe("t1");
    expect(input.actor).toEqual({
      kind: "user",
      tenantId: "t1",
      userId: "u1",
      scopes: ["user:create"],
    });
    expect(input.source).toBe("feishu-snapshot");
  });

  it("apply surfaces store errors (e.g. no organization) as 40000", async () => {
    mockApply.mockRejectedValue(new Error("no organization for tenant"));
    const res = await postTo(applyPOST, "http://localhost/api/admin/iam/organization-sync/apply", SNAPSHOT);
    const body = await res.json();

    expect(res.status).toBe(400);
    expect(body.code).toBe("40000");
    expect(body.message).toContain("no organization for tenant");
  });

  it("non-admin is refused on both endpoints and the store is never called", async () => {
    mockRequireAdminScope.mockResolvedValue({
      ok: false,
      response: NextResponse.json({ code: "40300", message: "forbidden" }, { status: 403 }),
    });

    const previewRes = await postTo(previewPOST, "http://localhost/api/admin/iam/organization-sync/preview", SNAPSHOT);
    expect(previewRes.status).toBe(403);
    const applyRes = await postTo(applyPOST, "http://localhost/api/admin/iam/organization-sync/apply", SNAPSHOT);
    expect(applyRes.status).toBe(403);

    expect(mockPreview).not.toHaveBeenCalled();
    expect(mockApply).not.toHaveBeenCalled();
    expect(mockRequireAdminScope).toHaveBeenCalledWith(["user:create"]);
  });
});
