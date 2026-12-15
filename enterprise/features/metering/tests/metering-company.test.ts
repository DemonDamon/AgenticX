import { describe, expect, it } from "vitest";

import { MeteringService } from "../src/services/metering";
import { mysqlMeteringSql, postgresqlMeteringSql, type MeteringSqlBuilder, type SqlExecutor } from "../src/services/sql";

// ED108 离线合成对账：执行器不返回任何预制汇总。它解析被测代码生成的 SQL
// （分组别名、departments 连接、窗口参数），在原始合成底表行集上真实过滤、
// 连接部门当前组织并分组求和；断言的期望桶由测试侧按行集手工核出。
// 数据库无连接、无服务启动；行集时间全部取正午附近以避开日界（时区口径停报）。

type RawUsageRow = {
  tenant_id: string;
  dept_id: string | null;
  user_id: string | null;
  provider: string;
  model: string;
  api_token_id: number | null;
  time_bucket: string;
  input_tokens: number;
  output_tokens: number;
  total_tokens: number;
  cached_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  cost_usd: number;
};

const TENANT = "tenant-ed108";
const START = "2026-10-01T00:00:00.000Z";
const END = "2026-10-31T23:59:59.999Z";

function row(partial: Partial<RawUsageRow> & Pick<RawUsageRow, "total_tokens">): RawUsageRow {
  return {
    tenant_id: TENANT,
    dept_id: null,
    user_id: null,
    provider: "p",
    model: "new",
    api_token_id: null,
    time_bucket: "2026-10-15T12:00:00.000Z",
    input_tokens: partial.total_tokens,
    output_tokens: 0,
    cached_tokens: 0,
    cache_read_input_tokens: 0,
    cache_creation_input_tokens: 0,
    cost_usd: partial.total_tokens / 10,
    ...partial,
  };
}

// 同窗同租户行集（r1 恰在窗口左端、r5 恰在右端），总量 100+50+70+30+20+40+10=320。
// r6 业务脏数据：本租户用量引用了他租户部门 dForeign（部门存在但 tenant 不同）；
// r7 引用本租户但无组织（org_id 为 null）的部门 dNoOrg。两者公司维都必须落未归属桶。
// decoy 两行分别在窗外与其他租户用量，必须被窗口/租户过滤排除。
const RAW_ROWS: RawUsageRow[] = [
  row({ dept_id: "d1", user_id: "u1", model: "new", total_tokens: 100, time_bucket: START }),
  row({ dept_id: "d1", user_id: "u2", model: "new", total_tokens: 50 }),
  row({ dept_id: "d2", user_id: "u1", model: "old", total_tokens: 70 }),
  row({ dept_id: null, user_id: "u3", model: "old", total_tokens: 30 }),
  row({ dept_id: "dX", user_id: null, model: "old", total_tokens: 20, time_bucket: END }),
  row({ dept_id: "dForeign", user_id: "u3", model: "old", total_tokens: 40 }),
  row({ dept_id: "dNoOrg", user_id: "u2", model: "old", total_tokens: 10 }),
  row({ dept_id: "d1", user_id: "u1", total_tokens: 999, time_bucket: "2026-11-15T12:00:00.000Z" }),
  row({ tenant_id: "other-tenant", dept_id: "d1", user_id: "u1", total_tokens: 888 }),
];

// 部门当前所属组织（裁决①口径）：d1 已从 oOld 转移到 o1，历史行按当前组织归属。
const DEPARTMENTS_CURRENT: Array<{ id: string; tenant_id: string; org_id: string | null }> = [
  { id: "d1", tenant_id: TENANT, org_id: "o1" },
  { id: "d2", tenant_id: TENANT, org_id: "o2" },
  { id: "dForeign", tenant_id: "other-tenant", org_id: "oOther" },
  { id: "dNoOrg", tenant_id: TENANT, org_id: null },
];

const COMPANY_JOIN_RE =
  /left\s+join\s+departments\s+d\s+on\s+d\.id\s*=\s*u\.dept_id\s+and\s+d\.tenant_id\s*=\s*u\.tenant_id/i;

const GROUP_ALIASES = ["dept", "user", "provider", "model", "pat", "company", "day"] as const;

function createSyntheticExecutor(departments: typeof DEPARTMENTS_CURRENT = DEPARTMENTS_CURRENT) {
  const calls: Array<{ statement: string; params: unknown[] }> = [];
  const insertedIds = new Set<string>();
  // 模拟 JOIN ON 的真实语义：按 (tenant_id, id) 命中部门行；id 命中但租户不同或 org 为空均不归属。
  // 映射可变：部门转移用例在同批记录两次查询间实际改写此映射后重算。
  const deptOrg = new Map(departments.map((d) => [`${d.tenant_id}|${d.id}`, d.org_id]));

  const executor: SqlExecutor = {
    async query(statement, params = []) {
      calls.push({ statement, params });

      if (/insert\s+into\s+usage_records/i.test(statement)) {
        const id = String(params[0] ?? "");
        const duplicate = insertedIds.has(id);
        insertedIds.add(id);
        return { rows: [], rowCount: duplicate ? 0 : 1 };
      }

      const [tenantId, start, end] = params as [string, string, string];
      const selectPart = statement.slice(0, statement.toLowerCase().indexOf("from usage_records"));
      const requested = GROUP_ALIASES.filter((alias) =>
        new RegExp(`\\bas\\s+${alias}\\b`, "i").test(selectPart),
      );
      if (requested.includes("company")) {
        // 必须验证真实 SQL 连接条件：含 d.tenant_id = u.tenant_id 的同租户 JOIN ON，
        // 少了租户条件（仅 WHERE u.tenant_id）视为连接不成立，执行器抛错而非给结果。
        if (!COMPANY_JOIN_RE.test(statement) || !/\bd\.org_id\b/.test(statement)) {
          throw new Error(
            "synthetic executor: company grouping requires left join departments on d.id = u.dept_id and d.tenant_id = u.tenant_id",
          );
        }
      }

      const filtered = RAW_ROWS.filter(
        (r) =>
          r.tenant_id === tenantId &&
          Date.parse(r.time_bucket) >= Date.parse(start) &&
          Date.parse(r.time_bucket) <= Date.parse(end),
      );

      const buckets = new Map<string, Record<string, unknown>>();
      for (const r of filtered) {
        const dims: Record<string, string | null> = {
          dept: r.dept_id,
          user: r.user_id,
          provider: r.provider,
          model: r.model,
          pat: r.api_token_id == null ? null : String(r.api_token_id),
          company: r.dept_id == null ? null : (deptOrg.get(`${r.tenant_id}|${r.dept_id}`) ?? null),
          day: r.time_bucket.slice(0, 10),
        };
        const key = requested.map((a) => dims[a] ?? "").join("|");
        const current = buckets.get(key) ?? {
          ...Object.fromEntries(requested.map((a) => [a, dims[a]])),
          input_tokens: 0,
          output_tokens: 0,
          total_tokens: 0,
          cached_tokens: 0,
          cache_read_input_tokens: 0,
          cache_creation_input_tokens: 0,
          cost_usd: 0,
        };
        current.input_tokens = Number(current.input_tokens) + r.input_tokens;
        current.output_tokens = Number(current.output_tokens) + r.output_tokens;
        current.total_tokens = Number(current.total_tokens) + r.total_tokens;
        current.cached_tokens = Number(current.cached_tokens) + r.cached_tokens;
        current.cache_read_input_tokens = Number(current.cache_read_input_tokens) + r.cache_read_input_tokens;
        current.cache_creation_input_tokens =
          Number(current.cache_creation_input_tokens) + r.cache_creation_input_tokens;
        current.cost_usd = Number(current.cost_usd) + r.cost_usd;
        buckets.set(key, current);
      }
      const rows = Array.from(buckets.values()).sort((a, b) =>
        requested.map((a) => String(a[a] ?? "")).join("|").localeCompare(requested.map((a) => String(b[a] ?? "")).join("|")),
      );
      return { rows, rowCount: rows.length };
    },
  };
  return { executor, calls, insertedIds, deptOrg };
}

function makeService(sql: MeteringSqlBuilder = postgresqlMeteringSql, departments?: typeof DEPARTMENTS_CURRENT) {
  const { executor, calls, insertedIds, deptOrg } = createSyntheticExecutor(departments);
  const service = new MeteringService({ executor, sql });
  return { service, calls, insertedIds, deptOrg };
}

function makeFailingService(sql: MeteringSqlBuilder = postgresqlMeteringSql) {
  const executor: SqlExecutor = {
    async query() {
      throw new Error("synthetic database down");
    },
  };
  return new MeteringService({ executor, sql });
}

function bucketsBy(result: { rows: Array<{ dims: Record<string, string | null>; total_tokens: number }> }, dim: string) {
  return new Map(result.rows.map((r) => [r.dims[dim] ?? null, r.total_tokens]));
}

describe("metering company dimension (ED108)", () => {
  it("company grouping joins departments and buckets missing attribution", async () => {
    const { service, calls } = makeService();
    const result = await service.query({ tenant_id: TENANT, start: START, end: END, group_by: ["company"] });

    expect(calls).toHaveLength(1);
    expect(calls[0]?.statement).toMatch(COMPANY_JOIN_RE);
    expect(calls[0]?.statement).toContain("d.org_id");

    const buckets = bucketsBy(result, "company");
    expect(buckets.get("o1")).toBe(150);
    expect(buckets.get("o2")).toBe(70);
    // 未归属桶 = 无部门 30 + 部门行缺失 20 + 跨租户部门脏数据 40 + 无组织部门 10，不丢弃。
    expect(buckets.get(null)).toBe(100);
    expect(buckets.has("oOther")).toBe(false);
    expect([...buckets.values()].reduce((s, v) => s + v, 0)).toBe(320);
  });

  it("same-tenant usage referencing another tenant department stays unattributed", async () => {
    const { service, calls } = makeService();
    const result = await service.query({ tenant_id: TENANT, start: START, end: END, group_by: ["company"] });
    // 生产 SQL 必须带同租户 JOIN ON 条件（执行器另有同款校验），且脏数据行只落未归属桶。
    expect(calls[0]?.statement).toMatch(/d\.tenant_id\s*=\s*u\.tenant_id/i);
    const buckets = bucketsBy(result, "company");
    expect(buckets.has("oOther")).toBe(false);
    expect(buckets.get(null)).toBe(100);
    expect([...buckets.values()].reduce((s, v) => s + v, 0)).toBe(320);
  });

  it("department transfer re-attributes history to current org without changing total", async () => {
    // 同批 RAW_ROWS 不变：先以 d1→oOld 的部门映射查询，再实际改写映射为 d1→o1 后同条件重查。
    const { service, deptOrg } = makeService(
      postgresqlMeteringSql,
      DEPARTMENTS_CURRENT.map((d) => (d.id === "d1" ? { ...d, org_id: "oOld" } : d)),
    );
    const before = bucketsBy(
      await service.query({ tenant_id: TENANT, start: START, end: END, group_by: ["company"] }),
      "company",
    );
    expect(before.get("oOld")).toBe(150);
    expect(before.has("o1")).toBe(false);
    expect([...before.values()].reduce((s, v) => s + v, 0)).toBe(320);

    deptOrg.set(`${TENANT}|d1`, "o1");
    const after = bucketsBy(
      await service.query({ tenant_id: TENANT, start: START, end: END, group_by: ["company"] }),
      "company",
    );
    // 转移后历史行按当前组织重算：150 只归 o1，不再出现 oOld，总量不变。
    expect(after.has("oOld")).toBe(false);
    expect(after.get("o1")).toBe(150);
    expect([...after.values()].reduce((s, v) => s + v, 0)).toBe(320);
  });

  it("omits departments join when company is not grouped", async () => {
    const { service, calls } = makeService();
    await service.query({ tenant_id: TENANT, start: START, end: END, group_by: ["dept"] });
    expect(calls[0]?.statement).not.toContain("departments");
  });

  it("company dept and user totals reconcile over the same window", async () => {
    const { service } = makeService();
    const expectedTotal = RAW_ROWS.filter(
      (r) => r.tenant_id === TENANT && Date.parse(r.time_bucket) >= Date.parse(START) && Date.parse(r.time_bucket) <= Date.parse(END),
    ).reduce((s, r) => s + r.total_tokens, 0);
    expect(expectedTotal).toBe(320);

    for (const dim of ["company", "dept", "user"] as const) {
      const result = await service.query({ tenant_id: TENANT, start: START, end: END, group_by: [dim] });
      expect(result.rows.reduce((s, r) => s + r.total_tokens, 0)).toBe(expectedTotal);
    }

    const dept = await service.query({ tenant_id: TENANT, start: START, end: END, group_by: ["dept"] });
    const deptBuckets = bucketsBy(dept, "dept");
    expect(deptBuckets.get("d1")).toBe(150);
    expect(deptBuckets.get("d2")).toBe(70);
    expect(deptBuckets.get(null)).toBe(30);
    // 部门行缺失时快照 dept_id 仍是部门维键，只是公司维落空桶；跨租户/无组织部门在部门维照常成桶。
    expect(deptBuckets.get("dX")).toBe(20);
    expect(deptBuckets.get("dForeign")).toBe(40);
    expect(deptBuckets.get("dNoOrg")).toBe(10);

    const user = await service.query({ tenant_id: TENANT, start: START, end: END, group_by: ["user"] });
    const userBuckets = bucketsBy(user, "user");
    expect(userBuckets.get("u1")).toBe(170);
    expect(userBuckets.get("u2")).toBe(60);
    expect(userBuckets.get("u3")).toBe(70);
    expect(userBuckets.get(null)).toBe(20);
  });

  it("window bounds are inclusive and bound in order", async () => {
    const { service, calls } = makeService();
    const result = await service.query({ tenant_id: TENANT, start: START, end: END, group_by: ["company"] });
    const sql = calls[0]?.statement ?? "";
    expect(sql).toContain("time_bucket >=");
    expect(sql).toContain("time_bucket <=");
    expect(calls[0]?.params.slice(0, 3)).toEqual([TENANT, START, END]);
    // 左端行 r1（100）与右端行 r5（20）均命中，窗外/异租户 decoy 不计入。
    expect(bucketsBy(result, "company").get("o1")).toBe(150);
    expect(result.rows.reduce((s, r) => s + r.total_tokens, 0)).toBe(320);
  });

  it("recordUsage emits insert-ignore for repeated id", async () => {
    const { service, calls, insertedIds } = makeService();
    const input = {
      tenant_id: TENANT,
      id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      dept_id: "d1",
      user_id: "u1",
      provider: "p",
      model: "new",
      time_bucket: "2026-10-15T12:00:00.000Z",
      input_tokens: 10,
      output_tokens: 5,
      total_tokens: 15,
      cost_usd: 1.5,
    };
    await service.recordUsage(input);
    await service.recordUsage(input);

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.statement).toContain("on conflict (id) do nothing");
      expect(call.params[0]).toBe(input.id);
      expect(call.params[5]).toBe("p");
      expect(call.params[6]).toBe("new");
      expect(call.params[12]).toBe(1.5);
    }
    // 内存执行器按 id 去重（模拟库面 insertIgnore 语义），同 id 只落一行。
    expect(insertedIds.size).toBe(1);
  });

  it("company grouping and insert-ignore follow the mysql dialect", async () => {
    const { service, calls } = makeService(mysqlMeteringSql);
    const result = await service.query({ tenant_id: TENANT, start: START, end: END, group_by: ["company"] });
    expect(calls[0]?.statement).toMatch(COMPANY_JOIN_RE);
    expect(calls[0]?.params.slice(0, 3)).toEqual([TENANT, START, END]);
    const buckets = bucketsBy(result, "company");
    expect(buckets.get("o1")).toBe(150);
    expect(buckets.get(null)).toBe(100);

    await service.recordUsage({
      tenant_id: TENANT,
      id: "01ARZ3NDEKTSV4RRFFQ69G5FAV",
      provider: "p",
      model: "new",
      time_bucket: "2026-10-15T12:00:00.000Z",
      total_tokens: 15,
      cost_usd: 1.5,
    });
    expect(calls[1]?.statement).toContain("on duplicate key update id = id");
    expect(calls[1]?.params[0]).toBe("01ARZ3NDEKTSV4RRFFQ69G5FAV");
  });

  it("company query failure is explicit instead of empty or log fallback", async () => {
    const previous = process.env.GATEWAY_USAGE_JSONL_FALLBACK;
    process.env.GATEWAY_USAGE_JSONL_FALLBACK = "1";
    try {
      // 固定安全错误：精确文案，不拼接执行器抛出的原始数据库异常文本。
      const failure = await makeFailingService()
        .query({ tenant_id: TENANT, start: START, end: END, group_by: ["company"] })
        .catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(Error);
      expect((failure as Error).message).toBe("metering company query unavailable");
      expect((failure as Error).message).not.toContain("synthetic database down");
      await expect(
        makeFailingService(mysqlMeteringSql).query({
          tenant_id: TENANT,
          start: START,
          end: END,
          group_by: ["dept", "company"],
        }),
      ).rejects.toThrow("metering company query unavailable");
    } finally {
      if (previous === undefined) delete process.env.GATEWAY_USAGE_JSONL_FALLBACK;
      else process.env.GATEWAY_USAGE_JSONL_FALLBACK = previous;
    }
  });

  it("non-company query failure keeps legacy empty result", async () => {
    await expect(
      makeFailingService().query({ tenant_id: TENANT, start: START, end: END, group_by: ["dept"] }),
    ).resolves.toEqual({ rows: [] });
  });

  it("string connectionString constructor stays compatible and does not connect eagerly", () => {
    // 仅构造（Pool 懒连接），不发起 query：验证字符串入参被真实用于方言选择而非被忽略。
    const pg = new MeteringService("postgresql://user:pass@127.0.0.1:5432/ed108");
    const mysql = new MeteringService("mysql://user:pass@127.0.0.1:3306/ed108");
    for (const service of [pg, mysql]) {
      const internals = service as unknown as { database?: { query?: unknown }; sql?: { dialect?: string } };
      expect(internals.database?.query).toBeTypeOf("function");
      expect(internals.sql?.dialect).toBe(service === pg ? "postgresql" : "mysql");
    }
    expect(new MeteringService({ connectionString: "postgresql://user:pass@127.0.0.1:5432/ed108" })).toBeInstanceOf(
      MeteringService,
    );
  });
});
