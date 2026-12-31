import {
  mergeSearchReferences,
  mergeSearchedQueries,
  parseSearchReferences,
  type SearchReference,
} from "../types/search-references";
import { resolveKbDocumentIdFromHit } from "./kb-reference-id";
import { canonicalSearchToolName } from "./search-tool-name";

/** Client fallback when SSE omits `structured` but tool `result` JSON still has KB hits. */
export function parseKbReferencesFromToolResult(resultRaw: unknown): SearchReference[] {
  let parsed: unknown = resultRaw;
  if (typeof resultRaw === "string") {
    try {
      parsed = JSON.parse(resultRaw);
    } catch {
      return [];
    }
  }
  if (!parsed || typeof parsed !== "object") return [];
  const row = parsed as { ok?: boolean; disabled?: boolean; hits?: unknown[] };
  if (row.ok === false || row.disabled) return [];
  const hits = row.hits;
  if (!Array.isArray(hits)) return [];
  const out: SearchReference[] = [];
  for (const hit of hits) {
    if (!hit || typeof hit !== "object") continue;
    const h = hit as {
      id?: unknown;
      text?: unknown;
      metadata?: Record<string, unknown>;
      source?: Record<string, unknown>;
    };
    const source = h.source && typeof h.source === "object" ? h.source : {};
    const docId = resolveKbDocumentIdFromHit(h);
    const title = String(source.title ?? docId ?? "KB").trim() || "KB";
    const chunkIdx = source.chunk_index;
    const chunkLabel =
      chunkIdx !== undefined && chunkIdx !== null ? `#${String(chunkIdx)}` : "";
    const url = docId ? `agx://kb/${docId}${chunkLabel}` : "agx://kb/unknown";
    const snippet = String(h.text ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240);
    out.push({
      id: out.length + 1,
      title,
      url,
      snippet,
      source: "kb",
    });
  }
  return out;
}

function collectWebRefsFromNode(node: unknown, out: SearchReference[]): void {
  if (Array.isArray(node)) {
    for (const item of node) collectWebRefsFromNode(item, out);
    return;
  }
  if (!node || typeof node !== "object") return;
  const row = node as Record<string, unknown>;
  const url = String(row.url ?? "").trim();
  if (/^https?:\/\//i.test(url)) {
    const title = String(row.title ?? row.name ?? "").trim();
    const snippet = String(row.snippet ?? row.summary ?? row.text ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .slice(0, 240);
    let domain: string | undefined;
    try {
      domain = new URL(url).hostname || undefined;
    } catch {
      domain = undefined;
    }
    out.push({
      id: out.length + 1,
      title: title || url,
      url,
      snippet,
      source: "web",
      domain,
    });
    return;
  }
  for (const value of Object.values(row)) collectWebRefsFromNode(value, out);
}

/**
 * Fallback web-reference parser for harness search results whose SSE
 * payload carried no ``structured`` references: Claude Code ``Links: [...]``
 * JSON, MCP JSON result trees, or bare URL text lines.
 */
export function parseWebReferencesFromToolResult(resultRaw: unknown): SearchReference[] {
  const out: SearchReference[] = [];
  let text = "";
  if (typeof resultRaw === "string") {
    text = resultRaw;
    try {
      collectWebRefsFromNode(JSON.parse(resultRaw), out);
    } catch {
      // Plain text result — handled by the Links/URL passes below.
    }
  } else if (resultRaw && typeof resultRaw === "object") {
    collectWebRefsFromNode(resultRaw, out);
  }
  if (text && out.length === 0) {
    const linksMatch = text.match(/Links:\s*(\[[\s\S]*?\])\s*(?:\n|$)/);
    if (linksMatch) {
      try {
        collectWebRefsFromNode(JSON.parse(linksMatch[1]), out);
      } catch {
        // fall through to bare URL pass
      }
    }
  }
  if (text && out.length === 0) {
    const lines = text.split(/\r\n|\r|\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const urlMatch = line.match(/https?:\/\/[^\s)\]"'<>]+/);
      if (!urlMatch) continue;
      const url = urlMatch[0].replace(/[.,;]+$/, "");
      let title = line
        .slice(0, urlMatch.index ?? 0)
        .replace(/^[\s\d.)\-*]+/, "")
        .trim()
        .replace(/:$/, "")
        .trim();
      if (!title && i > 0) {
        const prev = lines[i - 1].replace(/^[\s\d.)\-*]+/, "").trim();
        if (prev && !/^https?:\/\//i.test(prev) && prev.length <= 160) title = prev;
      }
      out.push({
        id: out.length + 1,
        title: title || url,
        url,
        snippet: "",
        source: "web",
      });
      if (out.length >= 10) break;
    }
  }
  const seen = new Set<string>();
  return out.filter((ref) => {
    if (seen.has(ref.url)) return false;
    seen.add(ref.url);
    return true;
  });
}

export function extractStructuredReferences(payloadData: unknown): {
  references: SearchReference[];
  query?: string;
} {
  if (!payloadData || typeof payloadData !== "object") {
    return { references: [] };
  }
  const structured = (payloadData as { structured?: unknown }).structured;
  if (!structured || typeof structured !== "object") {
    return { references: [] };
  }
  const row = structured as { references?: unknown; query?: unknown };
  return {
    references: parseSearchReferences(row.references),
    query: String(row.query ?? "").trim() || undefined,
  };
}

export function accumulateReferenceTurn(
  pendingReferences: SearchReference[],
  pendingQueries: string[],
  payloadData: unknown,
  toolArgs?: Record<string, unknown>,
): { references: SearchReference[]; queries: string[] } {
  const { references, query } = extractStructuredReferences(payloadData);
  let nextRefs = pendingReferences;
  if (references.length > 0) {
    nextRefs = mergeSearchReferences(pendingReferences, references);
  } else if (payloadData && typeof payloadData === "object") {
    const toolName = String((payloadData as { name?: unknown }).name ?? "").trim();
    const resultRaw = (payloadData as { result?: unknown }).result;
    const canonical = canonicalSearchToolName(toolName);
    if (canonical === "knowledge_search") {
      const fallback = parseKbReferencesFromToolResult(resultRaw);
      if (fallback.length > 0) {
        nextRefs = mergeSearchReferences(pendingReferences, fallback);
      }
    } else if (canonical === "web_search") {
      const fallback = parseWebReferencesFromToolResult(resultRaw);
      if (fallback.length > 0) {
        nextRefs = mergeSearchReferences(pendingReferences, fallback);
      }
    }
  }
  const queryCandidates = [
    query,
    String(toolArgs?.query ?? "").trim() || undefined,
  ].filter(Boolean) as string[];
  const nextQueries = mergeSearchedQueries(pendingQueries, queryCandidates);
  return { references: nextRefs, queries: nextQueries };
}

export function referenceExtrasFromTurn(
  references: SearchReference[],
  queries: string[],
): { references: SearchReference[]; searchedQueries: string[] } | undefined {
  if (references.length === 0 && queries.length === 0) return undefined;
  return {
    references,
    searchedQueries: queries,
  };
}

export function applyFinalReferencePayload(
  pendingReferences: SearchReference[],
  pendingQueries: string[],
  payloadData: unknown,
): { references: SearchReference[]; queries: string[] } {
  if (!payloadData || typeof payloadData !== "object") {
    return { references: pendingReferences, queries: pendingQueries };
  }
  const row = payloadData as { references?: unknown; searched_queries?: unknown };
  const fromFinalRefs = parseSearchReferences(row.references);
  const fromFinalQueries = Array.isArray(row.searched_queries)
    ? row.searched_queries.map((q) => String(q).trim()).filter(Boolean)
    : [];
  return {
    references: fromFinalRefs.length > 0 ? fromFinalRefs : pendingReferences,
    queries: fromFinalQueries.length > 0 ? fromFinalQueries : pendingQueries,
  };
}
