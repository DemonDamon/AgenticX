import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { flattenMessageKeys } from "../src/i18n/flatten-messages";
import { FLOW_FAILURE_CODES } from "../electron/automation-flow-run";
import zhWorkspace from "../locales/zh/workspace.json";
import enWorkspace from "../locales/en/workspace.json";

type Json = Record<string, unknown>;

function readKey(source: unknown, key: string): unknown {
  return key.split(".").reduce<unknown>((node, part) => {
    if (!node || typeof node !== "object") return undefined;
    return (node as Json)[part];
  }, source);
}

function collectStrings(node: unknown, out: string[]): string[] {
  if (typeof node === "string") {
    out.push(node);
    return out;
  }
  if (node && typeof node === "object") {
    for (const value of Object.values(node as Json)) collectStrings(value, out);
  }
  return out;
}

const RUN_STATUSES = ["running", "waiting_human", "succeeded", "failed", "returned", "cancelled"];
const NODE_STATUSES = ["running", "succeeded", "rejected", "failed", "cancelled"];

/** Keys the UI resolves through a lookup table instead of a literal `t("...")` call. */
const LOOKUP_TABLE_KEYS = [
  ...FLOW_FAILURE_CODES.map((code) => `failureReason.${code}`),
  ...RUN_STATUSES.map((status) => `runStatus.${status}`),
  ...NODE_STATUSES.map((status) => `nodeStatus.${status}`),
];

describe("automation flow i18n", () => {
  it("flowKeysAlignBetweenZhAndEn", () => {
    const zhKeys = flattenMessageKeys(zhWorkspace.automation.flow).sort();
    const enKeys = flattenMessageKeys(enWorkspace.automation.flow).sort();
    expect(zhKeys.length).toBeGreaterThan(0);
    expect(enKeys).toEqual(zhKeys);
    for (const key of LOOKUP_TABLE_KEYS) {
      expect(zhKeys).toContain(key);
    }
    expect(FLOW_FAILURE_CODES.map((code) => `failureReason.${code}`).sort()).toEqual(
      zhKeys.filter((key) => key.startsWith("failureReason.")),
    );
    expect(RUN_STATUSES.map((status) => `runStatus.${status}`).sort()).toEqual(
      zhKeys.filter((key) => key.startsWith("runStatus.")),
    );
    expect(NODE_STATUSES.map((status) => `nodeStatus.${status}`).sort()).toEqual(
      zhKeys.filter((key) => key.startsWith("nodeStatus.")),
    );
  });

  it("englishFlowStringsContainNoChinese", () => {
    const cjk = /[\u4e00-\u9fff]/;
    const leaks: string[] = [];
    collectStrings(enWorkspace.automation.flow, []).forEach((text) => {
      if (cjk.test(text)) leaks.push(text);
    });
    expect(leaks).toEqual([]);
  });

  it("everyFlowKeyUsedInCodeExistsInBothLocales", () => {
    const automationDir = fileURLToPath(new URL("../src/components/automation/", import.meta.url));
    const tsxFiles = readdirSync(automationDir).filter((name) => name.endsWith(".tsx"));
    const keyPattern = /\bt\(\s*"(automation\.flow\.[A-Za-z0-9_.]+)"/g;
    const usedKeys = new Set<string>();
    for (const file of tsxFiles) {
      const source = readFileSync(join(automationDir, file), "utf8");
      for (const match of source.matchAll(keyPattern)) usedKeys.add(match[1]);
    }
    expect(usedKeys.size).toBeGreaterThan(0);
    expect(LOOKUP_TABLE_KEYS).toHaveLength(21);
    // Literal keys are captured with their full prefix; lookup-table keys are relative to automation.flow.
    for (const key of [...usedKeys, ...LOOKUP_TABLE_KEYS.map((item) => `automation.flow.${item}`)]) {
      expect(typeof readKey(zhWorkspace, key), `zh ${key}`).toBe("string");
      expect(typeof readKey(enWorkspace, key), `en ${key}`).toBe("string");
    }
  });
});
