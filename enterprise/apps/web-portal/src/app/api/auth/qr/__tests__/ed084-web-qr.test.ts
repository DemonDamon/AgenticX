/**
 * ED-084: web QR portal login.
 * Init creates a channel='web' record; approve via the existing desktop
 * approve route; web poll then sets portal session cookies through the
 * real setPortalSessionCookies helper. Cross-channel polls are refused in
 * both directions; desktop poll still returns only a PAT, no cookies.
 * Author: Damon Li
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getSessionFromCookies = vi.fn();
const startDesktopDeviceAuth = vi.fn();
const approveDesktopDeviceForSession = vi.fn();
const pollDesktopDeviceAuth = vi.fn();
const pollWebQrAuth = vi.fn();

vi.mock("next/headers", () => ({
  cookies: async () => ({ get: () => undefined, set: () => undefined }),
}));

vi.mock("@agenticx/iam-core", () => ({
  loadAuthUserByEmail: vi.fn(async () => null),
}));

vi.mock("../../../../../lib/auth-runtime", () => ({
  refreshTokens: vi.fn(),
  verifyAccessToken: vi.fn(async () => null),
}));

// Keep the REAL session module (setPortalSessionCookies + cookie constants);
// only the approver-session lookup is faked.
vi.mock("../../../../../lib/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../../../../lib/session")>();
  return {
    ...actual,
    getSessionFromCookies: (...args: unknown[]) => getSessionFromCookies(...args),
  };
});

type FakeRecord = {
  channel: "desktop" | "web";
  status: "pending" | "approved" | "consumed";
  tenantId: string;
  userId: string | null;
  deptId: string | null;
  expired: boolean;
  secret: string;
};

const records = new Map<string, FakeRecord>();
const SYNTHETIC_PAT_VALUE = "agx-pat-ed084token";
const SYNTHETIC_ACCESS_VALUE = "access-ed084";
const SYNTHETIC_REFRESH_VALUE = "refresh-ed084";
let seq = 0;

function deviceError(code: string, message: string) {
  return Object.assign(new Error(message), { code });
}

vi.mock("../../../../../lib/desktop-device-auth", () => ({
  startDesktopDeviceAuth: (...args: unknown[]) => startDesktopDeviceAuth(...args),
  approveDesktopDeviceForSession: (...args: unknown[]) =>
    approveDesktopDeviceForSession(...args),
  pollDesktopDeviceAuth: (...args: unknown[]) => pollDesktopDeviceAuth(...args),
  buildDesktopVerificationUrl: (origin: string, deviceId: string) =>
    `${origin}/auth/desktop?device=${encodeURIComponent(deviceId)}`,
  requestOriginFromRequest: (request: Request) => {
    const url = new URL(request.url);
    const host = request.headers.get("host")?.trim() || url.host;
    const proto = url.protocol.replace(/:$/, "") || "https";
    return `${proto}://${host}`;
  },
}));

vi.mock("../../../../../lib/web-qr-auth", () => ({
  pollWebQrAuth: (...args: unknown[]) => pollWebQrAuth(...args),
}));

vi.mock("../../../../../lib/desktop-device-rate-limit", () => ({
  takeToken: () => true,
  clientIpFromRequest: () => "127.0.0.1",
}));

function expectNoPortalCookies(res: Response) {
  expect(res.headers.get("set-cookie")).toBeNull();
}

async function postQrInit() {
  const { POST } = await import("../init/route");
  return POST(
    new Request("http://portal.example.test/api/auth/qr/init", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    }),
  );
}

async function postDeviceInit() {
  const { POST } = await import("../../../desktop/auth/device/init/route");
  return POST(
    new Request("http://portal.example.test/api/desktop/auth/device/init", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceName: "MacBook" }),
    }),
  );
}

async function postApprove(deviceId: string) {
  const { POST } = await import("../../../desktop/auth/device/approve/route");
  return POST(
    new Request("http://portal.example.test/api/desktop/auth/device/approve", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId }),
    }),
  );
}

async function postQrPoll(deviceId: string, deviceSecret: string) {
  const { POST } = await import("../poll/route");
  return POST(
    new Request("http://portal.example.test/api/auth/qr/poll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId, deviceSecret }),
    }),
  );
}

async function postDevicePoll(deviceId: string, deviceSecret: string) {
  const { POST } = await import("../../../desktop/auth/device/poll/route");
  return POST(
    new Request("http://portal.example.test/api/desktop/auth/device/poll", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deviceId, deviceSecret }),
    }),
  );
}

function approveAsLoggedInUser() {
  getSessionFromCookies.mockResolvedValue({
    tenantId: "t1",
    userId: "u1",
    deptId: "d1",
    mustChangePassword: false,
  });
}

describe("ED-084 web QR portal login", () => {
  beforeEach(() => {
    records.clear();
    seq = 0;
    vi.clearAllMocks();
    getSessionFromCookies.mockResolvedValue(null);

    startDesktopDeviceAuth.mockImplementation(
      async (input: { deviceName?: string; channel?: "desktop" | "web" }) => {
        seq += 1;
        const deviceId = `dev-${input.channel ?? "desktop"}-${seq}`;
        const deviceSecret = `secret-${deviceId}`;
        records.set(deviceId, {
          channel: input.channel ?? "desktop",
          status: "pending",
          tenantId: "t1",
          userId: null,
          deptId: null,
          expired: false,
          secret: deviceSecret,
        });
        return { deviceId, deviceSecret, expiresIn: 600, pollIntervalMs: 2500 };
      },
    );

    approveDesktopDeviceForSession.mockImplementation(
      async (input: { deviceId: string; tenantId: string; userId: string; deptId?: string | null }) => {
        const record = records.get(input.deviceId);
        if (!record) throw deviceError("40401", "device authorization not found");
        if (record.tenantId !== input.tenantId) throw deviceError("40301", "tenant mismatch");
        if (record.expired) throw deviceError("41001", "device authorization expired");
        if (record.status !== "pending") throw deviceError("40901", "device authorization not pending");
        record.status = "approved";
        record.userId = input.userId;
        record.deptId = input.deptId ?? null;
        return { ...record };
      },
    );

    pollDesktopDeviceAuth.mockImplementation(
      async (input: { deviceId: string; deviceSecret: string }) => {
        const record = records.get(input.deviceId);
        if (!record || input.deviceSecret !== record.secret) {
          throw deviceError("40101", "invalid device credentials");
        }
        if (record.channel !== "desktop") throw deviceError("40101", "invalid device credentials");
        if (record.expired) return { status: "expired" as const };
        if (record.status === "pending") return { status: "pending" as const };
        if (record.status === "consumed") return { status: "consumed" as const };
        record.status = "consumed";
        return {
          status: "completed" as const,
          token: SYNTHETIC_PAT_VALUE,
          tokenId: 9,
          user: {
            userId: record.userId ?? "u1",
            email: "approver@example.invalid",
            displayName: "Approver",
            tenantId: record.tenantId,
            deptId: record.deptId,
          },
          expiresAt: "2099-01-01T00:00:00.000Z",
        };
      },
    );

    pollWebQrAuth.mockImplementation(
      async (input: { deviceId: string; deviceSecret: string }) => {
        const record = records.get(input.deviceId);
        if (!record || input.deviceSecret !== record.secret) {
          throw deviceError("40101", "invalid device credentials");
        }
        if (record.channel !== "web") throw deviceError("40101", "invalid device credentials");
        if (record.expired) return { status: "expired" as const };
        if (record.status === "pending") return { status: "pending" as const };
        if (record.status === "consumed") return { status: "consumed" as const };
        record.status = "consumed";
        return {
          status: "completed" as const,
          tokens: {
            accessToken: SYNTHETIC_ACCESS_VALUE,
            refreshToken: SYNTHETIC_REFRESH_VALUE,
            tokenType: "Bearer",
            expiresInSeconds: 3600,
            mustChangePassword: false,
          },
          user: {
            userId: record.userId ?? "u1",
            email: "approver@example.invalid",
            displayName: "Approver",
            tenantId: record.tenantId,
            deptId: record.deptId,
          },
        };
      },
    );
  });

  it("web init creates a channel='web' pending record", async () => {
    const res = await postQrInit();
    expect(res.status).toBe(200);
    const json = await res.json();
    expect(json.data).toMatchObject({
      deviceId: "dev-web-1",
      verificationUrl: "http://portal.example.test/auth/desktop?device=dev-web-1",
      expiresIn: 600,
      pollIntervalMs: 2500,
    });
    expect(startDesktopDeviceAuth).toHaveBeenCalledWith(
      expect.objectContaining({ channel: "web" }),
    );
    expect(records.get("dev-web-1")).toMatchObject({ channel: "web", status: "pending" });
    expectNoPortalCookies(res);
  });

  it("approved web poll sets portal cookies via shared helper and consumes once", async () => {
    const initRes = await postQrInit();
    const { deviceId, deviceSecret } = (await initRes.json()).data;

    const pendingRes = await postQrPoll(deviceId, deviceSecret);
    expect(pendingRes.status).toBe(200);
    expect(await pendingRes.json()).toMatchObject({ data: { status: "pending" } });
    expectNoPortalCookies(pendingRes);

    approveAsLoggedInUser();
    const approveRes = await postApprove(deviceId);
    expect(approveRes.status).toBe(200);

    const completedRes = await postQrPoll(deviceId, deviceSecret);
    expect(completedRes.status).toBe(200);
    const completedJson = await completedRes.json();
    expect(completedJson.data).toMatchObject({ status: "completed", expiresInSeconds: 3600 });
    expect(JSON.stringify(completedJson)).not.toContain(SYNTHETIC_PAT_VALUE);

    const setCookie = completedRes.headers.get("set-cookie") ?? "";
    expect(setCookie).toContain("agenticx_access_token=access-ed084");
    expect(setCookie).toContain("agenticx_refresh_token=refresh-ed084");
    expect(setCookie).toContain("HttpOnly");
    expect(setCookie).toContain("SameSite=lax");
    expect(setCookie).toContain("Path=/");
    expect(setCookie).toContain("Max-Age=3600");
    expect(setCookie).toContain("Max-Age=604800");
    expect(records.get(deviceId)?.status).toBe("consumed");
  });

  it("second web poll after completion issues no new session", async () => {
    const initRes = await postQrInit();
    const { deviceId, deviceSecret } = (await initRes.json()).data;
    approveAsLoggedInUser();
    await postApprove(deviceId);
    expect((await postQrPoll(deviceId, deviceSecret)).status).toBe(200);

    const replayRes = await postQrPoll(deviceId, deviceSecret);
    expect(replayRes.status).toBe(410);
    expect(await replayRes.json()).toMatchObject({ data: { status: "consumed" } });
    expectNoPortalCookies(replayRes);
  });

  it("expired web code poll returns expiry error without cookies", async () => {
    const initRes = await postQrInit();
    const { deviceId, deviceSecret } = (await initRes.json()).data;
    records.get(deviceId)!.expired = true;

    const res = await postQrPoll(deviceId, deviceSecret);
    expect(res.status).toBe(410);
    expect(await res.json()).toMatchObject({ code: "41001", data: { status: "expired" } });
    expectNoPortalCookies(res);
    expect(records.get(deviceId)?.status).not.toBe("consumed");
  });

  it("cross-channel polls are refused in both directions", async () => {
    // Desktop record via web poll -> 401, no cookies, still pending.
    const desktopInit = await postDeviceInit();
    const desktop = (await desktopInit.json()).data;
    expect(records.get(desktop.deviceId)?.channel).toBe("desktop");
    const webOnDesktop = await postQrPoll(desktop.deviceId, desktop.deviceSecret);
    expect(webOnDesktop.status).toBe(401);
    expectNoPortalCookies(webOnDesktop);
    expect(records.get(desktop.deviceId)?.status).toBe("pending");

    // Web record via device poll -> 401, no PAT, still approved (not consumed).
    const webInit = await postQrInit();
    const web = (await webInit.json()).data;
    approveAsLoggedInUser();
    expect((await postApprove(web.deviceId)).status).toBe(200);
    const deviceOnWeb = await postDevicePoll(web.deviceId, web.deviceSecret);
    expect(deviceOnWeb.status).toBe(401);
    expect(JSON.stringify(await deviceOnWeb.json())).not.toContain(SYNTHETIC_PAT_VALUE);
    expectNoPortalCookies(deviceOnWeb);
    expect(records.get(web.deviceId)?.status).toBe("approved");
  });

  it("desktop flow still returns PAT and sets no portal cookies", async () => {
    const initRes = await postDeviceInit();
    const { deviceId, deviceSecret } = (await initRes.json()).data;
    approveAsLoggedInUser();
    expect((await postApprove(deviceId)).status).toBe(200);

    const completedRes = await postDevicePoll(deviceId, deviceSecret);
    expect(completedRes.status).toBe(200);
    const json = await completedRes.json();
    expect(json.data).toMatchObject({ status: "completed", token: SYNTHETIC_PAT_VALUE, tokenId: 9 });
    expectNoPortalCookies(completedRes);
    expect(records.get(deviceId)?.status).toBe("consumed");
  });
});
