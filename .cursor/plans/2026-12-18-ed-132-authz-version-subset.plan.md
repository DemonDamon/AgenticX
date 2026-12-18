# 授权版本强校验与托管主体权限子集收敛

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，HEAD `e9cd7fb35`，2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

权限变更对直连 Bearer 与托管会话即时生效、四类执行主体（门户会话/子智能体/后台任务/网关转发）权限均不放大：JWT 带 `azv` 授权版本，网关按快照强校验，on-behalf/调度主体取「调用方 scopes ∩ 发起人当前 scopes」交集（飞书序号 12 二期）。

## 2. 根因与证据

对应主规划 `2026-12-15-enterprise-delivery-master`；服务序号 12（身份与权限控制）二期残留（第一波计划 `2026-12-17-selftest-gaps-fix` 尾注：根治需 JWT 加 `authz_version` claim + users 表版本列 + 网关校验）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| JWT 声明无版本：`Claims = AuthContext & {typ}`，`AuthContext` 无版本字段，verify 只回组装字段 | `enterprise/packages/auth/src/services/jwt.ts`（Claims/verify）；`enterprise/packages/auth/src/types.ts`（AuthUser/AuthContext） | jwt.ts 28-30, 107-159；types.ts 1-23 |
| 上下文单一组装点 `toContext(user)` | `enterprise/packages/auth/src/services/auth.ts` | 110-121 |
| 网关纯验签放行：`parseIdentityFromJWT` 后仅会话撤销快照检查（`IsRevoked`），无用户级新鲜度 | `enterprise/apps/gateway/internal/server/server.go`（parseIdentityFromJWT 附近、撤销检查点）；`internal/auth/session_revocation.go`（5s TTL 快照轮询模式可抄） | server.go 1851-1855；session_revocation.go 25-60 |
| 门户 cookie 会话已在 scopes/dept/mustChange 漂移时重签（第一波），但不认版本、直连 Bearer 无此保护 | `enterprise/apps/web-portal/src/lib/session.ts` `accessTokenStale`；`auth-runtime.ts` `signAccessTokenForContext` | — |
| on-behalf 主体未收敛：`return Principal(..., user_id=obo, scopes=cached.scopes)`——scopes 是服务 PAT 的而非发起人当前权限 | `enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py` `PatIntrospectionAuthenticator.authenticate` | 368-400 |
| 调度任务主体放大：`Principal(..., scopes=_SESSION_SCOPES)` 固定全集，无发起人交集 | `enterprise/apps/agent-runtime/ma_agent_runtime/scheduler.py` | 384, 490 |
| 用户表无版本列；权限变更入口在 iam-core users repo（PG/MySQL 双实现） | `enterprise/packages/db-schema/src/schema/users.ts`、`mysql-schema/users.ts`；`enterprise/packages/iam-core/src/repos/users.ts`（updateAdminUser:469、softDeleteUser:535、resetUserPassword:575、updatePasswordAndClearRequirementPg:612、replaceUserRoleAssignments:853）、`repos/mysql/users.ts`、`incident-response-primitives.ts` setUserStatusDisabled:57 | — |
| 迁移惯例：PG `drizzle/0091_*.sql` + journal 尾条，MySQL `drizzle-mysql/0065_*.sql`（下一号 0092/0066） | `enterprise/packages/db-schema/drizzle/meta/_journal.json`、`drizzle-mysql/meta/_journal.json` | — |
| 管理台内部接口惯例：internal token 鉴权 + 路由测试 harness（pat-introspect 同形） | `enterprise/apps/admin-console/src/app/api/internal/ma/pat-introspect/route.ts`、其 `__tests__/internal-routes.test.ts` | — |

## 3. In scope / Out of scope

### In scope

- **FR-1 版本列与签发**：`enterprise_users.authz_version`（PG+MySQL 迁移 + Drizzle schema）；`AuthUser.authzVersion`、`AuthContext.authzVersion`、`toContext` 注入；JWT claim `azv`（signAccessToken/signRefreshToken 同带；verify 回读，缺失视为 0）；iam-core 用户加载器填充；bump 落点：`updateAdminUser`（roles/dept/status 任一实际变更）、`replaceUserRoleAssignments`、`softDeleteUser`、`resetUserPassword`、`updatePasswordAndClearRequirementPg`、`setUserStatusDisabled`（PG+MySQL 双实现同口径，bump=版本+1）。
- **FR-2 网关强校验**：新增 `GET /api/internal/authz-epochs-snapshot`（管理台，internal token，内容：azv>0 用户的 `{tenantId,userId,authzVersion}` 全集 + snapshot version=最大 updated_at 毫秒）；网关新增 `AuthzEpochStore`（抄 `SessionRevocationStore` 的 5s TTL 轮询模式，env `GATEWAY_REMOTE_AUTHZ_EPOCHS_URL`）；`accessClaims` 加 `azv` 字段；server.go 撤销检查旁加：快照已配置时，claim azv ≠ 快照当前值（缺条目按 0）→ `auth:stale_authorization` 拒绝。未配置 env = 零行为变化（与撤销快照同语义）。
- **FR-3 门户重签认版本**：`session.ts` `accessTokenStale` 增 azv 不等判定（签名加可选入参 `jwtAzv/hydratedAzv`，保持既有调用兼容）。
- **FR-4 主体子集收敛**：管理台新增内部接口 `GET /api/internal/ma/user-authorization?tenant_id=&user_id=`（internal token，返回 `{tenant_id,user_id,scopes}`，scopes 按管理台既有角色→scope 聚合口径）；agent-runtime `control_plane.py`：on-behalf 时 scopes = PAT scopes ∩ 用户当前 scopes（经 AdminConsoleClient 新方法 + TTLCache 10s；查询失败 fail-closed 返回 None）；`scheduler.py` 两处 Principal 的 scopes 改为 `_SESSION_SCOPES ∩ 创建者当前 scopes`（同一客户端方法）。

### Out of scope

- 门户 cookie 会话既有 hydrate 重签逻辑的结构调整（仅追加 azv 判定）。
- PAT 的 azv 化（PAT 有独立撤销快照机制，不动）。
- 桌面端本地 subagent 的身份模型（本地运行时非企业账号边界，仅当其子任务经企业网关调用时受 FR-2 约束）。
- 快照增量diff 协议（全集小表：仅 azv>0 行；量级可接受）。

## 4. 契约引用

- JWT claim：`azv: number`（int ≥0；旧令牌缺失按 0）。`typ` 不变。
- 快照端点响应：`{version: number(millis), epochs: [{tenantId, userId, authzVersion}]}`（键名裁定：沿用内部快照惯例驼峰，与 SessionRevocationSnapshot 同形）。
- 网关拒绝错误码：`auth:stale_authorization`（与既有 `auth:session_revoked` 同风格）。
- user-authorization 响应：`{tenant_id, user_id, scopes: string[]}`（蛇形，与 pat-introspect 响应同形）；用户不存在 → 404 `{error:{code,message}}` 既有形。
- bump 语义：`authz_version = authz_version + 1`（单语句原子自增，不依赖读改写）。

## 5. 改动清单

### 5.1 DB schema 与迁移

- `enterprise/packages/db-schema/src/schema/users.ts` + `mysql-schema/users.ts`：`enterpriseUsers` 加 `authzVersion: integer("authz_version").notNull().default(0)`（按两文件既有 import/风格）。
- 新增迁移：PG `drizzle/0092_authz_version.sql`（`alter table enterprise_users add column authz_version integer not null default 0`，表名以 schema 文件为准）+ journal 尾加条目（version 7, when=当前毫秒, tag 同名, breakpoints true，照抄 0091 条目形态）；MySQL `drizzle-mysql/0066_authz_version.sql` 同理。

### 5.2 packages/auth：类型与 JWT

- `types.ts`：`AuthUser` 与 `AuthContext` 各加 `authzVersion: number`。
- `services/auth.ts` `toContext`：带 `authzVersion: user.authzVersion ?? 0`；其余手写 context 组装点（grep `scopes: user.scopes`/`scopes: context.scopes` 附近）同步带版本（refresh 路径 context 已带版本则透传）。
- `services/jwt.ts`：`Claims` 加 `azv: number`；`signAccessToken`/`signRefreshToken` 从 context 注入 `azv: context.authzVersion ?? 0`；`verify` 回读 `azv`（非有限数→0）入返回 AuthContext。

### 5.3 iam-core：填充与 bump

- `repos/users.ts` 与 `repos/mysql/users.ts`：AuthUser 映射填充 `authzVersion`（列名 `authz_version`）；下列函数在变更落库的同一语句/事务内 `authz_version = authz_version + 1`：`updateAdminUser`（roles/deptId/status 字段出现在入参或有归属变更时——实现时以入参字段存在性判定，简单优先：函数落库即 bump）、`replaceUserRoleAssignments`、`softDeleteUser`、`resetUserPassword`、`updatePasswordAndClearRequirementPg`。
- `incident-response-primitives.ts` `setUserStatusDisabled` 及其 MySQL 对应实现：状态变更语句同带 bump（找不到 MySQL 对应则在共享层补，原地核对）。
- 新增内部快照读取 repo 函数（users.ts）：`listAuthzEpochs()` → azv>0 行的 {tenantId,userId,authzVersion} + max(updated_at) 毫秒。

### 5.4 管理台内部端点

- 新增 `enterprise/apps/admin-console/src/app/api/internal/authz-epochs-snapshot/route.ts`：internal-token 鉴权（照抄 pat-revocation-snapshot 路由守卫），返回 §4 形响应。
- 新增 `enterprise/apps/admin-console/src/app/api/internal/ma/user-authorization/route.ts`：同守卫；query tenant_id/user_id 必填（缺→400）；用户不存在→404；scopes 聚合复用管理台既有「用户→角色→scopes」函数（实现时从 `admin-auth`/`requireAdminScope` 的聚合源定位同口径函数，不新发明口径）。

### 5.5 门户 session.ts

- `accessTokenStale` 签名增可选参数（`jwtAzv?: number, hydratedAzv?: number`），任一入参存在且不等即 stale；调用点从 JWT payload 与 hydrated context 取 azv 传入（既有调用方签名兼容）。

### 5.6 网关（Go）

- 新增 `enterprise/apps/gateway/internal/auth/authz_epoch.go`：`AuthzEpochStore`（抄 session_revocation.go 轮询+锁+5s TTL，env `GATEWAY_REMOTE_AUTHZ_EPOCHS_URL`）；方法 `CurrentAzv(tenantId, userId string) (int64, bool)`（已配置且快照在册返回 (值,true)，未配置/缺行返回 (0,false) 让调用方按语义）；`IsStale(tenantId, userId string, claimAzv int64) bool`。
- `internal/server/server.go`：`accessClaims` 加 `Azv int64 \`json:"azv"\``；`requestIdentity` 加 `AuthzVersion int64`（仅内部判定用）；撤销检查后加：
  ```go
  if s.authzEpochs != nil && s.authzEpochs.IsStale(fromJWT.TenantID, fromJWT.UserID, fromJWT.AuthzVersion) {
      return requestIdentity{}, errors.New("auth:stale_authorization")
  }
  ```
  服务器装配处（sessionRevocations 同位）构造 store。
- 启动脚本 `enterprise/scripts/start-dev.sh`：派生 `GATEWAY_REMOTE_AUTHZ_EPOCHS_URL`（照 budget/heartbeat 派生三件套 160-171 行模式，基于 GATEWAY_REMOTE_PROVIDERS_URL 的 admin 根）。

### 5.7 agent-runtime（Python）

- `control_plane.py` `PatIntrospectionAuthenticator.authenticate`：obo 分支在校验 on_behalf scope 后，调 `self._client.user_authorization(tenant_id, obo)`（AdminConsoleClient 新增方法，TTLCache 10s 按 (tenant,user) 缓存）；`scopes = cached.scopes & user_scopes`；查询失败/用户不存在 → 返回 None（fail-closed）。携带 `admin_url`/internal token 的 client 已有（introspect 同通道）。
- `scheduler.py`：384/490 两处 Principal 构造改经同一交集逻辑（`_SESSION_SCOPES & 创建者当前 scopes`）；创建者 scopes 经 control_plane 客户端拿（scheduler 已持有 service/client 引用，实现时找可达注入点；拿不到则 fail-closed 空集——注意空集会使 create_session 被 require_scope 拒，调度跳过并记录，按既有错误处理口径）。
- `AdminConsoleClient.user_authorization`：GET `/api/internal/ma/user-authorization?tenant_id=..&user_id=..`（internal token header 照 introspect 方法写法）。

## 6. FR / NFR / AC

- **FR-1**：WHEN 管理端变更用户角色/部门/状态或重置密码，THEN `authz_version` 原子 +1，后续登录/刷新签发的 JWT 带新 `azv`。
  - AC-1.1：`enterprise/packages/auth` jwt 单测：azv 签发回读一致、旧令牌无 azv 回读 0；既有 token 测试全绿。
  - AC-1.2：iam-core users repo 测试（仓内既有套件）断言上述函数使版本+1（新用例，沿其内存替身模式）。
- **FR-2**：WHEN 网关收到 azv 与快照不一致的 Bearer（直连），THEN 拒绝 `auth:stale_authorization`；未配置快照 env 时零行为变化。
  - AC-2.1：`go test ./internal/auth/ -run AuthzEpoch`（解析/IsStale 纯逻辑）通过；server 层既有鉴权测试不回归（`go test ./internal/server/ -run Auth`）。
- **FR-3**：WHEN 门户 cookie 会话的 JWT azv 与库内版本漂移，THEN 既有路径判定 stale 并重签。
  - AC-3.1：`web-portal` session 单测新增 azv 漂移用例（乱序 scopes 不误判的既有用例保持）。
- **FR-4**：WHEN 托管会话以 on-behalf 创建或调度器以创建者身份运行，THEN 主体 scopes = 调用方 scopes ∩ 发起人当前 scopes；发起人不存在/查询失败 fail-closed。
  - AC-4.1：agent-runtime 测试（`enterprise/apps/agent-runtime/tests/` 既有 control_plane/scheduler 套件）新增交集与 fail-closed 用例。
  - AC-4.2：管理台 `internal-routes.test.ts` 新增 user-authorization 与 authz-epochs-snapshot 路由用例（200 形 + 缺参 400 + 未知用户 404）。
- **NFR-1**：快照未配置/拉取失败时网关保持既有降级语义（撤销快照同款：本地已知数据继续判定，远程不可达不新增硬拒绝面）；azv bump 不得在普通资料字段（displayName 等）更新时触发（避免无谓全员重签）。

## 7. 测试命令

前置：Go 可用（`go version`）；enterprise 与 agent-runtime 依赖已装。

```bash
pnpm -C enterprise --filter @agenticx/app-web-portal exec vitest run src/lib/__tests__/session 2>/dev/null || pnpm -C enterprise --filter @agenticx/app-web-portal exec vitest run session
pnpm -C enterprise exec vitest run packages/auth/src/services/__tests__ 2>/dev/null || true
cd enterprise/apps/gateway && go test ./internal/auth/ ./internal/server/ 2>&1 | tail -n 20
python3.12 -m pytest enterprise/apps/agent-runtime/tests -q -k "control or scheduler or principal" 2>&1 | tail -n 20
```

### 7.1 完成判定

- 判定命令：`cd /Users/damon/myWork/AgenticX/enterprise/apps/gateway && go test ./internal/auth/ ./internal/server/ && cd /Users/damon/myWork/AgenticX && pnpm -C enterprise --filter @agenticx/app-web-portal exec vitest run src/app/api/internal/ma/__tests__/internal-routes.test.ts && python3.12 -m pytest enterprise/apps/agent-runtime/tests -q -k "control or scheduler or principal"`（各子套件既有失败基线在实施时对照记录，新增用例必须绿）

## 8. 回滚方式

按包独立回滚（auth/iam → 门户 → 管理台端点 → 网关 → runtime）；迁移仅加列（default 0），回滚旧代码兼容（旧代码忽略新列）；azv claim 对旧网关透明（未知 claim 忽略）。已 bump 的版本号不回退（单调），回滚后新登录按旧逻辑不带 azv——网关快照条目仍在则旧令牌（缺 azv=0）会被新网关拒；全部回滚时同时摘网关 env 使其零行为变化。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
enterprise/packages/auth/src/types.ts
enterprise/packages/auth/src/services/jwt.ts
enterprise/packages/auth/src/services/auth.ts
enterprise/packages/db-schema/src/schema/users.ts
enterprise/packages/db-schema/src/mysql-schema/users.ts
enterprise/packages/db-schema/drizzle/*.sql
enterprise/packages/db-schema/drizzle/meta/_journal.json
enterprise/packages/db-schema/drizzle-mysql/*.sql
enterprise/packages/db-schema/drizzle-mysql/meta/_journal.json
enterprise/packages/iam-core/src/repos/users.ts
enterprise/packages/iam-core/src/repos/mysql/users.ts
enterprise/packages/iam-core/src/incident-response-primitives.ts
enterprise/apps/admin-console/src/app/api/internal/authz-epochs-snapshot/route.ts
enterprise/apps/admin-console/src/app/api/internal/ma/user-authorization/route.ts
enterprise/apps/admin-console/src/app/api/internal/ma/__tests__/internal-routes.test.ts
enterprise/apps/web-portal/src/lib/session.ts
enterprise/apps/web-portal/src/lib/__tests__/session-authz.test.ts
enterprise/packages/auth/src/services/__tests__/jwt-authz.test.ts
enterprise/packages/iam-core/src/repos/__tests__/privilege-guard-user-writes.real-db.test.ts
enterprise/apps/gateway/internal/auth/authz_epoch.go
enterprise/apps/gateway/internal/auth/authz_epoch_test.go
enterprise/apps/gateway/internal/server/server.go
enterprise/scripts/start-dev.sh
enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py
enterprise/apps/agent-runtime/ma_agent_runtime/scheduler.py
enterprise/apps/agent-runtime/tests/*.py
```

- 不得碰的文件或函数：`enterprise/apps/gateway/internal/auth/session_revocation.go` 与 `pat.go`（既有撤销/PAT 路径不变）、门户 `auth-runtime.ts` 的 hydrate 主流程（仅 session.ts 判定函数入参）、桌面端（`desktop/` 作用域隔离，本地模式不涉及企业 JWT）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
