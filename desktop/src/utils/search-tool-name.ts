/**
 * Normalize harness / MCP search tool names to Near builtin names.
 *
 * Claude Code emits ``WebSearch`` / ``WebFetch``; MCP servers emit
 * ``mcp__<server>__<tool>`` (e.g. ``mcp__bocha-search-mcp__bocha_web_search``).
 * Reference extraction and step titles key off builtin names
 * (``web_search`` / ``knowledge_search`` / ``web_fetch``), so every call
 * site should compare through this helper instead of exact strings.
 */

export type CanonicalSearchToolName = "web_search" | "knowledge_search" | "web_fetch";

function mcpToolTail(name: string): string {
  const lowered = name.trim().toLowerCase();
  if (lowered.startsWith("mcp__")) {
    const parts = lowered.split("__");
    if (parts.length >= 3) return parts.slice(2).join("__");
  }
  return lowered;
}

export function canonicalSearchToolName(name: string | undefined | null): CanonicalSearchToolName | null {
  const tail = mcpToolTail(String(name ?? ""));
  if (!tail) return null;
  if (tail === "knowledge_search") return "knowledge_search";
  if (
    tail === "websearch" ||
    tail === "web_search" ||
    tail === "search" ||
    tail.endsWith("_web_search") ||
    tail.endsWith("websearch")
  ) {
    return "web_search";
  }
  if (
    tail === "webfetch" ||
    tail === "web_fetch" ||
    tail === "fetch" ||
    tail === "crawl_single_url" ||
    tail.endsWith("_web_fetch")
  ) {
    return "web_fetch";
  }
  if (tail.includes("search")) return "web_search";
  return null;
}

export function isSearchReferenceTool(name: string | undefined | null): boolean {
  const canonical = canonicalSearchToolName(name);
  return canonical === "web_search" || canonical === "knowledge_search";
}

export function isWebFetchTool(name: string | undefined | null): boolean {
  return canonicalSearchToolName(name) === "web_fetch";
}
