import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { findBasePython } from "../electron/base-python";

function pythonVersion(executable: string): [number, number] | null {
  try {
    const output = execFileSync(
      executable,
      ["-c", "import sys; print(f'{sys.version_info[0]}.{sys.version_info[1]}')"],
      { encoding: "utf8", timeout: 5000 },
    ).trim();
    const [major, minor] = output.split(".").map((part) => Number(part));
    if (!Number.isFinite(major) || !Number.isFinite(minor)) return null;
    return [major, minor];
  } catch {
    return null;
  }
}

function resolveOnPath(command: string): string | null {
  try {
    const resolved = execFileSync("bash", ["-lc", `command -v ${command}`], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return resolved || null;
  } catch {
    return null;
  }
}

function findPython(predicate: (version: [number, number]) => boolean): string {
  const candidates = [
    "/usr/bin/python3",
    "python3.9",
    "python3.10",
    "python3.11",
    "python3.12",
    "python3.13",
    "python3",
  ];
  for (const candidate of candidates) {
    const resolved = candidate.startsWith("/") ? candidate : resolveOnPath(candidate);
    if (!resolved || !fs.existsSync(resolved)) continue;
    const version = pythonVersion(resolved);
    if (version && predicate(version)) return resolved;
  }
  throw new Error("needed Python interpreter was not found on this machine");
}

const OLD_PYTHON = findPython(([major, minor]) => major === 3 && minor < 11);
const NEW_PYTHON = findPython(([major, minor]) => major > 3 || (major === 3 && minor >= 11));

function makePythonDir(root: string, name: string, target: string): string {
  const dir = path.join(root, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.symlinkSync(target, path.join(dir, "python3"));
  return dir;
}

describe("findBasePython", () => {
  const temps: string[] = [];

  afterEach(() => {
    for (const dir of temps.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("skips a too-old python3 and returns the next interpreter that is at least 3.11", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agx-base-python-"));
    temps.push(root);
    const oldDir = makePythonDir(root, "old", OLD_PYTHON);
    const newDir = makePythonDir(root, "new", NEW_PYTHON);

    const found = findBasePython([oldDir, newDir].join(path.delimiter), []);

    expect(found).toBe(path.join(newDir, "python3"));
  });

  it("returns null when the only python on PATH is older than 3.11", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agx-base-python-"));
    temps.push(root);
    const oldDir = makePythonDir(root, "old", OLD_PYTHON);

    expect(findBasePython(oldDir, [])).toBeNull();
  });

  it("does not pick python from an excluded venv bin dir", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "agx-base-python-"));
    temps.push(root);
    const excludedDir = makePythonDir(root, "venv", NEW_PYTHON);
    const fallbackDir = makePythonDir(root, "fallback", NEW_PYTHON);

    const found = findBasePython([excludedDir, fallbackDir].join(path.delimiter), [excludedDir]);

    expect(found).toBe(path.join(fallbackDir, "python3"));
  });
});
