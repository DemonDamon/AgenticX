import { getTableColumns, getTableName } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

// ED-091 follow-up (publish wiring), layer B synthetic: the real dialect
// `publishSkill` functions run against an in-memory fake at the lowest
// data-access seam. `getIamDb` is mocked to return the current fake DB and
// the sibling ecp-approval-store modules are mocked so approval assertion /
// consumption are observable without a database. The fake DB helpers are
// copied from skill-versions-store.test.ts (that file does not export them).

const mocks = vi.hoisted(() => {
  const state = {
    db: undefined as unknown,
    approval: null as { id: string } | null,
    consumed: [] as string[],
  };
  return {
    state,
    getDb: () => state.db,
    assertApproval: async () => state.approval,
    consume: async (id: string) => {
      state.consumed.push(id);
    },
  };
});

vi.mock("@agenticx/iam-core", () => ({
  getIamDb: () => mocks.getDb(),
  resolveDatabaseConfig: () => ({ dialect: "postgresql" }),
}));
vi.mock("../db-stores/postgresql/ecp-approval-store", () => ({
  assertShelfPublishApproval: (...args: unknown[]) => mocks.assertApproval(...(args as [])),
  consumeApprovalRequest: (id: string) => mocks.consume(id),
  ApprovalRequiredError: class ApprovalRequiredError extends Error {
    override name = "ApprovalRequiredError";
  },
}));
vi.mock("../db-stores/mysql/ecp-approval-store", () => ({
  assertShelfPublishApproval: (...args: unknown[]) => mocks.assertApproval(...(args as [])),
  consumeApprovalRequest: (id: string) => mocks.consume(id),
  ApprovalRequiredError: class ApprovalRequiredError extends Error {
    override name = "ApprovalRequiredError";
  },
}));

import * as mysqlCaps from "../db-stores/mysql/capability-packs-store";
import * as pgCaps from "../db-stores/postgresql/capability-packs-store";

type Tok =
  | { k: "col"; name: string }
  | { k: "param"; v: unknown }
  | { k: "str"; v: string };

function flatten(sql: any, out: Tok[] = []): Tok[] {
  for (const chunk of sql?.queryChunks ?? []) {
    const ctor = chunk?.constructor?.name;
    if (ctor === "StringChunk") out.push({ k: "str", v: (chunk.value as string[]).join("") });
    else if (ctor === "Param") out.push({ k: "param", v: chunk.value });
    else if (chunk && typeof chunk === "object" && "name" in chunk && "table" in chunk)
      out.push({ k: "col", name: chunk.name });
    else if (chunk?.queryChunks) flatten(chunk, out);
  }
  return out;
}

function dbNameToJs(table: any): Map<string, string> {
  const map = new Map<string, string>();
  for (const [jsKey, col] of Object.entries(getTableColumns(table) as Record<string, any>)) {
    map.set(col.name, jsKey);
  }
  return map;
}

function matchRow(cond: any, row: any, table: any): boolean {
  if (!cond) return true;
  const dbToJs = dbNameToJs(table);
  const toks = flatten(cond);
  let ok = true;
  for (let i = 0; i < toks.length; i += 1) {
    const tok = toks[i]!;
    if (tok.k !== "col") continue;
    const jsKey = dbToJs.get(tok.name);
    const actual = jsKey ? row[jsKey] : undefined;
    const next = toks[i + 1];
    const next2 = toks[i + 2];
    if (next?.k === "str" && /is null/.test(next.v)) {
      if (actual != null) ok = false;
    } else if (next?.k === "str" && /=\s*$/.test(next.v) && next2?.k === "param") {
      if (actual !== next2.v) ok = false;
    }
  }
  return ok;
}

function parseOrder(orderArgs: any[], table: any): { jsKey: string; desc: boolean } | null {
  const dbToJs = dbNameToJs(table);
  for (const arg of orderArgs) {
    const toks = flatten(arg);
    const colTok = toks.find((t) => t.k === "col");
    if (!colTok || colTok.k !== "col") continue;
    const strTok = toks.find((t) => t.k === "str" && /desc|asc/.test(t.v));
    const jsKey = dbToJs.get(colTok.name);
    if (!jsKey) continue;
    return { jsKey, desc: strTok?.k === "str" ? /desc/.test(strTok.v) : true };
  }
  return null;
}

function makeFakeDb(seed: { skills: any[]; versions: any[] }) {
  const state = {
    skills: seed.skills.map((r) => ({ ...r })),
    versions: seed.versions.map((r) => ({ ...r })),
  };
  const rowsOf = (table: any): any[] =>
    getTableName(table) === "enterprise_skills" ? state.skills : state.versions;

  class SelectQ implements PromiseLike<any[]> {
    table: any;
    cond: any;
    ord: any[] = [];
    lim: number | undefined;
    from(t: any) {
      this.table = t;
      return this;
    }
    where(c: any) {
      this.cond = c;
      return this;
    }
    orderBy(...args: any[]) {
      this.ord = args;
      return this;
    }
    limit(n: number) {
      this.lim = n;
      return this;
    }
    exec() {
      let rows = rowsOf(this.table).filter((r) => matchRow(this.cond, r, this.table));
      const ord = parseOrder(this.ord, this.table);
      if (ord) {
        rows = [...rows].sort((a, b) => {
          const av = a[ord.jsKey] instanceof Date ? a[ord.jsKey].getTime() : String(a[ord.jsKey] ?? "");
          const bv = b[ord.jsKey] instanceof Date ? b[ord.jsKey].getTime() : String(b[ord.jsKey] ?? "");
          const cmp = av < bv ? -1 : av > bv ? 1 : 0;
          return ord.desc ? -cmp : cmp;
        });
      }
      if (this.lim != null) rows = rows.slice(0, this.lim);
      return rows.map((r) => ({ ...r }));
    }
    then<TResult1 = any[], TResult2 = never>(
      onfulfilled?: ((value: any[]) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> {
      return Promise.resolve(this.exec()).then(onfulfilled, onrejected);
    }
  }

  class UpdateQ implements PromiseLike<any> {
    table: any;
    setObj: any;
    cond: any;
    updated: any[] | null = null;
    constructor(table: any) {
      this.table = table;
    }
    set(o: any) {
      this.setObj = o;
      return this;
    }
    where(c: any) {
      this.cond = c;
      return this;
    }
    apply(): any[] {
      if (this.updated) return this.updated;
      const rows = rowsOf(this.table);
      this.updated = [];
      for (const row of rows) {
        if (matchRow(this.cond, row, this.table)) {
          Object.assign(row, this.setObj);
          this.updated.push({ ...row });
        }
      }
      return this.updated;
    }
    returning(fields: Record<string, any>) {
      const rows = this.apply();
      return Promise.resolve(
        rows.map((r) => {
          const out: Record<string, unknown> = {};
          for (const key of Object.keys(fields)) out[key] = r[key];
          return out;
        }),
      );
    }
    then<TResult1 = any, TResult2 = never>(
      onfulfilled?: ((value: any) => TResult1 | PromiseLike<TResult1>) | null,
      onrejected?: ((reason: any) => TResult2 | PromiseLike<TResult2>) | null,
    ): PromiseLike<TResult1 | TResult2> {
      const applied = this.apply();
      return Promise.resolve([{ affectedRows: applied.length }]).then(onfulfilled, onrejected);
    }
  }

  const db: any = {
    select: () => new SelectQ(),
    insert: (table: any) => ({
      values: (row: any) => {
        rowsOf(table).push({ ...row });
        return Promise.resolve(undefined);
      },
    }),
    update: (table: any) => new UpdateQ(table),
  };
  return { db, state };
}

function skillRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "sk1",
    tenantId: "tenant1",
    slug: "demo",
    displayName: "Demo",
    description: "",
    version: "1.3.0",
    bundleUri: "bundle://synthetic/1.3.0",
    bundleDigest: "sha256:v130",
    requiredCapabilities: [],
    scanVerdict: "safe",
    scanSource: "synthetic",
    scannedAt: "2026-01-01T00:00:00.000Z",
    scannedBy: "tester",
    scanFindings: [{ code: "synthetic-finding" }],
    origin: "tenant",
    platformCatalogItemId: null,
    installCopyOf: null,
    shelfStatus: "draft",
    status: "active",
    currentVersionId: null,
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

function versionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "ver130",
    tenantId: "tenant1",
    skillId: "sk1",
    version: "1.3.0",
    bundleUri: "bundle://synthetic/1.3.0",
    bundleDigest: "sha256:v130",
    scanVerdict: "safe",
    scanSource: "synthetic",
    scannedAt: "2026-01-01T00:00:00.000Z",
    scannedBy: "tester",
    scanFindings: [{ code: "synthetic-finding" }],
    shelfStatus: "published",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

function setup(seed: { skills: any[]; versions: any[] }) {
  const fake = makeFakeDb(seed);
  mocks.state.db = fake.db;
  mocks.state.approval = null;
  mocks.state.consumed = [];
  return fake;
}

beforeEach(() => {
  process.env.DEFAULT_TENANT_ID = "tenant1";
  mocks.state.approval = null;
  mocks.state.consumed = [];
});

const dialects = [
  { name: "postgresql", caps: pgCaps },
  { name: "mysql", caps: mysqlCaps },
] as const;

describe.each(dialects)("ED-091 publish wiring ($name, layer B synthetic)", ({ caps }) => {
  it("test_publish_records_published_version_and_moves_pointer", async () => {
    const { state } = setup({ skills: [skillRow()], versions: [] });

    const result = await caps.publishSkill("sk1");

    expect(state.versions).toHaveLength(1);
    expect(state.versions[0]).toMatchObject({
      tenantId: "tenant1",
      skillId: "sk1",
      version: "1.3.0",
      bundleUri: "bundle://synthetic/1.3.0",
      bundleDigest: "sha256:v130",
      shelfStatus: "published",
      scanVerdict: "safe",
      scanSource: "synthetic",
      scannedAt: "2026-01-01T00:00:00.000Z",
      scannedBy: "tester",
      scanFindings: [{ code: "synthetic-finding" }],
    });
    const recordedId = state.versions[0]!.id as string;
    expect(recordedId).toBeTruthy();
    const skill = state.skills[0]!;
    expect(skill.currentVersionId).toBe(recordedId);
    expect(skill.shelfStatus).toBe("published");
    expect(skill.version).toBe("1.3.0");
    expect(skill.bundleDigest).toBe("sha256:v130");
    expect(result.currentVersionId).toBe(recordedId);
    expect(result.shelfStatus).toBe("published");
    expect(mocks.state.consumed).toEqual([]);
  });

  it("test_republish_same_version_same_digest_is_idempotent", async () => {
    const older = versionRow({
      id: "ver120",
      version: "1.2.0",
      bundleUri: "bundle://synthetic/1.2.0",
      bundleDigest: "sha256:v120",
      createdAt: new Date("2025-12-01T00:00:00.000Z"),
      updatedAt: new Date("2025-12-01T00:00:00.000Z"),
    });
    const { state } = setup({
      skills: [skillRow({ currentVersionId: "ver130" })],
      versions: [older, versionRow()],
    });

    await caps.publishSkill("sk1");

    expect(state.versions).toHaveLength(2);
    expect(state.skills[0]!.currentVersionId).toBe("ver130");
    expect(state.skills[0]!.shelfStatus).toBe("published");

    // Simulate a partial failure: pointer still on the older row, shelf back
    // to draft, and bundle fields carrying stray whitespace on the skill row.
    state.skills[0]!.currentVersionId = "ver120";
    state.skills[0]!.shelfStatus = "draft";
    state.skills[0]!.bundleUri = " bundle://synthetic/1.3.0 ";
    state.skills[0]!.bundleDigest = " sha256:v130 ";

    await caps.publishSkill("sk1");

    expect(state.versions).toHaveLength(2);
    expect(state.skills[0]!.currentVersionId).toBe("ver130");
    expect(state.skills[0]!.shelfStatus).toBe("published");
    expect(state.skills[0]!.version).toBe("1.3.0");
    expect(state.skills[0]!.bundleDigest).toBe("sha256:v130");
    expect(mocks.state.consumed).toEqual([]);
  });

  it("test_same_version_different_digest_rejected_without_consuming_approval", async () => {
    mocks.state.approval = { id: "appr1" };
    const { state } = setup({
      skills: [skillRow({ bundleDigest: "sha256:new" })],
      versions: [versionRow({ id: "ver130old", bundleDigest: "sha256:old" })],
    });
    mocks.state.approval = { id: "appr1" };

    await expect(caps.publishSkill("sk1")).rejects.toThrow(
      /already recorded with different bundle/,
    );
    expect(mocks.state.consumed).toEqual([]);
    expect(state.skills[0]!.shelfStatus).toBe("draft");
    expect(state.skills[0]!.currentVersionId).toBeNull();
    expect(state.versions).toHaveLength(1);

    // Same digest but a different bundle address is likewise rejected.
    const second = setup({
      skills: [skillRow({ bundleUri: "bundle://synthetic/other" })],
      versions: [versionRow({ id: "ver130old" })],
    });
    mocks.state.approval = { id: "appr1" };

    await expect(caps.publishSkill("sk1")).rejects.toThrow(
      /already recorded with different bundle/,
    );
    expect(mocks.state.consumed).toEqual([]);
    expect(second.state.skills[0]!.shelfStatus).toBe("draft");
    expect(second.state.versions).toHaveLength(1);
  });

  it("test_publish_rejects_regression_non_semver_and_install_copy", async () => {
    // Regression: skill row version behind the latest recorded version.
    const regressed = setup({
      skills: [skillRow({ version: "1.2.0", currentVersionId: "ver130" })],
      versions: [versionRow()],
    });
    mocks.state.approval = { id: "appr1" };
    await expect(caps.publishSkill("sk1")).rejects.toThrow(/duplicate|greater|regression/i);
    expect(mocks.state.consumed).toEqual([]);
    expect(regressed.state.skills[0]!.shelfStatus).toBe("draft");
    expect(regressed.state.versions).toHaveLength(1);

    // Non three-part semver legacy strings are rejected at publish.
    const legacy = setup({ skills: [skillRow({ version: "v1" })], versions: [] });
    mocks.state.approval = { id: "appr1" };
    await expect(caps.publishSkill("sk1")).rejects.toThrow(
      /MAJOR\.MINOR\.PATCH|invalid skill version/,
    );
    expect(mocks.state.consumed).toEqual([]);
    expect(legacy.state.skills[0]!.shelfStatus).toBe("draft");
    expect(legacy.state.versions).toHaveLength(0);

    // Install copies are blocked by the version layer (D6 semantics).
    const copy = setup({
      skills: [skillRow({ installCopyOf: "skill:cat1" })],
      versions: [],
    });
    mocks.state.approval = { id: "appr1" };
    await expect(caps.publishSkill("sk1")).rejects.toThrow(/blocked|unsupported/i);
    expect(mocks.state.consumed).toEqual([]);
    expect(copy.state.skills[0]!.shelfStatus).toBe("draft");
    expect(copy.state.versions).toHaveLength(0);
  });

  it("test_approval_consumed_once_after_success_only", async () => {
    const ok = setup({ skills: [skillRow()], versions: [] });
    mocks.state.approval = { id: "appr1" };

    await caps.publishSkill("sk1");

    expect(mocks.state.consumed).toEqual(["appr1"]);
    expect(ok.state.versions).toHaveLength(1);
    expect(ok.state.skills[0]!.shelfStatus).toBe("published");

    const failing = setup({
      skills: [skillRow({ bundleDigest: "sha256:new" })],
      versions: [versionRow({ id: "ver130old", bundleDigest: "sha256:old" })],
    });
    mocks.state.approval = { id: "appr1" };
    await expect(caps.publishSkill("sk1")).rejects.toThrow(
      /already recorded with different bundle/,
    );
    expect(mocks.state.consumed).toEqual([]);
    expect(failing.state.skills[0]!.shelfStatus).toBe("draft");
  });
});
