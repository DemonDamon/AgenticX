import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AuthService, InMemoryAuthUserRepository, InMemoryRefreshTokenStore } from "../auth";
import { JwtService } from "../jwt";
import { hashPassword } from "../password";
import type { AuthUser } from "../../types";

const EMAIL = "member@example.com";
const PASSWORD = "Initial-password-1!"; // gitleaks:allow

async function createService(authzVersion?: number) {
  const passwordHash = await hashPassword(PASSWORD);
  const user: AuthUser = {
    id: "user-1",
    tenantId: "tenant-1",
    deptId: "dept-1",
    email: EMAIL,
    displayName: "Member",
    passwordHash,
    mustChangePassword: false,
    status: "active",
    failedLoginCount: 0,
    lockedUntil: null,
    scopes: ["workspace:chat"],
    ...(authzVersion === undefined ? {} : { authzVersion }),
  };
  const userRepo = new InMemoryAuthUserRepository([user]);
  const refreshStore = new InMemoryRefreshTokenStore();
  const jwtService = new JwtService({
    issuer: "authz-test",
    audience: "authz-test-client",
    accessTtlSeconds: 60,
    refreshTtlSeconds: 600,
  });
  return {
    user,
    userRepo,
    jwtService,
    service: new AuthService({ userRepo, refreshStore, jwtService }),
  };
}

describe("JWT authz_version claim (ED-132)", () => {
  beforeEach(() => {
    vi.stubEnv("ALLOW_EPHEMERAL_JWT_KEYS", "true");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("login tokens carry the user's authz version; refresh adopts the bumped version", async () => {
    const { user, userRepo, jwtService, service } = await createService(3);
    const login = await service.loginWithPassword({ email: EMAIL, password: PASSWORD });
    expect((await jwtService.verifyAccessToken(login.accessToken))?.authzVersion).toBe(3);
    expect((await jwtService.verifyRefreshToken(login.refreshToken))?.authzVersion).toBe(3);

    // 模拟管理端 bump：经 repo 取存储引用后版本 +1（登录的 resetFailedLogin 会换行对象）。
    const stored = await userRepo.findByEmail(EMAIL);
    expect(stored).not.toBeNull();
    (stored as AuthUser).authzVersion = 4;

    const refreshed = await service.refresh(login.refreshToken);
    expect((await jwtService.verifyAccessToken(refreshed.accessToken))?.authzVersion).toBe(4);
    // 旧 access 仍携带旧版本——由网关快照强校验拒绝（无状态部分保持不变）。
    expect((await jwtService.verifyAccessToken(login.accessToken))?.authzVersion).toBe(3);
  });

  it("users without a version round-trip as azv=0", async () => {
    const { jwtService, service } = await createService(undefined);
    const login = await service.loginWithPassword({ email: EMAIL, password: PASSWORD });
    expect((await jwtService.verifyAccessToken(login.accessToken))?.authzVersion).toBe(0);
  });
});
