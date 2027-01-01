# PROD-05 自建授权服务走通用户委托全链

Planned-with: grok-4.7-xhigh
Suggested-Impl-Model: grok-4.7-xhigh
Plan-Kind: sub
Parent-Plan: 2027-01-01-enterprise-gateway-production-hardening
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/prod05-oauth-live`，提交 `a53dd8f03`，2027-01-01。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

用本仓验证目录里的自建授权服务，在隔离容器与真实门户、网关进程上走通用户委托全链：门户授权、回调换票、网关按业务用户注入、过期刷新、撤销失效；发现缺陷只做最小修复。

## 2. 根因与证据

对应主规划差距 **G-05**：用户委托未对真实授权服务实测。AGW-26 完成记录写明 httptest 替身通过，未做真实服务联调。主规划第 3.2 节写明不接真实第三方授权服务商（无可用应用凭据）；本包用自建真实授权服务验流程，真实服务商凭据到位后另行复跑。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 门户 start 生成 S256 PKCE 与一次性 state，回调地址只来自 `WEB_PORTAL_PUBLIC_BASE_URL` | `enterprise/apps/web-portal/src/lib/user-oauth.ts` `startUserOAuth`、`fixedCallbackUrl` | 11–18、33–65 |
| 门户 callback 先消费 state 再换票，令牌写入 grant | 同文件 `completeUserOAuth`；`user-oauth-store.ts` `consumeOauthState`、`saveUserGrant` | user-oauth 67–125；store 121–151、153–239 |
| 门户路由 `GET /api/me/oauth/start`、`GET /api/me/oauth/callback`、`GET /api/me/oauth/grants`、`POST /api/me/oauth/grants/revoke` | `enterprise/apps/web-portal/src/app/api/me/oauth/start/route.ts` 等 | start 6–27；callback 6–29 |
| 网关用户委托：有 active 客户端则只注入该业务用户 grant | `enterprise/apps/gateway/internal/mcphost/host.go` `attachSessionCredential`；`user_delegation.go` `attachUserGrant`、`refreshUserGrant` | host 532–540；delegation 119–152、154–229 |
| 业务用户：`BusinessUserID` 优先；否则非 PAT 且非 Agent 令牌时用 `UserID` | `user_delegation.go` `delegationBusinessUser` | 86–94 |
| 过期窗口：`expires_at` 非空且 `now >= expires_at-30s` 时 refresh | `user_delegation.go` `attachUserGrant` | 143–150 |
| 需要授权 JSON-RPC：code `-32041`，message `mcp:authorization_required` | `protocol.go` `authorizationRequiredRPC` | 67–78 |
| 管理台写入客户端配置，secret 经 `encryptProviderApiKey` 落库 | `admin-console/.../user-oauth/route.ts` PUT；`admin-console/src/lib/user-oauth-clients.ts` `upsertUserOauthClient` | route 21–52；clients 59–72 |
| 信封算法：TS `encryptProviderApiKey` 与 Go `encryptSecretEnvelope` 同构，密钥 `AGX_PROVIDER_SECRET_KEY` | `packages/iam-core/src/provider-api-key-crypto.ts`；`mcphost/secret_envelope.go` | ts 17–25；go 42–69 |
| 门户登录：`POST /api/auth/login`，cookie `agenticx_access_token`；种子账号 `admin@agenticx.local`，密码来自 `AUTH_DEV_OWNER_PASSWORD` | `web-portal/src/app/api/auth/login/route.ts`；`db-schema/scripts/db-seed.mjs` | login 23–41；seed 7–18、67 |
| 门户 JWT 的 MCP 调用：未纳入能力包的服务沿用令牌 scopes；`mcp:*` 才覆盖 invoke。种子角色 `*` 展开后不含 `mcp:*` | `mcphost/scopes.go` `hasScope`；`host.go` `EffectiveScopes`；`iam-core/src/scope-registry.ts` `expandRoleScopes` | scopes 34–41；host 152–168；registry 34–37 |
| 网关验 JWT 只读环境变量 `AUTH_JWT_PUBLIC_KEY`（PEM 正文），不读 `*_FILE` | `gateway/internal/server/server.go` `getPublicKey` | 2058–2067 |
| 迁移末条 PG `0102_mcp_user_oauth` | `db-schema/src/__tests__/migration-inventory.test.ts` | 16–35 |
| ACC-02 示例 stdio echo 不能作为网关 remote-mcp 上游；本包用 HTTP echo 上游记录 Authorization | `docs/verification/2027-01-01-gateway-live-acceptance/fixtures/sample-echo/server.py` | 全文 |

## 3. In scope / Out of scope

### In scope

- 子规划本文件。
- 验证夹具：`docs/verification/2027-01-02-production-hardening/fixtures/oauth-provider/` 独立 Go 授权服务；同目录旁的 HTTP echo 上游，用来记录网关注入的 Bearer。
- 实机全链与验证记录 `docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md`。
- 仅当实机失败且根因落在下列路径时做最小修复并补回归测试：`enterprise/apps/gateway/internal/mcphost/**`、`enterprise/apps/web-portal/src/app/api/me/oauth/**`。
- 根因落在边界外（例如 `user-oauth-store.ts`、管理台、scope 注册表）时停下，把现象、证据和未修原因写入验证记录，不改那些文件。

### Out of scope

- 真实第三方授权服务商互通（无应用凭据）。
- 改 AGW-26 契约语义：state 一次性、回调固定地址、按业务用户注入、结构化需要授权。
- 改 vault 静态凭据、`ResolveBearer`、`ToolEgressModeFromEnv`、`invokeTool` 内配额/策略/审计顺序。
- 管理台界面、桌面端、MySQL 实机、生产部署。
- 主规划第 3.2 节其余非目标。

## 4. 契约引用

实现主规划 **C-01**（原文照抄）：

- 数据库容器端口段 156xx；运行时进程端口 181xx；Redis 容器端口 16379；OAuth 夹具端口 182xx。容器名统一前缀 `agw-prod`。
- 归属差距：G-01、G-02、G-03、G-04、G-05。回滚开关：无（验证环境约定）。

本包取值：PG 容器 `agw-prod-pg5` 宿主端口 `15655`；OAuth 夹具 `18201`；门户 `3105`；网关 `18085`；HTTP echo 上游 `18202`。

实现主规划 **C-03**（原文照抄）：

- 每包在 `docs/verification/2027-01-02-production-hardening/` 下留记录：环境、命令、退出码、关键输出、截图（如适用）。界面结论必须有同轮次截图；接口结果不能冒充界面结果。
- 归属差距：G-01、G-02、G-03、G-04、G-05。回滚开关：无。

沿用 AGW-26 已冻结行为，本包不改字段名：

- 固定回调 `{WEB_PORTAL_PUBLIC_BASE_URL}/api/me/oauth/callback`。
- start：`response_type=code`、`code_challenge_method=S256`、一次性 `state`。
- 同一 `state` 第二次到达回调：HTTP 400，`oauth_state_invalid`。
- 用户委托调用只注入当前业务用户 access token。
- 未授权 / 撤销 / 刷新失败：JSON-RPC `-32041` / `mcp:authorization_required`，`data.reason` 为 `no_business_user|not_granted|revoked|refresh_failed`。
- 列表与撤销接口不返回 `access_token`、`refresh_token`、`client_secret`、`code_verifier`。

### 关键决策与不变量

- 授权服务夹具用 Go 标准库，进程监听 `127.0.0.1:18201`。登录态简化为固定账号加同意按钮的 HTML 表单。token 端点严格校验 PKCE S256、授权码一次性、client 凭据。refresh 轮换 refresh token。提供 `/userinfo`。提供可构造掉链子行为：授权码重放、错误 verifier、refresh 失效。
- 客户端密钥与测试口令只放本机临时目录，验证记录只写指纹（SHA-256 前 12 位十六进制）。
- 门户开发服务用 `pnpm --filter @agenticx/app-web-portal exec next dev --port 3105`，环境变量 `WEB_PORTAL_PUBLIC_BASE_URL=http://127.0.0.1:3105`。
- 网关：`GATEWAY_HTTP_ADDR=127.0.0.1:18085`，`GATEWAY_MCP_HOSTING=on`，`GATEWAY_PORTAL_PUBLIC_BASE_URL=http://127.0.0.1:3105`，`AUTH_JWT_PUBLIC_KEY` 为与门户相同的 SPKI PEM 正文。
- 网关调用使用门户登录得到的 access token（业务用户 = JWT `UserID`）。为让 JWT 通过 MCP invoke 检查，夹具把示例服务纳入能力包并按 `user:<userId>` 分配给两名测试用户。不把 PAT 当作本包主路径，因为 PAT 在 `BusinessUserID` 为空时按契约返回需要授权。
- 示例工具走 `backend_type=openapi`，`backend_config.base_url=http://127.0.0.1:18202`，上游校验 Bearer 并记录最近一次令牌指纹。
- 本机访问 `127.0.0.1` 的 curl 一律加 `--noproxy '*'`。

## 5. 改动清单

### T-1 自建授权服务夹具

- 位置：新建 `docs/verification/2027-01-02-production-hardening/fixtures/oauth-provider/main.go` 与同目录 `go.mod`（module 名 `oauthfixture`，Go 1.22+，无第三方依赖）。
- 改之前：无此目录。
- 改之后：单进程提供下列端点。
  - `GET /authorize`：校验 `response_type=code`、`client_id`、`redirect_uri`、`state`、`code_challenge`、`code_challenge_method=S256`。缺项或 method 不是 S256 返回 400。通过后返回 HTML：固定账号展示、同意按钮。表单 `POST /authorize` 隐藏字段带回上述参数。
  - `POST /authorize`：账号必须等于环境变量 `OAUTH_FIXTURE_USER`（缺省 `fixture-user`）。同意后生成一次性 code，302 到 `redirect_uri?code=&state=`。`redirect_uri` 必须精确等于启动参数登记的回调。
  - `POST /token`：`application/x-www-form-urlencoded`。
    - `grant_type=authorization_code`：校验 client_id、client_secret（若启动时配置了 secret）、redirect_uri、code 未使用、未过期、`BASE64URL(SHA256(code_verifier))` 等于登记的 challenge。成功返回 `access_token`、`refresh_token`、`expires_in`、`token_type=Bearer`、`scope`。code 立即作废。
    - `grant_type=refresh_token`：校验 client 与 refresh 仍有效且未列入吊销。成功则作废旧 refresh、签发新 access 与新 refresh（轮换）。
  - `GET /userinfo`：`Authorization: Bearer` 有效则返回 `sub`。
  - `GET /healthz`：正文 `ok`。
  - `GET /debug/events`：返回最近 token 请求摘要（grant_type、是否带 verifier、结果），不含令牌明文。
  - `POST /debug/revoke-refresh`：把当前全部 refresh 标失效，供构造刷新失败。
  - 环境变量 `OAUTH_ACCESS_TTL_SECONDS` 控制 access 寿命，实机刷新步骤把它设为短于 35 秒，使网关 30 秒窗口触发 refresh。
  - `POST /token` 在 `code` 已使用时返回 400 `invalid_grant`（授权码重放）。错误 verifier 返回 400 `invalid_grant`。

### T-2 HTTP echo 上游夹具

- 位置：新建 `docs/verification/2027-01-02-production-hardening/fixtures/oauth-echo/main.go` 与 `go.mod`。
- 改之前：无。
- 改之后：监听 `127.0.0.1:18202`。`GET /echo` 与 `POST /echo`：无有效 Bearer 返回 401；有效则把 Authorization 的 SHA-256 前 12 位记入内存，响应 JSON `{"echo":"<query 或 body 摘要>","token_fp":"<12 hex>"}`。`GET /debug/last-token-fp` 返回最近一次指纹。`GET /healthz` 返回 `ok`。授权服务在签发 access token 后，echo 夹具通过共享文件或启动参数拿到「当前有效 access token 集合」——实现上让 echo 夹具把收到的 Bearer 转到授权服务 `GET /userinfo` 校验，这样刷新后的新令牌自动生效、撤销后授权服务仍可能暂时承认未过期 access（撤销测的是网关 grant 状态，不是授权服务立刻作废 access）。echo 只记录指纹。

### T-3 实机全链

- 位置：不改产品代码。命令与断言写入验证记录。
- 改之前：无本包验证记录。
- 改之后：按第 7 节顺序执行。种子后插入第二用户（同租户同部门，独立邮箱与口令哈希）。直写库登记 `mcp_servers`（name=`oauth-echo`）、能力包成员 `mcp:<SERVER_ID 大写>`、对两名用户的 `user:<id>` 分配。客户端配置：优先走管理台 PUT；若本包不起管理台进程，则用与 `encryptProviderApiKey` 相同算法把 client_secret 写成 `agx:gcm1:` 信封后 INSERT `mcp_user_oauth_clients`。查询 grant 时断言 `token_cipher` 以 `agx:gcm1:` 开头且不含 access token 明文。

### T-4 缺陷最小修复

- 位置：`enterprise/apps/web-portal/src/app/api/me/oauth/callback/route.ts` 成功分支；回归测试 `callback-route.test.ts`。
- 改之前：`NextResponse.redirect(...)` 未传状态码，实机成功回调为 HTTP 307。
- 改之后：显式 `302`，与 AGW-26「302 到 `/workspace/authorizations?authorized=1`」一致。测试 `testCallbackSuccessRedirectsWith302` 断言 302 且 Location 含该路径。

### T-5 验证记录与清理

- 位置：`docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md`。
- 改之后：含拓扑、每步命令与状态码、逐项通过标准、夹具启动与清理、真实服务商未验声明。结束删除 `agw-prod-pg5` 与本包进程。记录与提交不含密钥值。

## 6. FR / NFR / AC

- **FR-1**：WHEN 已登录用户对已配置用户委托的服务访问 `/api/me/oauth/start`，THEN 302 到夹具授权页，查询参数含 S256 与固定回调。
  - AC-1.1 [start-redirect]：`manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md`，登录后 GET start，断言 302，Location 含 `code_challenge_method=S256` 与 `redirect_uri=http://127.0.0.1:3105/api/me/oauth/callback`。
- **FR-2**：WHEN 用户在夹具同意页提交，THEN 门户 callback 换票成功，`mcp_user_oauth_grants` 出现该用户 active 行且 `token_cipher` 为信封密文。
  - AC-2.1 [callback-grant]：同一验证记录，同意后 callback 最终落到授权成功页或 302，SQL 查到 active grant，密文前缀 `agx:gcm1:`。
- **FR-3**：WHEN 已授权用户用门户 JWT 经网关调用示例工具，THEN 上游收到该用户 access token（记录指纹），响应含 echo 内容。
  - AC-3.1 [inject-user-token]：同一验证记录，`tools/call` 成功，echo 夹具 `last-token-fp` 与 grant 解密后 access token 指纹一致。
- **FR-4**：WHEN 另一名未授权用户调用同一工具，THEN 返回需要授权，且 echo 夹具没有收到该用户令牌。
  - AC-4.1 [isolate-user]：同一验证记录，第二用户 `tools/call` 正文含 `mcp:authorization_required` 与 `not_granted`，echo 指纹仍是第一用户。
- **FR-5**：WHEN access token 进入过期窗口，THEN 网关向夹具 refresh，随后调用使用新令牌。
  - AC-5.1 [refresh]：同一验证记录，短 TTL 后再次 `tools/call` 成功，夹具 `/debug/events` 出现 `refresh_token`，echo 指纹变为新令牌指纹。
- **FR-6**：WHEN 用户撤销授权后再调用，THEN 返回需要授权。
  - AC-6.1 [revoke]：同一验证记录，`POST /api/me/oauth/grants/revoke` 后 `tools/call` 含 `mcp:authorization_required`。
- **FR-7**：WHEN 同一 state 第二次到达门户 callback，THEN 拒绝。
  - AC-7.1 [state-replay]：同一验证记录，重放 callback HTTP 400，正文 `oauth_state_invalid`。
- **FR-8**：WHEN 夹具收到已使用授权码或错误 verifier，THEN token 端点拒绝。
  - AC-8.1 [fixture-negative]：同一验证记录，对夹具 `POST /token` 重放 code 与错误 verifier 均 HTTP 400。
- **FR-9**：WHEN 本包结束，THEN 既有 mcphost 测试与门户 oauth 路由测试仍通过。
  - AC-9.1 [mcphost-test]：`enterprise/apps/gateway/internal/mcphost/user_delegation_test.go::TestUserDelegationDoesNotUseOtherUserToken` 所在包 `go test ./internal/mcphost/... -count=1` 与 `go vet ./internal/mcphost/...` 退出码 0。
  - AC-9.2 [portal-oauth-test]：`enterprise/apps/web-portal/src/app/api/me/oauth/__tests__/callback-route.test.ts::testCallbackRejectsReplayedState` 所在目录 vitest 退出码 0。
- **FR-10**：WHEN echo 上游收到带有效 Bearer 的请求，THEN 记录令牌指纹并返回 echo 正文；无 Bearer 返回 401。
  - AC-10.1 [echo-bearer]：`manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md`，无 Authorization 的 `/echo` 为 401，带夹具签发的 Bearer 为 200 且 `token_fp` 长度为 12。
- **FR-11**：WHEN 实机步骤结束，THEN 验证记录含拓扑、命令、状态码、通过标准、清理方法和真实服务商未验声明，且本包容器与进程已拆除。
  - AC-11.1 [record-cleanup]：`manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md`，文件存在且含「真实第三方」未验声明；`docker ps` 无 `agw-prod-pg5`。

- **NFR-1**：验证记录、提交说明、夹具日志不含 client secret、access token、refresh token、code verifier 明文。
- **NFR-2**：不改 AGW-26 的 state 一次性、固定回调、按业务用户注入、结构化需要授权。
- **NFR-3**：真实第三方授权服务商未测，记录中单独声明，不得写成已通过。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | start-redirect | REQ | T-3 | `manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md` | start 302 且含 S256 与固定回调 |
| AC-2.1 | callback-grant | REQ | T-3 | `manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md` | grant 落库且密文非明文 |
| AC-3.1 | inject-user-token | REQ | T-3 | `manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md` | 上游收到该用户令牌指纹 |
| AC-4.1 | isolate-user | REQ | T-3 | `manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md` | 第二用户需要授权且上游未收到其令牌 |
| AC-5.1 | refresh | REQ | T-3 | `manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md` | 短 TTL 后 refresh 成功且新指纹生效 |
| AC-6.1 | revoke | REQ | T-3 | `manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md` | 撤销后需要授权 |
| AC-7.1 | state-replay | REQ | T-3 | `manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md` | 重放 callback 400 `oauth_state_invalid` |
| AC-8.1 | fixture-negative | REQ | T-1 | `manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md` | 授权码重放与错误 verifier 被夹具拒绝 |
| AC-9.1 | mcphost-test | REQ | T-4 | `enterprise/apps/gateway/internal/mcphost/user_delegation_test.go::TestUserDelegationDoesNotUseOtherUserToken` | 包测试与 vet 退出码 0 |
| AC-9.2 | portal-oauth-test | REQ | T-4 | `enterprise/apps/web-portal/src/app/api/me/oauth/__tests__/callback-route.test.ts::testCallbackRejectsReplayedState` | 门户 oauth 路由 vitest 退出码 0 |
| AC-10.1 | echo-bearer | REQ | T-2 | `manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md` | 无 Bearer 为 401，有效 Bearer 返回 12 位指纹 |
| AC-11.1 | record-cleanup | REQ | T-5 | `manual:docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md` | 记录齐全且容器已删除 |

## 7. 测试命令

工作目录为仓库根 `/Users/damon/myWork/agx-prod5-oauth`。本机 curl 加 `--noproxy '*'`。依赖：Docker 可用；本 worktree 若无 `enterprise/node_modules` 则先 `pnpm -C enterprise install`。

```bash
# 单元与静态检查
cd enterprise/apps/gateway && go test ./internal/mcphost/... -count=1 && go vet ./internal/mcphost/...
cd /Users/damon/myWork/agx-prod5-oauth && pnpm -C enterprise --filter @agenticx/app-web-portal exec vitest run src/app/api/me/oauth

# 夹具
cd docs/verification/2027-01-02-production-hardening/fixtures/oauth-provider && go run .
cd docs/verification/2027-01-02-production-hardening/fixtures/oauth-echo && go run .

# 数据库
docker run -d --name agw-prod-pg5 -e POSTGRES_PASSWORD=postgres -e POSTGRES_USER=postgres -e POSTGRES_DB=agenticx -p 15655:5432 postgres:16
```

实机步骤的完整命令、环境变量与断言写在验证记录里，包括：迁移、种子、第二用户、JWT 密钥、门户 3105、网关 18085、登录、配置客户端、start、同意、callback、SQL 查 grant、网关 tools/call、第二用户隔离、refresh、revoke、state 重放、夹具负例、清理。

### 7.1 完成判定

- 判定命令：`cd /Users/damon/myWork/agx-prod5-oauth/enterprise/apps/gateway && go test ./internal/mcphost/... -count=1 && go vet ./internal/mcphost/... && cd /Users/damon/myWork/agx-prod5-oauth && pnpm -C enterprise --filter @agenticx/app-web-portal exec vitest run src/app/api/me/oauth && test -f docs/verification/2027-01-02-production-hardening/prod-05-oauth-live.md`

## 8. 回滚方式

删除本包提交即可。验证容器与进程按记录中的清理命令拆除。停用 `mcp_user_oauth_clients` 对应行后，该服务回到非用户委托路径。不改 AGW-22 开关。

## 9. 越界边界（no-scope-creep）

```text
docs/verification/**
enterprise/apps/gateway/internal/mcphost/**
enterprise/apps/web-portal/src/app/api/me/oauth/**
enterprise/apps/web-portal/src/lib/user-oauth-store.ts
.cursor/plans/2027-01-01-prod-05-oauth-live.plan.md
.cursor/plans/pending/2027-01-01-prod-05-oauth-live.plan.md
```

例外记录：验收时主代理修复 `consumeOauthState` 先读后写竞态（条件更新原子消费，提交 `53461bf7d`），此文件原列「不得碰」，本次为记录在案的例外，见 PROD-05 验证记录。

- 不得碰的文件或函数：`user-oauth.ts`、`user-oauth-store.ts`、管理台 `user-oauth` 路由与页面、`vault_resolve.go` 的 `ResolveBearer`、`tool_egress.go` 的开关矩阵、`host.go` 的 `invokeTool` 内配额策略审计顺序、`desktop/**`、`enterprise/apps/admin-console/**`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。
