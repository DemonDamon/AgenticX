import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import { findOrCreateDepartmentPath } from "../departments";

// ED-088 plan §5.1 / AC-1.1 (layer K): drives the real
// findOrCreateDepartmentPath with a recording fake transaction handle.
// Assertions cover construction params (tenant, normalized path segments,
// advancing parent pointers) and reuse results; the fake's fixture rows
// are post-query inputs only and never stand in for real DB matching.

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
    if (next?.k === "str" && /=\s*$/.test(next.v) && next2?.k === "param") {
      if (actual !== next2.v) ok = false;
    }
  }
  return ok;
}

function makeFakeTx(seedDepartments: any[]) {
  const departments = seedDepartments.map((r) => ({ ...r }));
  const auditEvents: any[] = [];
  const insertCalls: Array<{ table: string; values: any }> = [];

  class SelectQ implements PromiseLike<any[]> {
    table: any;
    cond: any;
    lim: number | undefined;
    from(t: any) {
      this.table = t;
      return this;
    }
    where(c: any) {
      this.cond = c;
      return this;
    }
    limit(n: number) {
      this.lim = n;
      return this;
    }
    exec() {
      let rows = departments.filter((r) => matchRow(this.cond, r, this.table));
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

  const tx: any = {
    select: () => new SelectQ(),
    insert: (table: any) => ({
      values: (row: any) => {
        insertCalls.push({ table: getTableName(table), values: row });
        if (getTableName(table) === "departments") departments.push({ ...row });
        else if (getTableName(table) === "audit_events") auditEvents.push({ ...row });
        return Promise.resolve(undefined);
      },
    }),
  };
  return { tx, departments, auditEvents, insertCalls };
}

const NOW = new Date("2026-02-01T00:00:00.000Z");

function seedExisting() {
  return makeFakeTx([
    { id: "d-root", tenantId: "tenant1", orgId: "org1", parentId: null, name: "总部", path: "/总部/", createdAt: NOW, updatedAt: NOW },
    { id: "d-rd", tenantId: "tenant1", orgId: "org1", parentId: "d-root", name: "研发", path: "/总部/研发/", createdAt: NOW, updatedAt: NOW },
  ]);
}

describe("findOrCreateDepartmentPath (layer K, recording fake tx)", () => {
  it("reuses existing segments and creates only the missing leaf", async () => {
    const { tx, departments, auditEvents, insertCalls } = seedExisting();

    const result = await findOrCreateDepartmentPath({
      tenantId: "tenant1",
      orgId: "org1",
      path: "总部/研发/前端",
      actorUserId: "admin1",
      tx,
    });

    expect(result.created).toEqual(["/总部/研发/前端/"]);
    const deptInserts = insertCalls.filter((c) => c.table === "departments");
    expect(deptInserts).toHaveLength(1);
    expect(deptInserts[0]!.values).toMatchObject({
      tenantId: "tenant1",
      orgId: "org1",
      parentId: "d-rd",
      name: "前端",
      path: "/总部/研发/前端/",
    });
    expect(result.leafDeptId).toBe(deptInserts[0]!.values.id);
    expect(departments).toHaveLength(3);

    expect(auditEvents).toHaveLength(1);
    expect(auditEvents[0]).toMatchObject({
      tenantId: "tenant1",
      eventType: "iam.bulk_import.dept_autocreate",
    });
    expect(auditEvents[0].detail.paths).toEqual(["/总部/研发/前端/"]);
  });

  it("repeated call with the same path creates nothing and writes no audit", async () => {
    const { tx, departments, auditEvents, insertCalls } = seedExisting();

    const first = await findOrCreateDepartmentPath({
      tenantId: "tenant1",
      orgId: "org1",
      path: "总部/研发/前端",
      tx,
    });
    const insertsAfterFirst = insertCalls.length;
    const second = await findOrCreateDepartmentPath({
      tenantId: "tenant1",
      orgId: "org1",
      path: "/总部//研发/前端/",
      tx,
    });

    expect(second.created).toEqual([]);
    expect(second.leafDeptId).toBe(first.leafDeptId);
    expect(insertCalls.length).toBe(insertsAfterFirst);
    expect(auditEvents).toHaveLength(1);
    expect(departments).toHaveLength(3);
  });

  it("creates a new chain segment by segment with advancing parent pointers", async () => {
    const { tx, insertCalls } = seedExisting();

    const result = await findOrCreateDepartmentPath({
      tenantId: "tenant1",
      orgId: "org1",
      path: "总部/市场/华东",
      tx,
    });

    expect(result.created).toEqual(["/总部/市场/", "/总部/市场/华东/"]);
    const deptInserts = insertCalls.filter((c) => c.table === "departments");
    expect(deptInserts).toHaveLength(2);
    expect(deptInserts[0]!.values).toMatchObject({
      tenantId: "tenant1",
      parentId: "d-root",
      name: "市场",
      path: "/总部/市场/",
    });
    expect(deptInserts[1]!.values).toMatchObject({
      tenantId: "tenant1",
      parentId: deptInserts[0]!.values.id,
      name: "华东",
      path: "/总部/市场/华东/",
    });
    expect(result.leafDeptId).toBe(deptInserts[1]!.values.id);
  });
});
