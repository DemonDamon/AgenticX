import { readdirSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type * as tsTypes from "typescript";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ts = require("typescript") as typeof tsTypes;

const flowsDir = fileURLToPath(new URL(".", import.meta.url));
const desktopDir = path.resolve(flowsDir, "../../../..");

const configFile = ts.readConfigFile(path.join(desktopDir, "tsconfig.json"), ts.sys.readFile);
if (configFile.error) {
  throw new Error(ts.flattenDiagnosticMessageText(configFile.error.messageText, "\n"));
}
const parsed = ts.parseJsonConfigFileContent(configFile.config, ts.sys, desktopDir);
if (parsed.errors.length > 0) {
  throw new Error(parsed.errors.map((d) => ts.flattenDiagnosticMessageText(d.messageText, "\n")).join("\n"));
}

// Only files under flows/ are reported; the modules they import keep their own baselines.
const sourceRoots = readdirSync(flowsDir)
  .filter((name) => /\.tsx?$/.test(name) && !name.endsWith(".d.ts"))
  .map((name) => path.join(flowsDir, name));
const declarationRoots = parsed.fileNames.filter((name) => name.endsWith(".d.ts"));
// tsconfig only auto-includes vite/client; the test files in this directory use node builtins.
const nodeTypes = ts.resolveTypeReferenceDirective("node", desktopDir, parsed.options, ts.sys);
const nodeTypesEntry = nodeTypes.resolvedTypeReferenceDirective?.resolvedFileName;
if (nodeTypesEntry) {
  declarationRoots.push(nodeTypesEntry);
}

function formatDiagnostic(diagnostic: tsTypes.Diagnostic): string {
  const file = diagnostic.file;
  if (!file) {
    return `TS${diagnostic.code} ${ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n")}`;
  }
  const position = file.getLineAndCharacterOfPosition(diagnostic.start ?? 0);
  const message = ts.flattenDiagnosticMessageText(diagnostic.messageText, "\n");
  return `${path.relative(desktopDir, file.fileName)}(${position.line + 1},${position.character + 1}): TS${diagnostic.code} ${message}`;
}

describe("team flows type check", () => {
  it(
    "teamFlowsFilesPassTypeCheck",
    () => {
      const program = ts.createProgram({
        rootNames: [...sourceRoots, ...declarationRoots],
        options: parsed.options,
      });
      const roots = new Set(sourceRoots.map((name) => path.normalize(name)));
      const diagnostics = ts
        .getPreEmitDiagnostics(program)
        .filter((diagnostic) => diagnostic.file && roots.has(path.normalize(diagnostic.file.fileName)));
      expect(diagnostics.map(formatDiagnostic)).toEqual([]);
    },
    180_000,
  );
});
