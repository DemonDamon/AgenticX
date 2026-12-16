import { beforeEach, describe, expect, it, vi } from "vitest";

const ensureDesktopDeviceAuthFresh = vi.fn();
const verifyDesktopDeviceSecret = vi.fn();
const claimApprovedDeviceAuth = vi.fn();
const completeWebDeviceAuth = vi.fn();
const completeDesktopDeviceAuth = vi.fn();
const createPat = vi.fn();
const getAdminUser = vi.fn();
const getDesktopDeviceAuth = vi.fn();
const releaseDeviceAuthClaim = vi.fn();
const issuePortalTokensForUser = vi.fn();
const SYNTHETIC_ACCESS_VALUE = "access-1";
const SYNTHETIC_REFRESH_VALUE = "refresh-1";

vi.mock("@agenticx/iam-core", () => ({
  ensureDesktopDeviceAuthFresh: (...a: unknown[]) => ensureDesktopDeviceAuthFresh(...a),
  verifyDesktopDeviceSecret: (...a: unknown[]) => verifyDesktopDeviceSecret(...a),
  claimApprovedDeviceAuth: (...a: unknown[]) => claimApprovedDeviceAuth(...a),
  completeWebDeviceAuth: (...a: unknown[]) => completeWebDeviceAuth(...a),
  completeDesktopDeviceAuth: (...a: unknown[]) => completeDesktopDeviceAuth(...a),
  createPat: (...a: unknown[]) => createPat(...a),
  getAdminUser: (...a: unknown[]) => getAdminUser(...a),
  getDesktopDeviceAuth: (...a: unknown[]) => getDesktopDeviceAuth(...a),
  releaseDeviceAuthClaim: (...a: unknown[]) => releaseDeviceAuthClaim(...a),
  approveDesktopDeviceAuth: vi.fn(),
  cancelDesktopDeviceAuth: vi.fn(),
  initDesktopDeviceAuth: vi.fn(),
  touchPatLastUsed: vi.fn(),
  verifyPat: vi.fn(),
}));

vi.mock("./auth-runtime", () => ({
  issuePortalTokensForUser: (...a: unknown[]) => issuePortalTokensForUser(...a),
}));

import { pollDesktopDeviceAuth } from "./desktop-device-auth";
import { pollWebQrAuth } from "./web-qr-auth";

function approvedRecord(channel: string) {
  return {
    deviceId: "dev-1",
    tenantId: "t1",
    deviceName: "Web QR Login",
    channel,
    status: "approved",
    userId: "u1",
    deptId: "d1",
  };
}

describe("pollWebQrAuth / cross-channel guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    verifyDesktopDeviceSecret.mockReturnValue(true);
  });

  it("web poll issues portal tokens and completes without a PAT", async () => {
    ensureDesktopDeviceAuthFresh.mockResolvedValue(approvedRecord("web"));
    claimApprovedDeviceAuth.mockResolvedValue({ ...approvedRecord("web"), status: "issuing" });
    issuePortalTokensForUser.mockResolvedValue({
      tokens: {
        accessToken: SYNTHETIC_ACCESS_VALUE,
        refreshToken: SYNTHETIC_REFRESH_VALUE,
        tokenType: "Bearer",
        expiresInSeconds: 3600,
        mustChangePassword: false,
      },
      user: { id: "u1", email: "a@example.invalid", displayName: "A", tenantId: "t1", deptId: "d1" },
    });
    completeWebDeviceAuth.mockResolvedValue({ status: "consumed" });

    const result = await pollWebQrAuth({ deviceId: "dev-1", deviceSecret: "secret" });
    expect(result.status).toBe("completed");
    if (result.status === "completed") {
      expect(result.tokens.accessToken).toBe("access-1");
      expect(result.user.userId).toBe("u1");
    }
    expect(issuePortalTokensForUser).toHaveBeenCalledWith({ tenantId: "t1", userId: "u1" });
    expect(completeWebDeviceAuth).toHaveBeenCalledWith("dev-1");
    expect(createPat).not.toHaveBeenCalled();
    expect(completeDesktopDeviceAuth).not.toHaveBeenCalled();
  });

  it("web poll on a desktop record is refused before claim", async () => {
    ensureDesktopDeviceAuthFresh.mockResolvedValue(approvedRecord("desktop"));
    await expect(
      pollWebQrAuth({ deviceId: "dev-1", deviceSecret: "secret" }),
    ).rejects.toMatchObject({ code: "40101" });
    expect(claimApprovedDeviceAuth).not.toHaveBeenCalled();
    expect(issuePortalTokensForUser).not.toHaveBeenCalled();
  });

  it("desktop poll on a web record is refused before PAT creation", async () => {
    ensureDesktopDeviceAuthFresh.mockResolvedValue(approvedRecord("web"));
    await expect(
      pollDesktopDeviceAuth({ deviceId: "dev-1", deviceSecret: "secret" }),
    ).rejects.toMatchObject({ code: "40101" });
    expect(claimApprovedDeviceAuth).not.toHaveBeenCalled();
    expect(createPat).not.toHaveBeenCalled();
  });

  it("web poll releases the claim when token issuance fails", async () => {
    ensureDesktopDeviceAuthFresh.mockResolvedValue(approvedRecord("web"));
    claimApprovedDeviceAuth.mockResolvedValue({ ...approvedRecord("web"), status: "issuing" });
    issuePortalTokensForUser.mockRejectedValue(new Error("user_unavailable"));
    releaseDeviceAuthClaim.mockResolvedValue({ status: "approved" });

    await expect(
      pollWebQrAuth({ deviceId: "dev-1", deviceSecret: "secret" }),
    ).rejects.toThrow("user_unavailable");
    expect(releaseDeviceAuthClaim).toHaveBeenCalledWith("dev-1");
    expect(completeWebDeviceAuth).not.toHaveBeenCalled();
  });
});
