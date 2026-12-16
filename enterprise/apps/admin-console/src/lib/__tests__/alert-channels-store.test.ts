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
  it("rejects sms channel type", async () => {
    await expect(
      writeTenantAlertChannels("tenant-1", {
        channels: [
          { type: "sms", url: "https://example.invalid/sms" } as never,
        ],
      }),
    ).rejects.toThrow("unsupported channel type: sms");
    expect(await readTenantAlertChannels("tenant-1")).toBeNull();
  });

  it("rejects phone channel type", async () => {
    await expect(
      writeTenantAlertChannels("tenant-1", {
        channels: [
          { type: "phone", url: "https://example.invalid/voice" } as never,
        ],
      }),
    ).rejects.toThrow("unsupported channel type: phone");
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
