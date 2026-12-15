import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const createSkill = vi.fn();
const requireAdminScope = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScope(...args),
}));
vi.mock("../../../../../lib/capability-packs-store", () => ({
  createSkill: (...args: unknown[]) => createSkill(...args),
  listSkills: vi.fn(async () => []),
}));

import { POST } from "../route";

function request(body: unknown): Request {
  return new Request("https://admin.example.com/api/admin/skills", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

describe("POST /api/admin/skills (layer R: routing/mapping only)", () => {
  beforeEach(() => {
    createSkill.mockReset();
    requireAdminScope.mockReset();
    requireAdminScope.mockResolvedValue({
      ok: true,
      session: { tenantId: "tenant_1", userId: "u_1", email: "admin@example.com" },
    });
    createSkill.mockResolvedValue({ id: "sk_1", slug: "demo-skill", shelfStatus: "draft" });
  });

  it("requires slug before calling the business function", async () => {
    const res = await POST(request({ displayName: "No slug" }));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "40000" });
    expect(createSkill).not.toHaveBeenCalled();
  });

  it("passes the request body through transparently (route adds no defaults)", async () => {
    const res = await POST(
      request({
        slug: "  demo-skill  ",
        displayName: "Demo",
        version: "1.2.3",
        bundleUri: "s3://bucket/demo.tgz",
        bundleDigest: "abc123",
      }),
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      code: "00000",
      data: { skill: { id: "sk_1", slug: "demo-skill", shelfStatus: "draft" } },
    });
    expect(createSkill).toHaveBeenCalledTimes(1);
    expect(createSkill.mock.calls[0]![0]).toMatchObject({
      slug: "demo-skill",
      displayName: "Demo",
      version: "1.2.3",
      bundleUri: "s3://bucket/demo.tgz",
      bundleDigest: "abc123",
    });
  });

  it("leaves omitted fields undefined for the store layer to default", async () => {
    const res = await POST(request({ slug: "only-slug" }));
    expect(res.status).toBe(200);
    expect(createSkill).toHaveBeenCalledTimes(1);
    const arg = createSkill.mock.calls[0]![0] as Record<string, unknown>;
    expect(arg.slug).toBe("only-slug");
    expect(arg.displayName).toBeUndefined();
    expect(arg.version).toBeUndefined();
    expect(arg.status).toBeUndefined();
  });

  it("never calls the business function without the required scope", async () => {
    requireAdminScope.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "40101", message: "unauthorized" } },
        { status: 401 },
      ),
    });
    const res = await POST(request({ slug: "demo-skill" }));
    expect(res.status).toBe(401);
    expect(createSkill).not.toHaveBeenCalled();
  });

  it("maps a business failure to 40000", async () => {
    createSkill.mockRejectedValue(new Error("db down"));
    const res = await POST(request({ slug: "demo-skill" }));
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "40000", message: "db down" });
    expect(createSkill).toHaveBeenCalledTimes(1);
  });
});
