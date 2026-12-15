import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const mocks = vi.hoisted(() => ({
  requireAdminScope: vi.fn(),
  queryMetering: vi.fn(),
}));

vi.mock("../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => mocks.requireAdminScope(...args),
}));

vi.mock("../../../../../lib/metering-service", () => ({
  queryMetering: (...args: unknown[]) => mocks.queryMetering(...args),
}));

describe("metering query route (ED108)", () => {
  beforeEach(() => {
    mocks.requireAdminScope.mockReset();
    mocks.queryMetering.mockReset();
    mocks.requireAdminScope.mockResolvedValue({
      ok: true,
      session: { email: "admin@example.com", userId: "admin-user", tenantId: "tenant-a" },
    });
    // 与 features/metering/src/api/metering.ts 的 MeteringApi.query 真实返回一致：
    // { code: "00000", message: "ok", data: { rows } }，不是裸 rows。
    mocks.queryMetering.mockResolvedValue({
      code: "00000",
      message: "ok",
      data: {
        rows: [
          {
            dims: { company: "o1" },
            input_tokens: 150,
            output_tokens: 0,
            total_tokens: 150,
            cached_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            cost_usd: 15,
          },
        ],
      },
    });
  });

  it("POST forwards company grouping to queryMetering", async () => {
    const { POST } = await import("../route");
    const response = await POST(
      new Request("https://admin.example.com/api/metering/query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          dept_id: [],
          user_id: [],
          api_token_id: [],
          provider: [],
          model: [],
          start: "2026-10-01T00:00:00.000Z",
          end: "2026-10-31T23:59:59.999Z",
          group_by: ["company"],
        }),
      }),
    );

    expect(response.status).toBe(200);
    expect(mocks.queryMetering).toHaveBeenCalledTimes(1);
    expect(mocks.queryMetering.mock.calls[0]?.[0]).toMatchObject({
      start: "2026-10-01T00:00:00.000Z",
      end: "2026-10-31T23:59:59.999Z",
      group_by: ["company"],
    });
    await expect(response.json()).resolves.toEqual({
      code: "00000",
      message: "ok",
      data: {
        rows: [
          {
            dims: { company: "o1" },
            input_tokens: 150,
            output_tokens: 0,
            total_tokens: 150,
            cached_tokens: 0,
            cache_read_input_tokens: 0,
            cache_creation_input_tokens: 0,
            cost_usd: 15,
          },
        ],
      },
    });
    expect(NextResponse).toBeDefined();
  });

  it("POST surfaces company query failure as 500 instead of an empty success", async () => {
    // 服务端公司查询失败为固定安全文案（不带原始数据库异常），路由原样透传该固定错误。
    mocks.queryMetering.mockRejectedValue(new Error("metering company query unavailable"));
    const { POST } = await import("../route");
    const response = await POST(
      new Request("https://admin.example.com/api/metering/query", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          start: "2026-10-01T00:00:00.000Z",
          end: "2026-10-31T23:59:59.999Z",
          group_by: ["company"],
        }),
      }),
    );

    expect(response.status).toBe(500);
    await expect(response.json()).resolves.toMatchObject({
      code: "50001",
      message: "metering company query unavailable",
    });
  });
});
