import type { OrgSyncSnapshot } from "@agenticx/iam-core";

// ED-088 (B2): file-delivered organization snapshot payload validation.
// JSON body this slice (file upload UI is a remainder); no live Feishu
// pull and no scheduler. Absent optional user fields stay `undefined`
// (leave local value alone); explicit null clears them.

export const MAX_SYNC_DEPARTMENTS = 5000;
export const MAX_SYNC_USERS = 10000;

export type OrgSyncSnapshotFailure = {
  kind: "department" | "user";
  index: number;
  reason: string;
};

export type ParsedOrgSyncSnapshot =
  | { ok: true; snapshot: OrgSyncSnapshot }
  | { ok: false; responseBody: { code: string; message: string; data?: { failures: OrgSyncSnapshotFailure[] } } };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function optString(v: unknown): string | null | undefined {
  if (v === undefined) return undefined;
  if (v === null) return null;
  if (typeof v !== "string") return undefined;
  const t = v.trim();
  return t === "" ? null : t;
}

export function parseOrganizationSyncSnapshot(body: unknown): ParsedOrgSyncSnapshot {
  if (!isRecord(body) || (!Array.isArray(body.departments) && !Array.isArray(body.users))) {
    return {
      ok: false,
      responseBody: {
        code: "40000",
        message: "snapshot required (departments and/or users array)",
      },
    };
  }

  const failures: OrgSyncSnapshotFailure[] = [];
  const rawDepartments = Array.isArray(body.departments) ? body.departments : [];
  const rawUsers = Array.isArray(body.users) ? body.users : [];

  if (rawDepartments.length > MAX_SYNC_DEPARTMENTS) {
    return {
      ok: false,
      responseBody: {
        code: "40000",
        message: `departments exceed limit (${MAX_SYNC_DEPARTMENTS})`,
      },
    };
  }
  if (rawUsers.length > MAX_SYNC_USERS) {
    return {
      ok: false,
      responseBody: {
        code: "40000",
        message: `users exceed limit (${MAX_SYNC_USERS})`,
      },
    };
  }

  const departments: OrgSyncSnapshot["departments"] = [];
  rawDepartments.forEach((raw, index) => {
    if (!isRecord(raw)) {
      failures.push({ kind: "department", index, reason: "invalid department" });
      return;
    }
    const externalId = typeof raw.externalId === "string" ? raw.externalId.trim() : "";
    const name = typeof raw.name === "string" ? raw.name.trim() : "";
    const parentExternalId = optString(raw.parentExternalId) ?? null;
    if (!externalId || !name) {
      failures.push({ kind: "department", index, reason: "invalid externalId or name" });
      return;
    }
    departments.push({ externalId, name, parentExternalId });
  });

  const users: OrgSyncSnapshot["users"] = [];
  rawUsers.forEach((raw, index) => {
    if (!isRecord(raw)) {
      failures.push({ kind: "user", index, reason: "invalid user" });
      return;
    }
    const externalId = typeof raw.externalId === "string" ? raw.externalId.trim() : "";
    const email = typeof raw.email === "string" ? raw.email.trim().toLowerCase() : "";
    const displayName = typeof raw.displayName === "string" ? raw.displayName.trim() : "";
    if (!externalId || !EMAIL_RE.test(email) || !displayName) {
      failures.push({ kind: "user", index, reason: "invalid externalId, email or displayName" });
      return;
    }
    users.push({
      externalId,
      email,
      displayName,
      deptExternalId: optString(raw.deptExternalId) ?? null,
      phone: optString(raw.phone),
      employeeNo: optString(raw.employeeNo),
      jobTitle: optString(raw.jobTitle),
      status: optString(raw.status),
    });
  });

  if (failures.length > 0) {
    return {
      ok: false,
      responseBody: { code: "40000", message: "invalid snapshot", data: { failures } },
    };
  }

  const source = typeof body.source === "string" && body.source.trim() ? body.source.trim().slice(0, 64) : undefined;
  return { ok: true, snapshot: { source, departments, users } };
}
