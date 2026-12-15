import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { APP_VERSION } from "./branding";
import { currentAppVersion } from "../update/version-check";

describe("ED-060 FR-1 version probe consistency", () => {
  it("APP_VERSION matches desktop/package.json version (single source of truth, no drift)", () => {
    const pkg = JSON.parse(readFileSync(new URL("../../package.json", import.meta.url), "utf8")) as {
      version?: unknown;
    };
    expect(typeof pkg.version).toBe("string");
    expect(currentAppVersion()).toBe(pkg.version);
    expect(APP_VERSION.replace(/^v/, "")).toBe(pkg.version);
  });
});
