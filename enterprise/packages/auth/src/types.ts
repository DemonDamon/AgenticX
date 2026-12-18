export type AuthUser = {
  id: string;
  tenantId: string;
  deptId?: string | null;
  email: string;
  displayName: string;
  passwordHash: string;
  mustChangePassword: boolean;
  status: "active" | "disabled" | "locked";
  failedLoginCount: number;
  lockedUntil?: number | null;
  scopes: string[];
  /** 授权版本（ED-132）：权限变更时递增，JWT 以 azv 携带、网关强校验；缺省视为 0。 */
  authzVersion?: number;
};

export type AuthContext = {
  userId: string;
  tenantId: string;
  deptId?: string | null;
  email: string;
  scopes: string[];
  mustChangePassword: boolean;
  sessionId: string;
  authzVersion?: number;
};

export type AuthTokens = {
  accessToken: string;
  refreshToken: string;
  tokenType: "Bearer";
  expiresInSeconds: number;
  mustChangePassword: boolean;
};

export type LoginInput = {
  email: string;
  password: string;
};

export type RefreshSession = {
  sessionId: string;
  userId: string;
  tenantId: string;
  deptId?: string | null;
  email: string;
  scopes: string[];
  mustChangePassword?: boolean;
  authzVersion?: number;
  expiresAt: number;
};

export interface RefreshTokenStore {
  set(session: RefreshSession): Promise<void>;
  get(sessionId: string): Promise<RefreshSession | null>;
  delete(sessionId: string): Promise<void>;
}

export interface AuthUserRepository {
  findByEmail(email: string): Promise<AuthUser | null>;
  updateFailedLogin(email: string, nextFailedCount: number, lockedUntil: number | null): Promise<void>;
  resetFailedLogin(email: string): Promise<void>;
  updatePasswordAndClearRequirement(email: string, passwordHash: string): Promise<AuthUser | null>;
}
