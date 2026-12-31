# AGW-26 用户委托访问外部工具

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw26-user-delegation`，提交 `adeb9e6e4`，2026-12-31。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

标记为用户委托的 MCP 服务只使用当前业务用户自己的授权令牌转发；未授权、撤销或刷新失败时返回可识别的「需要授权」结果，门户可完成授权码流程并撤销。

## 2. 根因与证据

对应主规划 AGW-26 与能力对照 B-10。主规划原文：

- **落点：** 复用连接器与凭据库的加密与刷新能力；网关按业务用户取用户令牌；门户「我的授权」。
- **FR-1** 授权码流程必须用 PKCE、一次性 state 和固定回调；令牌按租户、用户、服务隔离加密保存。
- **FR-2** 未授权时返回可识别的「需要授权」结果，门户和桌面能引导完成。
- **FR-3** 无人值守任务不能借用其他人的授权；用户可随时撤销。
- **AC：** 用户 A 的令牌不会用于用户 B；撤销后下一次调用失败；state 重放被拒。

B-10 现状判定为部分具备：托管 MCP 只有机器到机器与 refresh token；托管会话凭据库支持 `mcp_oauth`，但那是会话金库里的静态/刷新凭据，不是按登录用户走授权码。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 会话凭据解析只按 `session_id` 调 vault-resolve，匹配 `static_bearer`/`mcp_oauth` | `enterprise/apps/gateway/internal/mcphost/vault_resolve.go` `ResolveBearer` | 39 至 118 |
| 注入点在 `listTools`/`invokeTool` 进入 backend 之前 | `internal/mcphost/host.go` `attachSessionCredential` | 405 至 414 |
| remote-mcp 与 openapi 出站优先用 context 注入 Bearer | `backend_remote_mcp.go` `upstreamBearer`；`backend_openapi.go` `CallTool` | remote 87 至 92；openapi 145 至 147 |
| 连接器 oauth2 只存租户级 `client_id`/`client_secret`，加密列 `encrypted_secret` | `internal/connectorstore/connections.go` `CreateConnection`；`packages/db-schema/src/schema/connector-gateway.ts` | connections 176 至 183；schema 34 |
| remote-mcp 的 `authorization_code` 分支实际只拿连接上的 refresh token 换票，没有用户授权码与 PKCE | `backend_remote_mcp.go` `accessToken` | 395 至 400 |
| 凭据库 `mcp_oauth` 按 vault 条目存 access/refresh，刷新走管理台 `refreshMcpOAuthIfNeeded` | `packages/iam-core/src/repos/ma-vaults.ts`；`agenticx/managed/credentials.py` `mcp_credential_for` | vaults 912 至 974；credentials 71 至 81 |
| vault-resolve 用会话 `createdByUserId` 解析金库，不按调用者另选他人金库 | `admin-console/.../vault-resolve/route.ts` `POST` | 39 至 44 |
| MCP 信封加密：TS `encryptProviderApiKey` 与 Go `decryptSecretEnvelope` 同构，密钥 `AGX_PROVIDER_SECRET_KEY` | `packages/iam-core/src/provider-api-key-crypto.ts`；`mcphost/secret_envelope.go` | ts 17 至 25；go 28 至 79 |
| 凭据库另有信封 `MA_VAULT_MASTER_KEY`，网关当前不直接解密该信封 | `packages/iam-core/src/ma-vault-crypto.ts` | 4 至 85 |
| 连接器主密钥 `GATEWAY_CONNECTOR_MASTER_KEY`，与用户令牌存储分开 | `internal/connectorstore/store.go` | 18 至 19 |
| 门户登录用户来自 cookie `agenticx_access_token`，`getSessionFromCookies` 给出 `userId`/`tenantId` | `web-portal/src/lib/session.ts` | 6、148 至 209 |
| 门户 JWT 校验后 `UserID` 为登录用户，`BusinessUserID` 默认为空 | `gateway/internal/server/server.go` `parseIdentityFromJWT` | 2007 至 2018 |
| Agent 令牌把业务用户写入 `BusinessUserID`，凭证主体写入 `UserID` | `internal/server/agent_token.go` `identityFromAgentToken` | 197 至 213 |
| PAT 路径 `AuthViaPAT=true`，业务用户仅在 consumer 归因成功时填入 | `server.go` `identityFromRequest`；`consumer_identity.go` `applyConsumerAttribution` | 1914 至 1932；449 至 467 |
| 定时任务有必填 `run_as_user_id`；会话 `created_by_user_id` 可空 | `packages/db-schema/src/schema/ma-schedules.ts`；`ma-sessions.ts` | schedules 28；sessions 16 |
| MCP JSON-RPC 错误目前只有 `code`+`message`，无 `data` | `mcphost/protocol.go` `rpcError`、`rpcErr`、`tools/call` | 24 至 28、50 至 56、158 至 167 |
| 托管运行时 `SessionMcpPool.call` 捕获异常后只回传异常类型名 | `agenticx/managed/mcp_session.py` `call` | 385 至 394 |
| 门户已有 `/api/me/*` 登录接口与 `/workspace/*` 登录页；管理台 MCP 服务可 PUT `backendConfig` | `web-portal/src/app/api/me/skills/route.ts`；`admin-console/.../mcp-servers/[id]/route.ts` | skills 8 至 12；mcp PUT 31 至 46 |
| 最新迁移 PG `0097`、MySQL `0071`；schema 表数断言 129 | `db-schema/src/__tests__/schema-parity.test.ts`；`migration-inventory.test.ts` | parity 57 至 59、342、431；inventory 16 至 42 |
| 门户公开根地址部署变量为 `WEB_PORTAL_PUBLIC_BASE_URL` | `enterprise/deploy/docker-compose/portal.yml` | 14 |

## 3. In scope / Out of scope

### In scope

- 双方言新表：服务级用户委托客户端配置、按租户×用户×服务隔离的授权令牌、一次性授权 state。
- 门户授权码：PKCE S256、一次性 state、固定回调、换票、加密落盘。
- 网关转发：用户委托服务只注入该业务用户令牌；静态/M2M 与 vault 路径保持 AGW-22 行为。
- 结构化「需要授权」JSON-RPC 错误，含门户可跳转的 `authorize_url`。
- 门户「我的授权」页：列出已授权服务与到期时间、撤销。
- 管理台为指定 MCP 服务写入用户委托客户端配置（密钥只写不读回）。
- 刷新失败与撤销立即收敛为需要授权，并清掉无效令牌状态。
- 进程内假授权服务测试。

### Out of scope

- 改 vault 静态凭据语义、`vault-resolve` 入参/出参、`mcp_credential_for` 匹配顺序。
- 改 AGW-22 开关矩阵与 `GATEWAY_MCP_TOOL_EGRESS` / `MA_RUNTIME_MCP_TOOL_EGRESS` 取值。
- 改 `invokeTool` 内配额、策略、审计先后。
- 连接器租户级 M2M 连接的创建与 Reveal。
- 真实第三方授权服务联调。
- `desktop/**` 代码（主规划：改 desktop 的子规划单独成份）。桌面引导见第 10 节延期。
- `agenticx/managed/mcp_session.py`、`agenticx/studio/server.py`。
- 把用户令牌写入 `ma_credentials` 或 `connector_connections`。
- 设备码、隐式模式、密码模式。

## 4. 契约引用

实现 C-01。业务用户只来自已验证令牌或服务端反查：Agent 令牌与 consumer 归因用 `BusinessUserID`；门户 JWT 在 `BusinessUserID` 为空且非 PAT、非 Agent 令牌时用 `UserID`。禁止用 PAT 属主或 Agent 令牌的凭证主体冒充业务用户。

实现 C-04。本能力不新增 observe 开关。未配置用户委托客户端的服务行为与现在一致。用户委托服务在无业务用户或无有效令牌时拒绝转发，不回退到服务方令牌。

实现 C-06。继续读 `mcp_servers`。不新建第二套 MCP 主表。用户令牌与客户端配置用新表，不改 `mcp_servers` 列。

### 4.1 授权码流程

固定回调地址：`{WEB_PORTAL_PUBLIC_BASE_URL}/api/me/oauth/callback`。该值只来自环境变量，去掉末尾 `/`。未配置时 start 与 callback 返回 HTTP 503，正文 `oauth_callback_unconfigured`。禁止用请求 `Host` 拼回调。

门户已登录用户访问 `GET /api/me/oauth/start?server=<mcp_servers.name>`：

1. `getSessionFromCookies` 无会话则 302 到 `/auth`。
2. 用 `tenant_id` + `server` 读取 `mcp_servers` 得 `server_id`，再读 `mcp_user_oauth_clients` 且 `status=active`。无配置则 404。
3. 生成 `code_verifier`：32 字节 CSPRNG，base64url 无 padding。`code_challenge` = base64url(SHA256(verifier))，`code_challenge_method=S256`。禁止 `plain`。
4. 生成 `state`：32 字节 CSPRNG，base64url。库中只存 `sha256` 十六进制。同时写入 `tenant_id`、`user_id`、`server_id`、加密后的 `code_verifier`、`expires_at=now+10分钟`、`consumed_at=null`。
5. 服务端拼授权 URL 并 302：`authorization_endpoint` 加查询参数 `response_type=code`、`client_id`、`redirect_uri`（固定回调）、`state`、`code_challenge`、`code_challenge_method=S256`、配置中的 `scopes`（空则省略 `scope`）。

用户在服务方完成授权后，服务方 302 到固定回调，查询参数 `code` 与 `state`：

1. 必须仍持有门户登录会话；会话 `userId`/`tenantId` 必须等于 state 行。否则 403，不换票。
2. 按 `state` 哈希取行：不存在、已过期、`consumed_at` 非空 → 400，错误码 `oauth_state_invalid`。同一 `state` 第二次到达必须拒绝。
3. 立刻把 `consumed_at` 写成当前时间（先消费再换票），防止并行重放。
4. `POST token_endpoint`，`Content-Type: application/x-www-form-urlencoded`，字段 `grant_type=authorization_code`、`code`、`redirect_uri`（固定回调）、`client_id`、`code_verifier`。`client_secret` 仅在配置了密文时发送。禁止跟随重定向。
5. 响应必须含非空 `access_token`。`expires_in` 为正整数时 `expires_at=now+expires_in`；缺省则 `expires_at` 为空。`refresh_token` 若返回非空字符串则保存。`scope` 若返回则覆盖配置 scopes。
6. 令牌 JSON 用 `encryptProviderApiKey` 写入 `mcp_user_oauth_grants.token_cipher`。同一 `(tenant_id,user_id,server_id)` 已有行则更新密文、scopes、expires_at，`status=active`，清空 `revoked_at`。
7. 302 到 `/workspace/authorizations?authorized=1`。

`code_verifier` 与 `client_secret` 与令牌同一套 `agx:gcm1:` 信封。生产环境未配置 `AGX_PROVIDER_SECRET_KEY` 时加密函数抛错，start/callback 失败，不得明文落库。

### 4.2 令牌落点与加密

三张新表，PG 与 MySQL 同步。

`mcp_user_oauth_clients`：

- `id` varchar(26) PK
- `tenant_id` varchar(26) NOT NULL
- `server_id` varchar(26) NOT NULL，对应 `mcp_servers.id`
- `authorization_endpoint` varchar(1024) NOT NULL
- `token_endpoint` varchar(1024) NOT NULL
- `client_id` varchar(256) NOT NULL
- `client_secret_cipher` text NULL
- `scopes` varchar(1024) NOT NULL 默认 `''`
- `status` varchar(16) NOT NULL 默认 `active`
- `created_at` / `updated_at`

唯一约束 `(tenant_id, server_id)`。有 `status=active` 行即表示该服务为用户委托。

`mcp_user_oauth_grants`：

- `id` varchar(26) PK
- `tenant_id`、`user_id`、`server_id` varchar(26) NOT NULL
- `token_cipher` text NOT NULL，明文 JSON 对象字段固定为 `access_token`、`refresh_token`、`token_type`
- `scopes` varchar(1024) NOT NULL 默认 `''`
- `expires_at` 可空时间戳
- `status` varchar(16) NOT NULL：`active` 或 `revoked`
- `revoked_at` 可空
- `created_at` / `updated_at`

唯一约束 `(tenant_id, user_id, server_id)`。查询必须同时带这三个键。禁止只按 `server_id` 取任意用户的行。

`mcp_user_oauth_states`：

- `state_hash` char(64) PK
- `tenant_id`、`user_id`、`server_id` varchar(26) NOT NULL
- `verifier_cipher` text NOT NULL
- `expires_at` NOT NULL
- `consumed_at` 可空
- `created_at` NOT NULL

加密复用现成设施：门户与管理台调用 `@agenticx/iam-core/provider-api-key-crypto` 的 `encryptProviderApiKey` / `decryptProviderApiKey`；网关调用已有 `decryptSecretEnvelope`，并新增同构 `encryptSecretEnvelope`。密钥来源只有环境变量 `AGX_PROVIDER_SECRET_KEY`（开发态与现网关一致的回退材料仅用于非生产）。不新造主密钥，不把 `MA_VAULT_MASTER_KEY` 或 `GATEWAY_CONNECTOR_MASTER_KEY` 用于本表。

列表与撤销接口永不返回 `access_token`、`refresh_token`、`client_secret`、`code_verifier`。

### 4.3 按用户解析的接线点

`Host.attachSessionCredential` 在现有 `ResolveBearer` 之前增加分支：

1. 用 `rec.TenantID` + `rec.ID` 查 `mcp_user_oauth_clients`。无 active 行：走现在的 vault 路径，函数其余逻辑不改。
2. 有 active 行：本服务为用户委托。此时禁止调用 `ResolveBearer`，禁止使用连接器 Reveal 得到的服务方令牌，禁止读取其他 `user_id` 的 grant。
3. 业务用户 `delegationUserID(identity)`：
   - `strings.TrimSpace(identity.BusinessUserID)` 非空则用它；
   - 否则若 `identity.AuthViaPAT==false` 且 `identity.AuthViaAgentToken==false`，用 `identity.UserID`（门户 JWT 登录用户）；
   - 否则返回空。
4. 业务用户为空：返回错误，不注入任何 Bearer。
5. 读取 grant：`tenant_id`+`user_id`+`server_id` 且 `status=active`。无行或 `token_cipher` 空：需要授权。
6. 解密失败：需要授权，并打日志，日志不含令牌。
7. 若 `expires_at` 非空且 `now >= expires_at-30s`：若有 `refresh_token` 则向该客户端 `token_endpoint` 发 `grant_type=refresh_token`。成功则写回新密文与新 `expires_at`（及轮换后的 refresh）。失败（非 2xx、无 access_token、网络错误）：将 grant `status=revoked`、`token_cipher=''`、`revoked_at=now`，然后需要授权。
8. 得到 access token 后 `withInjectedBearer`。remote-mcp / openapi 继续用现有 `injectedBearerFrom`。用户委托分支在注入成功后，backend 不得再改用连接器 token：`upstreamBearer` 已优先注入值；实现时若注入值为空则用户委托路径在 attach 阶段已经返回错误，不会带着空注入进入 backend。

`Identity` 增加 `AuthViaAgentToken bool`。`toMCPIdentity` 从 `requestIdentity.AuthViaAgentToken` 拷贝。

`tools/list` 与 `tools/call` 都走 `attachSessionCredential`，未授权时两者都返回同一错误形态。

无人值守：

- 定时任务创建的会话若带 `created_by_user_id`（来自 `run_as_user_id`），Agent 令牌的 `BusinessUserID` 为该用户，只使用该用户自己的 grant。该用户未授权则需要授权。
- `BusinessUserID` 为空的 Agent 令牌、无归因的 PAT、无法判定登录用户的调用：需要授权。禁止挑选租户内任意用户的 grant，禁止改用客户端配置里的服务方密钥去调上游。

### 4.4 需要授权的返回形态

`attachSessionCredential` 返回可识别错误类型 `AuthorizationRequiredError`，字段 `Server`、`AuthorizeURL`、`Reason`。

`protocol.go` 的 `tools/list` 与 `tools/call` 若 `errors.As` 命中该类型，返回：

```json
{
  "jsonrpc": "2.0",
  "id": <原 id>,
  "error": {
    "code": -32041,
    "message": "mcp:authorization_required",
    "data": {
      "error": "authorization_required",
      "server": "<mcp_servers.name>",
      "authorize_url": "<authorize_url>",
      "reason": "<no_business_user|not_granted|revoked|refresh_failed>"
    }
  }
}
```

`authorize_url` 拼法：`{GATEWAY_PORTAL_PUBLIC_BASE_URL}/api/me/oauth/start?server={url.QueryEscape(name)}`。`GATEWAY_PORTAL_PUBLIC_BASE_URL` 为空时退回读 `WEB_PORTAL_PUBLIC_BASE_URL`。两者都空则 `authorize_url` 为空串，`message` 仍为 `mcp:authorization_required`。

`rpcError` 增加 `Data any json:"data,omitempty"`。新增 `rpcErrData`。其它错误路径不填 `data`。

门户「我的授权」与 start 链接使用相对路径 `/api/me/oauth/start?server=`。错误 `message` 固定英文码，便于客户端识别；`data.authorize_url` 供跳转。

### 4.5 门户我的授权与管理台配置

路由归属：登录用户授权属于门户，不属于管理台。管理台只写服务级客户端配置。

- 页面 `GET /workspace/authorizations`：未登录 302 `/auth`。列出当前用户 `status=active` 的 grant：服务 `name`、`display_name`、`expires_at`、`scopes`。每行撤销按钮。
- `GET /api/me/oauth/grants`：同上 JSON，无令牌字段。
- `POST /api/me/oauth/grants/revoke`，体 `{"server":"<name>"}`：仅更新当前会话用户自己的行，`status=revoked`，`token_cipher=''`，`revoked_at=now`。下一次网关调用即需要授权。
- 工作区设置面板 `general` 页增加指向 `/workspace/authorizations` 的链接，文案「我的授权」。
- 管理台 `GET/PUT /api/admin/mcp-servers/[id]/user-oauth`：`provider:read` / `provider:update`。PUT 写入 endpoints、`client_id`、可选 `client_secret`、`scopes`。GET 返回 endpoints、`client_id`、`scopes`、`hasClientSecret` 布尔，不返回 secret。MCP 服务详情区增加这些字段的保存表单。

### 关键决策与不变量

- 用户委托服务与 vault 静态/M2M 互斥：有 active 客户端配置就不再走 `ResolveBearer`。
- 不把用户令牌写进 vault 或连接器连接表。
- 撤销与刷新失败都把该用户该服务的 grant 标为 revoked 并清空密文。
- state 先消费再换票。
- 回调地址固定，不信任 Host。
- 不改 AGW-22 开关与 vault 匹配函数。

## 5. 改动清单

### T-1 双方言表与 schema 测试

- 位置：新建 `enterprise/packages/db-schema/src/schema/mcp-user-oauth.ts` 与 `src/mysql-schema/mcp-user-oauth.ts`；两份 `index.ts` 增加 export；迁移 `drizzle/0098_mcp_user_oauth.sql`、`drizzle-mysql/0072_mcp_user_oauth.sql`；两套 `meta/_journal.json` 追加。同步改 `schema-parity.test.ts`（表数 129→132，MySQL 文件列表与 journal idx 72，并增加三表存在断言）、`migration-inventory.test.ts`（PG journal 97→98、磁盘 SQL 99→100、末尾 tag 含 `0098_mcp_user_oauth`）。
- 改之前：无这三张表。最新迁移 PG `0097_enterprise_access_rules`、MySQL `0071_enterprise_access_rules`。
- 改之后：表结构按 4.2。多语句用 `--> statement-breakpoint`。

### T-2 网关用户令牌解析、刷新、需要授权错误

- 位置：新建 `internal/mcphost/user_delegation.go`、`user_delegation_test.go`、`user_oauth_flow.go`、`user_oauth_flow_test.go`；`secret_envelope.go` 增加 `encryptSecretEnvelope`；`host.go` `Host` 增加 store 字段，`NewHost` 装配，`attachSessionCredential` 按 4.3 分支；`types.go` `Identity` 增加 `AuthViaAgentToken`；`protocol.go` 按 4.4 返回；`mcp_handlers.go` `toMCPIdentity` 拷贝新字段。`server.go` 不改聊天路径。
- 改之前：`attachSessionCredential` 只调 vault；JSON-RPC 错误无 `data`。
- 改之后：用户委托分支见 4.3、4.4。测试用内存 store 与 `httptest` 假 token/authorize 服务，不连真实库。覆盖：PKCE 校验失败拒绝、state 重放拒绝、A 的令牌不用于 B、撤销后失效、刷新失败收敛、无业务用户不借令牌、非委托服务仍走 vault。

Go 侧 `user_oauth_flow.go` 实现与门户相同的 PKCE/state/换票规则，供 httptest 驱动；门户生产路径用 TypeScript 实现同一规则。

### T-3 门户授权、回调、我的授权

- 位置：新建 `web-portal/src/lib/user-oauth.ts`、`user-oauth-store.ts`；`src/app/api/me/oauth/start/route.ts`、`callback/route.ts`、`grants/route.ts`、`grants/revoke/route.ts`；`src/app/workspace/authorizations/page.tsx`；对应 `__tests__`；`SettingsPanel.tsx` general 区增加链接；`messages/zh.json` 与 `en.json` 增加「我的授权」文案。
- 改之前：无这些路由与页面。
- 改之后：按 4.1、4.5。store 按 `resolveDatabaseConfig().dialect` 选 PG/MySQL，写法对齐 `web-search/tenant-config.ts`。

### T-4 管理台客户端配置

- 位置：新建 `admin-console/src/app/api/admin/mcp-servers/[id]/user-oauth/route.ts` 与测试；`mcp-servers.tsx` 在选中服务后增加用户委托配置表单。
- 改之前：只能 PUT 整份 `backendConfig`，无用户委托表。
- 改之后：读写 `mcp_user_oauth_clients`。secret 只写不读。

## 6. FR / NFR / AC

- **FR-1**：WHEN 已登录用户对已配置用户委托的服务发起授权，THEN 服务端生成 S256 PKCE 与一次性 state，并 302 到服务方授权地址，回调地址为固定门户 URL。
  - AC-1.1 [pkce-s256-start]：`enterprise/apps/web-portal/src/app/api/me/oauth/__tests__/start-route.test.ts::testStartRedirectUsesS256AndFixedCallback` 断言跳转 URL 含 `code_challenge_method=S256`、`redirect_uri` 等于固定回调、不含 `code_verifier`。
  - AC-1.2 [pkce-token-exchange]：`enterprise/apps/gateway/internal/mcphost/user_oauth_flow_test.go::TestUserOAuthPKCERejectedWhenVerifierMismatches`，httptest 假 token 端点在 verifier 与 challenge 不匹配时换票失败。
- **FR-2**：WHEN 同一 state 第二次到达回调，或 state 已过期，THEN 拒绝且不写 grant。
  - AC-2.1 [state-replay]：`enterprise/apps/gateway/internal/mcphost/user_oauth_flow_test.go::TestUserOAuthStateReplayRejected`，同一 state 完成一次后再提交，断言失败且 grant 仍为一次写入。
  - AC-2.2 [state-replay-portal]：`enterprise/apps/web-portal/src/app/api/me/oauth/__tests__/callback-route.test.ts::testCallbackRejectsReplayedState` 第二次相同 state 返回 400 `oauth_state_invalid`。
- **FR-3**：WHEN 用户委托服务被调用，THEN 只注入当前业务用户自己的 access token。
  - AC-3.1 [token-isolation]：`enterprise/apps/gateway/internal/mcphost/user_delegation_test.go::TestUserDelegationDoesNotUseOtherUserToken`，A 有 grant、B 调用，断言上游未收到 A 的 token，且错误为需要授权。
  - AC-3.2 [static-vault-unchanged]：同文件 `TestNonDelegationStillUsesVaultBearer`，无客户端配置时仍调用现有 vault 解析。
- **FR-4**：WHEN 无业务用户，或该用户无有效授权，THEN 返回 `-32041` / `mcp:authorization_required`，且不借用他人或服务方令牌。
  - AC-4.1 [no-business-user]：`user_delegation_test.go::TestUserDelegationWithoutBusinessUserDoesNotBorrowToken`，PAT 且 `BusinessUserID` 空，断言不注入任何 grant token。
  - AC-4.2 [authz-error-shape]：`user_delegation_test.go::TestAuthorizationRequiredRPCShape`，断言 code `-32041`、message `mcp:authorization_required`、`data.authorize_url` 含 `/api/me/oauth/start?server=`。
- **FR-5**：WHEN 用户撤销授权，THEN 下一次调用返回需要授权。
  - AC-5.1 [revoke-immediate]：`user_delegation_test.go::TestRevokedGrantRequiresAuthorization`，先成功注入，撤销后再解析，断言需要授权。
  - AC-5.2 [portal-revoke]：`enterprise/apps/web-portal/src/app/api/me/oauth/__tests__/grants-route.test.ts::testRevokeRemovesGrantFromList` 撤销后列表不再包含该服务。
- **FR-6**：WHEN refresh token 失效，THEN 清掉该 grant 并返回需要授权。
  - AC-6.1 [refresh-fail]：`user_delegation_test.go::TestRefreshFailureClearsGrantAndRequiresAuthorization`，httptest token 端点对 refresh 返回 400，断言 grant 被清空且错误为需要授权。
- **FR-7**：WHEN 已登录用户打开我的授权页，THEN 只看到自己的服务与到期时间，并可撤销。
  - AC-7.1 [my-grants-page]：`enterprise/apps/web-portal/src/app/workspace/authorizations/__tests__/page.test.tsx::testAuthorizationsPageListsExpiryWithoutTokens` 渲染服务名与到期时间，页面文本不含 access token。
- **FR-8**：WHEN 管理台保存用户委托客户端，THEN GET 不返回 client secret。
  - AC-8.1 [admin-secret-hidden]：`enterprise/apps/admin-console/src/app/api/admin/mcp-servers/[id]/user-oauth/__tests__/route.test.ts::testGetDoesNotReturnClientSecret` PUT 后 GET 的 JSON 无 secret 字段且 `hasClientSecret` 为 true。
- **FR-9**：WHEN 落地用户委托存储，THEN PG 与 MySQL 同时具备三张新表且迁移清单同步。
  - AC-9.1 [schema-parity-user-oauth]：`enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates user oauth tables in both dialects` 断言双方言均有 `mcp_user_oauth_clients`、`mcp_user_oauth_grants`、`mcp_user_oauth_states`。

- **NFR-1**：错误文本、审计与日志不含 access token、refresh token、client secret、code verifier。
- **NFR-2**：不改 `ResolveBearer` 的匹配规则，不改 `ToolEgressModeFromEnv`。
- **NFR-3**：未配置用户委托客户端的服务，`attachSessionCredential` 行为与现在一致。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | pkce-s256-start | REQ | T-3 | enterprise/apps/web-portal/src/app/api/me/oauth/__tests__/start-route.test.ts::testStartRedirectUsesS256AndFixedCallback | 授权 URL 使用 S256 与固定回调 |
| AC-1.2 | pkce-token-exchange | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/user_oauth_flow_test.go::TestUserOAuthPKCERejectedWhenVerifierMismatches | 错误 verifier 不能换票 |
| AC-2.1 | state-replay | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/user_oauth_flow_test.go::TestUserOAuthStateReplayRejected | 重放 state 被拒 |
| AC-2.2 | state-replay-portal | REQ | T-3 | enterprise/apps/web-portal/src/app/api/me/oauth/__tests__/callback-route.test.ts::testCallbackRejectsReplayedState | 门户回调拒绝重放 |
| AC-3.1 | token-isolation | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/user_delegation_test.go::TestUserDelegationDoesNotUseOtherUserToken | A 的令牌不用于 B |
| AC-3.2 | static-vault-unchanged | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/user_delegation_test.go::TestNonDelegationStillUsesVaultBearer | 非委托服务仍走 vault |
| AC-4.1 | no-business-user | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/user_delegation_test.go::TestUserDelegationWithoutBusinessUserDoesNotBorrowToken | 无业务用户不借令牌 |
| AC-4.2 | authz-error-shape | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/user_delegation_test.go::TestAuthorizationRequiredRPCShape | 错误码与 authorize_url 形态固定 |
| AC-5.1 | revoke-immediate | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/user_delegation_test.go::TestRevokedGrantRequiresAuthorization | 撤销后下一次需要授权 |
| AC-5.2 | portal-revoke | REQ | T-3 | enterprise/apps/web-portal/src/app/api/me/oauth/__tests__/grants-route.test.ts::testRevokeRemovesGrantFromList | 撤销后列表不再包含该服务 |
| AC-6.1 | refresh-fail | REQ | T-2 | enterprise/apps/gateway/internal/mcphost/user_delegation_test.go::TestRefreshFailureClearsGrantAndRequiresAuthorization | 刷新失败清 grant 并需要授权 |
| AC-7.1 | my-grants-page | REQ | T-3 | enterprise/apps/web-portal/src/app/workspace/authorizations/__tests__/page.test.tsx::testAuthorizationsPageListsExpiryWithoutTokens | 页面展示服务与到期且无令牌 |
| AC-8.1 | admin-secret-hidden | REQ | T-4 | enterprise/apps/admin-console/src/app/api/admin/mcp-servers/[id]/user-oauth/__tests__/route.test.ts::testGetDoesNotReturnClientSecret | GET 不返回 client secret |
| AC-9.1 | schema-parity-user-oauth | REQ | T-1 | enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates user oauth tables in both dialects | 双方言均有三张用户委托表 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/mcphost/... ./internal/server/... -count=1 && go vet ./...
pnpm -C enterprise --filter @agenticx/db-schema test
pnpm -C enterprise --filter @agenticx/app-web-portal test
pnpm -C enterprise --filter @agenticx/app-web-portal typecheck
pnpm -C enterprise --filter @agenticx/app-admin-console test
pnpm -C enterprise --filter @agenticx/app-admin-console typecheck
```

运行前：工作目录为仓库根。Go 测试用内存 store 与 httptest 假授权服务。门户与管理台测试 mock 会话与数据库。不连接真实第三方授权服务。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/mcphost/... ./internal/server/... -count=1 && go vet ./... && cd ../../.. && pnpm -C enterprise --filter @agenticx/db-schema test && pnpm -C enterprise --filter @agenticx/app-web-portal test && pnpm -C enterprise --filter @agenticx/app-admin-console test`

## 8. 回滚方式

删除或停用 `mcp_user_oauth_clients` 中对应行后，该服务回到 vault/连接器原路径。代码回退本子规划对应提交。不改 AGW-22 开关。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/mcphost/**
enterprise/apps/gateway/internal/server/mcp_handlers.go
enterprise/packages/db-schema/**
enterprise/apps/web-portal/src/app/api/me/oauth/**
enterprise/apps/web-portal/src/app/workspace/authorizations/**
enterprise/apps/web-portal/src/lib/user-oauth.ts
enterprise/apps/web-portal/src/lib/user-oauth-store.ts
enterprise/apps/web-portal/src/lib/user-oauth*.ts
enterprise/apps/web-portal/src/components/settings/SettingsPanel.tsx
enterprise/apps/web-portal/messages/zh.json
enterprise/apps/web-portal/messages/en.json
enterprise/apps/web-portal/vitest.config.ts
enterprise/apps/admin-console/src/app/api/admin/mcp-servers/**
enterprise/apps/admin-console/src/app/admin/_sections/mcp-servers.tsx
.cursor/plans/2026-12-30-agw-26-user-delegation.plan.md
.cursor/plans/pending/2026-12-30-agw-26-user-delegation.plan.md
```

- 不得碰的文件或函数：`vault_resolve.go` 的 `ResolveBearer` 匹配与 vault HTTP 语义；`tool_egress.go` 的开关矩阵；`host.go` 的 `invokeTool` 内配额、策略、审计顺序；`agenticx/managed/credentials.py`；`desktop/**`；`agenticx/studio/server.py`；`agenticx/managed/mcp_session.py`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。

## 10. 观察到但未处理

- 桌面托管会话走 `SessionMcpPool.call`，JSON-RPC 失败时只回传异常类型名，看不到 `mcp:authorization_required` 与 `authorize_url`。主规划禁止本子规划改 `desktop/`，且 `mcp_session.py` 不在本期边界。桌面引导文案延期到后续单独改运行时错误透传。
- 门户聊天若经托管运行时调 MCP，同样受上一条限制；用户仍可从「我的授权」页主动完成授权。
- 未做真实第三方授权服务联调。
- 门户缺少 vitest JSX 配置，存量 `.tsx` 用例在 `jsx: preserve` 下无法解析。本期补了与管理台同构的 `vitest.config.ts`，否则「我的授权」页测试和完成判定中的门户测试无法执行。
