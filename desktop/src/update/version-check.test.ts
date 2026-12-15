import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  MANUAL_DOWNLOAD_ONLY_NOTICE,
  checkForUpdate,
  checkForUpdateFromUrl,
  compareVersions,
  describeVersionCheckResult,
  metadataFetcherForUrl,
  normalizeVersion,
  type UpdateMetadataFetcher,
} from "./version-check";

const CURRENT = "0.6.5";

function fakeFetcher(metadata: unknown): UpdateMetadataFetcher {
  return async () => metadata;
}

describe("compareVersions", () => {
  it("compares segment-wise numerically and pads missing segments with zero", () => {
    expect(compareVersions("0.7.0", "0.6.5")).toBe(1);
    expect(compareVersions("0.6.5", "0.7.0")).toBe(-1);
    expect(compareVersions("v0.6.5", "0.6.5")).toBe(0);
    expect(compareVersions("0.7", "0.7.0")).toBe(0);
    expect(compareVersions("0.10.0", "0.9.9")).toBe(1);
  });

  it("returns null for unparseable versions", () => {
    expect(compareVersions("latest", "0.6.5")).toBeNull();
    expect(compareVersions("0.6.5", "")).toBeNull();
  });
});

describe("checkForUpdate (fake metadata seam, no network)", () => {
  it("reports update-available when the latest version is higher (above group)", async () => {
    const result = await checkForUpdate({
      currentVersion: CURRENT,
      fetchMetadata: fakeFetcher({
        latestVersion: "v0.7.0",
        downloadUrl: "https://example.invalid/releases/v0.7.0",
        releaseNotes: "修复启动崩溃",
      }),
    });
    expect(result).toEqual({
      kind: "update-available",
      currentVersion: "0.6.5",
      latestVersion: "0.7.0",
      downloadUrl: "https://example.invalid/releases/v0.7.0",
      releaseNotes: "修复启动崩溃",
    });
    const prompt = describeVersionCheckResult(result);
    expect(prompt.title).toBe("发现新版本");
    expect(prompt.body).toContain("0.7.0");
    expect(prompt.body).toContain(MANUAL_DOWNLOAD_ONLY_NOTICE);
    expect(prompt.downloadUrl).toBe("https://example.invalid/releases/v0.7.0");
  });

  it("reports up-to-date when the latest version equals the current version (equal group)", async () => {
    const result = await checkForUpdate({
      currentVersion: CURRENT,
      fetchMetadata: fakeFetcher({ latestVersion: "0.6.5" }),
    });
    expect(result.kind).toBe("up-to-date");
    expect(describeVersionCheckResult(result).title).toBe("已是最新版本");
  });

  it("reports up-to-date (no downgrade prompt) when the latest version is lower (below group)", async () => {
    const result = await checkForUpdate({
      currentVersion: CURRENT,
      fetchMetadata: fakeFetcher({ latestVersion: "0.6.0" }),
    });
    expect(result.kind).toBe("up-to-date");
    expect(describeVersionCheckResult(result).downloadUrl).toBeUndefined();
  });

  it("reports check-failed/unreachable when fetching throws (unreachable group)", async () => {
    const result = await checkForUpdate({
      currentVersion: CURRENT,
      fetchMetadata: async () => {
        throw new Error("network unreachable");
      },
    });
    expect(result).toMatchObject({ kind: "check-failed", reason: "unreachable" });
    const prompt = describeVersionCheckResult(result);
    expect(prompt.title).toBe("检查更新失败");
    expect(prompt.title).not.toBe("已是最新版本");
  });

  it.each([
    ["empty object", {}],
    ["non-numeric latestVersion", { latestVersion: "abc" }],
    ["missing latestVersion", { downloadUrl: "https://example.invalid/x" }],
    ["non-object payload", "0.7.0"],
    ["null payload", null],
    ["invalid downloadUrl", { latestVersion: "0.7.0", downloadUrl: "not a url" }],
    ["non-http downloadUrl", { latestVersion: "0.7.0", downloadUrl: "file:///tmp/x" }],
  ])("reports check-failed/malformed for %s (malformed group)", async (_label, metadata) => {
    const result = await checkForUpdate({ currentVersion: CURRENT, fetchMetadata: fakeFetcher(metadata) });
    expect(result).toMatchObject({ kind: "check-failed", reason: "malformed" });
    expect(describeVersionCheckResult(result).title).not.toBe("已是最新版本");
  });
});

describe("no configured update source", () => {
  it("reports check-failed/no-source without any network call", async () => {
    const fetchImpl = vi.fn(async () => new Response("{}", { status: 200 }));
    const result = await checkForUpdateFromUrl({
      currentVersion: CURRENT,
      metadataUrl: "",
      fetchImpl,
    });
    expect(result).toMatchObject({ kind: "check-failed", reason: "no-source" });
    expect(fetchImpl).not.toHaveBeenCalled();
    expect(metadataFetcherForUrl("   ", fetchImpl)).toBeNull();
    const prompt = describeVersionCheckResult(result);
    expect(prompt.title).toBe("暂无可用更新源");
    expect(prompt.body).toContain(MANUAL_DOWNLOAD_ONLY_NOTICE);
  });

  it("builds a fetcher that rejects on non-OK HTTP status when a URL is configured", async () => {
    const fetchImpl = vi.fn(async () => new Response("nope", { status: 503 }));
    const fetcher = metadataFetcherForUrl("https://example.invalid/update.json", fetchImpl);
    expect(fetcher).not.toBeNull();
    await expect(fetcher!()).rejects.toThrow("HTTP 503");

    const result = await checkForUpdateFromUrl({
      currentVersion: CURRENT,
      metadataUrl: "https://example.invalid/update.json",
      fetchImpl: vi.fn(async () => new Response("nope", { status: 503 })),
    });
    expect(result).toMatchObject({ kind: "check-failed", reason: "unreachable" });
  });

  it("normalizes a leading v prefix on the current version", () => {
    expect(normalizeVersion(" v0.6.5 ")).toBe("0.6.5");
  });
});

describe("no auto-install surface (AC-4.1 guard)", () => {
  it("update seam and prompt card contain no install/replace/force tokens", () => {
    const seamSource = readFileSync(new URL("./version-check.ts", import.meta.url), "utf8");
    const cardSource = readFileSync(
      new URL("../components/settings/UpdatePromptCard.tsx", import.meta.url),
      "utf8",
    );
    for (const banned of ["quitAndInstall", "forceUpdate", "autoUpdater", "electron-updater"]) {
      expect(seamSource).not.toContain(banned);
      expect(cardSource).not.toContain(banned);
    }
  });
});
