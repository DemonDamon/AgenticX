import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  SkillVersionConflictError as MockSkillVersionConflictError,
  SkillVersionError as MockSkillVersionError,
  SkillVersionPlatformCopyBlockedError as MockSkillVersionPlatformCopyBlockedError,
} from "../../../../../../../lib/skill-versions-store";
import { GET } from "../route";
import { POST } from "../rollback/route";

// ED-091 layer R: route mapping only (mocked store + session, per 090 convention).
// This proves request/response/error mapping, never a real pointer switch.

const listSkillVersions = vi.fn();
const rollbackSkillVersion = vi.fn();
const requireAdminScope = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("../../../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScope(...args),
}));
vi.mock("../../../../../../../lib/skill-versions-store", () => ({
  listSkillVersions: (...args: unknown[]) => listSkillVersions(...args),
  rollbackSkillVersion: (...args: unknown[]) => rollbackSkillVersion(...args),
  SkillVersionError: class SkillVersionError extends Error {
    override name = "SkillVersionError";
    currentVersion?: string;
    expectedVersion?: string;
    constructor(
      message: string,
      options: { currentVersion?: string; expectedVersion?: string } = {},
    ) {
      super(message);
      this.currentVersion = options.currentVersion;
      this.expectedVersion = options.expectedVersion;
    }
  },
  SkillVersionConflictError: class SkillVersionConflictError extends Error {
    override name = "SkillVersionConflictError";
    currentVersion?: string;
    expectedVersion?: string;
    constructor(
      message: string,
      options: { currentVersion?: string; expectedVersion?: string } = {},
    ) {
      super(message);
      this.currentVersion = options.currentVersion;
      this.expectedVersion = options.expectedVersion;
    }
  },
  SkillVersionPlatformCopyBlockedError: class SkillVersionPlatformCopyBlockedError extends Error {
    override name = "SkillVersionPlatformCopyBlockedError";
  },
}));

const params = Promise.resolve({ id: "sk_1" });

function rollbackRequest(body: unknown): Request {
  return new Request("https://admin.example.com/api/admin/skills/sk_1/versions/rollback", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
}

const record = {
  id: "ver100",
  skillId: "sk_1",
  tenantId: "tenant_1",
  version: "1.0.0",
  shelfStatus: "published",
  scanVerdict: "safe",
};

describe("GET /api/admin/skills/:id/versions (layer R)", () => {
  beforeEach(() => {
    listSkillVersions.mockReset();
    rollbackSkillVersion.mockReset();
    requireAdminScope.mockReset();
    requireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "tenant_1", userId: "u_1", email: "admin@example.com" },
    });
    listSkillVersions.mockResolvedValue([record]);
  });

  it("calls the store once with the route id and returns the history", async () => {
    const res = await GET(new Request("https://admin.example.com/api/admin/skills/sk_1/versions"), {
      params,
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      code: "00000",
      data: { skillId: "sk_1", versions: [record] },
    });
    expect(listSkillVersions).toHaveBeenCalledTimes(1);
    expect(listSkillVersions).toHaveBeenCalledWith("sk_1");
    expect(requireAdminScope).toHaveBeenCalledWith(["provider:read"]);
  });

  it("maps a missing skill to 40400", async () => {
    listSkillVersions.mockRejectedValue(new Error("skill not found"));
    const res = await GET(new Request("https://admin.example.com/api/admin/skills/sk_1/versions"), {
      params,
    });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ code: "40400" });
  });

  it("never calls the store without the required scope", async () => {
    requireAdminScope.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "40101", message: "unauthorized" } },
        { status: 401 },
      ),
    });
    const res = await GET(new Request("https://admin.example.com/api/admin/skills/sk_1/versions"), {
      params,
    });
    expect(res.status).toBe(401);
    expect(listSkillVersions).not.toHaveBeenCalled();
  });
});

describe("POST /api/admin/skills/:id/versions/rollback (layer R)", () => {
  beforeEach(() => {
    listSkillVersions.mockReset();
    rollbackSkillVersion.mockReset();
    requireAdminScope.mockReset();
    requireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "tenant_1", userId: "u_1", email: "admin@example.com" },
    });
    rollbackSkillVersion.mockResolvedValue({
      record,
      previousCurrentVersion: "1.2.3",
      currentVersionId: "ver100",
    });
  });

  it("forwards target/expected versions once and returns the switched record", async () => {
    const res = await POST(
      rollbackRequest({ targetVersion: "1.0.0", expectedCurrentVersion: "1.2.3" }),
      { params },
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      code: "00000",
      data: {
        record,
        previousCurrentVersion: "1.2.3",
        currentVersionId: "ver100",
      },
    });
    expect(rollbackSkillVersion).toHaveBeenCalledTimes(1);
    expect(rollbackSkillVersion).toHaveBeenCalledWith("sk_1", {
      targetVersion: "1.0.0",
      expectedCurrentVersion: "1.2.3",
    });
    expect(requireAdminScope).toHaveBeenCalledWith(["provider:update"]);
  });

  it("rejects a missing targetVersion without calling the store", async () => {
    const res = await POST(rollbackRequest({ expectedCurrentVersion: "1.2.3" }), { params });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "40000" });
    expect(rollbackSkillVersion).not.toHaveBeenCalled();
  });

  it("maps an optimistic conflict to 40900 with the actual current version", async () => {
    rollbackSkillVersion.mockRejectedValue(
      new MockSkillVersionConflictError("skill version conflict", {
        currentVersion: "1.2.3",
        expectedVersion: "1.1.0",
      }),
    );
    const res = await POST(
      rollbackRequest({ targetVersion: "1.0.0", expectedCurrentVersion: "1.1.0" }),
      { params },
    );
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({
      code: "40900",
      data: { currentVersion: "1.2.3", expectedVersion: "1.1.0" },
    });
    expect(rollbackSkillVersion).toHaveBeenCalledTimes(1);
  });

  it("maps an ineligible target to 40000", async () => {
    rollbackSkillVersion.mockRejectedValue(
      new MockSkillVersionError("rollback target version 1.1.0 must be published (got draft)"),
    );
    const res = await POST(rollbackRequest({ targetVersion: "1.1.0" }), { params });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "40000" });
    expect(rollbackSkillVersion).toHaveBeenCalledTimes(1);
  });

  it("maps a platform/copy skill to a blocked 40300", async () => {
    rollbackSkillVersion.mockRejectedValue(
      new MockSkillVersionPlatformCopyBlockedError(
        "blocked: platform/install-copy skills cannot roll back tenant skill versions (unsupported)",
      ),
    );
    const res = await POST(rollbackRequest({ targetVersion: "1.0.0" }), { params });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { code: string; message: string };
    expect(body).toMatchObject({ code: "40300" });
    expect(body.message).toMatch(/blocked|unsupported/i);
  });

  it("maps a missing skill to 40400 and never calls the store without scope", async () => {
    rollbackSkillVersion.mockRejectedValue(new Error("skill not found"));
    const res = await POST(rollbackRequest({ targetVersion: "1.0.0" }), { params });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ code: "40400" });

    rollbackSkillVersion.mockReset();
    requireAdminScope.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "40101", message: "unauthorized" } },
        { status: 401 },
      ),
    });
    const denied = await POST(rollbackRequest({ targetVersion: "1.0.0" }), { params });
    expect(denied.status).toBe(401);
    expect(rollbackSkillVersion).not.toHaveBeenCalled();
  });
});
