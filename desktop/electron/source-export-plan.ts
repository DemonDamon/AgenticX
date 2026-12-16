/**
 * ED-023 multi-file project source-export planner (pure, no IO).
 *
 * The canonical planner lives in the Electron tree (not `src/utils/`) because
 * the Electron `tsc` program is rooted at `desktop/electron/` (`package.json`
 * entry `dist-electron/main.js`); importing `../src/*` from a main-process
 * module would shift the CommonJS output layout and break the packaged entry.
 * `desktop/src/utils/source-export-plan.ts` re-exports this module for the
 * renderer/tests, mirroring the existing `zip-store.ts`/`path-guard.ts`
 * extraction pattern.
 *
 * Deterministic judgment order (ED-023 D1–D6, coordinator decision appendix):
 *   1. relative-path normalization + escape rejection (`outside-root`)
 *   2. directory entries are traversal structure only (never packaged)
 *   3. exclusion match (dependency / vcs / build-output / personal-config);
 *      non-credential exclusions may be released per item, credentials never
 *   4. symlink handling (root-relative target counts as a file,
 *      escaping/unknown target is `symlink-escape`, never releasable)
 *   5. limits: single-file `maxFileBytes` skips that item as `too-large`;
 *      file-count / total-size overflows reject the whole order naming the
 *      first offender in sorted order. No partial truncation.
 *
 * Output is sorted by relative path; `zipName` is the slash-normalized
 * relative path. The planner reads no filesystem, environment or config.
 *
 * Author: Damon Li
 */

export const SOURCE_EXPORT_MANIFEST_NAME = "export-manifest.json" as const;
export const SOURCE_EXPORT_MANIFEST_FORMAT = "agx-source-export/1" as const;

export const DEFAULT_SOURCE_EXPORT_LIMITS = {
  maxFileBytes: 100 * 1024 * 1024,
  maxTotalBytes: 500 * 1024 * 1024,
  maxFileCount: 10000,
} as const;

export type SourceExportLimits = {
  maxFileBytes?: number;
  maxTotalBytes?: number;
  maxFileCount?: number;
};

export type SourceExportEntryInput = {
  relativePath: string;
  kind: "file" | "dir" | "symlink";
  sizeBytes?: number;
  /**
   * For `kind: "symlink"` only, supplied by the main-process collector after
   * realpath confinement: the root-relative target when the link stays inside
   * the export root, or an absolute/escaping target when it does not.
   */
  linkTarget?: string;
};

export type SourceExportSkipReason =
  | "outside-root"
  | "dependency"
  | "vcs"
  | "build-output"
  | "personal-config"
  | "symlink-escape"
  | "too-large"
  | "unreadable";

/** Exclusion reasons the user may release per item in the confirm UI (D3). */
export const SOURCE_EXPORT_RELEASABLE_REASONS: readonly SourceExportSkipReason[] = [
  "dependency",
  "vcs",
  "build-output",
];

export function isSourceExportReleasableReason(reason: SourceExportSkipReason): boolean {
  return SOURCE_EXPORT_RELEASABLE_REASONS.includes(reason);
}

export type PlannedSourceEntry = {
  zipName: string;
  relativePath: string;
  sizeBytes: number;
  /** True when this entry was included only because the user released it (D3). */
  released?: boolean;
};

export type SourceExportSkippedEntry = {
  relativePath: string;
  reason: SourceExportSkipReason;
};

export type SourceExportPlan = {
  included: PlannedSourceEntry[];
  skipped: SourceExportSkippedEntry[];
  totalBytes: number;
  /** Relative paths included via a per-item release; marked in the receipt. */
  releasedPaths: string[];
};

export type SourceExportPlanInput = {
  rootLabel: string;
  entries: SourceExportEntryInput[];
  limits?: SourceExportLimits;
  /** Relative paths the user released in the confirm UI. Credentials still never release. */
  releasedPaths?: string[];
};

export type SourceExportManifestEntry = {
  path: string;
  sizeBytes: number;
  sha256: string;
  released?: boolean;
};

export type SourceExportManifest = {
  format: typeof SOURCE_EXPORT_MANIFEST_FORMAT;
  entries: SourceExportManifestEntry[];
  skipped: { path: string; reason: SourceExportSkipReason }[];
};

const BUILD_OUTPUT_DIRS = new Set(["dist", "build", "out", ".next", "__pycache__"]);

const CREDENTIAL_SUFFIXES = [".pem", ".key", ".p12", ".pfx", ".keystore", ".jks"];
const CREDENTIAL_BASENAMES = new Set([
  ".envrc",
  "id_rsa",
  "id_ed25519",
  "id_dsa",
  "id_ecdsa",
]);
const CREDENTIAL_TOKENS = [
  "secret",
  "credential",
  "password",
  "passwd",
  "private-key",
  "private_key",
  "privatekey",
  "apikey",
  "api-key",
  "api_key",
  "access-token",
  "access_token",
  "auth-token",
];

function isCredentialBasename(base: string): boolean {
  if (base === ".env" || base.startsWith(".env.")) return true;
  if (CREDENTIAL_BASENAMES.has(base)) return true;
  if ([...CREDENTIAL_BASENAMES].some((name) => name.startsWith("id_") && base.startsWith(`${name}.`))) {
    return true;
  }
  if (CREDENTIAL_SUFFIXES.some((suffix) => base.endsWith(suffix))) return true;
  return CREDENTIAL_TOKENS.some((token) => base.includes(token));
}

function exclusionReason(segments: string[]): SourceExportSkipReason | null {
  const lower = segments.map((s) => s.toLowerCase());
  const base = lower[lower.length - 1] ?? "";
  if (lower.includes("node_modules")) return "dependency";
  if (
    lower.includes(".git") ||
    lower.includes(".svn") ||
    base === ".ds_store" ||
    base === "thumbs.db"
  ) {
    return "vcs";
  }
  if (lower.some((s) => BUILD_OUTPUT_DIRS.has(s)) || base.endsWith(".tsbuildinfo")) {
    return "build-output";
  }
  if (lower.includes(".agenticx") || isCredentialBasename(base)) return "personal-config";
  return null;
}

function compareStrings(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizeSlashes(value: string): string {
  return value.replace(/\\/g, "/");
}

function isAbsoluteSlashPath(norm: string): boolean {
  return norm.startsWith("/") || /^[A-Za-z]:\//.test(norm);
}

/** Split a slash-normalized relative path; empty and `.` segments collapse away. */
function cleanSegments(norm: string): string[] {
  return norm.split("/").filter((part) => part.length > 0 && part !== ".");
}

function positiveLimit(value: number | undefined, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : fallback;
}

export function planSourceExport(input: SourceExportPlanInput): SourceExportPlan {
  const limits = {
    maxFileBytes: positiveLimit(input.limits?.maxFileBytes, DEFAULT_SOURCE_EXPORT_LIMITS.maxFileBytes),
    maxTotalBytes: positiveLimit(input.limits?.maxTotalBytes, DEFAULT_SOURCE_EXPORT_LIMITS.maxTotalBytes),
    maxFileCount: positiveLimit(input.limits?.maxFileCount, DEFAULT_SOURCE_EXPORT_LIMITS.maxFileCount),
  };
  const releasedSet = new Set(
    (input.releasedPaths ?? []).map((p) => cleanSegments(normalizeSlashes(String(p ?? ""))).join("/")),
  );

  const included: PlannedSourceEntry[] = [];
  const skipped: SourceExportSkippedEntry[] = [];

  for (const entry of input.entries ?? []) {
    const raw = String(entry?.relativePath ?? "");
    const norm = normalizeSlashes(raw).trim();
    const segments = cleanSegments(norm);

    // 1. Normalization + escape rejection.
    if (!norm || isAbsoluteSlashPath(norm) || segments.includes("..") || segments.length === 0) {
      skipped.push({ relativePath: norm || raw, reason: "outside-root" });
      continue;
    }
    const relativePath = segments.join("/");

    // 2. Directories are traversal structure only.
    if (entry.kind === "dir") continue;

    // 3. Exclusion policy; releasable exclusions may be released per item.
    let released = false;
    const reason = exclusionReason(segments);
    if (reason) {
      if (releasedSet.has(relativePath) && isSourceExportReleasableReason(reason)) {
        released = true;
      } else {
        skipped.push({ relativePath, reason });
        continue;
      }
    }

    // 4. Symlink handling: the collector supplies a root-relative target for
    // in-root links and an absolute/escaping one for escapes.
    if (entry.kind === "symlink") {
      const targetNorm = normalizeSlashes(String(entry.linkTarget ?? "")).trim();
      const targetSegments = cleanSegments(targetNorm);
      if (
        !targetNorm ||
        isAbsoluteSlashPath(targetNorm) ||
        targetSegments.includes("..") ||
        targetSegments.length === 0
      ) {
        skipped.push({ relativePath, reason: "symlink-escape" });
        continue;
      }
    }

    const sizeBytes =
      typeof entry.sizeBytes === "number" && Number.isFinite(entry.sizeBytes) && entry.sizeBytes >= 0
        ? entry.sizeBytes
        : 0;

    // 5a. Single-file limit: per-item `too-large` skip (never releasable).
    if (sizeBytes > limits.maxFileBytes) {
      skipped.push({ relativePath, reason: "too-large" });
      continue;
    }

    included.push({
      zipName: relativePath,
      relativePath,
      sizeBytes,
      ...(released ? { released: true } : {}),
    });
  }

  included.sort((a, b) => compareStrings(a.relativePath, b.relativePath));
  skipped.sort(
    (a, b) =>
      compareStrings(a.relativePath, b.relativePath) || compareStrings(a.reason, b.reason),
  );

  if (included.length === 0) {
    throw new Error("source export is empty: no files included");
  }

  // 5b. Whole-order limits, naming the first offender in sorted order.
  if (included.length > limits.maxFileCount) {
    const offender = included[limits.maxFileCount];
    throw new Error(
      `source export file count ${included.length} exceeds limit ${limits.maxFileCount}: first offender ${offender?.relativePath ?? ""}`,
    );
  }
  let totalBytes = 0;
  for (const entry of included) {
    totalBytes += entry.sizeBytes;
    if (totalBytes > limits.maxTotalBytes) {
      throw new Error(
        `source export total size ${totalBytes} exceeds limit ${limits.maxTotalBytes}: first offender ${entry.relativePath}`,
      );
    }
  }

  return {
    included,
    skipped,
    totalBytes,
    releasedPaths: included.filter((e) => e.released).map((e) => e.relativePath),
  };
}

/**
 * Build the in-package `export-manifest.json` content (D5): relative paths,
 * sizes, SHA-256 hashes and skip reasons only — never absolute local paths.
 */
export function buildSourceExportManifest(args: {
  entries: { relativePath: string; sizeBytes: number; sha256: string; released?: boolean }[];
  skipped: { relativePath: string; reason: SourceExportSkipReason }[];
}): SourceExportManifest {
  const entries = args.entries
    .map((e) => ({
      path: e.relativePath,
      sizeBytes: e.sizeBytes,
      sha256: e.sha256,
      ...(e.released ? { released: true } : {}),
    }))
    .sort((a, b) => compareStrings(a.path, b.path));
  const skipped = args.skipped
    .map((s) => ({ path: s.relativePath, reason: s.reason }))
    .sort((a, b) => compareStrings(a.path, b.path) || compareStrings(a.reason, b.reason));
  return { format: SOURCE_EXPORT_MANIFEST_FORMAT, entries, skipped };
}
