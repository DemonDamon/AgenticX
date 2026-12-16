import { NextResponse } from "next/server";
import {
  buildDesktopVerificationUrl,
  requestOriginFromRequest,
  startDesktopDeviceAuth,
} from "../../../../../lib/desktop-device-auth";
import {
  clientIpFromRequest,
  takeToken,
} from "../../../../../lib/desktop-device-rate-limit";

export async function POST(request: Request) {
  const ip = clientIpFromRequest(request);
  if (!takeToken(`web-qr-init:${ip}`, 20, 3_600_000)) {
    return NextResponse.json(
      { code: "42900", message: "请求过于频繁，请稍后再试" },
      { status: 429 },
    );
  }

  try {
    const started = await startDesktopDeviceAuth({
      deviceName: "Web QR Login",
      channel: "web",
    });
    const origin = requestOriginFromRequest(request);
    return NextResponse.json({
      code: "00000",
      message: "ok",
      data: {
        deviceId: started.deviceId,
        deviceSecret: started.deviceSecret,
        verificationUrl: buildDesktopVerificationUrl(origin, started.deviceId),
        expiresIn: started.expiresIn,
        pollIntervalMs: started.pollIntervalMs,
      },
    });
  } catch (error) {
    console.error("[web-qr/init] failed:", error instanceof Error ? error.message : "error");
    return NextResponse.json(
      { code: "50000", message: "failed to start web QR authorization" },
      { status: 500 },
    );
  }
}
