import {
  approveDesktopDeviceAuth,
  cancelDesktopDeviceAuth,
  claimApprovedDeviceAuth,
  completeDesktopDeviceAuth,
  createPat,
  ensureDesktopDeviceAuthFresh,
  getAdminUser,
  getDesktopDeviceAuth,
  initDesktopDeviceAuth,
  releaseDeviceAuthClaim,
  verifyDesktopDeviceSecret,
  type DesktopDeviceAuthChannel,
  type DesktopDeviceAuthRecord,
} from "@agenticx/iam-core";
import { DESKTOP_MANAGED_PAT_SCOPES, desktopPatDisplayName } from "./desktop-auth";

export function desktopDeviceAuthTtlSeconds(): number {
  const raw = Number(process.env.DESKTOP_DEVICE_AUTH_TTL_SECONDS ?? "600");
  if (!Number.isFinite(raw) || raw <= 0) return 600;
  return Math.floor(raw);
}

export function desktopDeviceAuthPollIntervalMs(): number {
  const raw = Number(process.env.DESKTOP_DEVICE_AUTH_POLL_INTERVAL_MS ?? "2500");
  if (!Number.isFinite(raw) || raw <= 0) return 2500;
  return Math.floor(raw);
}

export function desktopPatExpireDays(): number {
  const raw = Number(process.env.DESKTOP_PAT_EXPIRE_DAYS ?? "90");
  if (!Number.isFinite(raw) || raw <= 0) return 90;
  return Math.floor(raw);
}

export function defaultTenantId(): string {
  const tenantId = process.env.DEFAULT_TENANT_ID?.trim();
  if (!tenantId) throw new Error("DEFAULT_TENANT_ID is required");
  return tenantId;
}

export function buildDesktopVerificationUrl(origin: string, deviceId: string): string {
  const base = origin.replace(/\/+$/, "");
  return `${base}/auth/desktop?device=${encodeURIComponent(deviceId)}`;
}

/**
 * Prefer the client-facing Host (and optional forwarded proto) so Desktop's
 * organization URL matches verificationUrl origin.
 * Next.js may normalize request.url to localhost even when the client used 127.0.0.1.
 */
export function requestOriginFromRequest(request: Request): string {
  const url = new URL(request.url);
  const forwardedHost = (request.headers.get("x-forwarded-host") || "").split(",")[0]?.trim();
  const host = forwardedHost || (request.headers.get("host") || "").trim() || url.host;
  const forwardedProto = (request.headers.get("x-forwarded-proto") || "").split(",")[0]?.trim();
  const proto = (forwardedProto || url.protocol.replace(/:$/, "") || "https").toLowerCase();
  if (proto !== "http" && proto !== "https") {
    return url.origin;
  }
  return `${proto}://${host}`;
}

export async function startDesktopDeviceAuth(input: {
  deviceName?: string;
  channel?: DesktopDeviceAuthChannel;
}): Promise<{
  deviceId: string;
  deviceSecret: string;
  expiresIn: number;
  pollIntervalMs: number;
}> {
  const result = await initDesktopDeviceAuth({
    tenantId: defaultTenantId(),
    deviceName: input.deviceName,
    channel: input.channel ?? "desktop",
    ttlSeconds: desktopDeviceAuthTtlSeconds(),
  });
  return {
    deviceId: result.record.deviceId,
    deviceSecret: result.deviceSecret,
    expiresIn: result.expiresIn,
    pollIntervalMs: desktopDeviceAuthPollIntervalMs(),
  };
}

export async function approveDesktopDeviceForSession(input: {
  deviceId: string;
  tenantId: string;
  userId: string;
  deptId?: string | null;
}): Promise<DesktopDeviceAuthRecord> {
  return approveDesktopDeviceAuth(input);
}

export type DesktopDevicePollResult =
  | { status: "pending" }
  | { status: "issuing" }
  | {
      status: "completed";
      token: string;
      tokenId: number;
      user: {
        userId: string;
        email: string;
        displayName: string;
        tenantId: string;
        deptId: string | null;
      };
      expiresAt: string;
    }
  | { status: "expired" | "cancelled" | "consumed" };

export type DevicePollClaim =
  | { kind: "status"; status: "pending" | "issuing" | "expired" | "cancelled" | "consumed" }
  | { kind: "claimed"; record: DesktopDeviceAuthRecord };

/**
 * Shared single-flight poll claim for desktop and web QR flows.
 * Cross-channel records are refused as invalid credentials so a desktop
 * record can never mint a web session and vice versa.
 */
export async function claimDevicePoll(
  input: { deviceId: string; deviceSecret: string },
  expectedChannel: DesktopDeviceAuthChannel,
): Promise<DevicePollClaim> {
  const record = await ensureDesktopDeviceAuthFresh(input.deviceId);
  if (!record) {
    throw Object.assign(new Error("invalid device credentials"), { code: "40101" });
  }
  if (!verifyDesktopDeviceSecret(record, input.deviceSecret)) {
    throw Object.assign(new Error("invalid device credentials"), { code: "40101" });
  }
  if ((record.channel ?? "desktop") !== expectedChannel) {
    throw Object.assign(new Error("invalid device credentials"), { code: "40101" });
  }

  if (record.status === "pending" || record.status === "issuing") {
    return { kind: "status", status: record.status === "issuing" ? "issuing" : "pending" };
  }
  if (record.status === "expired" || record.status === "cancelled" || record.status === "consumed") {
    return { kind: "status", status: record.status };
  }
  if (record.status !== "approved") {
    return { kind: "status", status: "expired" };
  }

  const claimed = await claimApprovedDeviceAuth(input.deviceId);
  if (!claimed) {
    const again = await getDesktopDeviceAuth(input.deviceId);
    if (again?.status === "consumed") return { kind: "status", status: "consumed" };
    return { kind: "status", status: "pending" };
  }
  return { kind: "claimed", record: claimed };
}

export async function pollDesktopDeviceAuth(input: {
  deviceId: string;
  deviceSecret: string;
}): Promise<DesktopDevicePollResult> {
  const claim = await claimDevicePoll(input, "desktop");
  if (claim.kind === "status") {
    return { status: claim.status };
  }
  const claimed = claim.record;

  try {
    const expireDays = desktopPatExpireDays();
    const pat = await createPat({
      tenantId: claimed.tenantId,
      actor: { kind: "user", tenantId: claimed.tenantId, userId: claimed.userId!, scopes: [] },
      userId: claimed.userId!,
      deptId: claimed.deptId,
      name: desktopPatDisplayName(claimed.deviceName),
      createdBy: claimed.userId!,
      expireDays,
      scopes: [...DESKTOP_MANAGED_PAT_SCOPES],
    });
    const completed = await completeDesktopDeviceAuth(input.deviceId, pat.record.id);
    if (!completed) {
      throw new Error("failed to mark device auth consumed");
    }
    const user = await getAdminUser(claimed.tenantId, claimed.userId!);
    if (!user || user.status === "disabled") {
      throw new Error("approved user unavailable");
    }
    return {
      status: "completed",
      token: pat.token,
      tokenId: pat.record.id,
      user: {
        userId: user.id,
        email: user.email,
        displayName: user.displayName ?? "",
        tenantId: claimed.tenantId,
        deptId: claimed.deptId,
      },
      expiresAt: new Date(Date.now() + expireDays * 24 * 60 * 60 * 1000).toISOString(),
    };
  } catch (error) {
    await releaseDeviceAuthClaim(input.deviceId).catch(() => null);
    throw error;
  }
}

export async function cancelDesktopDeviceAuthRequest(input: {
  deviceId: string;
  deviceSecret: string;
}): Promise<void> {
  await cancelDesktopDeviceAuth(input.deviceId, input.deviceSecret);
}

export async function loadDesktopDeviceAuthPublic(
  deviceId: string,
): Promise<Pick<DesktopDeviceAuthRecord, "deviceId" | "deviceName" | "status" | "expiresAt"> | null> {
  const record = await ensureDesktopDeviceAuthFresh(deviceId);
  if (!record) return null;
  return {
    deviceId: record.deviceId,
    deviceName: record.deviceName,
    status: record.status,
    expiresAt: record.expiresAt,
  };
}
