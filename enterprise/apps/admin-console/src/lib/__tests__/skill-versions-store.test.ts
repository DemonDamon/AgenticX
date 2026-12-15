import { SkillVersionConflictError, SkillVersionError } from "@agenticx/config";
import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import * as mysqlStore from "../db-stores/mysql/skill-versions-store";
import * as pgStore from "../db-stores/postgresql/skill-versions-store";
import { SkillVersionPlatformCopyBlockedError } from "../db-stores/skill-versions-logic";

// ED-091 layer B (offline synthetic): the real dialect store functions run
// against an in-memory fake at the lowest data-access seam (injected deps.db).
// The fake interprets drizzle eq/and/isNull conditions by column name so
// tenant/skill scoping and the pointer CAS where-clause are genuinely filtered.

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

const NOW = new Date("2026-02-01T00:00:00.000Z");

function skillRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "sk1",
    tenantId: "tenant1",
    slug: "demo",
    displayName: "Demo",
    description: "",
    version: "1.2.3",
    bundleUri: "bundle://synthetic/1.2.3",
    bundleDigest: "sha256:v123",
    requiredCapabilities: [],
    scanVerdict: "safe",
    scanSource: "synthetic",
    scannedAt: "2026-01-01T00:00:00.000Z",
    scannedBy: "tester",
    scanFindings: [],
    origin: "tenant",
    platformCatalogItemId: null,
    installCopyOf: null,
    shelfStatus: "published",
    status: "active",
    currentVersionId: "ver123",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

function versionRow(overrides: Record<string, unknown> = {}) {
  return {
    id: "ver100",
    tenantId: "tenant1",
    skillId: "sk1",
    version: "1.0.0",
    bundleUri: "bundle://synthetic/1.0.0",
    bundleDigest: "sha256:v100",
    scanVerdict: "safe",
    scanSource: "synthetic",
    scannedAt: "2026-01-01T00:00:00.000Z",
    scannedBy: "tester",
    scanFindings: [],
    shelfStatus: "published",
    createdAt: new Date("2026-01-01T00:00:00.000Z"),
    updatedAt: new Date("2026-01-01T00:00:00.000Z"),
    ...overrides,
  };
}

function seed() {
  return {
    skills: [skillRow()],
    versions: [
      versionRow({ id: "ver090", version: "0.9.0", scanVerdict: "dangerous", createdAt: new Date("2025-12-01T00:00:00.000Z"), updatedAt: new Date("2025-12-01T00:00:00.000Z") }),
      versionRow({ id: "ver100", version: "1.0.0" }),
      versionRow({ id: "ver110", version: "1.1.0", shelfStatus: "draft", bundleUri: "bundle://synthetic/1.1.0", bundleDigest: "sha256:v110", createdAt: new Date("2026-01-02T00:00:00.000Z"), updatedAt: new Date("2026-01-02T00:00:00.000Z") }),
      versionRow({ id: "ver123", version: "1.2.3", bundleUri: "bundle://synthetic/1.2.3", bundleDigest: "sha256:v123", createdAt: new Date("2026-01-03T00:00:00.000Z"), updatedAt: new Date("2026-01-03T00:00:00.000Z") }),
      // other tenant's row must never leak into tenant1 queries
      versionRow({ id: "verOther", tenantId: "tenant2", version: "9.9.9", createdAt: new Date("2026-01-04T00:00:00.000Z"), updatedAt: new Date("2026-01-04T00:00:00.000Z") }),
    ],
  };
}

const dialects = [
  { name: "postgresql", store: pgStore },
  { name: "mysql", store: mysqlStore },
] as const;

describe.each(dialects)("ED-091 skill-versions store ($name, layer B synthetic)", ({ store }) => {
  it("lists version history newest-first, tenant-scoped, without mutating rows", async () => {
    const { db, state } = makeFakeDb(seed());
    const before = JSON.stringify(state.versions);
    const list = await store.listSkillVersions("sk1", { db, tenantId: "tenant1" });
    expect(list.map((v) => v.version)).toEqual(["1.2.3", "1.1.0", "1.0.0", "0.9.0"]);
    expect(list[2]).toMatchObject({
      id: "ver100",
      skillId: "sk1",
      tenantId: "tenant1",
      bundleDigest: "sha256:v100",
      shelfStatus: "published",
      scanVerdict: "safe",
    });
    expect(JSON.stringify(state.versions)).toBe(before);
    await expect(store.listSkillVersions("missing", { db, tenantId: "tenant1" })).rejects.toThrow(
      "skill not found",
    );
  });

  it("appends an immutable version row and moves the current pointer", async () => {
    const { db, state } = makeFakeDb(seed());
    const before = state.versions.filter((v) => v.tenantId === "tenant1").map((v) => ({ ...v }));
    const appended = await store.appendSkillVersion(
      "sk1",
      {
        version: "1.3.0",
        bundleUri: "bundle://synthetic/1.3.0",
        bundleDigest: "sha256:v130",
        shelfStatus: "draft",
      },
      { db, tenantId: "tenant1", now: NOW },
    );
    expect(appended.version).toBe("1.3.0");
    expect(appended.shelfStatus).toBe("draft");
    // scan snapshot defaults to the skill row's current scan fields
    expect(appended.scanVerdict).toBe("safe");
    const mine = state.versions.filter((v) => v.tenantId === "tenant1");
    expect(mine).toHaveLength(before.length + 1);
    expect(mine.slice(0, before.length)).toEqual(before);
    const skill = state.skills[0]!;
    expect(skill.currentVersionId).toBe(appended.id);
    expect(skill.version).toBe("1.3.0");
    expect(skill.bundleDigest).toBe("sha256:v130");

    await expect(
      store.appendSkillVersion("sk1", { version: "1.3.0" }, { db, tenantId: "tenant1", now: NOW }),
    ).rejects.toThrow(SkillVersionError);
    await expect(
      store.appendSkillVersion("sk1", { version: "1.2.0" }, { db, tenantId: "tenant1", now: NOW }),
    ).rejects.toThrow(/duplicate|greater|regression/i);
    expect(state.versions.filter((v) => v.tenantId === "tenant1")).toHaveLength(before.length + 1);
  });

  it("rolls back by pointer switch only: history rows untouched, eligibility via layer P", async () => {
    const { db, state } = makeFakeDb(seed());
    const before = state.versions.map((v) => ({ ...v }));
    const result = await store.rollbackSkillVersion(
      "sk1",
      { targetVersion: "1.0.0", expectedCurrentVersion: "1.2.3" },
      { db, tenantId: "tenant1", now: NOW },
    );
    expect(result.previousCurrentVersion).toBe("1.2.3");
    expect(result.currentVersionId).toBe("ver100");
    expect(result.record.version).toBe("1.0.0");
    expect(state.versions).toEqual(before);
    const skill = state.skills[0]!;
    expect(skill.currentVersionId).toBe("ver100");
    expect(skill.version).toBe("1.0.0");
    expect(skill.bundleUri).toBe("bundle://synthetic/1.0.0");
    expect(skill.bundleDigest).toBe("sha256:v100");
  });

  it("rejects draft/dangerous targets and stale optimistic expectations without moving the pointer", async () => {
    const { db, state } = makeFakeDb(seed());
    await expect(
      store.rollbackSkillVersion("sk1", { targetVersion: "1.1.0" }, { db, tenantId: "tenant1", now: NOW }),
    ).rejects.toThrow(/published/);
    await expect(
      store.rollbackSkillVersion("sk1", { targetVersion: "0.9.0" }, { db, tenantId: "tenant1", now: NOW }),
    ).rejects.toThrow(/dangerous/);
    await expect(
      store.rollbackSkillVersion("sk1", { targetVersion: "9.9.9" }, { db, tenantId: "tenant1", now: NOW }),
    ).rejects.toThrow(/not found/);

    let caught: unknown = null;
    try {
      await store.rollbackSkillVersion(
        "sk1",
        { targetVersion: "1.0.0", expectedCurrentVersion: "1.1.0" },
        { db, tenantId: "tenant1", now: NOW },
      );
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SkillVersionConflictError);
    expect((caught as SkillVersionError).currentVersion).toBe("1.2.3");

    const skill = state.skills[0]!;
    expect(skill.currentVersionId).toBe("ver123");
    expect(skill.version).toBe("1.2.3");
  });

  it("blocks rollback for platform-origin and install-copy skills (D6 boundary)", async () => {
    for (const overrides of [
      { origin: "platform", platformCatalogItemId: "cat1" },
      { installCopyOf: "skill:cat1" },
    ]) {
      const s = seed();
      s.skills = [skillRow(overrides)];
      const { db, state } = makeFakeDb(s);
      let caught: unknown = null;
      try {
        await store.rollbackSkillVersion(
          "sk1",
          { targetVersion: "1.0.0" },
          { db, tenantId: "tenant1", now: NOW },
        );
      } catch (error) {
        caught = error;
      }
      expect(caught).toBeInstanceOf(SkillVersionPlatformCopyBlockedError);
      expect((caught as Error).message).toMatch(/blocked|unsupported/i);
      expect(state.skills[0]!.currentVersionId).toBe("ver123");
    }
  });
});
