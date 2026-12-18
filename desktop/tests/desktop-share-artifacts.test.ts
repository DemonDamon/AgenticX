import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { collectShareArtifacts } from "../electron/desktop-share-artifacts";

const tempRoots: string[] = [];

function tempRoot(): string {
  const root = mkdtempSync(path.join(tmpdir(), "agx-share-artifacts-"));
  tempRoots.push(root);
  return root;
}

afterEach(() => {
  for (const root of tempRoots.splice(0)) {
    rmSync(root, { recursive: true, force: true });
  }
});

function put(root: string, rel: string, content: string, mtimeMs?: number): void {
  const abs = path.join(root, rel);
  mkdirSync(path.dirname(abs), { recursive: true });
  writeFileSync(abs, content);
  if (mtimeMs !== undefined) {
    const d = new Date(mtimeMs);
    utimesSync(abs, d, d);
  }
}

describe("collectShareArtifacts", () => {
  it("collects only in-window text files, skipping the rest by cause", async () => {
    const root = tempRoot();
    const now = Date.now();
    put(root, "report.md", "# 报告\ncloud-ok", now);
    put(root, "notes/data.csv", "a,b\n1,2", now);
    put(root, "old.txt", "stale", now - 3_600_000);
    put(root, ".env", "TOKEN=synthetic", now);
    put(root, "secrets.key", "synthetic", now);
    put(root, "image.png", "not really a png", now);
    put(root, "node_modules/pkg/readme.md", "# dep", now);
    put(root, ".hidden/inside.md", "# hidden", now);
    put(root, "deep/a/b/c/too-deep.md", "# depth4", now);
    put(root, "deep/a/b/shallow.md", "# depth3", now);
    writeFileSync(path.join(root, "big.md"), "x".repeat(512 * 1024 + 1));
    const bigMtime = new Date(now);
    utimesSync(path.join(root, "big.md"), bigMtime, bigMtime);

    const { artifacts, skipped } = await collectShareArtifacts({
      roots: [root],
      sinceMs: now - 60_000,
    });

    expect(artifacts.map((a) => a.path)).toEqual([
      "deep/a/b/shallow.md",
      "notes/data.csv",
      "report.md",
    ]);
    expect(artifacts.map((a) => a.title)).toEqual(["shallow.md", "data.csv", "report.md"]);
    const report = artifacts.find((a) => a.path === "report.md");
    expect(report?.content).toContain("cloud-ok");
    expect(report?.mimeType).toBe("text/markdown");
    const csv = artifacts.find((a) => a.path === "notes/data.csv");
    expect(csv?.mimeType).toBe("text/csv");
    // skipped: old.txt(mtime) .env(secret) secrets.key(secret) image.png(ext)
    // node_modules + .hidden(pruned dirs count per file? dirs pruned silently)
    // deep too-deep(depth) big.md(size)
    expect(skipped).toBeGreaterThanOrEqual(5);
  });

  it("returns empty without counting when the time bound is unknown", async () => {
    const root = tempRoot();
    put(root, "report.md", "# hi", Date.now());
    const result = await collectShareArtifacts({ roots: [root], sinceMs: 0 });
    expect(result).toEqual({ artifacts: [], skipped: 0 });
  });

  it("caps at 40 files in path order", async () => {
    const root = tempRoot();
    const now = Date.now();
    for (let i = 0; i < 45; i += 1) {
      put(root, `f${String(i).padStart(2, "0")}.txt`, `body-${i}`, now);
    }
    const { artifacts, skipped } = await collectShareArtifacts({
      roots: [root],
      sinceMs: now - 60_000,
    });
    expect(artifacts).toHaveLength(40);
    expect(artifacts[0]?.path).toBe("f00.txt");
    expect(artifacts[39]?.path).toBe("f39.txt");
    expect(skipped).toBe(5);
  });

  it("tolerates missing roots", async () => {
    const result = await collectShareArtifacts({
      roots: [path.join(tmpdir(), "agx-share-artifacts-definitely-missing")],
      sinceMs: Date.now() - 60_000,
    });
    expect(result.artifacts).toEqual([]);
  });
});
