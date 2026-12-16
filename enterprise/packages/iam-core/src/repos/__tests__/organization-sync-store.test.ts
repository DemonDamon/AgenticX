import { getTableColumns, getTableName } from "drizzle-orm";
import { describe, expect, it } from "vitest";

import * as pgStore from "../organization-sync";
import { mysqlOrganizationSync } from "../mysql/organization-sync";
import type { OrgSyncSnapshot } from "../organization-sync-plan";

// ED-088 layer B (offline synthetic): the real dialect store functions run
// against an in-memory fake at the lowest data-access seam (injected
// deps.db), adapting the ED-091 skill-versions fake. The fake interprets
// drizzle eq/and/isNull conditions by column name so tenant scoping is
// genuinely filtered.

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

const TABLE_KEYS: Record<string, string> = {
  departments: "departments",
  users: "users",
  organizations: "organizations",
  roles: "roles",
  user_roles: "userRoles",
  organization_sync_mappings: "mappings",
  organization_sync_runs: "runs",
  audit_events: "auditEvents",
};

function makeFakeDb(seed: Record<string, any[]>) {
  const state: Record<string, any[]> = {};
  for (const key of Object.values(TABLE_KEYS)) state[key] = (seed[key] ?? []).map((r) => ({ ...r }));
  const rowsOf = (table: any): any[] => state[TABLE_KEYS[getTableName(table)]!] ?? [];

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
      let rows = rowsOf(this.table).filter((r) => matchRow(this.cond, r, this.table));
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
      const rows = rowsOf(this.table);
      const updated: any[] = [];
      for (const row of rows) {
        if (matchRow(this.cond, row, this.table)) {
          Object.assign(row, this.setObj);
          updated.push({ ...row });
        }
      }
      return updated;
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
    transaction: async (cb: (tx: any) => Promise<unknown>) => cb(db),
  };
  return { db, state: state as any };
}

const NOW = new Date("2026-02-01T00:00:00.000Z");
const ACTOR = {
  kind: "user" as const,
  tenantId: "tenant1",
  userId: "admin1",
  scopes: ["user:create"],
};

function seed() {
  return {
    organizations: [
      { id: "org1", tenantId: "tenant1", name: "Org1", createdAt: NOW, updatedAt: NOW },
      { id: "org2", tenantId: "tenant2", name: "Org2", createdAt: NOW, updatedAt: NOW },
    ],
    departments: [
      { id: "d-root", tenantId: "tenant1", orgId: "org1", parentId: null, name: "总部", path: "/总部/", createdAt: NOW, updatedAt: NOW },
      { id: "d-rd", tenantId: "tenant1", orgId: "org1", parentId: "d-root", name: "研发", path: "/总部/研发/", createdAt: NOW, updatedAt: NOW },
      { id: "d-other", tenantId: "tenant2", orgId: "org2", parentId: null, name: "OtherScope", path: "/OtherScope/", createdAt: NOW, updatedAt: NOW },
    ],
    users: [
      {
        id: "u1", tenantId: "tenant1", deptId: "d-rd", email: "alice@example.com",
        displayName: "Alice", passwordHash: "hash:orig", mustChangePassword: false,
        status: "active", phone: null, employeeNo: null, jobTitle: null,
        failedLoginCount: 0, lockedUntil: null, isDeleted: false, deletedAt: null,
        createdAt: NOW, updatedAt: NOW,
      },
      {
        id: "u-other", tenantId: "tenant2", deptId: "d-other", email: "alice@example.com",
        displayName: "Other Alice", passwordHash: "hash:other", mustChangePassword: false,
        status: "active", phone: null, employeeNo: null, jobTitle: null,
        failedLoginCount: 0, lockedUntil: null, isDeleted: false, deletedAt: null,
        createdAt: NOW, updatedAt: NOW,
      },
    ],
    roles: [
      { id: "role-member", tenantId: "tenant1", code: "member", name: "Member", scopes: [], immutable: false, createdAt: NOW, updatedAt: NOW },
    ],
    userRoles: [],
    mappings: [
      { id: "m1", tenantId: "tenant1", entityKind: "department", externalId: "ext-root", localId: "d-root", status: "active", createdAt: NOW, updatedAt: NOW },
      { id: "m2", tenantId: "tenant1", entityKind: "department", externalId: "ext-rd", localId: "d-rd", status: "active", createdAt: NOW, updatedAt: NOW },
      { id: "m3", tenantId: "tenant1", entityKind: "user", externalId: "ext-alice", localId: "u1", status: "active", createdAt: NOW, updatedAt: NOW },
      { id: "m4", tenantId: "tenant2", entityKind: "department", externalId: "ext-root", localId: "d-other", status: "active", createdAt: NOW, updatedAt: NOW },
    ],
    runs: [],
    auditEvents: [],
  };
}

const SNAPSHOT: OrgSyncSnapshot = {
  source: "feishu-snapshot",
  departments: [
    { externalId: "ext-root", name: "总部", parentExternalId: null },
    { externalId: "ext-rd", name: "研发中心", parentExternalId: "ext-root" },
    { externalId: "ext-qa", name: "质量", parentExternalId: "ext-rd" },
  ],
  users: [
    { externalId: "ext-alice", email: "alice@example.com", displayName: "Alice2", deptExternalId: "ext-qa" },
    { externalId: "ext-bob", email: "bob@example.com", displayName: "Bob", deptExternalId: "ext-qa" },
  ],
};

const dialects = [
  {
    name: "postgresql",
    preview: (tenantId: string, snap: OrgSyncSnapshot, deps: any) => pgStore.previewOrganizationSync(tenantId, snap, deps),
    apply: (tenantId: string, snap: OrgSyncSnapshot, deps: any, actor: any = ACTOR) =>
      pgStore.applyOrganizationSync(tenantId, snap, { actor }, deps),
  },
  {
    name: "mysql",
    preview: (tenantId: string, snap: OrgSyncSnapshot, deps: any) => mysqlOrganizationSync.previewOrganizationSync(tenantId, snap, deps),
    apply: (tenantId: string, snap: OrgSyncSnapshot, deps: any, actor: any = ACTOR) =>
      mysqlOrganizationSync.applyOrganizationSync(tenantId, snap, { actor }, deps),
  },
] as const;

function depsFor(db: unknown) {
  return {
    db,
    now: NOW,
    hashPassword: async (plain: string) => `hash:${plain}`,
    generatePassword: () => "fixed-secret",
  };
}

describe.each(dialects)("ED-088 organization sync store ($name, layer B synthetic)", ({ preview, apply }) => {
  it("preview computes the plan and writes nothing", async () => {
    const { db, state } = makeFakeDb(seed());
    const before = JSON.stringify(state);
    const plan = await preview("tenant1", SNAPSHOT, depsFor(db));
    expect(plan.summary).toMatchObject({
      departmentsCreated: 1,
      departmentsUpdated: 1,
      usersCreated: 1,
      usersUpdated: 1,
    });
    expect(JSON.stringify(state)).toBe(before);
  });

  it("apply writes departments/users/mappings/run record with preimage and audit, without touching passwords", async () => {
    const { db, state } = makeFakeDb(seed());
    const result = await apply("tenant1", SNAPSHOT, depsFor(db));

    expect(result.runId).toBeTruthy();
    expect(result.summary).toMatchObject({
      departmentsCreated: 1,
      departmentsUpdated: 1,
      usersCreated: 1,
      usersUpdated: 1,
      mappingsWritten: 2,
    });

    const rd = state.departments.find((d: any) => d.id === "d-rd")!;
    expect(rd.name).toBe("研发中心");
    expect(rd.path).toBe("/总部/研发中心/");

    const qa = state.departments.find((d: any) => d.name === "质量")!;
    expect(qa.path).toBe("/总部/研发中心/质量/");
    expect(qa.parentId).toBe("d-rd");
    expect(qa.tenantId).toBe("tenant1");

    const alice = state.users.find((u: any) => u.id === "u1")!;
    expect(alice.displayName).toBe("Alice2");
    expect(alice.deptId).toBe(qa.id);
    expect(alice.passwordHash).toBe("hash:orig");

    const bob = state.users.find((u: any) => u.email === "bob@example.com")!;
    expect(bob.status).toBe("active");
    expect(bob.deptId).toBe(qa.id);
    expect(bob.passwordHash).toBe("hash:fixed-secret");
    expect(
      state.userRoles.some((r: any) => r.userId === bob.id && r.roleId === "role-member"),
    ).toBe(true);

    const qaMapping = state.mappings.find(
      (m: any) => m.tenantId === "tenant1" && m.externalId === "ext-qa",
    )!;
    expect(qaMapping.localId).toBe(qa.id);
    expect(qaMapping.status).toBe("active");
    const bobMapping = state.mappings.find(
      (m: any) => m.tenantId === "tenant1" && m.externalId === "ext-bob",
    )!;
    expect(bobMapping.localId).toBe(bob.id);

    const runs = state.runs.filter((r: any) => r.tenantId === "tenant1");
    expect(runs).toHaveLength(1);
    expect(runs[0].id).toBe(result.runId);
    expect(runs[0].status).toBe("applied");
    expect(runs[0].triggeredBy).toBe("admin1");
    expect(runs[0].source).toBe("feishu-snapshot");
    expect(runs[0].operations).toHaveLength(result.plan.operations.length);
    const preByExt = new Map(
      (runs[0].preimage as any[]).map((p) => [`${p.kind}:${p.action}:${p.externalId}`, p]),
    );
    expect(preByExt.get("department:update:ext-rd")?.before).toMatchObject({
      name: "研发",
      path: "/总部/研发/",
    });
    expect(preByExt.get("user:update:ext-alice")?.before).toMatchObject({
      displayName: "Alice",
      deptId: "d-rd",
    });
    expect(preByExt.get("department:create:ext-qa")?.localId).toBe(qa.id);
    expect(preByExt.get("user:create:ext-bob")?.localId).toBe(bob.id);

    expect(state.auditEvents).toHaveLength(1);
    expect(state.auditEvents[0].eventType).toBe("iam.organization_sync.apply");
    expect(state.auditEvents[0].targetId).toBe(result.runId);
  });

  it("second sync with the same snapshot is a no-op diff (idempotent)", async () => {
    const { db, state } = makeFakeDb(seed());
    await apply("tenant1", SNAPSHOT, depsFor(db));
    const afterFirst = JSON.parse(
      JSON.stringify({
        departments: state.departments,
        users: state.users,
        mappings: state.mappings,
        userRoles: state.userRoles,
      }),
    );

    const plan2 = await preview("tenant1", SNAPSHOT, depsFor(db));
    expect(plan2.operations).toEqual([]);
    expect(plan2.mappingWrites).toEqual([]);

    const result2 = await apply("tenant1", SNAPSHOT, depsFor(db));
    expect(result2.summary).toMatchObject({
      departmentsCreated: 0,
      departmentsUpdated: 0,
      usersCreated: 0,
      usersUpdated: 0,
    });
    expect(
      JSON.parse(
        JSON.stringify({
          departments: state.departments,
          users: state.users,
          mappings: state.mappings,
          userRoles: state.userRoles,
        }),
      ),
    ).toEqual(afterFirst);
    // a second run record is still kept (empty operations, rollback trivial)
    expect(state.runs.filter((r: any) => r.tenantId === "tenant1")).toHaveLength(2);
  });

  it("cross-tenant isolation: other tenant mapping/state is invisible and untouched", async () => {
    const { db, state } = makeFakeDb(seed());
    const before = JSON.stringify(state);

    const plan = await preview("tenant2", SNAPSHOT, depsFor(db));
    // tenant2 sees only its own ext-root mapping (d-other); tenant1 rows are invisible
    expect(plan.operations).toContainEqual({
      kind: "department",
      action: "update",
      externalId: "ext-root",
      localId: "d-other",
      changes: { name: { from: "OtherScope", to: "总部" } },
    });
    expect(
      plan.operations.some(
        (op) =>
          (op.kind === "department" || op.kind === "user") &&
          op.action !== "create" &&
          (op.localId === "d-rd" || op.localId === "d-root" || op.localId === "u1"),
      ),
    ).toBe(false);
    expect(JSON.stringify(state)).toBe(before);

    const tenant2Snapshot: OrgSyncSnapshot = {
      departments: [{ externalId: "ext-root", name: "OtherScope", parentExternalId: null }],
      users: [],
    };
    const result = await apply("tenant2", tenant2Snapshot, depsFor(db), {
      kind: "user",
      tenantId: "tenant2",
      userId: "admin2",
      scopes: ["user:create"],
    });
    expect(result.summary).toMatchObject({ departmentsUpdated: 0, usersDisabled: 0 });
    const u1 = state.users.find((u: any) => u.id === "u1")!;
    expect(u1.status).toBe("active");
    expect(state.runs.filter((r: any) => r.tenantId === "tenant1")).toHaveLength(0);
    expect(state.mappings.filter((m: any) => m.tenantId === "tenant1")).toHaveLength(3);
  });
});
