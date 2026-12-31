import { createHash, randomBytes } from "node:crypto";

import {
  consumeOauthState,
  findClientByServerId,
  findDelegationClient,
  insertOauthState,
  saveUserGrant,
} from "./user-oauth-store";

export function portalPublicBaseUrl(): string {
  return (process.env.WEB_PORTAL_PUBLIC_BASE_URL ?? "").trim().replace(/\/$/, "");
}

export function fixedCallbackUrl(): string {
  const base = portalPublicBaseUrl();
  if (!base) return "";
  return `${base}/api/me/oauth/callback`;
}

function randomUrlToken(bytes = 32): string {
  return randomBytes(bytes).toString("base64url");
}

function sha256Hex(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function pkceChallengeS256(verifier: string): string {
  return createHash("sha256").update(verifier).digest("base64url");
}

export async function startUserOAuth(input: {
  tenantId: string;
  userId: string;
  serverName: string;
}): Promise<{ authorizeUrl: string }> {
  const redirectUri = fixedCallbackUrl();
  if (!redirectUri) {
    throw new Error("oauth_callback_unconfigured");
  }
  const client = await findDelegationClient(input.tenantId, input.serverName);
  if (!client) {
    throw new Error("oauth_client_missing");
  }
  const verifier = randomUrlToken(32);
  const state = randomUrlToken(32);
  await insertOauthState({
    stateHash: sha256Hex(state),
    tenantId: input.tenantId,
    userId: input.userId,
    serverId: client.serverId,
    verifier,
    expiresAt: new Date(Date.now() + 10 * 60 * 1000),
  });
  const url = new URL(client.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", client.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("state", state);
  url.searchParams.set("code_challenge", pkceChallengeS256(verifier));
  url.searchParams.set("code_challenge_method", "S256");
  if (client.scopes.trim()) url.searchParams.set("scope", client.scopes.trim());
  return { authorizeUrl: url.toString() };
}

export async function completeUserOAuth(input: {
  tenantId: string;
  userId: string;
  code: string;
  state: string;
}): Promise<void> {
  const redirectUri = fixedCallbackUrl();
  if (!redirectUri) {
    throw new Error("oauth_callback_unconfigured");
  }
  const consumed = await consumeOauthState(sha256Hex(input.state));
  if (!consumed) {
    throw new Error("oauth_state_invalid");
  }
  if (consumed.tenantId !== input.tenantId || consumed.userId !== input.userId) {
    throw new Error("oauth_state_invalid");
  }
  const client = await findClientByServerId(input.tenantId, consumed.serverId);
  if (!client) {
    throw new Error("oauth_client_missing");
  }
  const body = new URLSearchParams();
  body.set("grant_type", "authorization_code");
  body.set("code", input.code);
  body.set("redirect_uri", redirectUri);
  body.set("client_id", client.clientId);
  body.set("code_verifier", consumed.verifier);
  if (client.clientSecret) body.set("client_secret", client.clientSecret);
  const response = await fetch(client.tokenEndpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body: body.toString(),
    redirect: "error",
  });
  if (!response.ok) {
    throw new Error("oauth_token_rejected");
  }
  const payload = (await response.json()) as {
    access_token?: unknown;
    refresh_token?: unknown;
    expires_in?: unknown;
    scope?: unknown;
  };
  if (typeof payload.access_token !== "string" || !payload.access_token) {
    throw new Error("oauth_token_rejected");
  }
  const expiresAt =
    typeof payload.expires_in === "number" && Number.isInteger(payload.expires_in) && payload.expires_in > 0
      ? new Date(Date.now() + payload.expires_in * 1000)
      : null;
  await saveUserGrant({
    tenantId: input.tenantId,
    userId: input.userId,
    serverId: client.serverId,
    accessToken: payload.access_token,
    refreshToken: typeof payload.refresh_token === "string" ? payload.refresh_token : "",
    scopes: typeof payload.scope === "string" && payload.scope ? payload.scope : client.scopes,
    expiresAt,
  });
}
