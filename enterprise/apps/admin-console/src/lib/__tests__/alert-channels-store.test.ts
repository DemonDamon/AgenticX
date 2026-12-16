import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  readTenantAlertChannels,
  writeTenantAlertChannels,
} from "../alert-channels-store";

let dir = "";

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), "alert-channels-store-"));
  process.env.GATEWAY_ADMIN_ALERTS_FILE = path.join(dir, "alert-channels.json");
});

afterEach(async () => {
  delete process.env.GATEWAY_ADMIN_ALERTS_FILE;
  await rm(dir, { recursive: true, force: true });
});

describe("writeTenantAlertChannels channel types", () => {
  it("accepts sms channel and reads sms fields back", async () => {
    await writeTenantAlertChannels("tenant-1", {
      channels: [
        {
          type: "sms",
          url: "",
          endpoint: "https://sms-gateway.example.invalid/send",
          recipients: ["13800000000"],
          authTokenEnv: "AGX_SMS_TOKEN",
          signName: "AgenticX告警",
          templateCode: "SMS_TEST_001",
          minSeverity: "HIGH",
        },
      ],
      dedupWindowSeconds: 600,
      rateLimitPerMinute: 10,
    });
    const got = await readTenantAlertChannels("tenant-1");
    expect(got?.channels).toHaveLength(1);
    expect(got?.channels[0]).toMatchObject({
      type: "sms",
      endpoint: "https://sms-gateway.example.invalid/send",
      recipients: ["13800000000"],
      authTokenEnv: "AGX_SMS_TOKEN",
      signName: "AgenticX告警",
      templateCode: "SMS_TEST_001",
    });
  });

  it("rejects sms channel without endpoint or url", async () => {
    await expect(
      writeTenantAlertChannels("tenant-1", {
        channels: [
          { type: "sms", url: "", recipients: ["13800000000"] },
        ],
      }),
    ).rejects.toThrow("channel endpoint is required");
    expect(await readTenantAlertChannels("tenant-1")).toBeNull();
  });

  it("rejects sms channel without recipients", async () => {
    await expect(
      writeTenantAlertChannels("tenant-1", {
        channels: [
          {
            type: "sms",
            url: "https://sms-gateway.example.invalid/send",
            recipients: [],
          },
        ],
      }),
    ).rejects.toThrow("channel recipients is required");
    expect(await readTenantAlertChannels("tenant-1")).toBeNull();
  });

  it("accepts phone channel and reads phone fields back", async () => {
    await writeTenantAlertChannels("tenant-1", {
      channels: [
        {
          type: "phone",
          url: "",
          endpoint: "https://voice-gateway.example.invalid/call",
          recipients: ["13800000000"],
          authTokenEnv: "AGX_PHONE_TOKEN",
          signName: "AgenticX告警",
          templateCode: "VOICE_TEST_001",
          minSeverity: "HIGH",
        },
      ],
      dedupWindowSeconds: 600,
      rateLimitPerMinute: 10,
    });
    const got = await readTenantAlertChannels("tenant-1");
    expect(got?.channels).toHaveLength(1);
    expect(got?.channels[0]).toMatchObject({
      type: "phone",
      endpoint: "https://voice-gateway.example.invalid/call",
      recipients: ["13800000000"],
      authTokenEnv: "AGX_PHONE_TOKEN",
      signName: "AgenticX告警",
      templateCode: "VOICE_TEST_001",
    });
  });

  it("rejects phone channel without endpoint or url", async () => {
    await expect(
      writeTenantAlertChannels("tenant-1", {
        channels: [
          { type: "phone", url: "", recipients: ["13800000000"] },
        ],
      }),
    ).rejects.toThrow("channel endpoint is required");
    expect(await readTenantAlertChannels("tenant-1")).toBeNull();
  });

  it("rejects phone channel without recipients", async () => {
    await expect(
      writeTenantAlertChannels("tenant-1", {
        channels: [
          {
            type: "phone",
            url: "https://voice-gateway.example.invalid/call",
            recipients: [],
          },
        ],
      }),
    ).rejects.toThrow("channel recipients is required");
    expect(await readTenantAlertChannels("tenant-1")).toBeNull();
  });

  it("rejects unknown channel type", async () => {
    await expect(
      writeTenantAlertChannels("tenant-1", {
        channels: [
          { type: "email", url: "https://example.invalid/mail" } as never,
        ],
      }),
    ).rejects.toThrow("unsupported channel type: email");
    expect(await readTenantAlertChannels("tenant-1")).toBeNull();
  });

  it("accepts webhook and feishu and reads them back", async () => {
    await writeTenantAlertChannels("tenant-1", {
      channels: [
        { type: "webhook", url: "https://example.invalid/hook" },
        { type: "feishu", url: "https://example.invalid/feishu", minSeverity: "HIGH" },
      ],
      dedupWindowSeconds: 600,
      rateLimitPerMinute: 10,
    });
    const got = await readTenantAlertChannels("tenant-1");
    expect(got?.channels.map((c) => c.type)).toEqual(["webhook", "feishu"]);
  });
});
