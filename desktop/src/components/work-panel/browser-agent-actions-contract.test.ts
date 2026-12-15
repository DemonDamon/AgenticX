/**
 * ED-066 offline contract tests — production generators / parsers only.
 *
 * Scope: assert the input/output contract of the exported generator and
 * pure-function surface in ./browser-agent-actions (script generation embeds
 * the given index and synthetic text, result parsing preserves production
 * payload fields, extraction filtering follows production rules).
 *
 * This file never executes the generated scripts, never starts a browser,
 * bridge, or Electron, and never touches accounts, credentials, or any
 * sensitive-field path. Page-side execution semantics stay blocked
 * (`blocked:no-offline-execution-entry`); nothing here claims them.
 */

import { describe, expect, it } from "vitest";
import {
  BROWSER_AGENT_EXTRACT_JS,
  browserAgentClickJs,
  browserAgentExtractJs,
  browserAgentTypeJs,
  filterExtractedText,
  parseBrowserAgentResult,
} from "./browser-agent-actions";

describe("browserAgentClickJs generation contract", () => {
  it("embeds the index as a runtime value joined into the selector", () => {
    const script = browserAgentClickJs(3);
    expect(script).toContain("const index = 3;");
    // The selector is built by concatenating the runtime `index` variable
    // at page runtime; the generator does not pre-expand it to a literal.
    expect(script).toContain(`'[data-near-agent-idx="' + index + '"]'`);
    expect(script).not.toContain('[data-near-agent-idx="3"]');
    expect(script).toContain("stale_index");
  });
});

describe("browserAgentTypeJs generation contract", () => {
  it("embeds index, submit flag, and JSON-escaped synthetic text", () => {
    const synthetic = '他说"你好"\n第二行\\路径\t尾';
    const script = browserAgentTypeJs(5, synthetic, false);
    expect(script).toContain("const index = 5;");
    expect(script).toContain("const submit = false;");
    // Production escaping is JSON.stringify: expectation computed with the
    // language builtin, not by re-running the generator.
    expect(script).toContain(`const text = ${JSON.stringify(synthetic)};`);
    // The raw unescaped quote sequence must not appear (it would break out
    // of the embedded string literal).
    expect(script).not.toContain('const text = "他说"');
    expect(script).toContain(`'[data-near-agent-idx="' + index + '"]'`);
  });

  it("marks submit true only when requested", () => {
    expect(browserAgentTypeJs(5, "合成文本", true)).toContain(
      "const submit = true;",
    );
    expect(browserAgentTypeJs(5, "合成文本")).toContain(
      "const submit = false;",
    );
  });
});

describe("browserAgentExtractJs generation contract", () => {
  it("returns the production constant itself when no query is given", () => {
    expect(browserAgentExtractJs()).toBe(BROWSER_AGENT_EXTRACT_JS);
    expect(browserAgentExtractJs("   ")).toBe(BROWSER_AGENT_EXTRACT_JS);
  });

  it("embeds the query as an escaped string literal when given", () => {
    const query = '查"询';
    const script = browserAgentExtractJs(query);
    expect(script).not.toBe(BROWSER_AGENT_EXTRACT_JS);
    expect(script).toContain(JSON.stringify(query.toLowerCase()));
  });
});

describe("parseBrowserAgentResult field fidelity", () => {
  it("preserves snapshot fields across ordinary elements", () => {
    const parsed = parseBrowserAgentResult({
      ok: true,
      url: "合成页面地址",
      title: "合成标题",
      elements: [
        {
          index: 0,
          tag: "a",
          type: "",
          text: "  合成  链接\n文本 ",
          placeholder: "",
          href: "合成链接地址",
          value_len: 0,
        },
        {
          index: 2,
          tag: "button",
          type: "button",
          text: "合成按钮",
          placeholder: "",
          href: "",
          value_len: 0,
        },
        {
          tag: "input",
          type: "text",
          text: "",
          placeholder: "合成占位文",
          value_len: "not-a-number",
        },
      ],
    });
    expect(parsed.ok).toBe(true);
    expect(parsed.url).toBe("合成页面地址");
    expect(parsed.title).toBe("合成标题");
    expect(parsed.elements).toHaveLength(3);
    // Production clipText collapses whitespace runs and trims.
    expect(parsed.elements?.[0]?.text).toBe("合成 链接 文本");
    expect(parsed.elements?.[0]?.href).toBe("合成链接地址");
    expect(parsed.elements?.[1]?.index).toBe(2);
    expect(parsed.elements?.[1]?.tag).toBe("button");
    // Missing numeric index falls back to the positional index; a
    // non-numeric value_len normalizes to 0.
    expect(parsed.elements?.[2]?.index).toBe(2);
    expect(parsed.elements?.[2]?.type).toBe("text");
    expect(parsed.elements?.[2]?.placeholder).toBe("合成占位文");
    expect(parsed.elements?.[2]?.value_len).toBe(0);
  });

  it("preserves extract payload fields and error payloads", () => {
    const extracted = parseBrowserAgentResult({
      ok: true,
      url: "合成页面地址",
      title: "合成标题",
      text: "合成抽取正文标记",
      path: "合成路径标记",
      request_id: "合成请求标记",
    });
    expect(extracted.text).toBe("合成抽取正文标记");
    expect(extracted.path).toBe("合成路径标记");
    expect(extracted.request_id).toBe("合成请求标记");

    const failed = parseBrowserAgentResult({
      ok: true,
      error: "stale_index",
      hint: "页面已变化，请重新 snapshot",
    });
    expect(failed.ok).toBe(false);
    expect(failed.error).toBe("stale_index");
    expect(failed.hint).toBe("页面已变化，请重新 snapshot");
  });

  it("clips over-long element text at the production limit", () => {
    const longText = "字".repeat(200);
    const parsed = parseBrowserAgentResult({
      ok: true,
      elements: [{ index: 0, tag: "p", type: "", text: longText }],
    });
    // clipText default max is 120: 119 chars plus the ellipsis marker.
    expect(parsed.elements?.[0]?.text).toBe(`${"字".repeat(119)}…`);
  });
});

describe("filterExtractedText production rules", () => {
  it("without a query only trims the whole text ends", () => {
    const raw = "\n  第一行  含空格\n\n第二行\t尾随中间  \n";
    expect(filterExtractedText(raw)).toBe("第一行  含空格\n\n第二行\t尾随中间");
  });

  it("with a query trims each line, skips blank lines, keeps inner spaces", () => {
    const raw = "  前言行  \n\n  命中 Alpha 行  号 \n无关行\n命中beta行";
    expect(filterExtractedText(raw, "alpha")).toBe("命中 Alpha 行  号");
    expect(filterExtractedText(raw, "命中")).toBe("命中 Alpha 行  号\n命中beta行");
  });

  it("caps matched lines at 80", () => {
    const lines = Array.from({ length: 100 }, (_, i) => `命中行${i}`);
    const out = filterExtractedText(lines.join("\n"), "命中行");
    const outLines = out.split("\n");
    expect(outLines).toHaveLength(80);
    expect(outLines[0]).toBe("命中行0");
    expect(outLines[79]).toBe("命中行79");
  });

  it("falls back to the full trimmed text when nothing matches", () => {
    const raw = "  甲行\n\n乙行  ";
    expect(filterExtractedText(raw, "不存在的查询")).toBe("甲行\n\n乙行");
  });

  it("enforces the 24000 character cap in every branch", () => {
    const longLine = "长".repeat(30000);
    // No-query branch.
    expect(filterExtractedText(longLine)).toBe("长".repeat(24000));
    // Query-hit branch: many matching long lines.
    const hitRaw = Array.from({ length: 20 }, () => `命中${"长".repeat(2000)}`).join("\n");
    const hitOut = filterExtractedText(hitRaw, "命中");
    expect(hitOut).toHaveLength(24000);
    // Query-miss branch falls back to the whole text, still capped.
    expect(filterExtractedText(longLine, "不存在的查询")).toBe("长".repeat(24000));
  });
});
