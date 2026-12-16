/**
 * ED-023 source-export planner tests (synthetic descriptions only).
 *
 * Author: Damon Li
 */
import { describe, expect, it } from "vitest";
import {
  buildSourceExportManifest,
  DEFAULT_SOURCE_EXPORT_LIMITS,
  planSourceExport,
  type SourceExportEntryInput,
} from "./source-export-plan";

function file(relativePath: string, sizeBytes = 10): SourceExportEntryInput {
  return { relativePath, kind: "file", sizeBytes };
}

describe("planSourceExport", () => {
  it("test_plan_confines_to_root", () => {
    const plan = planSourceExport({
      rootLabel: "proj",
      entries: [
        file("index.html", 20),
        { relativePath: "assets", kind: "dir" },
        file("assets/logo.bin", 30),
        file("../evil.txt", 1),
        file("/abs/evil.txt", 1),
        file("C:\\evil\\win.txt", 1),
        file("sub/../../evil.txt", 1),
        {
          relativePath: "escape-link",
          kind: "symlink",
          linkTarget: "/outside/secret.txt",
          sizeBytes: 5,
        },
        {
          relativePath: "shared/link.txt",
          kind: "symlink",
          linkTarget: "shared/real.txt",
          sizeBytes: 5,
        },
      ],
    });
    expect(plan.included.map((e) => e.zipName)).toEqual([
      "assets/logo.bin",
      "index.html",
      "shared/link.txt",
    ]);
    const skipped = new Map(plan.skipped.map((s) => [s.relativePath, s.reason]));
    expect(skipped.get("../evil.txt")).toBe("outside-root");
    expect(skipped.get("/abs/evil.txt")).toBe("outside-root");
    expect(skipped.get("C:/evil/win.txt")).toBe("outside-root");
    expect(skipped.get("sub/../../evil.txt")).toBe("outside-root");
    expect(skipped.get("escape-link")).toBe("symlink-escape");
    // Directory entries are traversal structure only: never packaged, never skipped.
    expect(skipped.has("assets")).toBe(false);
    expect(plan.included.some((e) => e.relativePath === "assets")).toBe(false);
    expect(plan.totalBytes).toBe(55);
  });

  it("test_plan_confines_to_root: empty description table rejects the whole order", () => {
    expect(() =>
      planSourceExport({ rootLabel: "proj", entries: [] }),
    ).toThrow(/empty/);
    expect(() =>
      planSourceExport({ rootLabel: "proj", entries: [{ relativePath: "only-dir", kind: "dir" }] }),
    ).toThrow(/empty/);
  });

  it("test_plan_excludes_dependencies_vcs_build_and_personal_config", () => {
    const plan = planSourceExport({
      rootLabel: "proj",
      entries: [
        file("src/index.ts", 12),
        file("node_modules/pkg/index.js", 12),
        file(".git/config", 12),
        file(".svn/entries", 12),
        file(".DS_Store", 12),
        file("Thumbs.db", 12),
        file("dist/bundle.js", 12),
        file("build/out.js", 12),
        file("out/app.bin", 12),
        file(".next/cache.bin", 12),
        file("src/__pycache__/x.pyc", 12),
        file("src/tsconfig.tsbuildinfo", 12),
        file(".env", 12),
        file(".env.local", 12),
        file(".agenticx/config.yaml", 12),
        file("src/key.pem", 12),
        file("src/id_rsa", 12),
        file("src/app-secret.json", 12),
      ],
    });
    expect(plan.included.map((e) => e.relativePath)).toEqual(["src/index.ts"]);
    const skipped = new Map(plan.skipped.map((s) => [s.relativePath, s.reason]));
    expect(skipped.get("node_modules/pkg/index.js")).toBe("dependency");
    expect(skipped.get(".git/config")).toBe("vcs");
    expect(skipped.get(".svn/entries")).toBe("vcs");
    expect(skipped.get(".DS_Store")).toBe("vcs");
    expect(skipped.get("Thumbs.db")).toBe("vcs");
    expect(skipped.get("dist/bundle.js")).toBe("build-output");
    expect(skipped.get("build/out.js")).toBe("build-output");
    expect(skipped.get("out/app.bin")).toBe("build-output");
    expect(skipped.get(".next/cache.bin")).toBe("build-output");
    expect(skipped.get("src/__pycache__/x.pyc")).toBe("build-output");
    expect(skipped.get("src/tsconfig.tsbuildinfo")).toBe("build-output");
    expect(skipped.get(".env")).toBe("personal-config");
    expect(skipped.get(".env.local")).toBe("personal-config");
    expect(skipped.get(".agenticx/config.yaml")).toBe("personal-config");
    expect(skipped.get("src/key.pem")).toBe("personal-config");
    expect(skipped.get("src/id_rsa")).toBe("personal-config");
    expect(skipped.get("src/app-secret.json")).toBe("personal-config");
  });

  it("releases non-credential exclusions per item but never credentials", () => {
    const plan = planSourceExport({
      rootLabel: "proj",
      entries: [
        file("src/index.ts", 3),
        file("node_modules/pkg/index.js", 4),
        file("dist/bundle.js", 5),
        file(".env", 6),
        file("src/key.pem", 7),
        file("../evil.txt", 1),
      ],
      releasedPaths: ["node_modules/pkg/index.js", "dist/bundle.js", ".env", "src/key.pem", "../evil.txt"],
    });
    expect(plan.included.map((e) => e.relativePath)).toEqual([
      "dist/bundle.js",
      "node_modules/pkg/index.js",
      "src/index.ts",
    ]);
    expect(plan.included.find((e) => e.relativePath === "dist/bundle.js")?.released).toBe(true);
    expect(plan.included.find((e) => e.relativePath === "node_modules/pkg/index.js")?.released).toBe(true);
    expect(plan.releasedPaths).toEqual(["dist/bundle.js", "node_modules/pkg/index.js"]);
    const skipped = new Map(plan.skipped.map((s) => [s.relativePath, s.reason]));
    expect(skipped.get(".env")).toBe("personal-config");
    expect(skipped.get("src/key.pem")).toBe("personal-config");
    expect(skipped.get("../evil.txt")).toBe("outside-root");
  });

  it("test_plan_enforces_limits", () => {
    expect(DEFAULT_SOURCE_EXPORT_LIMITS.maxFileBytes).toBe(100 * 1024 * 1024);
    expect(DEFAULT_SOURCE_EXPORT_LIMITS.maxTotalBytes).toBe(500 * 1024 * 1024);
    expect(DEFAULT_SOURCE_EXPORT_LIMITS.maxFileCount).toBe(10000);

    // File-count limit: whole order rejected, first offender is the sorted file past the limit.
    expect(() =>
      planSourceExport({
        rootLabel: "proj",
        entries: [file("c.txt", 1), file("a.txt", 1), file("b.txt", 1)],
        limits: { maxFileCount: 2 },
      }),
    ).toThrow(/file count 3 exceeds limit 2: first offender c\.txt/);

    // Total-size limit: first offender is the sorted file whose cumulative size crosses the limit.
    expect(() =>
      planSourceExport({
        rootLabel: "proj",
        entries: [file("b.txt", 6), file("a.txt", 6)],
        limits: { maxTotalBytes: 10 },
      }),
    ).toThrow(/total size .* exceeds limit 10: first offender b\.txt/);

    // Single-file limit: per-item too-large skip, the rest still packs.
    const plan = planSourceExport({
      rootLabel: "proj",
      entries: [file("big.bin", 100), file("small.txt", 3)],
      limits: { maxFileBytes: 50 },
    });
    expect(plan.included.map((e) => e.relativePath)).toEqual(["small.txt"]);
    expect(plan.skipped).toEqual([{ relativePath: "big.bin", reason: "too-large" }]);
  });

  it("normalizes slashes and sorts deterministically", () => {
    const plan = planSourceExport({
      rootLabel: "proj",
      entries: [
        file("src\\win\\b.ts", 2),
        file("./src/a.ts", 1),
        file("z-last.txt", 1),
        file("dist\\skip.js", 1),
      ],
    });
    expect(plan.included.map((e) => e.zipName)).toEqual(["src/a.ts", "src/win/b.ts", "z-last.txt"]);
    expect(plan.skipped).toEqual([{ relativePath: "dist/skip.js", reason: "build-output" }]);
  });
});

describe("buildSourceExportManifest", () => {
  it("records relative paths, sizes, hashes and skip reasons only", () => {
    const manifest = buildSourceExportManifest({
      entries: [
        { relativePath: "b.txt", sizeBytes: 2, sha256: "bb" },
        { relativePath: "a.txt", sizeBytes: 1, sha256: "aa", released: true },
      ],
      skipped: [{ relativePath: ".env", reason: "personal-config" }],
    });
    expect(manifest.entries).toEqual([
      { path: "a.txt", sizeBytes: 1, sha256: "aa", released: true },
      { path: "b.txt", sizeBytes: 2, sha256: "bb" },
    ]);
    expect(manifest.skipped).toEqual([{ path: ".env", reason: "personal-config" }]);
    expect(JSON.stringify(manifest)).not.toContain("/Users/");
    expect(JSON.stringify(manifest)).not.toContain("/tmp/");
  });
});
