export const EXTERNAL_ISSUER_ALGORITHMS = ["RS256", "RS384", "RS512", "ES256", "ES384"] as const;

export const DEFAULT_EXTERNAL_CLAIM_MAP = {
  tenant_id: "tenant_id",
  auth_subject: "sub",
  user_id: "user_id",
  billing_agent_id: "billing_agent_id",
  executing_agent_id: "executing_agent_id",
  agent_chain: "agent_chain",
  session_id: "session_id",
  thread_id: "thread_id",
  trace_id: "trace_id",
  token_id: "jti",
} as const;

const BLOCKED_ISSUERS = new Set(["agenticx-enterprise-web-portal", "agenticx-enterprise-gateway"]);
const ALLOWED_ALGS = new Set<string>(EXTERNAL_ISSUER_ALGORITHMS);

export type ExternalIssuerInput = {
  name: string;
  issuer: string;
  jwksUrl: string;
  audience: string;
  algorithms: string[];
  claims: Record<string, string>;
  enabled: boolean;
};

export type ExternalIssuerRecord = ExternalIssuerInput & {
  id: string;
  tenantId: string;
  createdAt: string;
  updatedAt: string;
};

export function validateExternalIssuerInput(raw: ExternalIssuerInput): ExternalIssuerInput {
  const name = raw.name?.trim() ?? "";
  const issuer = raw.issuer?.trim() ?? "";
  const jwksUrl = raw.jwksUrl?.trim() ?? "";
  const audience = raw.audience?.trim() ?? "";
  if (!name) throw new Error("请填写名称");
  if (!issuer) throw new Error("请填写签发方");
  if (BLOCKED_ISSUERS.has(issuer)) throw new Error("不能使用内置签发方");
  if (!jwksUrl) throw new Error("请填写 JWKS 地址");
  if (!/^https?:\/\//i.test(jwksUrl)) throw new Error("JWKS 地址必须以 http:// 或 https:// 开头");

  const algorithms = (raw.algorithms ?? []).map((item) => item.trim()).filter(Boolean);
  const normalizedAlgs = algorithms.length === 0 ? ["RS256"] : algorithms;
  for (const alg of normalizedAlgs) {
    if (alg === "none" || alg.startsWith("HS") || !ALLOWED_ALGS.has(alg)) {
      throw new Error("允许算法无效");
    }
  }

  const claims: Record<string, string> = { ...DEFAULT_EXTERNAL_CLAIM_MAP };
  for (const [key, fallback] of Object.entries(DEFAULT_EXTERNAL_CLAIM_MAP)) {
    const value = raw.claims?.[key]?.trim();
    claims[key] = value || fallback;
  }

  return {
    name,
    issuer,
    jwksUrl,
    audience,
    algorithms: normalizedAlgs,
    claims,
    enabled: raw.enabled !== false,
  };
}
