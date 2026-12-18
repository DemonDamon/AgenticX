import type { AuthContext } from "@agenticx/auth";
import { loadAuthUserByEmail } from "@agenticx/iam-core";
import { cookies } from "next/headers";
import { refreshTokens, signAccessTokenForContext, verifyAccessToken } from "./auth-runtime";

export const ACCESS_COOKIE = "agenticx_access_token";
export const REFRESH_COOKIE = "agenticx_refresh_token";

export type SessionAuth = {
  session: AuthContext;
  accessToken: string;
  refreshToken: string | null;
};

type PortalSessionCookieResponse = {
  cookies: {
    set(
      name: string,
      value: string,
      options: {
        httpOnly: boolean;
        sameSite: "lax";
        secure: boolean;
        maxAge: number;
        path: string;
      },
    ): void;
  };
};

/**
 * Set the portal session cookie pair on a route response.
 * Shared by password login and web QR login so both issue identical
 * cookie names, flags, and max-age semantics.
 */
export function setPortalSessionCookies(
  response: PortalSessionCookieResponse,
  tokens: { accessToken: string; refreshToken: string; expiresInSeconds: number },
): void {
  response.cookies.set(ACCESS_COOKIE, tokens.accessToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isAuthCookieSecure(),
    maxAge: tokens.expiresInSeconds,
    path: "/",
  });
  response.cookies.set(REFRESH_COOKIE, tokens.refreshToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isAuthCookieSecure(),
    maxAge: 7 * 24 * 60 * 60,
    path: "/",
  });
}

export function isAuthCookieSecure(): boolean {
  const configured = process.env.AUTH_COOKIE_SECURE?.trim().toLowerCase();
  if (configured === "true") return true;
  if (configured === "false") return false;
  return process.env.NODE_ENV === "production";
}

async function hydrateFromDatabase<
  T extends {
    userId: string;
    tenantId: string;
    email: string;
    scopes: string[];
    deptId?: string | null;
    mustChangePassword?: boolean;
    authzVersion?: number;
  },
>(context: T): Promise<T | null> {
  if (!process.env.DATABASE_URL?.trim()) return context;
  try {
    const live = await loadAuthUserByEmail(context.tenantId, context.email);
    if (!live) {
      // Access JWT 仍有效但 PG 暂未命中用户行时，信任 token，避免 dev/HMR 期间误报 unauthorized。
      return context;
    }
    if (live.status === "disabled") return null;
    if (live.status === "locked") return null;
    if (live.lockedUntil && live.lockedUntil > Date.now()) return null;
    return {
      ...context,
      userId: live.id,
      scopes: live.scopes,
      deptId: live.deptId ?? null,
      mustChangePassword: live.mustChangePassword === true,
      authzVersion: live.authzVersion ?? 0,
    };
  } catch (error) {
    if (process.env.NODE_ENV !== "production") {
      console.error("[session] hydrateFromDatabase failed, falling back to JWT context:", error);
    }
    return context;
  }
}

function persistAuthCookies(
  cookieStore: Awaited<ReturnType<typeof cookies>>,
  accessToken: string,
  refreshToken: string,
  accessMaxAge: number,
): void {
  cookieStore.set(ACCESS_COOKIE, accessToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isAuthCookieSecure(),
    maxAge: accessMaxAge,
    path: "/",
  });
  cookieStore.set(REFRESH_COOKIE, refreshToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: isAuthCookieSecure(),
    maxAge: 7 * 24 * 60 * 60,
    path: "/",
  });
}

/**
 * True when live DB authorization (scopes/dept/password-change flag) drifted
 * from the JWT claims, e.g. an admin revoked a role after sign-in. The
 * session context is already hydrated from DB, but the Bearer forwarded to
 * Gateway still carries the old claims until re-signed.
 */
export function accessTokenStale(jwtContext: AuthContext, hydrated: AuthContext): boolean {
  // ED-132: 授权版本漂移（角色/部门/状态/密码变更 bump）同样触发重签。
  if ((jwtContext.authzVersion ?? 0) !== (hydrated.authzVersion ?? 0)) return true;
  if ((jwtContext.deptId ?? null) !== (hydrated.deptId ?? null)) return true;
  if (Boolean(jwtContext.mustChangePassword) !== Boolean(hydrated.mustChangePassword)) {
    return true;
  }
  const jwtScopes = [...jwtContext.scopes].sort();
  const hydratedScopes = [...hydrated.scopes].sort();
  return (
    jwtScopes.length !== hydratedScopes.length ||
    jwtScopes.some((scope, index) => scope !== hydratedScopes[index])
  );
}

/**
 * Resolve session + the exact Bearer that should be forwarded to Gateway.
 * When access is stale but refresh succeeds, returns the *new* accessToken
 * (do not re-read cookies().get — set() only affects the outgoing response).
 */
export async function getSessionAuthFromCookies(): Promise<SessionAuth | null> {
  const cookieStore = await cookies();
  const accessToken = cookieStore.get(ACCESS_COOKIE)?.value;
  const refreshToken = cookieStore.get(REFRESH_COOKIE)?.value ?? null;

  if (accessToken) {
    const context = await verifyAccessToken(accessToken);
    if (context) {
      const hydrated = await hydrateFromDatabase(context);
      if (hydrated) {
        if (accessTokenStale(context, hydrated)) {
          try {
            const resigned = await signAccessTokenForContext(hydrated);
            if (refreshToken) {
              persistAuthCookies(
                cookieStore,
                resigned.accessToken,
                refreshToken,
                resigned.expiresInSeconds,
              );
            }
            return { session: hydrated, accessToken: resigned.accessToken, refreshToken };
          } catch (error) {
            if (process.env.NODE_ENV !== "production") {
              console.error("[session] failed to re-sign drifted access token:", error);
            }
          }
        }
        return { session: hydrated, accessToken, refreshToken };
      }
      return null;
    }
  }

  if (!refreshToken) return null;

  try {
    const nextTokens = await refreshTokens(refreshToken);
    const refreshed = await verifyAccessToken(nextTokens.accessToken);
    if (!refreshed) return null;
    const hydrated = await hydrateFromDatabase(refreshed);
    if (!hydrated) return null;
    persistAuthCookies(
      cookieStore,
      nextTokens.accessToken,
      nextTokens.refreshToken,
      nextTokens.expiresInSeconds,
    );
    return {
      session: hydrated,
      accessToken: nextTokens.accessToken,
      refreshToken: nextTokens.refreshToken,
    };
  } catch {
    return null;
  }
}

export async function getSessionFromCookies(): Promise<AuthContext | null> {
  const auth = await getSessionAuthFromCookies();
  return auth?.session ?? null;
}

export type WorkspaceSessionResult =
  | { status: "ready"; session: AuthContext }
  | { status: "unauthenticated" }
  | { status: "password_change_required"; session: AuthContext };

export async function getWorkspaceSessionFromCookies(): Promise<WorkspaceSessionResult> {
  const session = await getSessionFromCookies();
  if (!session) return { status: "unauthenticated" };
  if (session.mustChangePassword) {
    return { status: "password_change_required", session };
  }
  return { status: "ready", session };
}

export function passwordChangeRequiredResponse(): Response {
  return Response.json(
    { code: "40302", message: "password_change_required" },
    { status: 403 },
  );
}
