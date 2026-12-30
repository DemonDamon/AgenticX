import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

import { evaluateAccess, type AccessEvalInput } from "../access-rules-eval";

const casesPath = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../../apps/gateway/internal/authz/testdata/cases.json",
);

describe("access rules evaluator", () => {
  it("matches shared JSON cases", () => {
    const parsed = JSON.parse(readFileSync(casesPath, "utf8")) as {
      cases: Array<{ name: string; input: AccessEvalInput; expect: ReturnType<typeof evaluateAccess> }>;
    };
    expect(parsed.cases.length).toBeGreaterThan(0);
    for (const item of parsed.cases) {
      expect(evaluateAccess(item.input), item.name).toEqual(item.expect);
    }
  });
});
