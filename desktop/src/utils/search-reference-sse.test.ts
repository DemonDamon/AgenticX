import { test } from "vitest";
import assert from "node:assert/strict";
import {
  accumulateReferenceTurn,
  parseKbReferencesFromToolResult,
  parseWebReferencesFromToolResult,
} from "./search-reference-sse";

test("parseKbReferencesFromToolResult: builds refs from hits JSON", () => {
  const refs = parseKbReferencesFromToolResult(
    JSON.stringify({
      ok: true,
      hits: [
        {
          text: "网关能力说明",
          source: { uri: "doc1", title: "UToken.pdf", chunk_index: 2 },
        },
      ],
    }),
  );
  assert.equal(refs.length, 1);
  assert.equal(refs[0].source, "kb");
  assert.equal(refs[0].url, "agx://kb/doc1#2");
  assert.equal(refs[0].snippet, "网关能力说明");
});

test("parseKbReferencesFromToolResult: metadata.document_id wins over source.uri path", () => {
  const refs = parseKbReferencesFromToolResult(
    JSON.stringify({
      ok: true,
      hits: [
        {
          id: "doc_abc123::000000",
          text: "chunk",
          source: {
            uri: "/tmp/uploads/report.pdf",
            title: "report.pdf",
            chunk_index: 1,
          },
          metadata: {
            document_id: "doc_abc123",
            source_path: "/tmp/uploads/report.pdf",
          },
        },
      ],
    }),
  );
  assert.equal(refs.length, 1);
  assert.equal(refs[0].url, "agx://kb/doc_abc123#1");
});

test("accumulateReferenceTurn: falls back to tool result when structured missing", () => {
  const { references } = accumulateReferenceTurn(
    [],
    [],
    {
      name: "knowledge_search",
      result: JSON.stringify({
        ok: true,
        hits: [{ text: "chunk", source: { uri: "x", title: "T" } }],
      }),
    },
    { query: "AI网关" },
  );
  assert.equal(references.length, 1);
  assert.equal(references[0].title, "T");
});

test("parseWebReferencesFromToolResult: parses Claude Code Links JSON", () => {
  const refs = parseWebReferencesFromToolResult(
    'Web search results for query: "具身智能"\n' +
      'Links: [{"title": "具身智能进展", "url": "https://example.com/a"}]\n' +
      "some body",
  );
  assert.equal(refs.length, 1);
  assert.equal(refs[0].title, "具身智能进展");
  assert.equal(refs[0].url, "https://example.com/a");
  assert.equal(refs[0].source, "web");
});

test("parseWebReferencesFromToolResult: parses bare URL lines with preceding title", () => {
  const refs = parseWebReferencesFromToolResult(
    "1. 具身智能最新进展\n   URL: https://m.zol.com.cn/article/12625000.html\n   摘要: 正文",
  );
  assert.equal(refs.length, 1);
  assert.equal(refs[0].url, "https://m.zol.com.cn/article/12625000.html");
});

test("accumulateReferenceTurn: harness WebSearch falls back to result text refs", () => {
  const { references, queries } = accumulateReferenceTurn(
    [],
    [],
    {
      name: "WebSearch",
      result: 'Links: [{"title": "T", "url": "https://example.com/x"}]',
    },
    { query: "具身智能" },
  );
  assert.equal(references.length, 1);
  assert.equal(references[0].url, "https://example.com/x");
  assert.deepEqual(queries, ["具身智能"]);
});

test("accumulateReferenceTurn: MCP bocha search falls back to result text refs", () => {
  const { references } = accumulateReferenceTurn(
    [],
    [],
    {
      name: "mcp__bocha-search-mcp__bocha_web_search",
      result: "1. 标题\n   URL: https://example.com/y\n",
    },
    { query: "q" },
  );
  assert.equal(references.length, 1);
  assert.equal(references[0].url, "https://example.com/y");
});
