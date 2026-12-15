import { NextResponse } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DELETE as revokeGrant, POST as grantPost } from "../[id]/grants/route";
import { GET, POST } from "../route";

const requireAdminScopeMock = vi.fn();
const listCatalogItemsMock = vi.fn();
const createCatalogItemMock = vi.fn();
const grantCatalogToTenantMock = vi.fn();
const revokeCatalogFromTenantMock = vi.fn();

vi.mock("server-only", () => ({}));

vi.mock("../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => requireAdminScopeMock(...args),
}));

vi.mock("../../../../../lib/platform-catalog-store", () => ({
  listCatalogItems: (...args: unknown[]) => listCatalogItemsMock(...args),
  createCatalogItem: (...args: unknown[]) => createCatalogItemMock(...args),
  grantCatalogToTenant: (...args: unknown[]) => grantCatalogToTenantMock(...args),
  revokeCatalogFromTenant: (...args: unknown[]) => revokeCatalogFromTenantMock(...args),
}));

const TENANT_ID = "01TENANTAAAAAAAAAAAAAAAAAA";
const GRANT_RESULT = {
  grant: { id: "grant1", catalogItemId: "cat1", tenantId: TENANT_ID, status: "granted" },
  skillId: "sk1",
};

function request(body: unknown): Request {
  return new Request("http://localhost", {
    method: "POST",
    body: JSON.stringify(body),
  });
}

describe("admin platform-catalog routes", () => {
  beforeEach(() => {
    requireAdminScopeMock.mockReset();
    listCatalogItemsMock.mockReset();
    createCatalogItemMock.mockReset();
    grantCatalogToTenantMock.mockReset();
    revokeCatalogFromTenantMock.mockReset();
    requireAdminScopeMock.mockResolvedValue({ ok: true, session: { tenantId: "tenant_1" } });
    listCatalogItemsMock.mockResolvedValue([{ id: "cat1", slug: "s1" }]);
    createCatalogItemMock.mockImplementation(async (input: { slug: string }) => ({
      id: "cat1",
      ...input,
    }));
    grantCatalogToTenantMock.mockResolvedValue(GRANT_RESULT);
    revokeCatalogFromTenantMock.mockResolvedValue({
      id: "grant1",
      status: "revoked",
      revokePolicy: "retain_stop_updates",
    });
  });

  it("lists catalog items", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: { items: unknown[] } };
    expect(body.data.items).toEqual([{ id: "cat1", slug: "s1" }]);
    expect(requireAdminScopeMock).toHaveBeenCalledTimes(1);
    expect(requireAdminScopeMock).toHaveBeenCalledWith(["provider:read"]);
    expect(listCatalogItemsMock).toHaveBeenCalledTimes(1);
  });

  it("never lists catalog items without the required scope", async () => {
    requireAdminScopeMock.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "40101", message: "unauthorized" } },
        { status: 401 },
      ),
    });
    const res = await GET();
    expect(res.status).toBe(401);
    expect(listCatalogItemsMock).not.toHaveBeenCalled();
  });

  it("creates catalog item", async () => {
    const res = await POST(request({ slug: "demo" }));
    expect(res.status).toBe(200);
    expect(createCatalogItemMock).toHaveBeenCalledTimes(1);
    expect(createCatalogItemMock).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "demo" }),
    );
  });

  it("grants to tenant", async () => {
    const res = await grantPost(request({ tenantId: TENANT_ID }), {
      params: Promise.resolve({ id: "cat1" }),
    });
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({ code: "00000", data: GRANT_RESULT });
    expect(requireAdminScopeMock).toHaveBeenCalledWith(["provider:update"]);
    expect(grantCatalogToTenantMock).toHaveBeenCalledTimes(1);
    expect(grantCatalogToTenantMock).toHaveBeenCalledWith("cat1", TENANT_ID);
  });

  it("rejects a grant without tenantId before calling the store", async () => {
    const res = await grantPost(request({}), {
      params: Promise.resolve({ id: "cat1" }),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "40000" });
    expect(grantCatalogToTenantMock).not.toHaveBeenCalled();
  });

  it("maps a missing catalog item to 40400", async () => {
    grantCatalogToTenantMock.mockRejectedValue(new Error("catalog item not found"));
    const res = await grantPost(request({ tenantId: TENANT_ID }), {
      params: Promise.resolve({ id: "missing" }),
    });
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ code: "40400" });
    expect(grantCatalogToTenantMock).toHaveBeenCalledTimes(1);
    expect(grantCatalogToTenantMock).toHaveBeenCalledWith("missing", TENANT_ID);
  });

  it("maps an unpublished catalog item to 40000", async () => {
    grantCatalogToTenantMock.mockRejectedValue(
      new Error("catalog item must be published before grant"),
    );
    const res = await grantPost(request({ tenantId: TENANT_ID }), {
      params: Promise.resolve({ id: "cat1" }),
    });
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "40000" });
    expect(grantCatalogToTenantMock).toHaveBeenCalledTimes(1);
    expect(grantCatalogToTenantMock).toHaveBeenCalledWith("cat1", TENANT_ID);
  });

  it("never grants without the required scope", async () => {
    requireAdminScopeMock.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "40101", message: "unauthorized" } },
        { status: 401 },
      ),
    });
    const res = await grantPost(request({ tenantId: TENANT_ID }), {
      params: Promise.resolve({ id: "cat1" }),
    });
    expect(res.status).toBe(401);
    expect(grantCatalogToTenantMock).not.toHaveBeenCalled();
  });

  it("revokes with default retain policy", async () => {
    const res = await revokeGrant(
      new Request("http://localhost", {
        method: "DELETE",
        body: JSON.stringify({ tenantId: TENANT_ID }),
      }),
      { params: Promise.resolve({ id: "cat1" }) },
    );
    expect(res.status).toBe(200);
    await expect(res.json()).resolves.toMatchObject({
      code: "00000",
      data: {
        grant: { id: "grant1", status: "revoked", revokePolicy: "retain_stop_updates" },
      },
    });
    expect(revokeCatalogFromTenantMock).toHaveBeenCalledTimes(1);
    expect(revokeCatalogFromTenantMock).toHaveBeenCalledWith(
      "cat1",
      TENANT_ID,
      "retain_stop_updates",
    );
  });

  it("passes the strip_bootstrap revoke policy through verbatim", async () => {
    revokeCatalogFromTenantMock.mockResolvedValue({
      id: "grant1",
      status: "revoked",
      revokePolicy: "strip_bootstrap",
    });
    const res = await revokeGrant(
      new Request("http://localhost", {
        method: "DELETE",
        body: JSON.stringify({ tenantId: TENANT_ID, policy: "strip_bootstrap" }),
      }),
      { params: Promise.resolve({ id: "cat1" }) },
    );
    expect(res.status).toBe(200);
    expect(revokeCatalogFromTenantMock).toHaveBeenCalledTimes(1);
    expect(revokeCatalogFromTenantMock).toHaveBeenCalledWith(
      "cat1",
      TENANT_ID,
      "strip_bootstrap",
    );
  });

  it("maps an unknown revoke policy back to the default", async () => {
    const res = await revokeGrant(
      new Request("http://localhost", {
        method: "DELETE",
        body: JSON.stringify({ tenantId: TENANT_ID, policy: "something_else" }),
      }),
      { params: Promise.resolve({ id: "cat1" }) },
    );
    expect(res.status).toBe(200);
    expect(revokeCatalogFromTenantMock).toHaveBeenCalledTimes(1);
    expect(revokeCatalogFromTenantMock).toHaveBeenCalledWith(
      "cat1",
      TENANT_ID,
      "retain_stop_updates",
    );
  });

  it("maps an absent active grant to 40400", async () => {
    revokeCatalogFromTenantMock.mockRejectedValue(new Error("active grant not found"));
    const res = await revokeGrant(
      new Request("http://localhost", {
        method: "DELETE",
        body: JSON.stringify({ tenantId: TENANT_ID }),
      }),
      { params: Promise.resolve({ id: "cat1" }) },
    );
    expect(res.status).toBe(404);
    await expect(res.json()).resolves.toMatchObject({ code: "40400" });
    expect(revokeCatalogFromTenantMock).toHaveBeenCalledTimes(1);
    expect(revokeCatalogFromTenantMock).toHaveBeenCalledWith(
      "cat1",
      TENANT_ID,
      "retain_stop_updates",
    );
  });

  it("never revokes without the required scope", async () => {
    requireAdminScopeMock.mockResolvedValue({
      ok: false,
      response: NextResponse.json(
        { error: { code: "40101", message: "unauthorized" } },
        { status: 401 },
      ),
    });
    const res = await revokeGrant(
      new Request("http://localhost", {
        method: "DELETE",
        body: JSON.stringify({ tenantId: TENANT_ID }),
      }),
      { params: Promise.resolve({ id: "cat1" }) },
    );
    expect(res.status).toBe(401);
    expect(revokeCatalogFromTenantMock).not.toHaveBeenCalled();
  });

  it("rejects a revoke without tenantId before calling the store", async () => {
    const res = await revokeGrant(
      new Request("http://localhost", {
        method: "DELETE",
        body: JSON.stringify({}),
      }),
      { params: Promise.resolve({ id: "cat1" }) },
    );
    expect(res.status).toBe(400);
    await expect(res.json()).resolves.toMatchObject({ code: "40000" });
    expect(revokeCatalogFromTenantMock).not.toHaveBeenCalled();
  });
});
