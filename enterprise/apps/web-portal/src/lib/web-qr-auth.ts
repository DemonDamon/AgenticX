import {
  completeWebDeviceAuth,
  releaseDeviceAuthClaim,
} from "@agenticx/iam-core";
import type { AuthTokens } from "@agenticx/auth";
import { issuePortalTokensForUser } from "./auth-runtime";
import { claimDevicePoll } from "./desktop-device-auth";

export type WebQrPollResult =
  | { status: "pending" | "issuing" }
  | {
      status: "completed";
      tokens: AuthTokens;
      user: {
        userId: string;
        email: string;
        displayName: string;
        tenantId: string;
        deptId: string | null;
      };
    }
  | { status: "expired" | "cancelled" | "consumed" };

/**
 * Web QR poll: same single-flight claim as desktop device poll, but
 * completion issues portal session tokens (via the shared token wrapper)
 * instead of a Desktop PAT. Cross-channel records are refused inside
 * claimDevicePoll.
 */
export async function pollWebQrAuth(input: {
  deviceId: string;
  deviceSecret: string;
}): Promise<WebQrPollResult> {
  const claim = await claimDevicePoll(input, "web");
  if (claim.kind === "status") {
    return { status: claim.status };
  }
  const claimed = claim.record;

  try {
    const issued = await issuePortalTokensForUser({
      tenantId: claimed.tenantId,
      userId: claimed.userId!,
    });
    const completed = await completeWebDeviceAuth(input.deviceId);
    if (!completed) {
      throw new Error("failed to mark web device auth consumed");
    }
    return {
      status: "completed",
      tokens: issued.tokens,
      user: {
        userId: issued.user.id,
        email: issued.user.email,
        displayName: issued.user.displayName,
        tenantId: issued.user.tenantId,
        deptId: issued.user.deptId,
      },
    };
  } catch (error) {
    await releaseDeviceAuthClaim(input.deviceId).catch(() => null);
    throw error;
  }
}
