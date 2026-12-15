import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { describe, expect, it } from "vitest";
import {
  collapseVirtualTaskspacePrefix,
  canonicalizeArtifactPreviewPath,
  isAbsoluteFilePath,
  isAbsoluteLocalPath,
  selectOpenableArtifactPath,
} from "./workspace-file-path";

describe("isAbsoluteFilePath", () => {
  it("accepts a spaced Unicode filename inside a taskspace path", () => {
    const path =
      "/Users/damon/.agenticx/taskspaces/c0683c71-0460-48cc-b681-a3b6509ec18d/default/Hello World第三方技能点.txt";
    expect(isAbsoluteFilePath(path)).toBe(true);
    expect(isAbsoluteLocalPath(path)).toBe(true);
  });

  it("still accepts extensionless workspace roots and compact files", () => {
    expect(isAbsoluteFilePath("/tmp/notes.txt")).toBe(true);
    expect(
      isAbsoluteFilePath(
        "/Users/damon/.agenticx/taskspaces/c0683c71-0460-48cc-b681-a3b6509ec18d/default/",
      ),
    ).toBe(true);
    expect(isAbsoluteFilePath("~/Desktop/a.md")).toBe(true);
  });

  it("rejects http(s) and file URLs", () => {
    expect(isAbsoluteFilePath("https://example.com/Hello World.txt")).toBe(false);
    expect(isAbsoluteFilePath("file:///Users/damon/Hello World.txt")).toBe(false);
  });
});

describe("collapseVirtualTaskspacePrefix", () => {
  it("folds one virtual default/ layer under the workspace root", () => {
    expect(
      collapseVirtualTaskspacePrefix(
        "/Users/me/.agenticx/taskspaces/sid/default/default/mario-game/index.html",
        "/Users/me/.agenticx/taskspaces/sid/default",
        ["default"],
      ),
    ).toBe("/Users/me/.agenticx/taskspaces/sid/default/mario-game/index.html");
  });

  it("does not strip default/ when the workspace root does not match", () => {
    expect(
      collapseVirtualTaskspacePrefix(
        "/Users/me/project/default/config.json",
        "/Users/me/.agenticx/taskspaces/sid/default",
        ["default"],
      ),
    ).toBe("/Users/me/project/default/config.json");
  });
});

describe("selectOpenableArtifactPath", () => {
  const workspaceRoot = "/Users/me/.agenticx/taskspaces/sid/default";
  const stale = `${workspaceRoot}/default/mario-game/index.html`;
  const real = `${workspaceRoot}/mario-game/index.html`;
  const taskspaces = [{ id: "default", label: "默认工作区", path: workspaceRoot }];

  it("canonicalizes a doubled default/ path before treating it as primary", () => {
    expect(canonicalizeArtifactPreviewPath(stale, taskspaces)).toBe(real);
  });

  it("returns the collapsed path when it exists", () => {
    expect(selectOpenableArtifactPath(stale, (path) => path === real, taskspaces)).toBe(real);
  });

  it("does not use a missing path as primary", () => {
    expect(selectOpenableArtifactPath(stale, () => false, taskspaces)).toBeNull();
  });
});

describe("same-task artifact chain (ED-069)", () => {
  // Fixtures here are deliberately format-free byte markers: this file only
  // verifies path resolution, cross-taskspace same-name isolation, missing
  // candidates, and byte-identical fixture copies. They are NOT valid office
  // files and make no rendering claim; real-format rendering is covered by
  // ED-019 (ed019-preview-render.test.ts) and component dispatch by
  // tool-call-card-process.test.tsx.
  it("same-task artifact path resolves gates and copies byte-identical", () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), "ed069-chain-"));
    try {
      const rootA = path.join(base, "task-a");
      const rootB = path.join(base, "task-b");
      fs.mkdirSync(rootA, { recursive: true });
      fs.mkdirSync(rootB, { recursive: true });
      const fixtures: Array<[string, Buffer]> = [
        ["report.docx", Buffer.from("ED069-NOFORMAT-MARKER docx A\n", "utf8")],
        ["report.xlsx", Buffer.from("ED069-NOFORMAT-MARKER xlsx A\n", "utf8")],
        ["report.pptx", Buffer.from("ED069-NOFORMAT-MARKER pptx A\n", "utf8")],
        ["report.pdf", Buffer.from("ED069-NOFORMAT-MARKER pdf A\n", "utf8")],
        ["report.png", Buffer.from("ED069-NOFORMAT-MARKER png A\n", "utf8")],
      ];
      for (const [name, bytes] of fixtures) {
        fs.writeFileSync(path.join(rootA, name), bytes);
      }
      const otherDocx = Buffer.from("ED069-NOFORMAT-MARKER docx B\n", "utf8");
      fs.writeFileSync(path.join(rootB, "report.docx"), otherDocx);

      const taskspacesA = [{ id: "default", label: "默认工作区", path: rootA }];
      const copyDir = path.join(base, "copies");
      fs.mkdirSync(copyDir);
      const exists = (candidate: string) => fs.existsSync(candidate);

      for (const [name, bytes] of fixtures) {
        const rawStale = `${rootA}/default/${name}`;
        const canonical = canonicalizeArtifactPreviewPath(rawStale, taskspacesA);
        expect(canonical).toBe(path.join(rootA, name));
        expect(selectOpenableArtifactPath(rawStale, exists, taskspacesA)).toBe(canonical);
        // Fixture byte comparison only: plain copy here is NOT the product
        // download (that is proven via WorkspaceFilePreview's save button
        // capturing copyLocalFileAs in tool-call-card-process.test.tsx).
        const copyTarget = path.join(copyDir, name);
        fs.copyFileSync(canonical, copyTarget);
        expect(fs.readFileSync(copyTarget).equals(fs.readFileSync(canonical))).toBe(true);
        expect(fs.readFileSync(canonical).equals(bytes)).toBe(true);
      }

      // Missing candidate is never openable through this session's taskspaces.
      expect(
        selectOpenableArtifactPath(`${rootA}/default/missing.docx`, exists, taskspacesA),
      ).toBeNull();

      // Same filename under a different taskspace stays itself: the foreign
      // root's default/ segment is not collapsed under this session's hints,
      // and under its own taskspace hints it resolves to its own bytes.
      const rawB = `${rootB}/default/report.docx`;
      expect(canonicalizeArtifactPreviewPath(rawB, taskspacesA)).toBe(rawB);
      const taskspacesB = [{ id: "default", label: "默认工作区", path: rootB }];
      const otherCanonical = canonicalizeArtifactPreviewPath(rawB, taskspacesB);
      expect(otherCanonical).toBe(path.join(rootB, "report.docx"));
      expect(fs.readFileSync(otherCanonical).equals(otherDocx)).toBe(true);
      expect(fs.readFileSync(otherCanonical).equals(fs.readFileSync(path.join(rootA, "report.docx")))).toBe(false);
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });
});
