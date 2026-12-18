import {
  AuthService,
  InMemoryRefreshTokenStore,
  JwtService,
  hashPassword,
  type AuthContext,
  type AuthTokens,
} from "@agenticx/auth";
import {
  assignRolesIfNone,
  bindSsoIdentityLink,
  findSsoIdentityLink,
  loadSsoAuthUserById,
  insertSsoUserIfAbsent,
  withTenantIamTransaction,
  PgAuthUserRepository,
  PgRefreshTokenStore,
  ensureSystemRoles,
  getDefaultOrgId,
  insertAuditEvent,
  loadAuthUserByEmail,
  replaceUserRoleAssignments,
  sanitizeSsoAuditDetail,
  upsertUserRowFromAuthUser,
} from "@agenticx/iam-core";
import { createHash } from "node:crypto";
import { randomBytes } from "node:crypto";
import { syncAuthUserToPostgres } from "./chat-history";
import { getEffectiveUserScopes } from "./auth-scopes";
import { ulid } from "ulid";

const DEFAULT_TENANT_ID = process.env.DEFAULT_TENANT_ID?.trim();
const DEFAULT_DEPT_ID = process.env.DEFAULT_DEPT_ID?.trim();
const ENABLE_DEV_BOOTSTRAP = process.env.NODE_ENV !== "production" && process.env.ENABLE_DEV_BOOTSTRAP === "true";
const DEV_OWNER_PASSWORD = process.env.AUTH_DEV_OWNER_PASSWORD;
const DEV_ADMIN_EMAIL = "admin@agenticx.local";
const LEGACY_OWNER_EMAIL = "owner@agenticx.local";
const WEAK_PASSWORDS = new Set(["admin123", "admin123!", "password", "password123", "qwerty123"]);

type ProvisionInput = {
  tenantId: string;
  deptId?: string | null;
  email: string;
  displayName: string;
  password: string;
  scopes?: string[];
  mustChangePassword?: boolean;
};

type AuthRuntime = {
  repo: PgAuthUserRepository;
  authService: AuthService;
  jwtService: JwtService;
  refreshStore: InMemoryRefreshTokenStore | PgRefreshTokenStore;
  tenantId: string;
  bootstrapPromise: Promise<void>;
};

declare global {
  var __agenticxWebPortalAuthRuntime: AuthRuntime | undefined;
}

function createRuntime(): AuthRuntime {
  const tenantId = DEFAULT_TENANT_ID ?? "";
  const repo = new PgAuthUserRepository(tenantId);
  const refreshStore = process.env.DATABASE_URL?.trim()
    ? new PgRefreshTokenStore()
    : new InMemoryRefreshTokenStore();
  const jwtService = new JwtService({
    issuer: "agenticx-enterprise-web-portal",
    audience: "agenticx-web-users",
    accessTtlSeconds: 60 * 60,
    refreshTtlSeconds: 7 * 24 * 60 * 60,
  });
  const authService = new AuthService({ userRepo: repo, jwtService, refreshStore });

  const bootstrapPromise = (async () => {
    if (!process.env.DATABASE_URL?.trim() || !tenantId) {
      return;
    }
    await ensureSystemRoles(tenantId);
    if (!ENABLE_DEV_BOOTSTRAP) {
      return;
    }
    if (!DEV_OWNER_PASSWORD) {
      throw new Error("AUTH_DEV_OWNER_PASSWORD is required when ENABLE_DEV_BOOTSTRAP=true.");
    }
    if (!DEFAULT_DEPT_ID) {
      throw new Error("DEFAULT_DEPT_ID is required when ENABLE_DEV_BOOTSTRAP=true.");
    }
    if (!isStrongBootstrapPassword(DEV_OWNER_PASSWORD)) {
      throw new Error("AUTH_DEV_OWNER_PASSWORD must include upper/lower/number/symbol and be at least 14 chars.");
    }
    const adminExists = await loadAuthUserByEmail(tenantId, DEV_ADMIN_EMAIL);
    if (adminExists) {
      try {
        await syncAuthUserToPostgres(adminExists);
      } catch (err) {
        console.error("[web-portal] dev admin syncAuthUserToPostgres failed:", err);
      }
      return;
    }

    const legacyOwner = await loadAuthUserByEmail(tenantId, LEGACY_OWNER_EMAIL);
    if (legacyOwner) {
      await upsertUserRowFromAuthUser({
        ...legacyOwner,
        email: DEV_ADMIN_EMAIL,
        displayName: legacyOwner.displayName === "Seed Owner" ? "Seed Admin" : legacyOwner.displayName,
      });
      const migrated = await loadAuthUserByEmail(tenantId, DEV_ADMIN_EMAIL);
      if (migrated) {
        try {
          await syncAuthUserToPostgres(migrated);
        } catch (err) {
          console.error("[web-portal] dev admin migrate syncAuthUserToPostgres failed:", err);
        }
      }
      return;
    }

    const passwordHash = await hashPassword(DEV_OWNER_PASSWORD);
    const owner: import("@agenticx/auth").AuthUser = {
      id: "01J00000000000000000000004",
      tenantId,
      deptId: DEFAULT_DEPT_ID,
      email: DEV_ADMIN_EMAIL,
      displayName: "Seed Admin",
      passwordHash,
      mustChangePassword: false,
      status: "active",
      failedLoginCount: 0,
      lockedUntil: null,
      scopes: getEffectiveUserScopes([]),
    };
    await upsertUserRowFromAuthUser(owner);
    const orgId = await getDefaultOrgId(tenantId);
    await replaceUserRoleAssignments({
      tenantId,
      userId: owner.id,
      roleCodes: ["super_admin"],
      defaultOrgId: orgId,
      defaultDeptId: DEFAULT_DEPT_ID,
      actor: { kind: "system", tenantId: tenantId, purpose: "bootstrap" },
    });
    const hydrated = await loadAuthUserByEmail(tenantId, owner.email);
    if (hydrated) {
      try {
        await syncAuthUserToPostgres(hydrated);
      } catch (err) {
        console.error("[web-portal] dev admin sync after PG insert failed:", err);
      }
    }
  })();

  return {
    repo,
    authService,
    jwtService,
    refreshStore,
    tenantId,
    bootstrapPromise,
  };
}

async function getRuntime(): Promise<AuthRuntime> {
  globalThis.__agenticxWebPortalAuthRuntime ??= createRuntime();
  await globalThis.__agenticxWebPortalAuthRuntime.bootstrapPromise;
  return globalThis.__agenticxWebPortalAuthRuntime;
}

function buildUserId(email: string): string {
  const slug = `user_${email.toLowerCase().replace(/[^a-z0-9]+/g, "_")}`;
  if (slug.length <= 26) return slug;
  return createHash("sha256").update(email.toLowerCase()).digest("hex").slice(0, 26);
}

function isStrongBootstrapPassword(password: string): boolean {
  if (password.length < 14) return false;
  if (!/[a-z]/.test(password)) return false;
  if (!/[A-Z]/.test(password)) return false;
  if (!/[0-9]/.test(password)) return false;
  if (!/[^A-Za-z0-9]/.test(password)) return false;
  if (WEAK_PASSWORDS.has(password.toLowerCase())) return false;
  return true;
}

function roleCodesForProvisionScopes(scopes: string[] | undefined): string[] {
  const s = scopes ?? [];
  if (s.some((x) => x.includes("user:create"))) {
    return ["admin", "member"];
  }
  return ["member"];
}

export async function provisionUserFromAdmin(input: ProvisionInput): Promise<void> {
  const runtime = await getRuntime();
  const passwordHash = await hashPassword(input.password);
  const id = buildUserId(input.email);
  const authUser: import("@agenticx/auth").AuthUser = {
    id,
    tenantId: input.tenantId,
    deptId: input.deptId ?? null,
    email: input.email.toLowerCase(),
    displayName: input.displayName,
    passwordHash,
    mustChangePassword: input.mustChangePassword === true,
    status: "active",
    failedLoginCount: 0,
    lockedUntil: null,
    scopes: getEffectiveUserScopes(input.scopes),
  };
  await runtime.repo.upsertUser(authUser);
  if (!process.env.DATABASE_URL?.trim()) return;
  const orgId = await getDefaultOrgId(input.tenantId);
  await replaceUserRoleAssignments({
    tenantId: input.tenantId,
    userId: id,
    roleCodes: roleCodesForProvisionScopes(input.scopes),
    defaultOrgId: orgId,
    defaultDeptId: input.deptId ?? null,
      actor: { kind: "system", tenantId: input.tenantId, purpose: "bootstrap" },
  });
  const saved = await runtime.repo.findByEmail(input.email.toLowerCase());
  if (saved) {
    try {
      await syncAuthUserToPostgres(saved);
    } catch (err) {
      console.error("[web-portal] provisionUserFromAdmin sync failed:", err);
    }
  }
}

export async function loginWithPassword(email: string, password: string): Promise<AuthTokens> {
  const runtime = await getRuntime();
  const tokens = await runtime.authService.loginWithPassword({ email, password });
  const user = await runtime.repo.findByEmail(email.toLowerCase());
  if (user) {
    try {
      await syncAuthUserToPostgres(user);
    } catch (err) {
      console.error("[web-portal] syncAuthUserToPostgres after login failed:", err);
    }
  }
  return tokens;
}

/** Desktop device login: verify password then return identity fields (JWT discarded by caller). */
export async function loginAndGetIdentity(email: string, password: string): Promise<{
  userId: string;
  tenantId: string;
  deptId: string | null;
  email: string;
  displayName: string;
}> {
  const runtime = await getRuntime();
  const tokens = await runtime.authService.loginWithPassword({ email, password });
  if (tokens.mustChangePassword) {
    throw new Error("password_change_required");
  }
  const user = await runtime.repo.findByEmail(email.toLowerCase());
  if (!user || user.status === "disabled") {
    throw new Error("user_unavailable");
  }
  try {
    await syncAuthUserToPostgres(user);
  } catch (err) {
    console.error("[web-portal] syncAuthUserToPostgres after desktop login failed:", err);
  }
  return {
    userId: user.id,
    tenantId: user.tenantId,
    deptId: user.deptId ?? null,
    email: user.email,
    displayName: user.displayName ?? "",
  };
}

type OidcLoginInput = {
  providerId: string;
  issuer: string;
  subject: string | null;
  emailVerified?: boolean | null;
  email: string;
  displayName: string;
  deptHint?: string | null;
  roleCodeHints?: string[];
  protocol?: "oidc" | "saml";
};

type OidcLoginResult = {
  tokens: AuthTokens;
  userId: string;
  tenantId: string;
  jitCreated: boolean;
};

function parseDefaultSsoRoleCodes(): string[] {
  const configured = process.env.SSO_DEFAULT_ROLE_CODES?.trim();
  if (!configured) return ["member"];
  const parsed = configured
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  return parsed.length ? parsed : ["member"];
}

function parseJitRoleAllowlist(): Set<string> {
  const configured = process.env.SSO_JIT_ROLE_ALLOWLIST?.trim();
  if (!configured) {
    return new Set(parseDefaultSsoRoleCodes());
  }
  const parsed = configured
    .split(/[,\s]+/)
    .map((item) => item.trim())
    .filter(Boolean);
  if (!parsed.length) return new Set(parseDefaultSsoRoleCodes());
  return new Set(parsed);
}

async function issueTokensForUser(runtime: AuthRuntime, user: import("@agenticx/auth").AuthUser): Promise<AuthTokens> {
  const effectiveScopes = getEffectiveUserScopes(user.scopes);
  const context: AuthContext = {
    userId: user.id,
    tenantId: user.tenantId,
    deptId: user.deptId ?? null,
    email: user.email,
    scopes: effectiveScopes,
    mustChangePassword: user.mustChangePassword === true,
    sessionId: `${user.id}_${Date.now()}_${randomBytes(8).toString("hex")}`,
  };
  const access = await runtime.jwtService.signAccessToken(context);
  const refresh = await runtime.jwtService.signRefreshToken(context);
  await runtime.refreshStore.set({
    sessionId: context.sessionId,
    userId: context.userId,
    tenantId: context.tenantId,
    deptId: context.deptId ?? null,
    email: context.email,
    scopes: context.scopes,
    mustChangePassword: context.mustChangePassword === true,
    expiresAt: Date.now() + refresh.expiresInSeconds * 1000,
  });
  return {
    accessToken: access.token,
    refreshToken: refresh.token,
    tokenType: "Bearer",
    expiresInSeconds: access.expiresInSeconds,
    mustChangePassword: context.mustChangePassword === true,
  };
}

/**
 * Issue portal session tokens for an already-authenticated user.
 * Used by web QR login after the device/QR record has been approved by a
 * logged-in session; reuses issueTokensForUser so token shape and refresh
 * storage match password/SSO login. Throws on unavailable accounts.
 */
export async function issuePortalTokensForUser(input: {
  tenantId: string;
  userId: string;
}): Promise<{
  tokens: AuthTokens;
  user: { id: string; email: string; displayName: string; tenantId: string; deptId: string | null };
}> {
  const runtime = await getRuntime();
  const user = await loadSsoAuthUserById(input.tenantId, input.userId);
  if (!user || user.id !== input.userId || user.tenantId !== input.tenantId) {
    throw new Error("user_unavailable");
  }
  if (user.status === "disabled" || user.status === "locked" || (user.lockedUntil && user.lockedUntil > Date.now())) {
    throw new Error("user_unavailable");
  }
  const tokens = await issueTokensForUser(runtime, user);
  return {
    tokens,
    user: {
      id: user.id,
      email: user.email,
      displayName: user.displayName ?? "",
      tenantId: user.tenantId,
      deptId: user.deptId ?? null,
    },
  };
}

export async function loginWithOidcClaims(input: OidcLoginInput): Promise<OidcLoginResult> {
  const runtime = await getRuntime();
  const normalizedEmail = input.email.trim().toLowerCase();
  if (!normalizedEmail) {
    throw new Error("oidc.invalid_email");
  }
  if (!runtime.tenantId) {
    throw new Error("DEFAULT_TENANT_ID is required for OIDC login.");
  }

  const protocol = input.protocol ?? "oidc";
  const identityKey = protocol === "oidc"
    ? { providerId: input.providerId, issuer: input.issuer, subject: input.subject ?? "" }
    : null;
  // Random JIT password hashing must not hold a database lock while it computes.
  let jitPasswordHash: string | null = null;
  const resolveUser = async () => {
    let user: import("@agenticx/auth").AuthUser | null = null;
    if (identityKey) {
      const linked = await findSsoIdentityLink(runtime.tenantId, identityKey);
      if (linked) {
        const candidate = await loadSsoAuthUserById(runtime.tenantId, linked.userId);
        if (candidate?.id !== linked.userId || candidate.tenantId !== runtime.tenantId) throw new Error("oidc.user_not_found");
        user = candidate;
      }
    }
    const alreadyLinked = Boolean(user);
    if (!alreadyLinked && protocol === "oidc" && input.emailVerified !== true) throw new Error("oidc.email_unverified");
    user ??= await runtime.repo.findByEmail(normalizedEmail);
    let jitCreated = false;
    let jitAssignedRoles: string[] | null = null;
    if (!user) {
      if (!jitPasswordHash) return null;
      const roleAllowlist = parseJitRoleAllowlist();
      const jitRoles = (input.roleCodeHints ?? []).filter((code) => roleAllowlist.has(code));
      const assignedRoles = jitRoles.length ? jitRoles : parseDefaultSsoRoleCodes();
      jitAssignedRoles = assignedRoles;
      const nextUser: import("@agenticx/auth").AuthUser = {
        id: ulid(), tenantId: runtime.tenantId, deptId: null,
        email: normalizedEmail, displayName: input.displayName.trim() || normalizedEmail,
        passwordHash: jitPasswordHash, mustChangePassword: false, status: "active",
        failedLoginCount: 0, lockedUntil: null, scopes: getEffectiveUserScopes([]),
      };
      if (identityKey) await insertSsoUserIfAbsent(nextUser);
      else await runtime.repo.upsertUser(nextUser);
      user = await runtime.repo.findByEmail(normalizedEmail);
      if (user?.id === nextUser.id) {
        const orgId = process.env.DATABASE_URL?.trim() ? await getDefaultOrgId(runtime.tenantId) : null;
        await assignRolesIfNone({
          tenantId: runtime.tenantId, userId: nextUser.id, roleCodes: assignedRoles,
          defaultOrgId: orgId, defaultDeptId: null,
          actor: { kind: "system", tenantId: runtime.tenantId, purpose: "sso" },
        });
        user = await runtime.repo.findByEmail(normalizedEmail);
        jitCreated = true;
      } else {
        jitAssignedRoles = null;
      }
    }
    if (!user || user.tenantId !== runtime.tenantId) throw new Error("oidc.user_not_found");
    if (user.status === "disabled" || user.status === "locked" || (user.lockedUntil && user.lockedUntil > Date.now())) {
      throw new Error("oidc.account_disabled");
    }
    if (identityKey && !alreadyLinked) await bindSsoIdentityLink(runtime.tenantId, identityKey, user.id);
    return { user, jitCreated, jitAssignedRoles };
  };
  // Missing storage is a configuration error for persistent identity authentication.
  const resolve = () => identityKey ? withTenantIamTransaction(runtime.tenantId, resolveUser) : resolveUser();
  // Established identities perform only reads and never queue behind another
  // user's first association/JIT tenant-row lock.
  const existingLink = identityKey ? await findSsoIdentityLink(runtime.tenantId, identityKey) : null;
  let resolved: Awaited<ReturnType<typeof resolveUser>> = null;
  if (existingLink) {
    const user = await loadSsoAuthUserById(runtime.tenantId, existingLink.userId);
    if (!user || user.id !== existingLink.userId || user.tenantId !== runtime.tenantId) throw new Error("oidc.user_not_found");
    if (user.status === "disabled" || user.status === "locked" || (user.lockedUntil && user.lockedUntil > Date.now())) throw new Error("oidc.account_disabled");
    resolved = { user, jitCreated: false, jitAssignedRoles: null };
  } else {
    resolved = await resolve();
  }
  if (!resolved) {
    jitPasswordHash = await hashPassword(randomBytes(32).toString("base64url"));
    resolved = await resolve();
  }
  if (!resolved) throw new Error("oidc.user_not_found");
  const { user, jitCreated, jitAssignedRoles } = resolved;

  const auditProtocol = input.protocol ?? "oidc";
  if (jitCreated && jitAssignedRoles && process.env.DATABASE_URL?.trim()) {
    try {
      await insertAuditEvent({
        tenantId: user.tenantId,
        actorUserId: user.id,
        eventType: "auth.sso.jit_create",
        targetKind: "user",
        targetId: user.id,
        detail: sanitizeSsoAuditDetail({
          protocol: auditProtocol,
          provider: input.providerId,
          provider_id: input.providerId,
          issuer: input.issuer,
          external_subject: input.subject,
          sub: input.subject,
          email_lower: normalizedEmail,
          role_codes: jitAssignedRoles,
        }),
      });
    } catch (error) {
      console.error("[web-portal] insertAuditEvent auth.sso.jit_create failed:", error);
    }
  }

  if (process.env.DATABASE_URL?.trim()) {
    try {
      await insertAuditEvent({
        tenantId: user.tenantId,
        actorUserId: user.id,
        eventType: "auth.sso.login",
        targetKind: "user",
        targetId: user.id,
        detail: sanitizeSsoAuditDetail({
          protocol: auditProtocol,
          provider: input.providerId,
          provider_id: input.providerId,
          issuer: input.issuer,
          external_subject: input.subject,
          sub: input.subject,
          jit_created: jitCreated,
        }),
      });
    } catch (error) {
      console.error("[web-portal] insertAuditEvent auth.sso.login failed:", error);
    }
  }

  // Persistent OIDC identity authentication already uses the IAM user as its
  // authority. Replaying its old snapshot here could undo a concurrent disable
  // or password reset after the identity transaction releases its lock.
  if (protocol === "saml") {
    try {
      await syncAuthUserToPostgres(user);
    } catch (error) {
      console.error("[web-portal] syncAuthUserToPostgres after saml login failed:", error);
    }
  }

  const tokens = await issueTokensForUser(runtime, user);
  return {
    tokens,
    userId: user.id,
    tenantId: user.tenantId,
    jitCreated,
  };
}

export async function verifyAccessToken(accessToken: string): Promise<AuthContext | null> {
  const runtime = await getRuntime();
  return runtime.authService.verifyAccess(accessToken);
}

/**
 * Re-sign an access token for an already-hydrated context. Used when the
 * live DB scopes/dept drift from the JWT claims after a role change, so the
 * Bearer forwarded downstream reflects current authorization immediately
 * instead of waiting for access-token expiry.
 */
export async function signAccessTokenForContext(
  context: AuthContext,
): Promise<{ accessToken: string; expiresInSeconds: number }> {
  const runtime = await getRuntime();
  const signed = await runtime.jwtService.signAccessToken(context);
  return { accessToken: signed.token, expiresInSeconds: signed.expiresInSeconds };
}

export async function refreshTokens(refreshToken: string): Promise<AuthTokens> {
  const runtime = await getRuntime();
  const refreshContext = await runtime.jwtService.verifyRefreshToken(refreshToken);
  if (!refreshContext) throw new Error("Invalid refresh token.");

  const stored = await runtime.refreshStore.get(refreshContext.sessionId);
  if (!stored || stored.userId !== refreshContext.userId || stored.tenantId !== refreshContext.tenantId) {
    throw new Error("Refresh session expired.");
  }

  const user = await runtime.repo.findByEmail(refreshContext.email.toLowerCase());
  if (!user || user.status === "disabled") throw new Error("Refresh session expired.");
  if (user.status === "locked") throw new Error("Refresh session expired.");
  if (user.lockedUntil && user.lockedUntil > Date.now()) throw new Error("Refresh session expired.");

  const nextContext: AuthContext = {
    ...refreshContext,
    scopes: user.scopes,
    deptId: user.deptId ?? null,
    mustChangePassword: user.mustChangePassword === true,
  };

  const access = await runtime.jwtService.signAccessToken(nextContext);
  const nextRefresh = await runtime.jwtService.signRefreshToken(nextContext);

  await runtime.refreshStore.set({
    ...stored,
    scopes: nextContext.scopes,
    deptId: nextContext.deptId ?? null,
    mustChangePassword: nextContext.mustChangePassword === true,
    expiresAt: Date.now() + nextRefresh.expiresInSeconds * 1000,
  });

  return {
    accessToken: access.token,
    refreshToken: nextRefresh.token,
    tokenType: "Bearer",
    expiresInSeconds: access.expiresInSeconds,
    mustChangePassword: nextContext.mustChangePassword === true,
  };
}

export async function completeRequiredPasswordChange(
  context: AuthContext,
  newPassword: string,
): Promise<AuthTokens> {
  const runtime = await getRuntime();
  const tokens = await runtime.authService.completeRequiredPasswordChange({
    context,
    newPassword,
  });
  const user = await runtime.repo.findByEmail(context.email);
  if (user) {
    try {
      await syncAuthUserToPostgres(user);
    } catch (error) {
      console.error("[web-portal] syncAuthUserToPostgres after password change failed:", error);
    }
  }
  return tokens;
}
