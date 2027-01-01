# PROD-05 自建授权服务用户委托全链验证记录

- 核对日期：2027-01-01 15:06 +0800
- 工作区：`/Users/damon/myWork/agx-prod5-oauth`
- 分支：`feat/prod05-oauth-live`
- 基线提交：`a53dd8f03e4d75ec4b5ef6f3f31130d98b5f9c54`
- 缺陷修复提交：`b0075d385f0d70fb00b7b27a63a62c480cd6e087`
- 子规划：`.cursor/plans/2027-01-01-prod-05-oauth-live.plan.md`

判定：自建授权服务全链通过。真实第三方授权服务商互通未跑，原因是无应用凭据。

## 1. 环境

| 项 | 实测值 |
| --- | --- |
| 主机 | darwin 24.6.0 |
| Go | go1.26.1 darwin/arm64 |
| Node | v25.8.0 |
| pnpm | 10.33.2 |
| Docker Engine | 可用 |
| PostgreSQL 镜像 | `postgres:16`，Id `sha256:1f0a7ec61eae4d7253841c565818342b6b7c181f3336b66f4cf77de0bf52e0a7`，本机已有该 tag，未重新拉取 |
| PG 容器 | `agw-prod-pg5`，宿主端口 `15655`，库 `agenticx` |
| 授权夹具 | `127.0.0.1:18201` |
| echo 上游 | `127.0.0.1:18202` |
| 门户 | `3105` |
| 网关 | `127.0.0.1:18085` |
| 客户端 | `client_id=prod05-client`，secret 只存在 `/tmp/agx-prod5/secrets/`，指纹 `c9c228b77262` |
| 种子租户 / 部门 / 用户 A | `01J00000000000000000000001` / `01J00000000000000000000003` / `01J00000000000000000000004`（`admin@agenticx.local`） |
| 用户 B | `01P05SERB00000000000000001`（`userb@agenticx.local`） |
| MCP 服务 | id `01P05ECHSRV000000000000001`，name `oauth-echo`，`backend_type=openapi` |

本机 HTTP 代理会干扰 loopback。curl 一律 `--noproxy '*'`。门户与网关进程设置了 `NO_PROXY=127.0.0.1,localhost`。门户 JWT 私钥必须是 PKCS#8（`BEGIN PRIVATE KEY`）；OpenSSL `genrsa` 默认 PKCS#1 会导致登录接口把签发失败映射成 401。

开发态登录：`POST /api/auth/login`，口令来自环境变量 `AUTH_DEV_OWNER_PASSWORD`（本轮与种子默认一致）。记录不写口令值。

能力包分配键按网关 `baseAssignmentKeys` 使用裸用户 id，不是 `user:<id>`。第一次误写成 `user:<id>` 时，网关返回 HTTP 403 `mcp:capability_revoked`，纠正后通过。这是夹具写库口径，不是产品契约变更。

## 2. 拓扑

```mermaid
flowchart LR
  browser["验证脚本 / 浏览器等价 HTTP"]
  portal["门户 :3105"]
  oauth["授权夹具 :18201"]
  gw["网关 :18085"]
  echo["echo 上游 :18202"]
  pg["agw-prod-pg5 :15655"]
  browser -->|"登录 / start / callback / revoke"| portal
  portal -->|"302 authorize"| oauth
  oauth -->|"302 固定回调"| portal
  portal -->|"换票"| oauth
  portal --> pg
  browser -->|"JWT + tools/call"| gw
  gw -->|"按用户注入 Bearer"| echo
  echo -->|"userinfo"| oauth
  gw --> pg
```

## 3. 夹具启动与清理

启动（密钥从临时文件读入环境，不写进本记录）：

```bash
# 授权夹具
OAUTH_CLIENT_SECRET=... OAUTH_ACCESS_TTL_SECONDS=45 \
OAUTH_REDIRECT_URI=http://127.0.0.1:3105/api/me/oauth/callback \
go run docs/verification/2027-01-02-production-hardening/fixtures/oauth-provider

# echo 上游
go run docs/verification/2027-01-02-production-hardening/fixtures/oauth-echo
```

健康检查：`GET http://127.0.0.1:18201/healthz` 与 `:18202/healthz` 均为 HTTP 200，正文 `ok`。

清理：

```bash
# 结束本包进程后
docker rm -f agw-prod-pg5
```

本记录落盘后执行上述清理，结果写在第 8 节。

## 4. 逐条命令与结果

迁移与种子：

```bash
docker run -d --name agw-prod-pg5 -e POSTGRES_PASSWORD=postgres -e POSTGRES_USER=postgres -e POSTGRES_DB=agenticx -p 15655:5432 postgres:16
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:15655/agenticx DATABASE_DIALECT=postgresql \
  pnpm -C enterprise --filter @agenticx/db-schema db:migrate
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:15655/agenticx DATABASE_DIALECT=postgresql \
  pnpm -C enterprise --filter @agenticx/db-schema db:seed
```

- migrate 退出码 0，`drizzle.__drizzle_migrations` 计数 102
- seed 退出码 0
- `mcp_user_oauth_clients` / `grants` / `states` 三表存在

客户端配置直写库：`client_secret_cipher` 前缀 `agx:gcm1:`，长度 92。查询结果不含 secret 明文。

门户与网关：

- 门户 `next dev --port 3105`，`WEB_PORTAL_PUBLIC_BASE_URL=http://127.0.0.1:3105`
- 网关工作目录 `enterprise/apps/gateway`，`GATEWAY_HTTP_ADDR=127.0.0.1:18085`，`GATEWAY_MCP_HOSTING=on`
- `GET /healthz` HTTP 200，`GET /readyz` HTTP 200，`database.status=ok`，`dialect=postgresql`

### 4.1 夹具负例

| 步骤 | 结果 |
| --- | --- |
| `GET /authorize` 且 `code_challenge_method=plain` | HTTP 400，`code_challenge_method must be S256` |
| 同意后错误 verifier 换票 | HTTP 400，`{"error":"invalid_grant"}` |
| 授权码重放 | HTTP 400，`{"error":"invalid_grant"}` |
| 正确 PKCE 换票 | HTTP 200，返回 access/refresh，`expires_in=45` |
| echo 无 Bearer | HTTP 401 |
| echo 带夹具 access token | HTTP 200，`token_fp` 长度 12 |

### 4.2 门户授权全链（用户 A）

| 步骤 | 状态码 / 关键返回 |
| --- | --- |
| `POST /api/auth/login` | 200，`code=00000`，写入 `agenticx_access_token` |
| `GET /api/me/oauth/start?server=oauth-echo` | 302，Location 主机 `127.0.0.1:18201`，含 `code_challenge_method=S256`，`redirect_uri=http://127.0.0.1:3105/api/me/oauth/callback` |
| `GET` 夹具同意页 | 200，HTML 含「同意授权」 |
| `POST` 夹具同意 | 302 到固定回调，查询含 `code` 与 `state` |
| `GET /api/me/oauth/callback`（修复前） | 307，Location `/workspace/authorizations?authorized=1` |
| `GET /api/me/oauth/callback`（修复后复跑） | 302，Location 同上 |
| SQL `mcp_user_oauth_grants` | `status=active`，`token_cipher` 前缀 `agx:gcm1:`，长度 300，`expires_at` 非空；`token_cipher LIKE '%access_token%'` 计数 0 |
| `GET /api/me/oauth/grants` | 200，列出 `oauth-echo` 与到期时间，正文无 token 字段 |
| 同一 callback URL 再请求 | 400，`{"error":"oauth_state_invalid"}` |

成功回调 Location 主机在本轮实测为 `localhost:3105`。原因是 Next `request.url` 使用了该 Host。OAuth `redirect_uri` 仍是固定的 `127.0.0.1:3105` 回调，契约要求的固定回调成立。

解密 grant 信封后 JSON 键为 `access_token`、`refresh_token`、`token_type`。access token 指纹 `e4f2c6d20fca`。

### 4.3 网关按用户注入

用户 A JWT 调用 `POST /mcp/oauth-echo/streamable-http` `tools/call` `echo`：

- HTTP 200
- JSON-RPC result 文本含 `prod05-user-a` 或后续探针
- echo `token_fp=e4f2c6d20fca`，与 grant 解密指纹一致

用户 B 未授权调用同一工具：

- HTTP 200
- JSON-RPC error `code=-32041`，`message=mcp:authorization_required`，`data.reason=not_granted`，`data.authorize_url` 含 `/api/me/oauth/start?server=oauth-echo`
- echo hits 仍为用户 A 调用后的值，指纹未变成用户 B 的令牌

### 4.4 过期刷新

夹具 access TTL 45 秒。授权后等待 20 秒，进入网关 `expires_at-30s` 窗口，用户 A 再次 `tools/call`：

- HTTP 200，echo 正文含 `prod05-user-a-refresh`
- 夹具 `/debug/events` 出现 `grant_type=refresh_token` 且 `result=ok`
- echo 指纹由刷新前值变为新值（本轮 `139d20baf79a` → `7bbbcd975ecd`）

随后构造 refresh 失效：`POST /debug/revoke-refresh`，并把 grant `expires_at` 更新为过去时间，再调用：

- JSON-RPC `-32041` / `mcp:authorization_required` / `reason=refresh_failed`
- grant 行 `status=revoked`，`token_cipher` 长度 0
- 夹具记录到一次失败的 `refresh_token`

### 4.5 撤销

在刷新成功样本上：`POST /api/me/oauth/grants/revoke` 正文 `{"server":"oauth-echo"}` HTTP 200。再次 `tools/call` 返回 `-32041`，`reason=revoked`。SQL：`status=revoked`，密文长度 0，`revoked_at` 非空。

## 5. 通过标准核对

| AC | 标准 | 结果 |
| --- | --- | --- |
| AC-1.1 | start 302，S256，固定回调 | 通过 |
| AC-2.1 | callback 换票，grant 密文落库 | 通过 |
| AC-3.1 | 网关注入用户 A 令牌，上游指纹一致 | 通过 |
| AC-4.1 | 用户 B 需要授权，上游未收到其令牌 | 通过 |
| AC-5.1 | 短 TTL 后 refresh，新指纹生效 | 通过 |
| AC-6.1 | 撤销后需要授权 | 通过 |
| AC-7.1 | state 重放 400 `oauth_state_invalid` | 通过 |
| AC-8.1 | 夹具拒绝授权码重放与错误 verifier | 通过 |
| AC-9.1 | `go test ./internal/mcphost/... -count=1` 与 vet 退出码 0 | 通过 |
| AC-9.2 | 门户 oauth 路由 vitest 退出码 0 | 通过（修复后 3 files / 4 tests） |
| AC-10.1 | echo 无 Bearer 401，有效 Bearer 200 | 通过 |
| AC-11.1 | 本记录齐全；清理后无 `agw-prod-pg5` | 见第 8 节 |

回归命令实测：

```bash
cd enterprise/apps/gateway && go test ./internal/mcphost/... -count=1 && go vet ./internal/mcphost/...
# ok  github.com/agenticx/enterprise/gateway/internal/mcphost
pnpm -C enterprise --filter @agenticx/app-web-portal exec vitest run src/app/api/me/oauth
# Test Files  3 passed; Tests  4 passed
```

## 6. 发现的问题与修复

1. **门户 callback 成功跳转状态码**：修复前 `NextResponse.redirect` 默认 307。AGW-26 写明 302。已在 `callback/route.ts` 显式传 302，并加 `testCallbackSuccessRedirectsWith302`。修复后实机复跑 callback 为 302。
2. **未改契约语义**：state 一次性、固定回调、按业务用户注入、结构化需要授权均按实测成立。

观察到但未改（边界外或非本包契约）：

- `user-oauth-store.ts` 的 `consumeOauthState` 先读后写，UPDATE 未带 `consumed_at IS NULL`。串行重放已被拒绝；并行双请求的窗口本轮未作为通过条件。该文件不在本包越界边界内，未改。
- 门户成功页 Location 主机跟随请求 Host（本轮出现 `localhost`）。固定 OAuth 回调地址仍来自 `WEB_PORTAL_PUBLIC_BASE_URL`。

## 7. 未验项

- **真实第三方授权服务商互通未验证。** 本轮没有可用的第三方应用凭据，没有对任何外部授权、换票、刷新或 userinfo 端点发过请求。不得把本记录写成真实第三方已通过。
- 凭据到位后的复跑路径：在管理台或库中把该 MCP 服务的 `authorization_endpoint` / `token_endpoint` / `client_id` / 加密后的 `client_secret` 换成该服务商登记值；门户 `WEB_PORTAL_PUBLIC_BASE_URL` 与服务商登记的回调保持 `{base}/api/me/oauth/callback`；用真实用户走 start → 服务商登录同意 → callback；再按本记录第 4.3–4.5 节用该用户 JWT 调网关、换用户隔离、等待过期刷新、撤销、state 重放。夹具负例改为对该服务商 token 端点做同等拒绝观察，若服务商不暴露同等调试接口则只保留门户与网关侧断言。
- 未起管理台进程；客户端配置走直写库加同一套 `agx:gcm1:` 信封。管理台 GET 不回 secret 仍由既有单测覆盖，本轮未做管理台浏览器点选。
- 未跑 MySQL。
- 未做浏览器截图；本包结论来自 HTTP 与 SQL，不把接口结果写成界面点选结果。
- 未验证 PAT / Agent 令牌路径。本包主路径是门户 JWT，业务用户取 `UserID`。

## 8. 清理结果

2027-01-01 15:06 +0800 之后执行：结束 18201 / 18202 / 18085 / 3105 监听进程；`docker rm -f agw-prod-pg5` 退出码 0。复查上述端口无监听，`docker ps -a --filter name=agw-prod-pg5` 无行。临时密钥目录已删除。镜像 `postgres:16` 保留。
