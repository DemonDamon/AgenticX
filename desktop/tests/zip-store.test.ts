/**
 * ED-023 / zip-store tests.
 *
 * Store-zip roundtrip through the existing `writeStoreZip`/`readStoreZip`
 * faces, plus a synthetic static project packed through the main-process
 * source-export channel (`export-source-zip` helper), unpacked, fingerprinted
 * and served over loopback. Synthetic temp trees only — no real user project.
 *
 * Author: Damon Li
 */
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { readStoreZip, writeStoreZip } from "../electron/zip-store";
import {
  planSourceExportFromDisk,
  writeSourceExportPackage,
} from "../electron/source-export";

const tempRoots: string[] = [];
function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tempRoots.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function sha256(data: Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

function writeFile(root: string, rel: string, content: string | Buffer): string {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
  return abs;
}

/** Synthetic static project + exclusions + symlinks, returns root & outside file. */
function makeSyntheticProject(): { root: string; outsideFile: string; files: Map<string, Buffer> } {
  const root = tempDir("agx-ed023-proj-");
  const files = new Map<string, Buffer>();
  const put = (rel: string, content: string | Buffer) => {
    const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
    writeFile(root, rel, buf);
    files.set(rel, buf);
  };
  put("index.html", '<!doctype html><link rel="stylesheet" href="style.css"><script src="app.js"></script>\n');
  put("style.css", "body{margin:0}\n");
  put("app.js", "console.log('hi');\n");
  put("pages/说明.txt", "中文说明\n");
  put("assets/pic.bin", Buffer.from([0x00, 0x01, 0xfe, 0xff, 0x10]));
  // Should be excluded per category.
  put("node_modules/pkg/index.js", "module.exports=1;\n");
  put(".git/config", "[core]\n");
  put("dist/bundle.js", "built();\n");
  put(".env", "TOKEN=synthetic-secret\n");
  put(".env.local", "TOKEN2=synthetic-secret\n");
  put(".agenticx/config.yaml", "token: synthetic\n");
  put("src/key.pem", "-----BEGIN SYNTHETIC-----\n");
  // Symlink inside the root (target inside) and one escaping the root.
  fs.mkdirSync(path.join(root, "shared"), { recursive: true });
  fs.symlinkSync(path.join("..", "style.css"), path.join(root, "shared", "link.css"));
  files.set("shared/link.css", files.get("style.css")!);
  const outsideDir = tempDir("agx-ed023-outside-");
  const outsideFile = writeFile(outsideDir, "outside-secret.txt", "outside-root-content\n");
  fs.symlinkSync(outsideFile, path.join(root, "escape-link.txt"));
  return { root, outsideFile, files };
}

describe("zip-store", () => {
  it("test_store_zip_roundtrips_entries_and_rejects_unsafe_paths", async () => {
    const dir = tempDir("agx-zipstore-");
    const target = path.join(dir, "roundtrip.zip");
    const entries = [
      { name: "pages/中文说明.txt", data: Buffer.from("你好，zip\n", "utf8") },
      { name: "index.html", data: Buffer.from("<p>hi</p>", "utf8") },
      { name: "assets/pic.bin", data: Buffer.from([9, 8, 7]) },
    ];
    await writeStoreZip(target, entries);
    const read = readStoreZip(fs.readFileSync(target));
    expect(read.map((e) => e.name)).toEqual(entries.map((e) => e.name));
    for (const entry of entries) {
      expect(read.find((e) => e.name === entry.name)?.data.equals(entry.data)).toBe(true);
    }
    // Hand-craft a zip carrying an unsafe `../evil` name via the writer, then prove
    // the reader rejects it.
    const evilTarget = path.join(dir, "evil.zip");
    await writeStoreZip(evilTarget, [{ name: "../evil.txt", data: Buffer.from("x") }]);
    expect(() => readStoreZip(fs.readFileSync(evilTarget))).toThrow(/unsafe zip path/);
  });
});

describe("source export package (main-process channel, synthetic project)", () => {
  it("packs, manifests, hashes and serves the unpacked static project", async () => {
    const { root, files } = makeSyntheticProject();
    const outDir = tempDir("agx-ed023-out-");
    const target = path.join(outDir, "proj.zip");

    const result = await writeSourceExportPackage({ rootPath: root, targetPath: target });
    expect(fs.existsSync(target)).toBe(true);
    expect(result.packageSha256).toBe(sha256(fs.readFileSync(target)));

    const zipEntries = readStoreZip(fs.readFileSync(target));
    const byName = new Map(zipEntries.map((e) => [e.name, e.data]));
    const expectedIncluded = [
      "index.html",
      "style.css",
      "app.js",
      "pages/说明.txt",
      "assets/pic.bin",
      "shared/link.css",
    ];
    expect([...byName.keys()].sort()).toEqual([...expectedIncluded, "export-manifest.json"].sort());
    for (const rel of expectedIncluded) {
      expect(byName.get(rel)?.equals(files.get(rel)!), rel).toBe(true);
    }

    const manifestRaw = byName.get("export-manifest.json")!.toString("utf8");
    const manifest = JSON.parse(manifestRaw) as {
      entries: { path: string; sizeBytes: number; sha256: string; released?: boolean }[];
      skipped: { path: string; reason: string }[];
    };
    expect(manifest.entries.map((e) => e.path)).toEqual([...expectedIncluded].sort());
    for (const entry of manifest.entries) {
      const data = files.get(entry.path)!;
      expect(entry.sizeBytes).toBe(data.length);
      expect(entry.sha256).toBe(sha256(data));
    }
    const skipped = new Map(manifest.skipped.map((s) => [s.path, s.reason]));
    expect(skipped.get("node_modules/pkg/index.js")).toBe("dependency");
    expect(skipped.get(".git/config")).toBe("vcs");
    expect(skipped.get("dist/bundle.js")).toBe("build-output");
    expect(skipped.get(".env")).toBe("personal-config");
    expect(skipped.get(".env.local")).toBe("personal-config");
    expect(skipped.get(".agenticx/config.yaml")).toBe("personal-config");
    expect(skipped.get("src/key.pem")).toBe("personal-config");
    expect(skipped.get("escape-link.txt")).toBe("symlink-escape");
    // Receipt/manifest never carries absolute local paths.
    expect(manifestRaw).not.toContain(root);
    expect(manifestRaw).not.toContain(os.tmpdir());

    // Unpack to a fresh dir and serve over loopback: entry + relative refs reachable.
    const extractDir = tempDir("agx-ed023-extract-");
    for (const entry of zipEntries) {
      if (entry.name === "export-manifest.json") continue;
      const dest = path.join(extractDir, entry.name);
      fs.mkdirSync(path.dirname(dest), { recursive: true });
      fs.writeFileSync(dest, entry.data);
    }
    const server = http.createServer((req, res) => {
      const urlPath = decodeURIComponent(new URL(req.url ?? "/", "http://127.0.0.1").pathname);
      const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
      const abs = path.join(extractDir, rel);
      if (!abs.startsWith(extractDir) || !fs.existsSync(abs) || fs.statSync(abs).isDirectory()) {
        res.writeHead(404).end();
        return;
      }
      res.writeHead(200, { "content-type": "application/octet-stream" });
      res.end(fs.readFileSync(abs));
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    try {
      const port = (server.address() as { port: number }).port;
      for (const rel of ["index.html", "style.css", "app.js"]) {
        const resp = await fetch(`http://127.0.0.1:${port}/${rel}`);
        expect(resp.status).toBe(200);
        expect(Buffer.from(await resp.arrayBuffer()).equals(files.get(rel)!)).toBe(true);
      }
      const rootResp = await fetch(`http://127.0.0.1:${port}/`);
      expect(rootResp.status).toBe(200);
      expect(Buffer.from(await rootResp.arrayBuffer()).equals(files.get("index.html")!)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it("never releases credential files even when explicitly released", async () => {
    const { root } = makeSyntheticProject();
    const outDir = tempDir("agx-ed023-out2-");
    const target = path.join(outDir, "released.zip");
    const result = await writeSourceExportPackage({
      rootPath: root,
      targetPath: target,
      releasedPaths: [".env", ".env.local", "src/key.pem", "dist/bundle.js", "escape-link.txt"],
    });
    const names = readStoreZip(fs.readFileSync(target)).map((e) => e.name);
    expect(names).not.toContain(".env");
    expect(names).not.toContain(".env.local");
    expect(names).not.toContain("src/key.pem");
    expect(names).not.toContain("escape-link.txt");
    // Non-credential build output is releasable and marked in plan + manifest.
    expect(names).toContain("dist/bundle.js");
    expect(result.plan.releasedPaths).toEqual(["dist/bundle.js"]);
    const manifest = JSON.parse(
      readStoreZip(fs.readFileSync(target)).find((e) => e.name === "export-manifest.json")!.data.toString("utf8"),
    ) as { entries: { path: string; released?: boolean }[] };
    expect(manifest.entries.find((e) => e.path === "dist/bundle.js")?.released).toBe(true);
  });

  it("confines workspace-derived roots and rejects disk/home roots", async () => {
    const { root } = makeSyntheticProject();
    const workspace = tempDir("agx-ed023-ws-");
    await expect(
      planSourceExportFromDisk({ rootPath: root, workspaceRoot: workspace }),
    ).rejects.toThrow(/outside the workspace/);
    const inside = await planSourceExportFromDisk({
      rootPath: root,
      workspaceRoot: path.dirname(root),
    });
    expect(inside.plan.included.length).toBeGreaterThan(0);
    await expect(planSourceExportFromDisk({ rootPath: path.parse(root).root })).rejects.toThrow(
      /project folder/,
    );
    await expect(planSourceExportFromDisk({ rootPath: os.homedir() })).rejects.toThrow(/project folder/);
  });

  it("rejects over-limit orders whole without leaving a half-written target", async () => {
    const { root } = makeSyntheticProject();
    const outDir = tempDir("agx-ed023-out3-");
    const target = path.join(outDir, "nope.zip");
    await expect(
      writeSourceExportPackage({ rootPath: root, targetPath: target, limits: { maxFileCount: 2 } }),
    ).rejects.toThrow(/first offender/);
    expect(fs.existsSync(target)).toBe(false);
    expect(fs.readdirSync(outDir)).toEqual([]);
  });

  it("wires export-source-zip through main, preload, types and WorkPanel", () => {
    const desktopRoot = path.resolve(__dirname, "..");
    const read = (rel: string) => fs.readFileSync(path.join(desktopRoot, rel), "utf8");
    expect(read("electron/main.ts")).toContain('ipcMain.handle("export-source-zip"');
    // Regression: the existing canvas export channel stays intact.
    expect(read("electron/main.ts")).toContain('ipcMain.handle("export-canvas-zip"');
    expect(read("electron/preload.ts")).toContain("exportSourceZip");
    expect(read("electron/preload.ts")).toContain('ipcRenderer.invoke("export-source-zip"');
    expect(read("src/global.d.ts")).toContain("exportSourceZip:");
    expect(read("src/components/work-panel/WorkPanel.tsx")).toContain("exportSourceZip");
  });
});
