import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { flattenMessageKeys } from "../../i18n/flatten-messages";
import zhWorkspace from "../../../locales/zh/workspace.json";
import enWorkspace from "../../../locales/en/workspace.json";
import zhSidebar from "../../../locales/zh/sidebar.json";
import enSidebar from "../../../locales/en/sidebar.json";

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

/** Keys the UI resolves through a lookup table instead of a literal `t("...")` call. */
const LOOKUP_TABLE_KEYS = [
  "teams.card.tools",
  "teams.card.skills",
  "teams.card.brains",
  "teams.card.field.prompt",
  "teams.card.field.tools",
  "teams.card.field.skills",
  "teams.card.field.brains",
  "teams.card.syncApplied",
  "teams.card.syncAvatarNotFound",
  "teams.card.syncDisabled",
];

describe("team space i18n", () => {
  it("teamsKeysAlignBetweenZhAndEn", () => {
    const zhKeys = flattenMessageKeys(zhWorkspace.teams).sort();
    const enKeys = flattenMessageKeys(enWorkspace.teams).sort();
    expect(zhKeys.length).toBeGreaterThan(0);
    expect(enKeys).toEqual(zhKeys);
    expect(Object.keys(zhSidebar.nav).sort()).toEqual(Object.keys(enSidebar.nav).sort());
    expect(Object.keys(zhSidebar.nav)).toEqual(expect.arrayContaining(["teams", "teamsUnavailable"]));
    for (const key of ["teams", "teamsUnavailable"]) {
      expect(typeof readKey(zhSidebar, `nav.${key}`)).toBe("string");
      expect(typeof readKey(enSidebar, `nav.${key}`)).toBe("string");
    }
  });

  it("englishTeamsStringsContainNoChinese", () => {
    const cjk = /[\u4e00-\u9fff]/;
    const leaks: string[] = [];
    const check = (path: string, value: unknown) => {
      if (typeof value === "string" && cjk.test(value)) leaks.push(`${path}: ${value}`);
    };
    collectStrings(enWorkspace.teams, []).forEach((text) => check("teams", text));
    check("nav.teams", enSidebar.nav.teams);
    check("nav.teamsUnavailable", enSidebar.nav.teamsUnavailable);
    expect(leaks).toEqual([]);
  });

  it("everyTeamsKeyUsedInCodeExistsInBothLocales", () => {
    const teamsDir = fileURLToPath(new URL(".", import.meta.url));
    const tsxFiles = readdirSync(teamsDir).filter((name) => name.endsWith(".tsx"));
    const keyPattern = /\bt\(\s*"(teams\.[A-Za-z0-9_.]+)"/g;
    const usedKeys = new Set<string>();
    for (const file of tsxFiles) {
      const source = readFileSync(join(teamsDir, file), "utf8");
      for (const match of source.matchAll(keyPattern)) usedKeys.add(match[1]);
    }
    expect(usedKeys.size).toBeGreaterThan(0);
    for (const key of [...usedKeys, ...LOOKUP_TABLE_KEYS]) {
      expect(typeof readKey(zhWorkspace, key)).toBe("string");
      expect(typeof readKey(enWorkspace, key)).toBe("string");
    }
  });
});
