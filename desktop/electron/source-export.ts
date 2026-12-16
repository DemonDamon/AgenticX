/**
 * ED-023 main-process source-export channel core (`export-source-zip`).
 *
 * Traversal + confinement live here (Electron tree, importable by tests);
 * `main.ts` only wires dialogs/IPC around it. The renderer passes just the
 * export root (+ optional workspace confinement root) and policy options —
 * never per-file bytes (D2). Writes reuse the zero-dependency STORE zip
 * writer (`writeStoreZip`) via a same-directory temp file + rename, so a
 * failed export never leaves a half-written target (D4/D5).
 *
 * Author: Damon Li
 */
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isRealpathUnder, safeRealpath } from "./path-guard";
import {
  buildSourceExportManifest,
  planSourceExport,
  SOURCE_EXPORT_MANIFEST_NAME,
  type SourceExportLimits,
  type SourceExportManifest,
  type SourceExportPlan,
  type SourceExportSkippedEntry,
} from "./source-export-plan";
import { writeStoreZip } from "./zip-store";

export type SourceExportDiskPlan = {
  plan: SourceExportPlan;
  /** Canonical export root. Internal only — never surface in receipts/manifests. */
  rootReal: string;
  rootLabel: string;
  /** rel path -> absolute source path (symlink targets resolved) + mtime. */
  files: Map<string, { absPath: string; mtime: Date; sizeBytes: number }>;
};

type Collected = {
  entries: import("./source-export-plan").SourceExportEntryInput[];
  unreadable: SourceExportSkippedEntry[];
  files: SourceExportDiskPlan["files"];
};

function toSlash(p: string): string {
  return p.split(path.sep).join("/");
}

async function assertUsableRoot(rootReal: string): Promise<void> {
  const stat = await fs.promises.stat(rootReal).catch(() => null);
  if (!stat?.isDirectory()) {
    throw new Error("source export root is not a folder");
  }
  // D1: never a whole disk or the home directory by default.
  if (rootReal === path.parse(rootReal).root || rootReal === (await safeRealpath(os.homedir()))) {
    throw new Error("source export root must be a project folder, not a disk or home directory");
  }
}

async function collect(rootReal: string): Promise<Collected> {
  const entries: Collected["entries"] = [];
  const unreadable: SourceExportSkippedEntry[] = [];
  const files: Collected["files"] = new Map();

  const walk = async (dirAbs: string, relBase: string): Promise<void> => {
    let dirents: fs.Dirent[];
    try {
      dirents = await fs.promises.readdir(dirAbs, { withFileTypes: true });
    } catch {
      if (!relBase) throw new Error("source export root is not readable");
      unreadable.push({ relativePath: relBase, reason: "unreadable" });
      return;
    }
    dirents.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const dirent of dirents) {
      const rel = relBase ? `${relBase}/${dirent.name}` : dirent.name;
      const abs = path.join(dirAbs, dirent.name);

      if (dirent.isSymbolicLink()) {
        let real: string;
        let stat: fs.Stats;
        try {
          real = await fs.promises.realpath(abs);
          stat = await fs.promises.stat(real);
        } catch {
          entries.push({ relativePath: rel, kind: "symlink", linkTarget: "" });
          continue;
        }
        if (!(await isRealpathUnder(real, rootReal))) {
          // Escaping link: absolute target lets the planner record symlink-escape.
          entries.push({ relativePath: rel, kind: "symlink", linkTarget: real });
          continue;
        }
        if (stat.isFile()) {
          entries.push({
            relativePath: rel,
            kind: "symlink",
            linkTarget: toSlash(path.relative(rootReal, real)),
            sizeBytes: stat.size,
          });
          files.set(rel, { absPath: real, mtime: stat.mtime, sizeBytes: stat.size });
        } else if (stat.isDirectory()) {
          entries.push({ relativePath: rel, kind: "dir" });
        } else {
          entries.push({ relativePath: rel, kind: "symlink", linkTarget: "" });
        }
        continue;
      }

      if (dirent.isDirectory()) {
        entries.push({ relativePath: rel, kind: "dir" });
        await walk(abs, rel);
        continue;
      }

      if (dirent.isFile()) {
        // Per-file confined recheck (D4 double-check), even for regular files.
        if (!(await isRealpathUnder(abs, rootReal))) {
          entries.push({ relativePath: rel, kind: "symlink", linkTarget: await safeRealpath(abs) });
          continue;
        }
        try {
          const stat = await fs.promises.stat(abs);
          entries.push({ relativePath: rel, kind: "file", sizeBytes: stat.size });
          files.set(rel, { absPath: abs, mtime: stat.mtime, sizeBytes: stat.size });
        } catch {
          unreadable.push({ relativePath: rel, reason: "unreadable" });
        }
        continue;
      }

      unreadable.push({ relativePath: rel, reason: "unreadable" });
    }
  };

  await walk(rootReal, "");
  return { entries, unreadable, files };
}

/**
 * Traverse + plan only (no writes). `workspaceRoot`, when given, confines the
 * export root inside it (D1B); without it the root must come from the user's
 * folder dialog (the IPC handler enforces that provenance).
 */
export async function planSourceExportFromDisk(args: {
  rootPath: string;
  workspaceRoot?: string;
  limits?: SourceExportLimits;
  releasedPaths?: string[];
}): Promise<SourceExportDiskPlan> {
  const rootPath = String(args.rootPath ?? "").trim();
  if (!rootPath) throw new Error("source export root is empty");
  const rootReal = await safeRealpath(path.resolve(rootPath));
  if (args.workspaceRoot) {
    const workspaceReal = await safeRealpath(path.resolve(String(args.workspaceRoot)));
    if (!(await isRealpathUnder(rootReal, workspaceReal))) {
      throw new Error("source export root is outside the workspace");
    }
  }
  await assertUsableRoot(rootReal);
  const collected = await collect(rootReal);
  const plan = planSourceExport({
    rootLabel: path.basename(rootReal),
    entries: collected.entries,
    limits: args.limits,
    releasedPaths: args.releasedPaths,
  });
  if (collected.unreadable.length > 0) {
    plan.skipped = [...plan.skipped, ...collected.unreadable].sort((a, b) =>
      a.relativePath === b.relativePath
        ? a.reason < b.reason
          ? -1
          : a.reason > b.reason
            ? 1
            : 0
        : a.relativePath < b.relativePath
          ? -1
          : 1,
    );
  }
  return { plan, rootReal, rootLabel: path.basename(rootReal), files: collected.files };
}

export type SourceExportPackageResult = {
  targetPath: string;
  packageSha256: string;
  plan: SourceExportPlan;
  manifest: SourceExportManifest;
};

/**
 * Plan, read bytes, attach `export-manifest.json` and atomically-ish write the
 * zip to `targetPath` (temp file in the same directory + rename). On any
 * failure the temp file is removed and a pre-existing target is left intact.
 */
export async function writeSourceExportPackage(args: {
  rootPath: string;
  workspaceRoot?: string;
  targetPath: string;
  limits?: SourceExportLimits;
  releasedPaths?: string[];
}): Promise<SourceExportPackageResult> {
  const targetPath = String(args.targetPath ?? "").trim();
  if (!targetPath) throw new Error("source export target is empty");
  const targetAbs = path.resolve(targetPath);
  const { plan, files } = await planSourceExportFromDisk({
    rootPath: args.rootPath,
    workspaceRoot: args.workspaceRoot,
    limits: args.limits,
    releasedPaths: args.releasedPaths,
  });

  const manifestEntries: { relativePath: string; sizeBytes: number; sha256: string; released?: boolean }[] = [];
  const zipEntries: { name: string; data: Buffer; mtime: Date }[] = [];
  for (const entry of plan.included) {
    const source = files.get(entry.relativePath);
    if (!source) throw new Error(`source export file vanished during export: ${entry.relativePath}`);
    const data = await fs.promises.readFile(source.absPath);
    manifestEntries.push({
      relativePath: entry.relativePath,
      sizeBytes: data.length,
      sha256: crypto.createHash("sha256").update(data).digest("hex"),
      ...(entry.released ? { released: true } : {}),
    });
    zipEntries.push({ name: entry.zipName, data, mtime: source.mtime });
  }

  const manifest = buildSourceExportManifest({ entries: manifestEntries, skipped: plan.skipped });
  const manifestName = zipEntries.some((e) => e.name === SOURCE_EXPORT_MANIFEST_NAME)
    ? "export-manifest.source-export.json"
    : SOURCE_EXPORT_MANIFEST_NAME;
  zipEntries.push({
    name: manifestName,
    data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"),
    mtime: new Date(),
  });

  const tempPath = `${targetAbs}.tmp-${process.pid}-${Date.now()}`;
  try {
    await writeStoreZip(tempPath, zipEntries);
    await fs.promises.rename(tempPath, targetAbs);
  } catch (err) {
    await fs.promises.unlink(tempPath).catch(() => undefined);
    throw err;
  }
  const packageSha256 = crypto
    .createHash("sha256")
    .update(await fs.promises.readFile(targetAbs))
    .digest("hex");
  return { targetPath: targetAbs, packageSha256, plan, manifest };
}
