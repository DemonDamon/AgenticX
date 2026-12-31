import { describe, expect, it } from "vitest";
import {
  canonicalSearchToolName,
  isSearchReferenceTool,
  isWebFetchTool,
} from "./search-tool-name";

describe("canonicalSearchToolName", () => {
  it("maps builtin and harness search names to web_search", () => {
    expect(canonicalSearchToolName("web_search")).toBe("web_search");
    expect(canonicalSearchToolName("WebSearch")).toBe("web_search");
    expect(canonicalSearchToolName("WEB_SEARCH")).toBe("web_search");
    expect(canonicalSearchToolName("bocha_web_search")).toBe("web_search");
    expect(canonicalSearchToolName("mcp__bocha-search-mcp__bocha_web_search")).toBe(
      "web_search",
    );
    expect(canonicalSearchToolName("mcp__bocha-search-mcp__bocha_ai_search")).toBe(
      "web_search",
    );
  });

  it("maps knowledge_search and web fetch variants", () => {
    expect(canonicalSearchToolName("knowledge_search")).toBe("knowledge_search");
    expect(canonicalSearchToolName("WebFetch")).toBe("web_fetch");
    expect(canonicalSearchToolName("web_fetch")).toBe("web_fetch");
    expect(canonicalSearchToolName("crawl_single_url")).toBe("web_fetch");
  });

  it("returns null for non-search tools", () => {
    expect(canonicalSearchToolName("bash_exec")).toBeNull();
    expect(canonicalSearchToolName("file_read")).toBeNull();
    expect(canonicalSearchToolName("")).toBeNull();
    expect(canonicalSearchToolName(undefined)).toBeNull();
  });

  it("predicates agree with the canonical mapping", () => {
    expect(isSearchReferenceTool("WebSearch")).toBe(true);
    expect(isSearchReferenceTool("mcp__bocha-search-mcp__bocha_web_search")).toBe(true);
    expect(isSearchReferenceTool("knowledge_search")).toBe(true);
    expect(isSearchReferenceTool("bash_exec")).toBe(false);
    expect(isWebFetchTool("WebFetch")).toBe(true);
    expect(isWebFetchTool("web_search")).toBe(false);
  });
});
