import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

describe("access rules admin routes", () => {
  it("has no import endpoint", () => {
    const routeDir = join(dirname(fileURLToPath(import.meta.url)), "..");
    expect(existsSync(join(routeDir, "import", "route.ts"))).toBe(false);
  });
});
