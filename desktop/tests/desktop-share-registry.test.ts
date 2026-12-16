import { chmodSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  desktopShareRegistryPath,
  listDesktopSharesForSession,
  recordDesktopShare,
  removeDesktopShare,
  type DesktopShareRegistryEntry,
} from "../electron/desktop-share-registry";

const tempHomes: string[] = [];

function tempHome(): string {
  const home = mkdtempSync(path.join(tmpdir(), "agx-desktop-share-registry-"));
  tempHomes.push(home);
  return home;
}

afterEach(() => {
  for (const home of tempHomes.splice(0)) {
    rmSync(home, { recursive: true, force: true });
  }
});

function entry(overrides: Partial<DesktopShareRegistryEntry> = {}): DesktopShareRegistryEntry {
  return {
    shareId: "share-1",
    desktopSourceSessionId: "local-session-1",
    granteeId: "01HZX3NDEKTSV4RRFFQ69G5FAV",
    granteeDisplayName: "Alice",
    title: "桌面分享源 · 周报",
    createdAt: "2026-12-16T00:00:00.000Z",
    expiresAt: "2027-03-16T00:00:00.000Z",
    ...overrides,
  };
}

describe("desktop-share-registry", () => {
  it("record and list round-trips a share for its session", () => {
    const home = tempHome();
    recordDesktopShare(entry(), home);
    recordDesktopShare(
      entry({ shareId: "share-2", desktopSourceSessionId: "local-session-2", granteeDisplayName: "Bob" }),
      home,
    );

    expect(listDesktopSharesForSession("local-session-1", home)).toEqual([entry()]);
    expect(listDesktopSharesForSession("local-session-2", home)).toEqual([
      entry({ shareId: "share-2", desktopSourceSessionId: "local-session-2", granteeDisplayName: "Bob" }),
    ]);
    expect(listDesktopSharesForSession("", home)).toEqual([]);
    expect(listDesktopSharesForSession("missing-session", home)).toEqual([]);

    recordDesktopShare(entry({ granteeDisplayName: "Alice Updated", title: "更新标题" }), home);
    const afterUpdate = listDesktopSharesForSession("local-session-1", home);
    expect(afterUpdate).toHaveLength(1);
    expect(afterUpdate[0]).toEqual(entry({ granteeDisplayName: "Alice Updated", title: "更新标题" }));
  });

  it("removeDesktopShare drops the entry and reports absence", () => {
    const home = tempHome();
    recordDesktopShare(entry(), home);

    expect(removeDesktopShare("share-1", home)).toBe(true);
    expect(listDesktopSharesForSession("local-session-1", home)).toEqual([]);
    expect(removeDesktopShare("share-1", home)).toBe(false);
  });

  it("writes atomically with 0600 and survives corrupt reads", () => {
    const home = tempHome();
    recordDesktopShare(entry(), home);

    const file = desktopShareRegistryPath(home);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const parsed = JSON.parse(readFileSync(file, "utf-8")) as { version: number; shares: unknown[] };
    expect(parsed.version).toBe(1);
    expect(parsed.shares).toHaveLength(1);

    writeFileSync(file, "{not json", "utf-8");
    chmodSync(file, 0o600);
    expect(listDesktopSharesForSession("local-session-1", home)).toEqual([]);
    expect(removeDesktopShare("share-1", home)).toBe(false);
  });
});
