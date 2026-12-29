/**
 * Locate a base Python interpreter for bootstrapping a Near runtime venv.
 *
 * Author: Damon Li
 */

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const BASE_PYTHON_MIN: readonly [number, number] = [3, 11];

function pathListSeparator(): string {
  return process.platform === "win32" ? ";" : ":";
}

function pythonExecutableNames(): string[] {
  return process.platform === "win32" ? ["python.exe", "python3.exe"] : ["python3", "python"];
}

/** Find a base Python (>=3.11) to bootstrap a runtime venv. */
export function findBasePython(
  augmentedPath: string,
  excludedVenvBinDirs: string[] = [],
): string | null {
  const excluded = new Set(excludedVenvBinDirs.map((dir) => path.normalize(dir)));
  const dirs = augmentedPath.split(pathListSeparator()).filter((dir) => !excluded.has(path.normalize(dir)));
  const names = pythonExecutableNames();
  for (const dir of dirs) {
    for (const name of names) {
      const candidate = path.join(dir, name);
      try {
        fs.accessSync(candidate, process.platform === "win32" ? fs.constants.F_OK : fs.constants.X_OK);
      } catch {
        continue;
      }
      if (interpreterMeetsMinimum(candidate)) return candidate;
    }
  }
  return null;
}

function interpreterMeetsMinimum(candidate: string): boolean {
  try {
    execFileSync(
      candidate,
      [
        "-c",
        `import sys; raise SystemExit(0 if sys.version_info >= (${BASE_PYTHON_MIN[0]}, ${BASE_PYTHON_MIN[1]}) else 1)`,
      ],
      { stdio: "ignore", timeout: 5000 },
    );
    return true;
  } catch {
    return false;
  }
}
