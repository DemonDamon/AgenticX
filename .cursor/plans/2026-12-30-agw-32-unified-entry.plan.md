# AGW-32 Agent 统一入口：/ma/v1 经网关反向代理

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw32-unified-entry`，提交 `d5ddf23de`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

公网 `/ma/v1` 先进入 Go 网关：用既有 PAT 认证和 scopes 判权，按用户、Agent、部门做并发与每分钟上限，再按路径表转发到运行时或管理台；SSE 不缓冲、续流头原样传递；入口配置可切回直连，已建连接不因切换被掐断。

## 2. 根因与证据

对应主规划 AGW-32 与证据 E-09。主规划原文：`/ma/v1` 由 `enterprise/deploy/nginx/includes/portal-locations.conf` 直接分流到管理台和运行时，不经过 Go 网关。`agent-runtime` 固定单副本，状态机和广播在进程内。主规划 D-3：`/ma/v1` 入口由 Go 网关反向代理，保留直连回退。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| Worker 长轮询走运行时，必须写在控制面正则之前 | `enterprise/deploy/nginx/includes/portal-locations.conf` `location ~ ^/ma/v1/environments/[^/]+/work/` | 67 至 80 |
| 控制面七类资源改写到管理台 `/api/ma/v1/` | 同文件 `location ~ ^/ma/v1/(agents\|environments\|vaults\|memory_stores\|schedules\|channels\|webhooks)` | 82 至 92 |
| 其余 `/ma/v1/` 直连运行时，SSE 关缓冲，超时 3600s，正文上限 20m | 同文件 `location /ma/v1/` | 94 至 113 |
| 网关 `Router` 未注册 `/ma/v1` | `enterprise/apps/gateway/internal/server/server.go` `Router` | 774 至 831 |
| 入口认证：PAT 前缀否则 Agent 令牌否则门户 JWT | 同文件 `identityFromRequest` | 1881 至 1926 |
| 全局请求超时默认 10 分钟 | `enterprise/apps/gateway/internal/server/request_timeout.go` `requestTimeoutFromEnv` | 31 至 51 |
| 超时中间件包住全部路由 | `server.go` `Router` `r.Use(requestTimeout(...))` | 779 |
| 运行时会话路由前缀 `/ma/v1`，流式读 `Last-Event-ID` | `agenticx/managed/host/routes.py` `build_session_router`、`stream_events` | 124 至 126、221 至 249 |
| 续流游标取 `after_seq` 与 `Last-Event-ID` 的较大整数 | 同文件 `_stream_cursor` | 30 至 39 |
| Worker 路由同前缀，scope `ma:worker` | `agenticx/managed/host/worker_routes.py` `build_worker_router` | 78 至 91、93 |
| 管理台公共 API 只接受 `agx-pat-`，`ma:admin` 覆盖单项 scope | `enterprise/apps/admin-console/src/lib/ma/pat-auth.ts` `requireMaPat`、`patHasMaScope` | 14 至 16、25 至 42 |
| 管理台内部接口 `/api/internal/ma/*` 不挂在公共 `/ma/v1` | `enterprise/apps/admin-console/src/app/api/internal/ma/` | 目录 |
| 运行时用管理台内省 PAT，不接受门户 JWT | `enterprise/apps/agent-runtime/ma_agent_runtime/app.py` `PatIntrospectionAuthenticator` | 102 至 106 |
| 运行时固定单副本 | `enterprise/apps/agent-runtime/README.md` 「单副本」 | 128 至 130 |
| 配额规则含用户、部门、Agent 的 `rpm` 与 `maxConcurrency` | `enterprise/apps/gateway/internal/quota/tracker.go` `Rule`、`Config.Users/Departments/Agents` | 27 至 51 |
| `CheckRequest` 会走月度 token 与预算，不能直接套到 `/ma/v1` | `enterprise/apps/gateway/internal/quota/check_request.go` `CheckRequest` | 54 至 186 |
| `Tracker.rateLimiter` 未导出，server 包拿不到限流器 | `enterprise/apps/gateway/internal/quota/tracker.go` `rateLimiter` | 797 至 802 |
| 聊天入口用 `CheckRequest` 做 RPM/并发，结束时 `FinishReservation` + `ReleaseReservation` | `server.go` `runChatQuotaGate`；`quota/reservation_receipt.go` | 154 至 202；94 至 178 |
| 生产 compose 网关未配置运行时/管理台上游地址 | `enterprise/deploy/docker-compose/prod.yml` `gateway-a`/`gateway-b` environment | 31 至 48、60 至 77 |
| K8s 网关 Deployment 同样没有这两项 | `enterprise/deploy/gateway/deployment.yaml` env | 30 至 62 |
| 监听地址已有 `GATEWAY_HTTP_ADDR`，进程装配是单次 `ListenAndServe` | `enterprise/apps/gateway/internal/config/config.go` `Load`；`cmd/gateway/main.go` | 49 至 51；25 |
| 门户会话客户端带服务 PAT 与 `X-AgenticX-On-Behalf-Of`，流式 `Accept: text/event-stream` | `enterprise/apps/web-portal/src/lib/collab-room/ma-runtime-client.ts` `createMaSession`、`streamMaEvents` | 148 至 166、275 至 290 |
| Agent 令牌受众按路径：MCP 为 tool，其余为 model；运行时不认该令牌 | `enterprise/apps/gateway/internal/server/agent_token.go` `audienceForPath`、`identityFromAgentToken` | 107 至 121 |

## 3. In scope / Out of scope

### In scope

- 网关新增 `/ma/v1` 与 `/ma/v1/*` 反向代理：判权、限流、按路径表选上游、头与查询透传、SSE。
- `quota.Tracker.CheckMAProxyLimits`：只做用户、Agent、部门三档 RPM 与并发，不记月度 token、不预留预算。
- `/ma/v1` 使用独立超时 `GATEWAY_MA_PROXY_TIMEOUT`（默认 60m），不被全局 10 分钟 `GATEWAY_REQUEST_TIMEOUT` 切断。
- 上游地址：`GATEWAY_MA_RUNTIME_URL`、`GATEWAY_MA_ADMIN_URL`。空值时该组路由返回 503，不转发。
- `portal-locations.conf` 默认把 `/ma/v1` 指到网关；直连片段保留为可切回文件。
- compose / K8s 清单写入上游环境变量；部署说明写清切换步骤与「仅新连接生效」。
- 一致性路由扩展点：按 session id 选运行时上游；本期实现恒返回单一 `GATEWAY_MA_RUNTIME_URL`。

### Out of scope

- 运行时多副本、会话亲和落地、宣称 Agent 层高可用（主规划 C-01）。
- 改 `agent-runtime` 会话状态机与事件协议；改 `agenticx/managed/host/routes.py` 的 SSE 帧格式。
- 改管理台 `/api/ma/v1` 与 `/api/internal/ma` 的鉴权实现。
- 让门户 JWT、内部 Agent 令牌、外部签发令牌直接调用 `/ma/v1`（上游只认 PAT）。
- 按用途拆多个监听端口或副本组（主规划 FR-3）。本期不改 `cmd/gateway/main.go` 装配；已有 `GATEWAY_HTTP_ADDR` 仍可让另一进程听别的端口。
- 链式访问规则（AGW-21）、A2A 代理（AGW-31）。
- 把 `/api/internal/ma` 暴露到公网入口。
- 用 `CheckRequest` 给 `/ma/v1` 扣月度 token 或预算。

## 4. 契约引用

本能力不改 K-1 字段名。`/ma/v1` 代理在 PAT 校验成功后，用 `requestIdentity` 的 `TenantID`、`UserID`、`DepartmentID`、`APITokenID`、`Scopes` 做判权与限流。不把客户端自报的 `X-AgenticX-Session-Id` / Agent 头写成业务归因。

C-04：本能力改变公网入口路径。回滚开关是入口配置切回直连，加上网关侧 `GATEWAY_MA_PROXY=off`。不用 observe：半开代理无法同时服务同一条已建立的 SSE。未设置上游 URL 时该组路由关闭，与「乱转到错误主机」相对。

C-03：网关做 PAT 有效性与路径对应的 `ma:*` scope（`ma:admin` 视为覆盖）。资源级可见范围仍由运行时与管理台在收到原 PAT 后判定。有效权限仍是用户权限、Agent 权限、令牌范围的交集；本期不新增链式规则。

### 代理路径表

匹配顺序从上到下，先命中先生效。查询串原样附加到上游 URL。

| 入站路径 | 上游 | 上游路径 | 所需 scope（GET/HEAD 用 read，其余用 write；`ma:admin` 覆盖） |
| --- | --- | --- | --- |
| `/ma/v1/environments/{id}/work` 与 `/ma/v1/environments/{id}/work/*` | 运行时 `GATEWAY_MA_RUNTIME_URL` | 原路径 | `ma:worker` |
| `/ma/v1/work` 与 `/ma/v1/work/*` | 运行时 | 原路径 | `ma:worker` |
| `/ma/v1/agents` 与 `/ma/v1/agents/*` | 管理台 `GATEWAY_MA_ADMIN_URL` | `/api/ma/v1/agents` 及剩余后缀 | `ma:agents:read` / `ma:agents:write` |
| `/ma/v1/environments` 与 `/ma/v1/environments/*`（不含上面的 work） | 管理台 | `/api/ma/v1/environments` 及剩余后缀 | `ma:environments:read` / `write` |
| `/ma/v1/vaults` 与 `/ma/v1/vaults/*` | 管理台 | `/api/ma/v1/vaults` 及剩余后缀 | `ma:vaults:read` / `write` |
| `/ma/v1/memory_stores` 与 `/ma/v1/memory_stores/*` | 管理台 | `/api/ma/v1/memory_stores` 及剩余后缀 | `ma:memory:read` / `write` |
| `/ma/v1/schedules` 与 `/ma/v1/schedules/*` | 管理台 | `/api/ma/v1/schedules` 及剩余后缀 | `ma:schedules:read` / `write` |
| `/ma/v1/channels` 与 `/ma/v1/channels/*` | 管理台 | `/api/ma/v1/channels` 及剩余后缀 | `ma:channels:read` / `write` |
| `/ma/v1/webhooks` 与 `/ma/v1/webhooks/*` | 管理台 | `/api/ma/v1/webhooks` 及剩余后缀 | `ma:webhooks:read` / `write` |
| 其余 `/ma/v1` 与 `/ma/v1/*`（含 `/sessions`、`/health`、`/sessions/{id}/events/stream`） | 运行时 | 原路径 | `ma:sessions:read` / `write`；`/ma/v1/health` 仍要 PAT，scope 用 `ma:sessions:read` |

`{id}` 为不含 `/` 的一段。管理台改写规则：入站 `/ma/v1/` 之后的全部路径接到 `/api/ma/v1/` 之后。例：`/ma/v1/agents/A1/versions?x=1` → `{GATEWAY_MA_ADMIN_URL}/api/ma/v1/agents/A1/versions?x=1`。

### 鉴权在哪一层做

1. 网关：`identityFromRequest`。无 Bearer、校验失败 → 401。
2. 网关：凭证必须是 `agx-pat-` 且 `AuthViaPAT==true`。门户 JWT、内部 Agent 令牌、外部签发令牌 → 403，正文说明该入口只接受 API 令牌。原因：运行时与管理台只内省 PAT，把 JWT 转过去会变成上游 401，调用方无法区分。
3. 网关：`hasEffectiveScope` 检查上表 scope；`ma:admin` 通过任一 `/ma/v1` 路径的网关 scope 检查。不足 → 403。
4. 上游：继续用原 `Authorization` 做自己的 PAT 内省与资源判权。网关不替换、不剥掉该头。

`GATEWAY_MA_PROXY=off` 时，网关对 `/ma/v1` 返回 404，正文 `ma_proxy_disabled`。缺省（空或其它值）为开启。

### 限流维度

`CheckMAProxyLimits` 对下面三档**分别**检查；某一档在配额文件里没有对应规则，或规则的 `rpm`/`maxConcurrency` 为 0，则该档跳过。三档都通过才转发。超限 → 429，`Kind` 为 `rpm` 或 `concurrency`。存储失败 → 503。

| 档 | 规则来源 | RPM 键 | 并发键 |
| --- | --- | --- | --- |
| 用户 | `cfg.Users[identity.UserID]` | `rpm::ma::user::` + UserID | 与现有 `concurrencyKey` 相同算法，RateKey 用 `concurrency::ma::user::` + UserID |
| 部门 | `cfg.Departments[identity.DepartmentID]`，DepartmentID 为空则跳过 | `rpm::ma::dept::` + DeptID | `concurrency::ma::dept::` + DeptID |
| Agent | `cfg.Agents[agentID]`，agentID 为空则跳过 | `rpm::ma::agent::` + agentID | `concurrency::ma::agent::` + agentID |

Agent ID 取值顺序：路径 `/ma/v1/agents/{agentId}` 的 `{agentId}`；否则查询参数 `agent_id`；否则若 `Content-Type` 含 `application/json` 且正文不超过 1MiB，读取 JSON 对象字段 `agent_id`（读完后把正文放回 `r.Body`）。都没有则本请求不做 Agent 档。不查会话库。

并发槽在响应结束（含 SSE 断开）后 `ReleaseReservation`。SSE 占用并发直到流结束。

不把 PAT 规则、角色默认规则、月度 token、TPM、预算算进 `/ma/v1`。那些仍只作用于模型入口。

### SSE 处理

路径以 `/events/stream` 或 `/inbox/stream` 结尾，或请求头 `Accept` 含 `text/event-stream`，视为 SSE。

- `httputil.ReverseProxy.FlushInterval = -1`（每次写出立即 flush）。
- 不改写响应体字节。
- 请求 context 取消（客户端断开）必须取消上游请求。
- 请求头 `Last-Event-ID` 原样送到上游。
- 响应头 `Content-Type`、`Cache-Control`、`X-Accel-Buffering` 原样回给客户端。
- `/ma/v1` 不走全局 10 分钟超时；改用 `GATEWAY_MA_PROXY_TIMEOUT`，空或非法时 60m。SSE 与普通请求共用该超时。

### 请求头白名单（只转发这些，大小写不敏感）

`Authorization`、`Content-Type`、`Accept`、`Accept-Language`、`Last-Event-ID`、`Cache-Control`、`X-AgenticX-On-Behalf-Of`、`X-Request-Id`、`X-AgenticX-Trace-Id`、`X-AgenticX-Session-Id`。

不转发：`Cookie`、`Connection`、`Keep-Alive`、`Proxy-*`、`Upgrade`、`TE`、`Trailer`、`Transfer-Encoding`、`Host`（上游 Host 设为上游 URL 的 Host）。

查询参数全部转发，网关不增删。

### 响应头透传清单

`Content-Type`、`Content-Length`、`Cache-Control`、`X-Accel-Buffering`、`X-Request-Id`、`Retry-After`、`WWW-Authenticate`、`ETag`、`Last-Modified`。不透传 hop-by-hop 头。网关可另写自己的 `X-Request-Id`（若入站没有）。

### 请求体上限

`/ma/v1` 使用 `http.MaxBytesReader`，上限 20MiB，与现入口 `client_max_body_size 20m` 一致。超出 → 413。

### 上游地址与失败形态

| 条件 | HTTP | code / 正文要点 |
| --- | --- | --- |
| `GATEWAY_MA_PROXY=off` | 404 | `ma_proxy_disabled` |
| 该路径对应的上游 URL 为空 | 503 | `ma_upstream_unconfigured` |
| 上游 URL 不是 `http`/`https` 或无法解析 | 503 | `ma_upstream_invalid` |
| 拨号失败、连接被拒、上游无响应头 | 502 | `ma_upstream_unavailable` |
| 无凭证或 PAT 无效 | 401 | 与现网关一致 `invalid or missing bearer token` |
| 非 PAT 或 scope 不足 | 403 | `ma proxy requires api token` 或 `missing <scope> scope` |
| 限流 | 429 | 沿用 `writeQuotaError` |
| 正文超过 20MiB | 413 | `ma payload too large` |

禁止在 URL 为空时使用硬编码主机名转发。

### 一致性路由扩展点

```go
type MARuntimePicker interface {
    RuntimeBaseURL(sessionID string) string
}
```

`sessionID` 取自路径 `/ma/v1/sessions/{sessionID}` 与 `/ma/v1/sessions/{sessionID}/...`；没有则空串。本期实现 `singleRuntimePicker`：忽略 sessionID，返回 `GATEWAY_MA_RUNTIME_URL`。测试可注入假 picker，断言带 session 的请求把 sessionID 传给 picker。不实现多上游表。

### 入口切换与已建会话

默认：`portal-locations.conf` 里三条 `/ma/v1` location 全部 `proxy_pass http://gateway_backend`，保留 SSE 关缓冲与 3600s 超时；**删除**指向管理台的 `rewrite`（改写改由网关做）。

直连回退文件：`enterprise/deploy/nginx/includes/portal-locations-ma-direct.conf`，内容等于起草时三条直连 location（Worker → 运行时，控制面 rewrite 到管理台，其余 → 运行时）。

切换步骤（写入 `enterprise/deploy/README.md`）：

1. 切回直连：把 `portal-locations.conf` 中「MA 入口：网关」三段换成 `include /etc/nginx/includes/portal-locations-ma-direct.conf;`（或把 direct 文件内容贴回），然后对入口进程做 reload。
2. 再切回网关：恢复默认三段，reload。
3. 已建立的 TCP/SSE 在 reload 后继续走旧上游，直到该连接结束；只有 reload 之后的新连接走新配置。运行时会话状态不因入口切换而迁移。
4. 网关进程侧紧急关闭：设 `GATEWAY_MA_PROXY=off` 并重启网关。此时若入口仍指向网关，新请求得到 404；要恢复业务须同时把入口切回直连。

### 关键决策与不变量

- 路径分流规则与起草时入口配置一致，避免 Worker 长轮询误打到管理台。
- 网关先拒，上游再拒；网关放行不等于上游放行。
- 不改事件 JSON，不改 `id:`/`event:`/`data:` 帧。
- 单副本运行时；picker 只留接口。
- 测试上游一律 `httptest.Server`，不声称对接了真运行时。

## 5. 改动清单

### T-1 路径分类与 scope

- 位置：新建 `enterprise/apps/gateway/internal/server/ma_proxy.go`。锚点：尚无此文件。
- 改之前：网关没有 `/ma/v1` 分类函数。
- 改之后：
  - `classifyMAPath(path string) (upstreamKind, requiredScope string, adminRewrite bool)`，顺序与第 4 节路径表一致。
  - `maSessionID(path string) string` 抽出 session id。
  - `maAgentID(r *http.Request, body []byte) string` 按第 4 节顺序取值。
  - `maProxyEnabled()` 读 `GATEWAY_MA_PROXY`。
  - `maRuntimeURL()` / `maAdminURL()` 读环境变量并 `strings.TrimRight(..., "/")`。

### T-2 三档 RPM 与并发

- 位置：`enterprise/apps/gateway/internal/quota/check_request.go` 新增 `CheckMAProxyLimits`；`tracker.go` 如需导出给测试的构造保持现有 `NewTracker`/`NewTrackerWithRateLimiter`。
- 改之前：`rateLimiter` 未导出；`CheckRequest` 绑定 token/预算。
- 改之后：`func (t *Tracker) CheckMAProxyLimits(ctx context.Context, tenantID, userID, deptID, agentID string) CheckResult`。内部对用户、部门、Agent 三档分别 `AllowRPM` 与 `AcquireConcurrencyLease`。成功时 `Reservation` 带上已取得的 lease。失败时释放已取得的 lease。`t == nil` 时返回 Allowed true（与无配额文件时模型入口「no quota」同类：无限流配置则放行）。

### T-3 反向代理 handler 与路由注册

- 位置：`ma_proxy.go` 的 `handleMAProxy`；`server.go` `Router` 在 `s.registerConnectorRoutes(r)` 之后增加 `s.registerMAProxyRoutes(r)`；`Server` 增加 `maRuntimePicker MARuntimePicker`，`New` 里赋 `singleRuntimePicker{base: maRuntimeURL()}`。
- 改之前：`Router` 在 connector 之后直接 `return r`。
- 改之后：
  - `r.Handle("/ma/v1", ...)` 与 `r.Handle("/ma/v1/*", ...)` 指向 `handleMAProxy`。
  - handler 顺序：开关 → 认证 → PAT 类型 → scope → 读体（上限 20MiB）→ 分类 → 上游 URL → picker（仅运行时）→ 限流 → ReverseProxy。
  - Director：改 Scheme/Host/Path/RawQuery；按白名单重建 Header；`Host` 设为上游 Host。
  - `FlushInterval = -1`。
  - `ErrorHandler` 写 502 `ma_upstream_unavailable`。
  - `ModifyResponse` 删除不在透传清单中的响应头（保留清单内的）。
  - 函数返回前 `FinishReservation` + `ReleaseReservation`。
  - PAT 成功时若 `patVerifier != nil` 则 `NoteUsed`。

### T-4 `/ma/v1` 超时豁免

- 位置：`request_timeout.go` `requestTimeout`；`server.go` `Router` 传入的 timeout 中间件。
- 改之前：所有路径共用 `GATEWAY_REQUEST_TIMEOUT`（默认 10m）。
- 改之后：`requestTimeout` 若 `strings.HasPrefix(r.URL.Path, "/ma/v1")`，改用 `maProxyTimeoutFromEnv`（默认 60m），其它路径行为不变。`request_timeout_test.go` 现有用例路径不是 `/ma/v1`，断言保持。

### T-5 入口默认改指向网关并保留直连文件

- 位置：`enterprise/deploy/nginx/includes/portal-locations.conf` 第 62 至 113 行；新建 `portal-locations-ma-direct.conf`。
- 改之前：三条 location 直连运行时或管理台。
- 改之后：默认三段都 `proxy_pass http://gateway_backend`，SSE 段保持 `proxy_buffering off`、`proxy_read_timeout 3600s`、`client_max_body_size 20m`。文件头注释写明切回步骤。direct 文件保存旧三段，含 resolver 与 rewrite。

### T-6 部署清单与说明

- 位置：`enterprise/deploy/docker-compose/prod.yml` 与 `test.yml` 的 `gateway-a`（prod 还有 `gateway-b`）environment；`enterprise/deploy/gateway/deployment.yaml` env；`enterprise/deploy/README.md` 增加「Managed Agents 入口」小节。
- 改之前：网关环境没有 MA 上游变量。
- 改之后：
  - `GATEWAY_MA_RUNTIME_URL` 默认 `http://agent-runtime:8092`
  - `GATEWAY_MA_ADMIN_URL` 默认 `http://admin-console:3001`
  - `GATEWAY_MA_PROXY` 默认 `on`
  - `GATEWAY_MA_PROXY_TIMEOUT` 默认 `60m`
  - README 写路径表摘要、四个环境变量、直连切换步骤、仅新连接生效、单副本不宣称高可用。

### T-7 集成测试

- 位置：新建 `enterprise/apps/gateway/internal/server/ma_proxy_test.go`；`quota` 包新增 `ma_proxy_limits_test.go`。
- 改之前：无这些测试。
- 改之后：覆盖第 6 节全部 AC。PAT 用与 `desktop_audit_handlers_test.go` 相同的 stub driver 手法，按 token 返回不同 scopes。上游用 `httptest.Server`。SSE 测试用 `http.Flusher` 连续写三帧。

## 6. FR / NFR / AC

- **FR-1**：WHEN 持有合法 PAT 且 scope 足够的客户端请求 `/ma/v1` 下已分类路径，THEN 网关在判权与限流之后把方法、路径（管理台路径除外，管理台走改写后的 `/api/ma/v1/...`）、查询串和白名单请求头转到对应上游，并把上游状态码与透传清单内的响应头及正文返回客户端。
  - AC-1.1 [passthrough-runtime]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyPassesRuntimeRequest`，假运行时收到 `POST /ma/v1/sessions?x=1`，`Authorization` 与 `X-AgenticX-On-Behalf-Of` 与入站相同，响应正文原样回到客户端。
  - AC-1.2 [passthrough-admin]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyRewritesAdminPath`，`GET /ma/v1/agents/A1?limit=2` 到达假管理台时路径为 `/api/ma/v1/agents/A1` 且查询为 `limit=2`。
  - AC-1.3 [worker-not-admin]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxySendsWorkerPollToRuntime`，`POST /ma/v1/environments/E1/work/poll` 到达假运行时，假管理台调用次数为 0。
- **FR-2**：WHEN 请求是 SSE，THEN 上游每写出一帧客户端能在上游结束前读到；客户端取消后上游请求 context 结束；`Last-Event-ID` 原样到达上游；事件字节不被改写。
  - AC-2.1 [sse-flush]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxySSEFlushesEachFrame`，上游写三帧且中间不结束响应，客户端在第三帧写出前已读到第一帧，三帧内容与上游写出一致。
  - AC-2.2 [sse-cancel]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxySSECancelsUpstreamOnClientClose`，客户端取消后，上游 handler 观察到 `r.Context()` 结束。
  - AC-2.3 [last-event-id]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyForwardsLastEventID`，入站 `Last-Event-ID: 17`，上游收到同一值。
- **FR-3**：WHEN 请求无凭证、PAT 无效、凭证不是 PAT、或 PAT 缺少该路径 scope，THEN 不访问上游。
  - AC-3.1 [no-auth]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyRejectsMissingBearer`，无 `Authorization`，状态 401，上游次数 0。
  - AC-3.2 [jwt-rejected]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyRejectsPortalJWT`，合法门户 JWT，状态 403，上游次数 0。
  - AC-3.3 [scope-denied]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyRejectsMissingScope`，PAT 仅有 `workspace:chat`，`GET /ma/v1/sessions` 状态 403，上游次数 0。
- **FR-4**：WHEN 用户、部门或 Agent 档的 RPM 或并发上限被超过，THEN 返回 429，且不访问上游。
  - AC-4.1 [rpm-user]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyRateLimitUserRPM`，用户规则 `rpm=1`，第二次 `GET /ma/v1/sessions` 状态 429，上游只收到 1 次。
  - AC-4.2 [limits-unit]：`enterprise/apps/gateway/internal/quota/ma_proxy_limits_test.go::TestCheckMAProxyLimitsAgentAndDept`，Agent `rpm=1` 时第二次拒绝；部门 `maxConcurrency=1` 时第二路并发拒绝。
- **FR-5**：WHEN 对应上游 URL 为空或上游拒绝连接，THEN 返回明确错误，不把请求转到其它主机。
  - AC-5.1 [unconfigured]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyUnconfiguredRuntime`，`GATEWAY_MA_RUNTIME_URL` 为空，`GET /ma/v1/sessions` 状态 503，正文含 `ma_upstream_unconfigured`。
  - AC-5.2 [unavailable]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyUpstreamUnavailable`，运行时 URL 指向已关闭的 `httptest.Server`，状态 502，正文含 `ma_upstream_unavailable`。
- **FR-6**：WHEN 全局部署把 `/ma/v1` 指到网关，THEN 配置中仍保留直连片段与切换说明；`GATEWAY_MA_PROXY=off` 时网关对 `/ma/v1` 返回 404。
  - AC-6.1 [proxy-off]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyDisabledReturns404`，`GATEWAY_MA_PROXY=off`，状态 404，正文含 `ma_proxy_disabled`。
  - AC-6.2 [nginx-default-gateway]：`manual:enterprise/deploy/nginx/includes/portal-locations.conf`，三条 `/ma/v1` location 的 `proxy_pass` 指向 `gateway_backend`，且同目录存在 `portal-locations-ma-direct.conf` 仍含直连运行时与管理台 rewrite。
  - AC-6.3 [deploy-env]：`manual:enterprise/deploy/docker-compose/prod.yml`，`gateway-a` 与 `gateway-b` 含 `GATEWAY_MA_RUNTIME_URL`、`GATEWAY_MA_ADMIN_URL`、`GATEWAY_MA_PROXY`；`enterprise/deploy/README.md` 写有直连切换步骤与「仅新连接生效」。
- **FR-7**：WHEN 请求路径含 session id，THEN 运行时上游由 picker 决定；本期 picker 返回单一配置 URL。
  - AC-7.1 [picker-hook]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyPickerReceivesSessionID`，注入记录型 picker，请求 `/ma/v1/sessions/SID/events`，断言 picker 收到 `SID`。
- **FR-8**：WHEN 全局 `GATEWAY_REQUEST_TIMEOUT` 短于一次 `/ma/v1` SSE，THEN 该 SSE 不被 10 分钟默认值（测试里用更短的全局超时）切断。
  - AC-8.1 [ma-timeout]：`enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyIgnoresShortGlobalTimeout`，全局超时 50ms，`GATEWAY_MA_PROXY_TIMEOUT=2s`，上游 200ms 后才写完 SSE，客户端仍读到完整帧且状态不是 504。

- **NFR-1**：`/ma/v1` 正文上限 20MiB；SSE 路径 `FlushInterval` 为立即 flush。
- **NFR-2**：`go test ./internal/server/... ./internal/quota/...` 与 `go vet ./...` 退出码 0。不把 httptest 结果写成「已与真运行时联调」。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | passthrough-runtime | REQ | T-7 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyPassesRuntimeRequest | 方法、查询、Authorization、On-Behalf-Of、响应正文与上游一致 |
| AC-1.2 | passthrough-admin | REQ | T-7 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyRewritesAdminPath | 上游路径变为 /api/ma/v1/agents/A1 |
| AC-1.3 | worker-not-admin | REQ | T-1 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxySendsWorkerPollToRuntime | poll 只打到运行时 |
| AC-2.1 | sse-flush | REQ | T-7 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxySSEFlushesEachFrame | 第一帧在流结束前到达且字节不变 |
| AC-2.2 | sse-cancel | REQ | T-7 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxySSECancelsUpstreamOnClientClose | 上游 context 被取消 |
| AC-2.3 | last-event-id | REQ | T-7 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyForwardsLastEventID | 上游 Last-Event-ID 为 17 |
| AC-3.1 | no-auth | REQ | T-7 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyRejectsMissingBearer | 401 且上游 0 次 |
| AC-3.2 | jwt-rejected | REQ | T-7 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyRejectsPortalJWT | 403 且上游 0 次 |
| AC-3.3 | scope-denied | REQ | T-7 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyRejectsMissingScope | 403 且上游 0 次 |
| AC-4.1 | rpm-user | REQ | T-2 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyRateLimitUserRPM | 第二次 429 |
| AC-4.2 | limits-unit | REQ | T-7 | enterprise/apps/gateway/internal/quota/ma_proxy_limits_test.go::TestCheckMAProxyLimitsAgentAndDept | Agent RPM 与部门并发分别拒绝 |
| AC-5.1 | unconfigured | REQ | T-3 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyUnconfiguredRuntime | 503 且 ma_upstream_unconfigured |
| AC-5.2 | unavailable | REQ | T-3 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyUpstreamUnavailable | 502 且 ma_upstream_unavailable |
| AC-6.1 | proxy-off | REQ | T-3 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyDisabledReturns404 | 404 且 ma_proxy_disabled |
| AC-6.2 | nginx-default-gateway | REQ | T-5 | manual:enterprise/deploy/nginx/includes/portal-locations.conf | 默认指向 gateway_backend，direct 文件保留旧分流 |
| AC-6.3 | deploy-env | REQ | T-6 | manual:enterprise/deploy/docker-compose/prod.yml | 网关服务含三个 MA 环境变量，README 含切换步骤 |
| AC-7.1 | picker-hook | REQ | T-7 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyPickerReceivesSessionID | picker 收到 SID |
| AC-8.1 | ma-timeout | REQ | T-4 | enterprise/apps/gateway/internal/server/ma_proxy_test.go::TestMAProxyIgnoresShortGlobalTimeout | 短全局超时下 SSE 仍完整返回 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/server/... ./internal/quota/... -count=1 && go vet ./...
```

运行前：工作目录为仓库根；Go 测试不依赖外部数据库与真运行时。PAT 用测试内 stub driver。

手工核对 AC-6.2：打开 `enterprise/deploy/nginx/includes/portal-locations.conf` 与 `portal-locations-ma-direct.conf`。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/server/... ./internal/quota/... -count=1 && go vet ./...`

## 8. 回滚方式

1. 入口改回直连：按第 4 节切换步骤 reload，新连接回到运行时与管理台。
2. 网关关闭代理：`GATEWAY_MA_PROXY=off`。
3. 代码回退本提交。

已建立的 SSE 在入口 reload 后仍走旧上游，直到客户端断开。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/ma_proxy.go
enterprise/apps/gateway/internal/server/ma_proxy_test.go
enterprise/apps/gateway/internal/server/request_timeout.go
enterprise/apps/gateway/internal/server/request_timeout_test.go
enterprise/apps/gateway/internal/quota/check_request.go
enterprise/apps/gateway/internal/quota/ma_proxy_limits_test.go
enterprise/deploy/nginx/**
enterprise/deploy/docker-compose/prod.yml
enterprise/deploy/docker-compose/test.yml
enterprise/deploy/gateway/deployment.yaml
enterprise/deploy/README.md
```

- 不得碰的文件或函数：`agenticx/managed/host/routes.py` 的会话状态与 SSE 帧、`enterprise/apps/agent-runtime/**`、`enterprise/apps/admin-console/**`、`identityFromRequest` 的门户 JWT 校验、`CheckRequest` 的月度 token 与预算路径、`cmd/gateway/main.go` 的监听装配。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。
