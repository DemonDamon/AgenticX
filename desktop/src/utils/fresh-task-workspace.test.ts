import { describe, expect, it } from "vitest";
import { freshTaskOpensBrowserOnly, isFreshTask, workspaceToolLocked } from "./fresh-task-workspace";

describe("fresh task workspace", () => {
  it("treats an empty pane as a fresh task", () => {
    expect(isFreshTask([])).toBe(true);
    expect(isFreshTask([{ role: "system" }])).toBe(true);
  });

  it("unlocks tools after the first user or assistant message", () => {
    expect(isFreshTask([{ role: "user" }])).toBe(false);
    expect(isFreshTask([{ role: "assistant" }])).toBe(false);
  });

  it("keeps only the browser open on a fresh task", () => {
    expect(workspaceToolLocked("browser", true)).toBe(false);
    expect(workspaceToolLocked("canvas", true)).toBe(true);
    expect(workspaceToolLocked("summary", true)).toBe(true);
    expect(workspaceToolLocked("terminal", true)).toBe(true);
    expect(workspaceToolLocked("workspace", true)).toBe(true);
    expect(workspaceToolLocked("terminal", false)).toBe(false);
  });

  it("does not treat a session that is still loading as a fresh browser-only task", () => {
    expect(freshTaskOpensBrowserOnly(true, [])).toBe(false);
    expect(freshTaskOpensBrowserOnly(false, [])).toBe(true);
    expect(freshTaskOpensBrowserOnly(false, [{ role: "user" }])).toBe(false);
  });
});
