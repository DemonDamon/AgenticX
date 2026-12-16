import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { Message } from "../store";
import {
  collectDesktopShareSnapshot,
  DESKTOP_SHARE_MAX_CONTENT_CHARS,
  DESKTOP_SHARE_MAX_MESSAGES,
  DesktopShareSnapshotError,
} from "./desktop-share-snapshot";

function msg(partial: Partial<Message> & { id: string }): Message {
  return partial as Message;
}

describe("collectDesktopShareSnapshot", () => {
  it("maps Studio-derived rows to seam payload", () => {
    const rows = collectDesktopShareSnapshot([
      msg({
        id: "m-user-1",
        role: "user",
        content: "ED068-SHARE-QUESTION",
        timestamp: 1700000000000,
      }),
      msg({
        id: "m-assistant-1",
        role: "assistant",
        content: "<think>ED068-SHARE-THINKING scraps</think>ED068-SHARE-ANSWER",
        timestamp: 1700000001000,
      }),
      msg({
        id: "m-assistant-think-only",
        role: "assistant",
        content: "<think>only thinking, no visible answer</think>",
        timestamp: 1700000002000,
      }),
      msg({
        id: "m-tool-widget",
        role: "tool",
        content: "show_widget payload",
        timestamp: 1700000003000,
      }),
      msg({
        id: "m-tool-system",
        role: "tool",
        content: "system notice mapped to tool",
        timestamp: 1700000004000,
      }),
      msg({
        id: "m-user-blank",
        role: "user",
        content: "   ",
        timestamp: 1700000005000,
      }),
      msg({
        id: "m-assistant-no-ts",
        role: "assistant",
        content: "final answer no ts",
      }),
    ]);

    expect(rows).toEqual([
      {
        role: "user",
        content: "ED068-SHARE-QUESTION",
        created_at: "2023-11-14T22:13:20.000Z",
      },
      {
        role: "assistant",
        content: "ED068-SHARE-ANSWER",
        created_at: "2023-11-14T22:13:21.000Z",
      },
      { role: "assistant", content: "final answer no ts" },
    ]);
    expect("created_at" in rows[2]!).toBe(false);
  });

  it("rejects over-cap snapshots without truncation", () => {
    const many = Array.from({ length: 2001 }, (_, index) =>
      msg({
        id: `m-cap-${index}`,
        role: "user",
        content: `row ${index}`,
        timestamp: 1700000000000 + index,
      }),
    );
    let rowError: unknown;
    try {
      collectDesktopShareSnapshot(many);
    } catch (error) {
      rowError = error;
    }
    expect(rowError).toBeInstanceOf(DesktopShareSnapshotError);
    expect((rowError as Error).message).toContain("共 2001 条");
    expect((rowError as Error).message).toContain("最多 2000 条");

    let charError: unknown;
    try {
      collectDesktopShareSnapshot([
        msg({
          id: "m-oversize",
          role: "assistant",
          content: "x".repeat(128001),
          timestamp: 1700000000000,
        }),
      ]);
    } catch (error) {
      charError = error;
    }
    expect(charError).toBeInstanceOf(DesktopShareSnapshotError);
    expect((charError as Error).message).toContain("单条 128000 字符");

    let emptyError: unknown;
    try {
      collectDesktopShareSnapshot([
        msg({ id: "m-tool-only", role: "tool", content: "tool only", timestamp: 1700000000000 }),
      ]);
    } catch (error) {
      emptyError = error;
    }
    expect(emptyError).toBeInstanceOf(DesktopShareSnapshotError);
    expect((emptyError as Error).message).toBe("没有可分享的内容");
  });

  it("pins seam caps as independent literals", () => {
    expect(DESKTOP_SHARE_MAX_MESSAGES).toBe(2000);
    expect(DESKTOP_SHARE_MAX_CONTENT_CHARS).toBe(128000);
  });
});

function readRepoFile(relativeToTest: string): string {
  return readFileSync(fileURLToPath(new URL(relativeToTest, import.meta.url)), "utf-8");
}

function countOccurrences(haystack: string, needle: string): number {
  return haystack.split(needle).length - 1;
}

describe("desktop share menu wiring (static)", () => {
  it("adds enterprise share after PDF and keeps existing three items", () => {
    const chatPane = readRepoFile("../components/ChatPane.tsx");
    expect(countOccurrences(chatPane, 't("share.toEnterpriseUser")')).toBe(1);
    expect(countOccurrences(chatPane, 't("share.manageShares"')).toBe(1);
    expect(countOccurrences(chatPane, 't("share.copyText")')).toBe(1);
    expect(countOccurrences(chatPane, 't("share.asImage")')).toBe(1);
    expect(countOccurrences(chatPane, 't("share.asPdf")')).toBe(1);

    const pdfIndex = chatPane.indexOf('t("share.asPdf")');
    const enterpriseIndex = chatPane.indexOf('t("share.toEnterpriseUser")');
    const manageIndex = chatPane.indexOf('t("share.manageShares"');
    expect(pdfIndex).toBeGreaterThan(-1);
    expect(enterpriseIndex).toBeGreaterThan(pdfIndex);
    expect(manageIndex).toBeGreaterThan(enterpriseIndex);
  });

  it("picker reuses directory search once and never touches Authorization", () => {
    const picker = readRepoFile("../components/DesktopSharePicker.tsx");
    expect(countOccurrences(picker, "collabDirectorySearch(")).toBe(1);
    expect(picker).not.toContain("Authorization");
    const snapshot = readRepoFile("./desktop-share-snapshot.ts");
    expect(snapshot).not.toContain("Authorization");
    expect(chatPaneHasNoCookieShareRoute()).toBe(true);
  });
});

function chatPaneHasNoCookieShareRoute(): boolean {
  const chatPane = readRepoFile("../components/ChatPane.tsx");
  const bannedRoute = ["/api/chat", "shares"].join("/");
  return !chatPane.includes(bannedRoute);
}
