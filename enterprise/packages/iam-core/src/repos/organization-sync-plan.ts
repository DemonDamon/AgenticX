/**
 * ED-088（B2 裁决）· 组织同步纯差异计划。
 *
 * 输入是文件交付的组织快照（部门树 + 用户及其部门归属/外部标识）与本地
 * 现状（部门行、用户行、独立映射行），输出有序处置清单与预览计数。
 * 本函数不读写数据库、不生成本地主键——新建实体的映射行在计划中以
 * `localId: null` 占位，由执行层落库后回填。
 *
 * 裁决口径（外部权威）：改名/移动更新本地、新增创建、映射实体缺席于
 * 快照时停用（用户走 `status=disabled` 现行面；部门无停用列，本切片只
 * 把映射归档为 disabled 且绝不删行）；无映射的本地实体不在快照范围内，
 * 永不处置，仅计入 skipped-unmapped。
 */

export type OrgSyncEntityKind = "department" | "user";

export interface OrgSyncExternalDepartment {
  externalId: string;
  name: string;
  parentExternalId: string | null;
}

export interface OrgSyncExternalUser {
  externalId: string;
  email: string;
  displayName: string;
  deptExternalId: string | null;
  phone?: string | null;
  employeeNo?: string | null;
  jobTitle?: string | null;
  status?: string | null;
}

export interface OrgSyncSnapshot {
  source?: string;
  departments: OrgSyncExternalDepartment[];
  users: OrgSyncExternalUser[];
}

export interface OrgSyncLocalDepartment {
  id: string;
  parentId: string | null;
  name: string;
  path: string;
}

export interface OrgSyncLocalUser {
  id: string;
  email: string;
  displayName: string;
  deptId: string | null;
  status: string;
  phone: string | null;
  employeeNo: string | null;
  jobTitle: string | null;
}

export interface OrgSyncMapping {
  entityKind: OrgSyncEntityKind;
  externalId: string;
  localId: string;
  status: string;
}

export interface OrgSyncLocalState {
  departments: OrgSyncLocalDepartment[];
  users: OrgSyncLocalUser[];
  mappings: OrgSyncMapping[];
}

export interface OrgSyncFieldChange<T> {
  from: T;
  to: T;
}

export interface OrgSyncDepartmentChanges {
  name?: OrgSyncFieldChange<string>;
  parentExternalId?: { fromLocalId: string | null; toExternalId: string | null };
}

export interface OrgSyncUserChanges {
  displayName?: OrgSyncFieldChange<string>;
  email?: OrgSyncFieldChange<string>;
  deptExternalId?: { fromLocalId: string | null; toExternalId: string | null };
  status?: OrgSyncFieldChange<string>;
  phone?: OrgSyncFieldChange<string | null>;
  employeeNo?: OrgSyncFieldChange<string | null>;
  jobTitle?: OrgSyncFieldChange<string | null>;
}

export type OrgSyncOperation =
  | {
      kind: "department";
      action: "create";
      externalId: string;
      name: string;
      parentExternalId: string | null;
    }
  | {
      kind: "department";
      action: "update";
      externalId: string;
      localId: string;
      changes: OrgSyncDepartmentChanges;
    }
  | { kind: "department"; action: "disable"; externalId: string; localId: string }
  | {
      kind: "user";
      action: "create";
      externalId: string;
      email: string;
      displayName: string;
      deptExternalId: string | null;
      phone: string | null;
      employeeNo: string | null;
      jobTitle: string | null;
    }
  | {
      kind: "user";
      action: "update";
      externalId: string;
      localId: string;
      changes: OrgSyncUserChanges;
    }
  | { kind: "user"; action: "disable"; externalId: string; localId: string };

export interface OrgSyncMappingWrite {
  entityKind: OrgSyncEntityKind;
  externalId: string;
  /** 新建实体为 null（执行层落库后回填）；其余为已知本地主键。 */
  localId: string | null;
  status: "active" | "disabled";
}

export interface OrgSyncConflict {
  entityKind: OrgSyncEntityKind;
  externalId: string;
  reason: string;
}

export interface OrgSyncSummary {
  departmentsCreated: number;
  departmentsUpdated: number;
  departmentsDisabled: number;
  usersCreated: number;
  usersUpdated: number;
  usersDisabled: number;
  mappingsWritten: number;
  conflicts: number;
  skippedUnmappedDepartments: number;
  skippedUnmappedUsers: number;
}

export interface OrgSyncPlan {
  operations: OrgSyncOperation[];
  mappingWrites: OrgSyncMappingWrite[];
  conflicts: OrgSyncConflict[];
  summary: OrgSyncSummary;
}

// JS \s, without a backtracking email regex. Equivalent to
// /^[^\s@]+@[^\s@]+\.[^\s@]+$/: one @, non-empty local, and some '.' in the
// domain that has at least one character on each side (later dots may trail).
function hasJsWhitespace(value: string): boolean {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (
      code === 0x09 ||
      code === 0x0a ||
      code === 0x0b ||
      code === 0x0c ||
      code === 0x0d ||
      code === 0x20 ||
      code === 0xa0 ||
      code === 0xfeff ||
      code === 0x1680 ||
      code === 0x2028 ||
      code === 0x2029 ||
      code === 0x202f ||
      code === 0x205f ||
      code === 0x3000 ||
      (code >= 0x2000 && code <= 0x200a)
    ) {
      return true;
    }
  }
  return false;
}

function isSyncEmail(email: string): boolean {
  if (!email || hasJsWhitespace(email)) return false;
  const at = email.indexOf("@");
  if (at <= 0 || email.indexOf("@", at + 1) !== -1) return false;
  const domain = email.slice(at + 1);
  for (let i = 1; i < domain.length - 1; i += 1) {
    if (domain.charCodeAt(i) === 46) return true;
  }
  return false;
}

function trimOrEmpty(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function trimOrNull(value: unknown): string | null {
  if (value == null) return null;
  const trimmed = String(value).trim();
  return trimmed === "" ? null : trimmed;
}

function cmpStr(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

type DeptResolution =
  | { status: "local"; localId: string }
  | { status: "create-pending" }
  | { status: "unresolvable" };

export function buildOrganizationSyncPlan(
  snapshot: OrgSyncSnapshot,
  local: OrgSyncLocalState,
): OrgSyncPlan {
  const conflicts: OrgSyncConflict[] = [];

  // ── 快照归一：首次出现胜，重复/非法仅记冲突 ──────────────────────────
  const presentDeptIds = new Set<string>();
  const snapshotDepts = new Map<string, { externalId: string; name: string; parentExternalId: string | null }>();
  for (const raw of snapshot.departments ?? []) {
    const externalId = trimOrEmpty(raw?.externalId);
    if (externalId) presentDeptIds.add(externalId);
    const name = trimOrEmpty(raw?.name);
    if (!externalId || !name) {
      conflicts.push({ entityKind: "department", externalId, reason: "invalid-department" });
      continue;
    }
    if (snapshotDepts.has(externalId)) {
      conflicts.push({ entityKind: "department", externalId, reason: "duplicate-external-id" });
      continue;
    }
    snapshotDepts.set(externalId, {
      externalId,
      name,
      parentExternalId: trimOrNull(raw?.parentExternalId),
    });
  }

  const presentUserIds = new Set<string>();
  const snapshotUsers = new Map<
    string,
    {
      externalId: string;
      email: string;
      displayName: string;
      deptExternalId: string | null;
      phone?: string | null;
      employeeNo?: string | null;
      jobTitle?: string | null;
      status?: string | null;
    }
  >();
  const snapshotEmails = new Set<string>();
  for (const raw of snapshot.users ?? []) {
    const externalId = trimOrEmpty(raw?.externalId);
    if (externalId) presentUserIds.add(externalId);
    const email = trimOrEmpty(raw?.email).toLowerCase();
    const displayName = trimOrEmpty(raw?.displayName);
    if (!externalId || !isSyncEmail(email) || !displayName) {
      conflicts.push({ entityKind: "user", externalId, reason: "invalid-user" });
      continue;
    }
    if (snapshotUsers.has(externalId)) {
      conflicts.push({ entityKind: "user", externalId, reason: "duplicate-external-id" });
      continue;
    }
    if (snapshotEmails.has(email)) {
      conflicts.push({ entityKind: "user", externalId, reason: "duplicate-email" });
      continue;
    }
    snapshotEmails.add(email);
    snapshotUsers.set(externalId, {
      externalId,
      email,
      displayName,
      deptExternalId: trimOrNull(raw?.deptExternalId),
      phone: raw?.phone === undefined ? undefined : trimOrNull(raw.phone),
      employeeNo: raw?.employeeNo === undefined ? undefined : trimOrNull(raw.employeeNo),
      jobTitle: raw?.jobTitle === undefined ? undefined : trimOrNull(raw.jobTitle),
      status: raw?.status === undefined ? undefined : trimOrNull(raw.status),
    });
  }

  // ── 本地索引 ────────────────────────────────────────────────────────
  const localDeptById = new Map(local.departments.map((d) => [d.id, d]));
  const localUserById = new Map(local.users.map((u) => [u.id, u]));
  const localUserByEmail = new Map(
    local.users.map((u) => [u.email.trim().toLowerCase(), u]),
  );
  const deptMappingByExternal = new Map<string, OrgSyncMapping>();
  const userMappingByExternal = new Map<string, OrgSyncMapping>();
  const mappedDeptLocalIds = new Set<string>();
  const mappedUserLocalIds = new Set<string>();
  for (const m of local.mappings) {
    if (m.entityKind === "department") {
      deptMappingByExternal.set(m.externalId, m);
      mappedDeptLocalIds.add(m.localId);
    } else {
      userMappingByExternal.set(m.externalId, m);
      mappedUserLocalIds.add(m.localId);
    }
  }

  const mappingWrites: OrgSyncMappingWrite[] = [];
  const deptCreates: OrgSyncOperation[] = [];
  const deptUpdates: OrgSyncOperation[] = [];
  const userCreates: OrgSyncOperation[] = [];
  const userUpdates: OrgSyncOperation[] = [];

  // ── 部门按父先行解析（拓扑序；环成员强制根置并记冲突）──────────────
  const effectiveParent = new Map<string, string | null>();
  const danglingParent = new Set<string>();
  for (const dept of snapshotDepts.values()) {
    effectiveParent.set(dept.externalId, dept.parentExternalId);
    if (dept.parentExternalId !== null && !snapshotDepts.has(dept.parentExternalId)) {
      danglingParent.add(dept.externalId);
    }
  }

  const resolution = new Map<string, DeptResolution>();
  const orderedDeptIds: string[] = [];
  const remaining = new Set(snapshotDepts.keys());
  const resolveParent = (externalId: string): DeptResolution | undefined =>
    resolution.get(externalId);

  const resolveDepartment = (externalId: string): void => {
    const dept = snapshotDepts.get(externalId)!;
    const parentExternalId = effectiveParent.get(externalId) ?? null;
    const isDangling = danglingParent.has(externalId);
    if (isDangling) {
      conflicts.push({
        entityKind: "department",
        externalId,
        reason: "department-parent-not-in-snapshot",
      });
    }
    const parentResolution: DeptResolution | undefined =
      parentExternalId === null || isDangling ? undefined : resolveParent(parentExternalId);

    const finishLocal = (localId: string, isAdoption: boolean): void => {
      resolution.set(externalId, { status: "local", localId });
      const localDept = localDeptById.get(localId)!;
      const changes: OrgSyncDepartmentChanges = {};
      if (localDept.name !== dept.name) {
        changes.name = { from: localDept.name, to: dept.name };
      }
      if (!isDangling) {
        if (parentExternalId === null) {
          if (localDept.parentId !== null) {
            changes.parentExternalId = { fromLocalId: localDept.parentId, toExternalId: null };
          }
        } else if (parentResolution?.status === "local") {
          if (localDept.parentId !== parentResolution.localId) {
            changes.parentExternalId = {
              fromLocalId: localDept.parentId,
              toExternalId: parentExternalId,
            };
          }
        } else if (parentResolution?.status === "create-pending") {
          changes.parentExternalId = {
            fromLocalId: localDept.parentId,
            toExternalId: parentExternalId,
          };
        }
        // unresolvable parent: parent pointer unchanged (conflict already recorded at parent)
      }
      if (Object.keys(changes).length > 0) {
        deptUpdates.push({
          kind: "department",
          action: "update",
          externalId,
          localId,
          changes,
        });
      }
      const mapping = deptMappingByExternal.get(externalId);
      if (!mapping || isAdoption) {
        mappingWrites.push({ entityKind: "department", externalId, localId, status: "active" });
      } else if (mapping.status !== "active") {
        mappingWrites.push({ entityKind: "department", externalId, localId, status: "active" });
      }
    };

    const mapping = deptMappingByExternal.get(externalId);
    if (mapping) {
      const localDept = localDeptById.get(mapping.localId);
      if (!localDept) {
        conflicts.push({ entityKind: "department", externalId, reason: "mapped-local-row-missing" });
        resolution.set(externalId, { status: "unresolvable" });
        return;
      }
      finishLocal(mapping.localId, false);
      return;
    }

    // 无映射：父链全为已知本地时按最终路径收养同路径未映射本地部门；
    // 否则新建（执行层以插入冲突兜底报错）。
    const parentChainLocal =
      parentExternalId === null ||
      isDangling ||
      parentResolution?.status === "local";
    let adopted: OrgSyncLocalDepartment | undefined;
    if (parentChainLocal) {
      const segments: string[] = [];
      let cursor: string | null = externalId;
      const seenCursor = new Set<string>();
      while (cursor && snapshotDepts.has(cursor) && !seenCursor.has(cursor)) {
        seenCursor.add(cursor);
        segments.unshift(snapshotDepts.get(cursor)!.name);
        const p: string | null = effectiveParent.get(cursor) ?? null;
        cursor = p !== null && !danglingParent.has(cursor) ? p : null;
      }
      const desiredPath = `/${segments.join("/")}/`;
      const parentLocalId =
        parentExternalId === null || isDangling
          ? null
          : parentResolution?.status === "local"
            ? parentResolution.localId
            : null;
      adopted = local.departments.find(
        (d) =>
          d.path === desiredPath &&
          !mappedDeptLocalIds.has(d.id) &&
          d.parentId === parentLocalId &&
          ![...resolution.values()].some(
            (r) => r.status === "local" && r.localId === d.id,
          ),
      );
    }
    if (adopted) {
      mappedDeptLocalIds.add(adopted.id);
      finishLocal(adopted.id, true);
      return;
    }

    resolution.set(externalId, { status: "create-pending" });
    deptCreates.push({
      kind: "department",
      action: "create",
      externalId,
      name: dept.name,
      parentExternalId: isDangling ? null : parentExternalId,
    });
    mappingWrites.push({ entityKind: "department", externalId, localId: null, status: "active" });
  };

  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter((id) => {
        const parent = effectiveParent.get(id) ?? null;
        return (
          parent === null ||
          danglingParent.has(id) ||
          !snapshotDepts.has(parent) ||
          resolution.has(parent) ||
          !remaining.has(parent)
        );
      })
      .sort(cmpStr);
    if (ready.length === 0) {
      // 父指针环：按 externalId 序强制以根处理并逐项记冲突
      for (const id of [...remaining].sort(cmpStr)) {
        conflicts.push({ entityKind: "department", externalId: id, reason: "department-parent-cycle" });
        effectiveParent.set(id, null);
        resolveDepartment(id);
        orderedDeptIds.push(id);
        remaining.delete(id);
      }
      break;
    }
    for (const id of ready) {
      resolveDepartment(id);
      orderedDeptIds.push(id);
      remaining.delete(id);
    }
  }

  const resolveDeptExternal = (externalId: string | null): DeptResolution | undefined => {
    if (externalId === null) return undefined;
    return resolution.get(externalId);
  };

  // ── 用户解析（映射优先，其次邮箱收养，其次新建）──────────────────────
  const claimedUserLocalIds = new Set(mappedUserLocalIds);
  for (const extUser of [...snapshotUsers.values()].sort((a, b) => cmpStr(a.externalId, b.externalId))) {
    const { externalId } = extUser;
    const mapping = userMappingByExternal.get(externalId);
    let localUser: OrgSyncLocalUser | undefined;
    let isAdoption = false;
    if (mapping) {
      localUser = localUserById.get(mapping.localId);
      if (!localUser) {
        conflicts.push({ entityKind: "user", externalId, reason: "mapped-local-row-missing" });
        continue;
      }
    } else {
      const byEmail = localUserByEmail.get(extUser.email);
      if (byEmail && mappedUserLocalIds.has(byEmail.id)) {
        // 邮箱已被映射给另一外部标识：拒绝新建避免唯一键撞车，记冲突待人工核对
        conflicts.push({ entityKind: "user", externalId, reason: "user-email-collision" });
        continue;
      }
      if (byEmail && !claimedUserLocalIds.has(byEmail.id)) {
        localUser = byEmail;
        isAdoption = true;
        claimedUserLocalIds.add(byEmail.id);
      }
    }

    // 部门归属解析（创建/收养/更新共用）
    let deptChange: OrgSyncUserChanges["deptExternalId"];
    let createDeptExternalId: string | null = extUser.deptExternalId;
    if (extUser.deptExternalId === null) {
      createDeptExternalId = null;
    } else if (!snapshotDepts.has(extUser.deptExternalId)) {
      conflicts.push({ entityKind: "user", externalId, reason: "user-department-not-in-snapshot" });
      createDeptExternalId = null;
    } else {
      const deptRes = resolveDeptExternal(extUser.deptExternalId);
      if (deptRes?.status === "unresolvable") {
        createDeptExternalId = null;
      }
    }

    if (!localUser) {
      userCreates.push({
        kind: "user",
        action: "create",
        externalId,
        email: extUser.email,
        displayName: extUser.displayName,
        deptExternalId: createDeptExternalId,
        phone: extUser.phone ?? null,
        employeeNo: extUser.employeeNo ?? null,
        jobTitle: extUser.jobTitle ?? null,
      });
      mappingWrites.push({ entityKind: "user", externalId, localId: null, status: "active" });
      continue;
    }

    const changes: OrgSyncUserChanges = {};
    if (localUser.displayName !== extUser.displayName) {
      changes.displayName = { from: localUser.displayName, to: extUser.displayName };
    }
    if (localUser.email.trim().toLowerCase() !== extUser.email) {
      const collision = localUserByEmail.get(extUser.email);
      if (collision && collision.id !== localUser.id) {
        conflicts.push({ entityKind: "user", externalId, reason: "user-email-collision" });
      } else {
        changes.email = { from: localUser.email, to: extUser.email };
      }
    }
    if (!conflicts.some((c) => c.entityKind === "user" && c.externalId === externalId && c.reason === "user-department-not-in-snapshot")) {
      if (extUser.deptExternalId === null) {
        if (localUser.deptId !== null) {
          deptChange = { fromLocalId: localUser.deptId, toExternalId: null };
        }
      } else if (snapshotDepts.has(extUser.deptExternalId)) {
        const deptRes = resolveDeptExternal(extUser.deptExternalId);
        if (deptRes?.status === "local" && localUser.deptId !== deptRes.localId) {
          deptChange = { fromLocalId: localUser.deptId, toExternalId: extUser.deptExternalId };
        } else if (deptRes?.status === "create-pending") {
          deptChange = { fromLocalId: localUser.deptId, toExternalId: extUser.deptExternalId };
        }
      }
    }
    if (deptChange) changes.deptExternalId = deptChange;
    const extStatus = extUser.status?.toLowerCase();
    if (extStatus === "disabled" && localUser.status !== "disabled") {
      changes.status = { from: localUser.status, to: "disabled" };
    } else if (extStatus === "active" && localUser.status === "disabled") {
      changes.status = { from: localUser.status, to: "active" };
    }
    if (extUser.phone !== undefined && extUser.phone !== localUser.phone) {
      changes.phone = { from: localUser.phone, to: extUser.phone };
    }
    if (extUser.employeeNo !== undefined && extUser.employeeNo !== localUser.employeeNo) {
      changes.employeeNo = { from: localUser.employeeNo, to: extUser.employeeNo };
    }
    if (extUser.jobTitle !== undefined && extUser.jobTitle !== localUser.jobTitle) {
      changes.jobTitle = { from: localUser.jobTitle, to: extUser.jobTitle };
    }

    if (Object.keys(changes).length > 0) {
      userUpdates.push({ kind: "user", action: "update", externalId, localId: localUser.id, changes });
    }
    if (isAdoption || !mapping || mapping.status !== "active") {
      mappingWrites.push({ entityKind: "user", externalId, localId: localUser.id, status: "active" });
    }
  }

  // ── 缺席映射实体停用（外部权威；无映射本地实体永不处置）──────────────
  const userDisables: OrgSyncOperation[] = [];
  const deptDisables: OrgSyncOperation[] = [];
  for (const mapping of local.mappings) {
    const present =
      mapping.entityKind === "department"
        ? presentDeptIds.has(mapping.externalId)
        : presentUserIds.has(mapping.externalId);
    if (present) continue;
    const localRow =
      mapping.entityKind === "department"
        ? localDeptById.get(mapping.localId)
        : localUserById.get(mapping.localId);
    if (!localRow) {
      conflicts.push({
        entityKind: mapping.entityKind,
        externalId: mapping.externalId,
        reason: "mapped-local-row-missing",
      });
      continue;
    }
    if (mapping.status !== "disabled") {
      mappingWrites.push({
        entityKind: mapping.entityKind,
        externalId: mapping.externalId,
        localId: mapping.localId,
        status: "disabled",
      });
      if (mapping.entityKind === "user") {
        if (localRow && "status" in localRow && localRow.status !== "disabled") {
          userDisables.push({
            kind: "user",
            action: "disable",
            externalId: mapping.externalId,
            localId: mapping.localId,
          });
        }
      } else {
        deptDisables.push({
          kind: "department",
          action: "disable",
          externalId: mapping.externalId,
          localId: mapping.localId,
        });
      }
    } else if (
      mapping.entityKind === "user" &&
      "status" in localRow &&
      localRow.status !== "disabled"
    ) {
      // 映射已归档但本地用户被人工再启用：权威仍为停用，仅补用户停用操作
      userDisables.push({
        kind: "user",
        action: "disable",
        externalId: mapping.externalId,
        localId: mapping.localId,
      });
    }
  }

  // ── 排序与汇总 ──────────────────────────────────────────────────────
  deptUpdates.sort((a, b) => cmpStr(a.externalId, b.externalId));
  userCreates.sort((a, b) => cmpStr(a.externalId, b.externalId));
  userUpdates.sort((a, b) => cmpStr(a.externalId, b.externalId));
  userDisables.sort((a, b) => cmpStr(a.externalId, b.externalId));
  deptDisables.sort((a, b) => cmpStr(a.externalId, b.externalId));
  mappingWrites.sort(
    (a, b) => cmpStr(a.entityKind, b.entityKind) || cmpStr(a.externalId, b.externalId),
  );
  conflicts.sort(
    (a, b) =>
      cmpStr(a.entityKind, b.entityKind) ||
      cmpStr(a.externalId, b.externalId) ||
      cmpStr(a.reason, b.reason),
  );

  const adoptedDeptLocalIds = new Set(
    mappingWrites
      .filter((w) => w.entityKind === "department" && w.localId)
      .map((w) => w.localId as string),
  );
  const adoptedUserLocalIds = new Set(
    mappingWrites
      .filter((w) => w.entityKind === "user" && w.localId)
      .map((w) => w.localId as string),
  );
  const skippedUnmappedDepartments = local.departments.filter(
    (d) => !mappedDeptLocalIds.has(d.id) && !adoptedDeptLocalIds.has(d.id),
  ).length;
  const skippedUnmappedUsers = local.users.filter(
    (u) => !mappedUserLocalIds.has(u.id) && !adoptedUserLocalIds.has(u.id),
  ).length;

  const operations: OrgSyncOperation[] = [
    ...deptCreates,
    ...deptUpdates,
    ...userCreates,
    ...userUpdates,
    ...userDisables,
    ...deptDisables,
  ];

  return {
    operations,
    mappingWrites,
    conflicts,
    summary: {
      departmentsCreated: deptCreates.length,
      departmentsUpdated: deptUpdates.length,
      departmentsDisabled: deptDisables.length,
      usersCreated: userCreates.length,
      usersUpdated: userUpdates.length,
      usersDisabled: userDisables.length,
      mappingsWritten: mappingWrites.length,
      conflicts: conflicts.length,
      skippedUnmappedDepartments,
      skippedUnmappedUsers,
    },
  };
}
