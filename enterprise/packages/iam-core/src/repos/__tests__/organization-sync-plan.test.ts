import { describe, expect, it } from "vitest";

import {
  buildOrganizationSyncPlan,
  type OrgSyncLocalState,
  type OrgSyncSnapshot,
} from "../organization-sync-plan";

// ED-088 (B2): pure diff over a file-delivered organization snapshot.
// External-authoritative: rename/move updates local, new entities are
// created, mapped entities missing from the snapshot are disabled
// (users via status, departments via mapping archive — never deleted),
// unmapped local entities are untouched.

function dept(id: string, name: string, parentId: string | null, path: string) {
  return { id, parentId, name, path };
}

function user(overrides: Record<string, unknown> = {}) {
  return {
    id: "u1",
    email: "alice@example.com",
    displayName: "Alice",
    deptId: "d-rd" as string | null,
    status: "active",
    phone: null,
    employeeNo: null,
    jobTitle: null,
    ...overrides,
  };
}

const baseLocal = (): OrgSyncLocalState => ({
  departments: [
    dept("d-root", "总部", null, "/总部/"),
    dept("d-rd", "研发", "d-root", "/总部/研发/"),
    dept("d-ops", "运维", "d-root", "/总部/运维/"),
  ],
  users: [user()],
  mappings: [
    { entityKind: "department", externalId: "ext-root", localId: "d-root", status: "active" },
    { entityKind: "department", externalId: "ext-rd", localId: "d-rd", status: "active" },
    { entityKind: "department", externalId: "ext-ops", localId: "d-ops", status: "active" },
    { entityKind: "user", externalId: "ext-alice", localId: "u1", status: "active" },
  ],
});

const baseSnapshot = (): OrgSyncSnapshot => ({
  source: "feishu-snapshot",
  departments: [
    { externalId: "ext-root", name: "总部", parentExternalId: null },
    { externalId: "ext-rd", name: "研发", parentExternalId: "ext-root" },
    { externalId: "ext-ops", name: "运维", parentExternalId: "ext-root" },
  ],
  users: [
    {
      externalId: "ext-alice",
      email: "alice@example.com",
      displayName: "Alice",
      deptExternalId: "ext-rd",
    },
  ],
});

describe("ED-088 organization sync pure diff", () => {
  it("rename keeps the mapping: update op, never create", () => {
    const snapshot = baseSnapshot();
    snapshot.departments[1] = { externalId: "ext-rd", name: "研发中心", parentExternalId: "ext-root" };

    const plan = buildOrganizationSyncPlan(snapshot, baseLocal());

    expect(plan.operations).toEqual([
      {
        kind: "department",
        action: "update",
        externalId: "ext-rd",
        localId: "d-rd",
        changes: { name: { from: "研发", to: "研发中心" } },
      },
    ]);
    expect(plan.mappingWrites).toEqual([]);
    expect(plan.summary.departmentsUpdated).toBe(1);
    expect(plan.summary.departmentsCreated).toBe(0);
    expect(plan.conflicts).toEqual([]);
  });

  it("move changes parent only (no rename)", () => {
    const snapshot = baseSnapshot();
    snapshot.departments[2] = { externalId: "ext-ops", name: "运维", parentExternalId: "ext-rd" };

    const plan = buildOrganizationSyncPlan(snapshot, baseLocal());

    expect(plan.operations).toEqual([
      {
        kind: "department",
        action: "update",
        externalId: "ext-ops",
        localId: "d-ops",
        changes: { parentExternalId: { fromLocalId: "d-root", toExternalId: "ext-rd" } },
      },
    ]);
    expect(plan.summary.departmentsUpdated).toBe(1);
  });

  it("creates new department and new user, ordered parents before dept creates", () => {
    const snapshot = baseSnapshot();
    snapshot.departments.push(
      { externalId: "ext-qa", name: "质量", parentExternalId: "ext-rd" },
      { externalId: "ext-lab", name: "实验室", parentExternalId: "ext-qa" },
    );
    snapshot.users.push({
      externalId: "ext-bob",
      email: "bob@example.com",
      displayName: "Bob",
      deptExternalId: "ext-lab",
    });

    const plan = buildOrganizationSyncPlan(snapshot, baseLocal());
    const kinds = plan.operations.map((op) => `${op.kind}:${op.action}:${op.externalId}`);

    expect(kinds).toEqual([
      "department:create:ext-qa",
      "department:create:ext-lab",
      "user:create:ext-bob",
    ]);
    expect(plan.operations[0]).toMatchObject({ parentExternalId: "ext-rd" });
    expect(plan.operations[2]).toMatchObject({ deptExternalId: "ext-lab", email: "bob@example.com" });
    expect(plan.mappingWrites).toEqual([
      { entityKind: "department", externalId: "ext-lab", localId: null, status: "active" },
      { entityKind: "department", externalId: "ext-qa", localId: null, status: "active" },
      { entityKind: "user", externalId: "ext-bob", localId: null, status: "active" },
    ]);
    expect(plan.summary).toMatchObject({
      departmentsCreated: 2,
      usersCreated: 1,
      mappingsWritten: 3,
    });
  });

  it("mapped user missing from snapshot -> disable op + mapping disabled; mapped dept missing -> disable op", () => {
    const snapshot: OrgSyncSnapshot = {
      departments: [
        { externalId: "ext-root", name: "总部", parentExternalId: null },
        { externalId: "ext-rd", name: "研发", parentExternalId: "ext-root" },
      ],
      users: [],
    };

    const plan = buildOrganizationSyncPlan(snapshot, baseLocal());

    expect(plan.operations).toEqual([
      { kind: "user", action: "disable", externalId: "ext-alice", localId: "u1" },
      { kind: "department", action: "disable", externalId: "ext-ops", localId: "d-ops" },
    ]);
    expect(plan.mappingWrites).toEqual([
      { entityKind: "department", externalId: "ext-ops", localId: "d-ops", status: "disabled" },
      { entityKind: "user", externalId: "ext-alice", localId: "u1", status: "disabled" },
    ]);
    expect(plan.summary).toMatchObject({ usersDisabled: 1, departmentsDisabled: 1 });
  });

  it("unmapped local entities are untouched and counted as skipped-unmapped", () => {
    const local = baseLocal();
    local.departments.push(dept("d-local", "本地部门", "d-root", "/总部/本地部门/"));
    local.users.push(user({ id: "u-local", email: "local@example.com", displayName: "Local" }));

    const plan = buildOrganizationSyncPlan(baseSnapshot(), local);

    expect(plan.operations).toEqual([]);
    expect(plan.mappingWrites).toEqual([]);
    expect(plan.summary.skippedUnmappedDepartments).toBe(1);
    expect(plan.summary.skippedUnmappedUsers).toBe(1);
  });

  it("identical snapshot is a no-op diff (idempotent)", () => {
    const plan = buildOrganizationSyncPlan(baseSnapshot(), baseLocal());
    expect(plan.operations).toEqual([]);
    expect(plan.mappingWrites).toEqual([]);
    expect(plan.summary).toMatchObject({
      departmentsCreated: 0,
      departmentsUpdated: 0,
      departmentsDisabled: 0,
      usersCreated: 0,
      usersUpdated: 0,
      usersDisabled: 0,
      mappingsWritten: 0,
      conflicts: 0,
    });
  });

  it("deterministic ordering regardless of snapshot input order", () => {
    const snapshot = baseSnapshot();
    snapshot.departments = [...snapshot.departments].reverse();
    snapshot.departments.push({ externalId: "ext-qa", name: "质量", parentExternalId: "ext-rd" });
    snapshot.users.push(
      { externalId: "ext-carol", email: "carol@example.com", displayName: "Carol", deptExternalId: null },
      { externalId: "ext-bob", email: "bob@example.com", displayName: "Bob", deptExternalId: "ext-qa" },
    );

    const a = buildOrganizationSyncPlan(snapshot, baseLocal());
    const shuffled: OrgSyncSnapshot = {
      ...snapshot,
      departments: [...snapshot.departments].reverse(),
      users: [...snapshot.users].reverse(),
    };
    const b = buildOrganizationSyncPlan(shuffled, baseLocal());

    expect(b).toEqual(a);
    expect(a.operations.map((op) => `${op.kind}:${op.action}:${op.externalId}`)).toEqual([
      "department:create:ext-qa",
      "user:create:ext-bob",
      "user:create:ext-carol",
    ]);
  });

  it("adopts unmapped local user by email (link) and applies field updates", () => {
    const local: OrgSyncLocalState = {
      departments: [dept("d-root", "总部", null, "/总部/")],
      users: [user({ id: "u9", deptId: null, displayName: "Alice Old" })],
      mappings: [
        { entityKind: "department", externalId: "ext-root", localId: "d-root", status: "active" },
      ],
    };
    const snapshot: OrgSyncSnapshot = {
      departments: [{ externalId: "ext-root", name: "总部", parentExternalId: null }],
      users: [
        {
          externalId: "ext-alice",
          email: "ALICE@example.com",
          displayName: "Alice New",
          deptExternalId: "ext-root",
        },
      ],
    };

    const plan = buildOrganizationSyncPlan(snapshot, local);

    expect(plan.operations).toEqual([
      {
        kind: "user",
        action: "update",
        externalId: "ext-alice",
        localId: "u9",
        changes: {
          displayName: { from: "Alice Old", to: "Alice New" },
          deptExternalId: { fromLocalId: null, toExternalId: "ext-root" },
        },
      },
    ]);
    expect(plan.mappingWrites).toEqual([
      { entityKind: "user", externalId: "ext-alice", localId: "u9", status: "active" },
    ]);
    expect(plan.summary).toMatchObject({ usersUpdated: 1, usersCreated: 0, skippedUnmappedUsers: 0 });
  });

  it("adopts unmapped local department by identical path", () => {
    const local: OrgSyncLocalState = {
      departments: [
        dept("d-root", "总部", null, "/总部/"),
        dept("d-rd-local", "研发", "d-root", "/总部/研发/"),
      ],
      users: [],
      mappings: [
        { entityKind: "department", externalId: "ext-root", localId: "d-root", status: "active" },
      ],
    };
    const snapshot: OrgSyncSnapshot = {
      departments: [
        { externalId: "ext-root", name: "总部", parentExternalId: null },
        { externalId: "ext-rd", name: "研发", parentExternalId: "ext-root" },
      ],
      users: [],
    };

    const plan = buildOrganizationSyncPlan(snapshot, local);

    expect(plan.operations).toEqual([]);
    expect(plan.mappingWrites).toEqual([
      { entityKind: "department", externalId: "ext-rd", localId: "d-rd-local", status: "active" },
    ]);
    expect(plan.summary).toMatchObject({ departmentsCreated: 0, skippedUnmappedDepartments: 0 });
  });

  it("user move + rename + explicit disable status combine into one update; dangling dept ref conflicts", () => {
    const snapshot = baseSnapshot();
    snapshot.users[0] = {
      externalId: "ext-alice",
      email: "alice@example.com",
      displayName: "Alice Renamed",
      deptExternalId: "ext-ops",
      status: "disabled",
    };

    const plan = buildOrganizationSyncPlan(snapshot, baseLocal());
    expect(plan.operations).toEqual([
      {
        kind: "user",
        action: "update",
        externalId: "ext-alice",
        localId: "u1",
        changes: {
          displayName: { from: "Alice", to: "Alice Renamed" },
          deptExternalId: { fromLocalId: "d-rd", toExternalId: "ext-ops" },
          status: { from: "active", to: "disabled" },
        },
      },
    ]);

    const dangling = baseSnapshot();
    dangling.users[0] = { ...dangling.users[0]!, deptExternalId: "ext-ghost" };
    const danglingPlan = buildOrganizationSyncPlan(dangling, baseLocal());
    expect(danglingPlan.operations).toEqual([]);
    expect(danglingPlan.conflicts).toEqual([
      { entityKind: "user", externalId: "ext-alice", reason: "user-department-not-in-snapshot" },
    ]);
  });

  it("reactivates a previously disabled mapping when entity reappears", () => {
    const local = baseLocal();
    local.mappings = local.mappings.map((m) =>
      m.externalId === "ext-ops" ? { ...m, status: "disabled" } : m,
    );
    local.users[0] = user({ status: "disabled" });
    local.mappings = local.mappings.map((m) =>
      m.externalId === "ext-alice" ? { ...m, status: "disabled" } : m,
    );

    const snapshot = baseSnapshot();
    snapshot.users[0] = { ...snapshot.users[0]!, status: "active" };

    const plan = buildOrganizationSyncPlan(snapshot, local);

    expect(plan.operations).toEqual([
      {
        kind: "user",
        action: "update",
        externalId: "ext-alice",
        localId: "u1",
        changes: { status: { from: "disabled", to: "active" } },
      },
    ]);
    expect(plan.mappingWrites).toEqual([
      { entityKind: "department", externalId: "ext-ops", localId: "d-ops", status: "active" },
      { entityKind: "user", externalId: "ext-alice", localId: "u1", status: "active" },
    ]);
  });

  it("duplicate external ids / invalid rows become conflicts, first occurrence wins", () => {
    const snapshot = baseSnapshot();
    snapshot.departments.push({ externalId: "ext-rd", name: "重复", parentExternalId: "ext-root" });
    snapshot.users.push(
      { externalId: "ext-alice", email: "other@example.com", displayName: "Dup", deptExternalId: null },
      { externalId: "ext-bad", email: "not-an-email", displayName: "Bad", deptExternalId: null },
    );

    const plan = buildOrganizationSyncPlan(snapshot, baseLocal());

    expect(plan.operations).toEqual([]);
    expect(plan.conflicts).toEqual([
      { entityKind: "department", externalId: "ext-rd", reason: "duplicate-external-id" },
      { entityKind: "user", externalId: "ext-alice", reason: "duplicate-external-id" },
      { entityKind: "user", externalId: "ext-bad", reason: "invalid-user" },
    ]);
    expect(plan.summary.conflicts).toBe(3);
  });

  it("unmapped snapshot user whose email is mapped to another external id conflicts instead of creating", () => {
    const snapshot = baseSnapshot();
    snapshot.users = [
      {
        externalId: "ext-intruder",
        email: "alice@example.com",
        displayName: "Alice Clone",
        deptExternalId: null,
      },
    ];

    const plan = buildOrganizationSyncPlan(snapshot, baseLocal());

    // ext-alice is absent from the snapshot (disable op); the intruder row
    // collides with the mapped local email and must not create a second row.
    expect(plan.operations).toEqual([
      { kind: "user", action: "disable", externalId: "ext-alice", localId: "u1" },
    ]);
    expect(plan.conflicts).toEqual([
      { entityKind: "user", externalId: "ext-intruder", reason: "user-email-collision" },
    ]);
    expect(plan.summary.usersCreated).toBe(0);
  });

  it("accepts multi-dot emails and rejects malformed addresses", () => {
    const snapshot = baseSnapshot();
    snapshot.users.push(
      {
        externalId: "ext-ada",
        email: "Ada@mail.example.com",
        displayName: "Ada",
        deptExternalId: "ext-rd",
      },
      { externalId: "ext-trail", email: "pat@example.com.", displayName: "Pat", deptExternalId: null },
      { externalId: "ext-bare", email: "not-an-email", displayName: "Bare", deptExternalId: null },
      { externalId: "ext-dot", email: "a@b.", displayName: "Dot", deptExternalId: null },
      { externalId: "ext-space", email: "a b@example.com", displayName: "Space", deptExternalId: null },
    );

    const plan = buildOrganizationSyncPlan(snapshot, baseLocal());
    const created = plan.operations.filter((op) => op.kind === "user" && op.action === "create");

    expect(created.map((op) => ("email" in op ? op.email : ""))).toEqual([
      "ada@mail.example.com",
      "pat@example.com.",
    ]);
    expect(plan.conflicts).toEqual([
      { entityKind: "user", externalId: "ext-bare", reason: "invalid-user" },
      { entityKind: "user", externalId: "ext-dot", reason: "invalid-user" },
      { entityKind: "user", externalId: "ext-space", reason: "invalid-user" },
    ]);
  });
});
