import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const CARD_FETCH_TIMEOUT_MS = 5000;
const CARD_FETCH_MAX_BYTES = 262144;
const CARD_FETCH_MAX_REDIRECTS = 3;
const FETCH_DENIED = "名片地址不可访问";
const CARD_INVALID = "名片内容不合法";

export type AgentCardFetchDeps = {
  fetchImpl?: typeof fetch;
  resolveAddresses?: (host: string) => Promise<Array<{ address: string; family: number }>>;
};

function isLoopbackOrPrivateIPv4(ip: string): boolean {
  const parts = ip.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => Number.isNaN(part) || part < 0 || part > 255)) return true;
  const [a, b] = parts;
  if (a === 10 || a === 127 || a === 0) return true;
  if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function normalizeIpLiteral(ip: string): string {
  const normalized = ip.trim().toLowerCase();
  if (normalized.startsWith("[") && normalized.endsWith("]")) return normalized.slice(1, -1);
  return normalized;
}

function decodeMappedIpv6ToIpv4(ipv6: string): string | null {
  if (!ipv6.startsWith("::ffff:")) return null;
  const mapped = ipv6.slice("::ffff:".length);
  if (!mapped) return null;
  if (isIP(mapped) === 4) return mapped;
  return null;
}

function isLoopbackOrPrivateIPv6(ip: string): boolean {
  const normalized = normalizeIpLiteral(ip);
  const mapped = decodeMappedIpv6ToIpv4(normalized);
  if (mapped && isLoopbackOrPrivateIPv4(mapped)) return true;
  if (normalized === "::1" || normalized === "::") return true;
  if (normalized.startsWith("fc") || normalized.startsWith("fd") || normalized.startsWith("fe80:")) return true;
  return false;
}

function addressBlocked(address: string, family: number): boolean {
  if (family === 6 || address.includes(":")) return isLoopbackOrPrivateIPv6(address);
  return isLoopbackOrPrivateIPv4(address);
}

async function defaultResolve(host: string): Promise<Array<{ address: string; family: number }>> {
  const result = await lookup(host, { all: true, verbatim: true });
  return result.map((item) => ({ address: item.address, family: item.family }));
}

async function assertSafeCardUrl(raw: string, deps: AgentCardFetchDeps): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    throw new Error(FETCH_DENIED);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") throw new Error(FETCH_DENIED);
  const host = parsed.hostname.trim().toLowerCase();
  if (!host || host === "localhost") throw new Error(FETCH_DENIED);
  const literal = normalizeIpLiteral(host);
  const ipType = isIP(literal);
  if (ipType === 4 && isLoopbackOrPrivateIPv4(literal)) throw new Error(FETCH_DENIED);
  if (ipType === 6 && isLoopbackOrPrivateIPv6(literal)) throw new Error(FETCH_DENIED);
  const resolveAddresses = deps.resolveAddresses ?? defaultResolve;
  const addresses = ipType === 0 ? await resolveAddresses(host) : [{ address: literal, family: ipType }];
  if (addresses.length === 0) throw new Error(FETCH_DENIED);
  let sawPublic = false;
  let sawPrivate = false;
  for (const entry of addresses) {
    if (addressBlocked(entry.address, entry.family)) sawPrivate = true;
    else sawPublic = true;
  }
  if (sawPrivate || !sawPublic) throw new Error(FETCH_DENIED);
  return parsed;
}

async function readBodyLimited(response: Response): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > CARD_FETCH_MAX_BYTES) throw new Error(CARD_INVALID);
  const buffer = Buffer.from(await response.arrayBuffer());
  if (buffer.byteLength > CARD_FETCH_MAX_BYTES) throw new Error(CARD_INVALID);
  return buffer.toString("utf8");
}

export async function fetchAgentCard(cardUrl: string, deps: AgentCardFetchDeps = {}): Promise<unknown> {
  const fetchImpl = deps.fetchImpl ?? fetch;
  let current = cardUrl;
  for (let hop = 0; hop <= CARD_FETCH_MAX_REDIRECTS; hop += 1) {
    const parsed = await assertSafeCardUrl(current, deps);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CARD_FETCH_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetchImpl(parsed.toString(), {
        method: "GET",
        redirect: "manual",
        signal: controller.signal,
        headers: { accept: "application/json" },
      });
    } catch {
      throw new Error(FETCH_DENIED);
    } finally {
      clearTimeout(timer);
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers.get("location");
      if (!location || hop === CARD_FETCH_MAX_REDIRECTS) throw new Error(FETCH_DENIED);
      current = new URL(location, parsed).toString();
      continue;
    }
    if (!response.ok) throw new Error(FETCH_DENIED);
    const text = await readBodyLimited(response);
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new Error(CARD_INVALID);
    }
  }
  throw new Error(FETCH_DENIED);
}
