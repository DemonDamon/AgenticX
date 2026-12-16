import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextResponse } from "next/server";

const store = new Map<string, Record<string, unknown>>();

const mocks = vi.hoisted(() => ({
  requireAdminScope: vi.fn(),
  listMaAgentQuotas: vi.fn(),
  upsertMaAgentQuota: vi.fn(),
  deleteMaAgentQuota: vi.fn(),
  getEffectiveMaAgentQuota: vi.fn(),
  queryAgentUsage: vi.fn(),
}));

vi.mock("../../../../../lib/admin-auth", () => ({
  requireAdminScope: (...args: unknown[]) => mocks.requireAdminScope(...args),
}));

// Only queryAgentUsage is replaced; every other metering-service export
// (quota views, CSV builder) keeps its real implementation via actual.
vi.mock("../../../../../lib/metering-service", async () => {
  const actual = await vi.importActual<typeof import("../../../../../lib/metering-service")>(
    "../../../../../lib/metering-service",
  );
  return {
    ...actual,
    queryAgentUsage: (...args: unknown[]) => mocks.queryAgentUsage(...args),
  };
});

vi.mock("@agenticx/iam-core", async () => {
  const actual = await vi.importActual<typeof import("@agenticx/iam-core")>("@agenticx/iam-core");
  return {
    ...actual,
    listMaAgentQuotas: (...args: unknown[]) => mocks.listMaAgentQuotas(...args),
    upsertMaAgentQuota: (...args: unknown[]) => mocks.upsertMaAgentQuota(...args),
    deleteMaAgentQuota: (...args: unknown[]) => mocks.deleteMaAgentQuota(...args),
    getEffectiveMaAgentQuota: (...args: unknown[]) => mocks.getEffectiveMaAgentQuota(...args),
  };
});

const AGENT = "01ARZ3NDEKTSV4RRFFQ69G5FAV";
const USER = "01ARZ3NDEKTSV4RRFFQ69G5FB0";

function allow(scopes: string[]) {
  mocks.requireAdminScope.mockImplementation(async (required: string[]) => {
    if (required.some((scope) => !scopes.includes(scope))) {
      return {
        ok: false as const,
        response: NextResponse.json({ code: "40300", message: "forbidden" }, { status: 403 }),
      };
    }
    return {
      ok: true as const,
      session: { email: "admin@example.com", userId: "admin-user", tenantId: "tenant-a" },
    };
  });
}

describe("agent metering routes", () => {
  beforeEach(() => {
    store.clear();
    mocks.requireAdminScope.mockReset();
    mocks.listMaAgentQuotas.mockReset();
    mocks.upsertMaAgentQuota.mockReset();
    mocks.deleteMaAgentQuota.mockReset();
    mocks.queryAgentUsage.mockReset();
    allow(["metering:read", "metering:manage"]);
    mocks.upsertMaAgentQuota.mockImplementation(async (tenant: string, body: Record<string, unknown>, actor: string) => {
      const { normalizeAgentQuotaInput } = await import("@agenticx/iam-core");
      const input = normalizeAgentQuotaInput(body);
      const subjectKey = input.subject === "default" ? "default" : `user:${input.userId}`;
      const key = `${tenant}|${input.agentId}|${subjectKey}`;
      const existing = store.get(key);
      const now = "2026-10-26T00:00:00.000Z";
      const row = {
        id: (existing?.id as string | undefined) ?? `01ARZ3NDEKTSV4RRFFQ69G5F${store.size.toString(36).padStart(2, "0")}`.slice(0, 26),
        tenantId: tenant,
        agentId: input.agentId,
        subject: input.subject,
        userId: input.userId,
        dailyTokens: input.dailyTokens,
        weeklyTokens: input.weeklyTokens,
        monthlyTokens: input.monthlyTokens,
        createdBy: actor,
        createdAt: (existing?.createdAt as string | undefined) ?? now,
        updatedAt: now,
      };
      store.set(key, row);
      return row;
    });
  });

  it("rejects usage queries without metering:read", async () => {
    allow([]);
    const { POST } = await import("../usage/route");
    const response = await POST(
      new Request("https://admin.example.com/api/metering/agents/usage", {
        method: "POST",
        body: JSON.stringify({ group_by: ["agent"] }),
      }),
    );
    expect(response.status).toBe(403);
  });

  it("rejects an unknown group", async () => {
    const { POST } = await import("../usage/route");
    const response = await POST(
      new Request("https://admin.example.com/api/metering/agents/usage", {
        method: "POST",
        body: JSON.stringify({ group_by: ["cost"] }),
      }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "40001" });
  });

  // Synthetic source rows: one row per stored model-request-end span.
  // Agent A spans sessions s1/s2 (3 requests, 2 sessions); agent B spans
  // session s3 (1 request, 1 session). Dimension values here contain no
  // comma/quote so the reconciliation CSV can be parsed with a simple split.
  const syntheticRows = [
    {
      dims: { agent: "agent-a", agent_name: "Alpha" },
      input_tokens: 10,
      output_tokens: 5,
      total_tokens: 15,
      cache_read_input_tokens: 2,
      requests: 3,
      sessions: 2,
    },
    {
      dims: { agent: "agent-b", agent_name: "Beta" },
      input_tokens: 20,
      output_tokens: 7,
      total_tokens: 27,
      cache_read_input_tokens: 1,
      requests: 1,
      sessions: 1,
    },
  ];

  function usageResult(rows: unknown[]) {
    return {
      rows,
      timezone: "Asia/Shanghai",
      windows: {
        day: "2026-10-25T16:00:00.000Z",
        week: "2026-10-18T16:00:00.000Z",
        month: "2026-09-30T16:00:00.000Z",
      },
    };
  }

  function usageRequest(body: Record<string, unknown>): Request {
    return new Request("https://admin.example.com/api/metering/agents/usage", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  }

  it("returns agent usage rows for authorized metering read", async () => {
    mocks.queryAgentUsage.mockResolvedValue(usageResult(syntheticRows));
    const { POST } = await import("../usage/route");
    const response = await POST(
      usageRequest({
        start: "2026-10-01T00:00:00.000Z",
        end: "2026-10-31T00:00:00.000Z",
        agent_id: ["agent-a"],
        user_id: [USER],
        group_by: ["agent", "agent", "day"],
      }),
    );
    expect(response.status).toBe(200);
    expect(mocks.queryAgentUsage).toHaveBeenCalledTimes(1);
    expect(mocks.queryAgentUsage).toHaveBeenCalledWith({
      start: "2026-10-01T00:00:00.000Z",
      end: "2026-10-31T00:00:00.000Z",
      agent_id: ["agent-a"],
      user_id: [USER],
      group_by: ["agent", "day"],
    });
    const body = (await response.json()) as {
      code: string;
      message: string;
      data: { rows: unknown[]; timezone: string; windows: Record<string, string> };
    };
    expect(body.code).toBe("00000");
    expect(body.message).toBe("ok");
    expect(body.data.rows).toEqual(syntheticRows);
    expect(body.data.timezone).toBe("Asia/Shanghai");
    expect(body.data.windows).toEqual({
      day: "2026-10-25T16:00:00.000Z",
      week: "2026-10-18T16:00:00.000Z",
      month: "2026-09-30T16:00:00.000Z",
    });
  });

  it("exports agent usage csv matching json rows", async () => {
    const rows = [
      {
        dims: { agent: "agent-a", agent_name: 'Al,pha "Q"' },
        input_tokens: 10,
        output_tokens: 5,
        total_tokens: 15,
        cache_read_input_tokens: 2,
        requests: 3,
        sessions: 2,
      },
      {
        dims: { agent: "agent-b", agent_name: "Beta" },
        input_tokens: 20,
        output_tokens: 7,
        total_tokens: 27,
        cache_read_input_tokens: 1,
        requests: 1,
        sessions: 1,
      },
    ];
    mocks.queryAgentUsage.mockResolvedValue(usageResult(rows));
    const { POST } = await import("../usage/route");
    const base = {
      start: "2026-10-01T00:00:00.000Z",
      end: "2026-10-31T00:00:00.000Z",
      group_by: ["agent"],
    };
    const jsonResponse = await POST(usageRequest(base));
    expect(jsonResponse.status).toBe(200);
    const jsonRows = ((await jsonResponse.json()) as { data: { rows: typeof rows } }).data.rows;

    mocks.queryAgentUsage.mockResolvedValue(usageResult(rows));
    const csvResponse = await POST(usageRequest({ ...base, format: "csv" }));
    expect(csvResponse.status).toBe(200);
    expect(csvResponse.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    expect(csvResponse.headers.get("content-disposition")).toMatch(
      /^attachment; filename="agent-usage-report-\d{4}-\d{2}-\d{2}\.csv"$/,
    );
    const csvText = await csvResponse.text();
    const csvLines = csvText.split("\n");
    expect(csvLines[0]).toBe(
      '"agent","agent_name","input_tokens","output_tokens","total_tokens","cache_read_input_tokens","requests","sessions"',
    );
    expect(csvLines).toHaveLength(1 + rows.length);
    // Comma/quote agent_name is quoted with inner quotes doubled.
    expect(csvLines[1]).toContain('"Al,pha ""Q"""');
    // Per-row requests/sessions are the trailing CSV fields and match JSON.
    for (const [index, row] of jsonRows.entries()) {
      const trailing = (csvLines[index + 1] ?? "").split(",").slice(-2).map((cell) => cell.replace(/^"|"$/g, ""));
      expect(trailing).toEqual([String(row.requests), String(row.sessions)]);
    }
    expect(csvText.endsWith("\n")).toBe(false);
  });

  it("exports header-only csv when no usage rows", async () => {
    mocks.queryAgentUsage.mockResolvedValue(usageResult([]));
    const { POST } = await import("../usage/route");
    const response = await POST(usageRequest({ group_by: ["agent"], format: "csv" }));
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    const text = await response.text();
    expect(text).toBe(
      '"agent","agent_name","input_tokens","output_tokens","total_tokens","cache_read_input_tokens","requests","sessions"',
    );
    expect(text.split("\n")).toHaveLength(1);
  });

  it("returns 50001 envelope when agent usage query fails", async () => {
    mocks.queryAgentUsage.mockRejectedValue(new Error("synthetic usage failure XYZ"));
    const { POST } = await import("../usage/route");
    const response = await POST(usageRequest({ group_by: ["agent"] }));
    expect(response.status).toBe(500);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("50001");
    expect(body.message).toContain("synthetic usage failure XYZ");
  });

  it("reconciles json csv and source totals over the same synthetic window", async () => {
    const metricKeys = [
      "input_tokens",
      "output_tokens",
      "total_tokens",
      "cache_read_input_tokens",
      "requests",
      "sessions",
    ] as const;
    const sumRows = (list: Array<Record<string, unknown>>) =>
      Object.fromEntries(
        metricKeys.map((key) => [
          key,
          list.reduce((acc, row) => acc + Number(row[key] ?? (row.dims as Record<string, unknown> | undefined)?.[key] ?? 0), 0),
        ]),
      );
    // Independent expectation: sum the synthetic source row set directly.
    const expectedTotals = Object.fromEntries(
      metricKeys.map((key) => [key, syntheticRows.reduce((acc, row) => acc + row[key], 0)]),
    );

    const { POST } = await import("../usage/route");
    const base = {
      start: "2026-10-01T00:00:00.000Z",
      end: "2026-10-31T00:00:00.000Z",
      agent_id: ["agent-a", "agent-b"],
      group_by: ["agent"],
    };

    mocks.queryAgentUsage.mockResolvedValue(usageResult(syntheticRows));
    const jsonResponse = await POST(usageRequest(base));
    const jsonRows = ((await jsonResponse.json()) as { data: { rows: typeof syntheticRows } }).data.rows;
    expect(sumRows(jsonRows as unknown as Array<Record<string, unknown>>)).toEqual(expectedTotals);

    mocks.queryAgentUsage.mockResolvedValue(usageResult(syntheticRows));
    const csvResponse = await POST(usageRequest({ ...base, format: "csv" }));
    const csvLines = (await csvResponse.text()).split("\n");
    expect(csvLines[0]).toBe(
      '"agent","agent_name","input_tokens","output_tokens","total_tokens","cache_read_input_tokens","requests","sessions"',
    );
    const header = csvLines[0]!.split(",").map((cell) => cell.replace(/^"|"$/g, ""));
    const csvParsed = csvLines.slice(1).map((line) => {
      const cells = line.split(",").map((cell) => cell.replace(/^"|"$/g, ""));
      return Object.fromEntries(header.map((name, index) => [name, cells[index]]));
    });
    expect(csvParsed).toHaveLength(syntheticRows.length);
    expect(sumRows(csvParsed)).toEqual(expectedTotals);
    expect(sumRows(jsonRows as unknown as Array<Record<string, unknown>>)).toEqual(sumRows(csvParsed));
  });

  it("rejects a quota whose three limits are zero", async () => {
    const { PUT } = await import("../quotas/route");
    const response = await PUT(
      new Request("https://admin.example.com/api/metering/agents/quotas", {
        method: "PUT",
        body: JSON.stringify({
          agent_id: AGENT,
          subject: "default",
          daily_tokens: 0,
          weekly_tokens: 0,
          monthly_tokens: 0,
        }),
      }),
    );
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toMatchObject({ code: "40001" });
  });

  it("rejects a user subject without user_id", async () => {
    const { PUT } = await import("../quotas/route");
    const response = await PUT(
      new Request("https://admin.example.com/api/metering/agents/quotas", {
        method: "PUT",
        body: JSON.stringify({
          agent_id: AGENT,
          subject: "user",
          daily_tokens: 1,
          weekly_tokens: 0,
          monthly_tokens: 0,
        }),
      }),
    );
    expect(response.status).toBe(400);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe("40001");
    expect(body.message).toContain("user_id");
  });

  it("returns the quota record keys and updates the same subject in place", async () => {
    const { PUT } = await import("../quotas/route");
    const first = await PUT(
      new Request("https://admin.example.com/api/metering/agents/quotas", {
        method: "PUT",
        body: JSON.stringify({
          agent_id: AGENT,
          subject: "user",
          user_id: USER,
          daily_tokens: 1,
          weekly_tokens: 2,
          monthly_tokens: 3,
        }),
      }),
    );
    expect(first.status).toBe(200);
    const created = (await first.json()) as { data: { rule: Record<string, unknown> } };
    expect(Object.keys(created.data.rule).sort()).toEqual(
      [
        "agent_id",
        "created_at",
        "daily_tokens",
        "id",
        "monthly_tokens",
        "subject",
        "updated_at",
        "user_id",
        "weekly_tokens",
      ].sort(),
    );
    const second = await PUT(
      new Request("https://admin.example.com/api/metering/agents/quotas", {
        method: "PUT",
        body: JSON.stringify({
          agent_id: AGENT,
          subject: "user",
          user_id: USER,
          daily_tokens: 9,
          weekly_tokens: 0,
          monthly_tokens: 0,
        }),
      }),
    );
    const updated = (await second.json()) as { data: { rule: { id: string; daily_tokens: number } } };
    expect(updated.data.rule.id).toBe(created.data.rule.id);
    expect(updated.data.rule.daily_tokens).toBe(9);
  });

  it("returns 404 when the quota id is missing", async () => {
    const { MaAgentQuotaNotFoundError } = await import("@agenticx/iam-core");
    mocks.deleteMaAgentQuota.mockRejectedValue(new MaAgentQuotaNotFoundError());
    const { DELETE } = await import("../quotas/[quotaId]/route");
    const response = await DELETE(new Request("https://admin.example.com/api/metering/agents/quotas/missing"), {
      params: Promise.resolve({ quotaId: "missing" }),
    });
    expect(response.status).toBe(404);
    await expect(response.json()).resolves.toMatchObject({ code: "40401", message: "quota rule not found" });
  });

  it("requires metering:manage for writes", async () => {
    allow(["metering:read"]);
    const { PUT } = await import("../quotas/route");
    const response = await PUT(
      new Request("https://admin.example.com/api/metering/agents/quotas", {
        method: "PUT",
        body: JSON.stringify({
          agent_id: AGENT,
          subject: "default",
          daily_tokens: 1,
          weekly_tokens: 0,
          monthly_tokens: 0,
        }),
      }),
    );
    expect(response.status).toBe(403);
    expect(mocks.requireAdminScope).toHaveBeenCalledWith(["metering:manage"]);
  });
});
