import {
  ApprovalRequiredError as RealApprovalRequiredError,
  assertPublishApprovalGate,
  assertScanAllowsPublish,
  ShelfPublishError as RealShelfPublishError,
} from "@agenticx/config";
import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ApprovalRequiredError as MockApprovalRequiredError,
  ShelfPublishError as MockShelfPublishError,
} from "../../../../../../../lib/capability-packs-store";
import { PlatformSkillMetadataReadonlyError as MockPlatformReadonlyError } from "../../../../../../../lib/platform-catalog-store";
import { POST } from "../route";

const publishSkill = vi.fn();
const requireAdminScope = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("../../../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScope(...args),
}));
vi.mock("../../../../../../../lib/capability-packs-store", () => ({
  publishSkill: (...args: unknown[]) => publishSkill(...args),
  ShelfPublishError: class ShelfPublishError extends Error {
    override name = "ShelfPublishError";
  },
  ApprovalRequiredError: class ApprovalRequiredError extends Error {
    override name = "ApprovalRequiredError";
  },
}));
vi.mock("../../../../../../../lib/platform-catalog-store", () => ({
  PlatformSkillMetadataReadonlyError: class PlatformSkillMetadataReadonlyError extends Error {
    override name = "PlatformSkillMetadataReadonlyError";
  },
}));

const params = Promise.resolve({ id: "sk_1" });

function publishRequest(): Request {
  return new Request("https://admin.example.com/api/admin/skills/sk_1/publish", {
    method: "POST",
  });
}

describe("POST /api/admin/skills/:id/publish (layer R: error mapping only)", () => {
  beforeEach(() => {
    publishSkill.mockReset();
    requireAdminScope.mockReset();
    requireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "tenant_1", userId: "u_1", email: "admin@example.com" },
    });
    publishSkill.mockResolvedValue({ id: "sk_1", shelfStatus: "published" });
  });

  it("calls the business function once with the route id and returns its record", async () => {
    const res = await POST(publishRequest(), { params });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      code: "00000",
      data: { skill: { id: "sk_1", shelfStatus: "published" } },
    });
    expect(publishSkill).toHaveBeenCalledTimes(1);
    expect(publishSkill).toHaveBeenCalledWith("sk_1");
    expect(requireAdminScope).toHaveBeenCalledWith(["provider:update"]);
  });

  it("maps a scan/shelf rejection to 40000", async () => {
    publishSkill.mockRejectedValue(new MockShelfPublishError("publish requires a completed security scan"));
    const res = await POST(publishRequest(), { params });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "40000" });
    expect(publishSkill).toHaveBeenCalledTimes(1);
  });

  it("maps a missing approval to 40901", async () => {
    publishSkill.mockRejectedValue(new MockApprovalRequiredError());
    const res = await POST(publishRequest(), { params });
    expect(res.status).toBe(409);
    await expect(res.json()).resolves.toMatchObject({ code: "40901" });
    expect(publishSkill).toHaveBeenCalledTimes(1);
  });

  it("maps a platform-origin rejection to 40300", async () => {
    publishSkill.mockRejectedValue(new MockPlatformReadonlyError("platform skill"));
    const res = await POST(publishRequest(), { params });
    expect(res.status).toBe(403);
    await expect(res.json()).resolves.toMatchObject({ code: "40300" });
    expect(publishSkill).toHaveBeenCalledTimes(1);
  });

  it("never calls the business function without the required scope", async () => {
    requireAdminScope.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "40101", message: "unauthorized" } },
        { status: 401 },
      ),
    });
    const res = await POST(publishRequest(), { params });
    expect(res.status).toBe(401);
    expect(publishSkill).not.toHaveBeenCalled();
  });
});

describe("shelf publish gates (layer P: real pure functions, no preset case)", () => {
  it("allows publishing when no approval preset is configured", () => {
    expect(() =>
      assertPublishApprovalGate({ presetSlug: null, requestStatus: null, consumedAt: null }),
    ).not.toThrow();
  });

  it("blocks pending and consumed approvals, allows approved unconsumed", () => {
    expect(() =>
      assertPublishApprovalGate({
        presetSlug: "enterprise_admin_only",
        requestStatus: "pending",
        consumedAt: null,
      }),
    ).toThrow(RealApprovalRequiredError);
    expect(() =>
      assertPublishApprovalGate({
        presetSlug: "enterprise_admin_only",
        requestStatus: "approved",
        consumedAt: "2026-01-01T00:00:00.000Z",
      }),
    ).toThrow(RealApprovalRequiredError);
    expect(() =>
      assertPublishApprovalGate({
        presetSlug: "enterprise_admin_only",
        requestStatus: "approved",
        consumedAt: null,
      }),
    ).not.toThrow();
  });

  it("blocks unscanned and dangerous verdicts, allows safe and caution", () => {
    expect(() => assertScanAllowsPublish(null)).toThrow(RealShelfPublishError);
    expect(() => assertScanAllowsPublish("dangerous")).toThrow(RealShelfPublishError);
    expect(() => assertScanAllowsPublish("safe")).not.toThrow();
    expect(() => assertScanAllowsPublish("caution")).not.toThrow();
  });
});
