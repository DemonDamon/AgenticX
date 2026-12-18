import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { flattenMessageKeys } from "../../../i18n/flatten-messages";
import zhWorkspace from "../../../../locales/zh/workspace.json";
import enWorkspace from "../../../../locales/en/workspace.json";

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

const DRAFT_ROLES = [
  "product-manager",
  "tech-lead",
  "frontend-engineer",
  "backend-engineer",
  "api-designer",
  "test-engineer",
  "data-analyst",
  "tech-writer",
];
const NODE_TYPES = ["prompt", "role_step", "human_confirm", "condition", "artifact_out"];
const TIMEOUTS = ["wait", "fail", "return"];
const BRANCHES = ["default", "true", "false", "return"];
const RUN_STATUSES = ["running", "waiting_human", "succeeded", "failed", "returned", "cancelled"];
const NODE_RUN_STATUSES = ["running", "succeeded", "rejected", "failed", "cancelled"];
const LOCAL_ERRORS = ["emptyNodes", "entryCount", "danglingEdge"];

/** Keys the UI resolves through a lookup table instead of a literal `t("...")` call. */
const LOOKUP_TABLE_KEYS = [
  ...DRAFT_ROLES.map((role) => `teams.flows.draft.roles.${role}`),
  ...NODE_TYPES.map((type) => `teams.flows.node.typeNames.${type}`),
  ...TIMEOUTS.map((value) => `teams.flows.node.timeoutNames.${value}`),
  ...BRANCHES.map((value) => `teams.flows.edge.branchNames.${value}`),
  ...RUN_STATUSES.map((value) => `teams.flows.run.statusNames.${value}`),
  ...NODE_RUN_STATUSES.map((value) => `teams.flows.run.nodeStatusNames.${value}`),
  ...LOCAL_ERRORS.map((value) => `teams.flows.localError.${value}`),
];

describe("flows i18n", () => {
  it("flowsKeysAlignAndEveryUsedKeyExistsInBothLocales", () => {
    expect(LOOKUP_TABLE_KEYS).toHaveLength(34);
    const zhKeys = flattenMessageKeys(zhWorkspace.teams.flows).sort();
    const enKeys = flattenMessageKeys(enWorkspace.teams.flows).sort();
    expect(zhKeys.length).toBeGreaterThan(0);
    expect(enKeys).toEqual(zhKeys);

    for (const key of LOOKUP_TABLE_KEYS) {
      expect(typeof readKey(zhWorkspace, key)).toBe("string");
      expect(typeof readKey(enWorkspace, key)).toBe("string");
    }

    const flowsDir = fileURLToPath(new URL(".", import.meta.url));
    const tsxFiles = [
      ...readdirSync(flowsDir).filter((name) => name.endsWith(".tsx")).map((name) => join(flowsDir, name)),
      join(flowsDir, "..", "TeamSpaceView.tsx"),
    ];
    const keyPattern = /\bt\(\s*"(teams\.flows\.[A-Za-z0-9_.]+)"/g;
    const usedKeys = new Set<string>();
    for (const file of tsxFiles) {
      const source = readFileSync(file, "utf8");
      for (const match of source.matchAll(keyPattern)) usedKeys.add(match[1]);
    }
    expect(usedKeys.size).toBeGreaterThan(0);
    for (const key of usedKeys) {
      expect(typeof readKey(zhWorkspace, key)).toBe("string");
      expect(typeof readKey(enWorkspace, key)).toBe("string");
    }

    const cjk = /[\u4e00-\u9fff]/;
    const leaks: string[] = [];
    collectStrings(enWorkspace.teams.flows, []).forEach((text) => {
      if (cjk.test(text)) leaks.push(text);
    });
    expect(leaks).toEqual([]);
  });
});
