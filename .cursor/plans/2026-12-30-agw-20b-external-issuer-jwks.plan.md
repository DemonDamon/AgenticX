# AGW-20b 外部签发方与 JWKS 信任

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw20-agent-identity`，提交 `8c5cc7185`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

网关在保留门户 JWT 固定校验的前提下，新增可配置的外部签发方信任：按 JWKS 验签并把映射后的声明写入同一套调用上下文。

## 2. 根因与证据

对应主规划 AGW-20 FR-4 与证据 E-08。主规划原文：`identityFromRequest` 的 JWT 分支是固定 RS256、单一静态公钥、固定签发方；没有 JWKS。AGW-20a 已增加内部 Agent 令牌分支，门户校验函数未改。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 入口顺序：PAT，然后内部 Agent 令牌，然后门户 JWT | `enterprise/apps/gateway/internal/server/server.go` `identityFromRequest` | 1849 至 1890 |
| 门户 JWT 仍固定 RS256、issuer `agenticx-enterprise-web-portal`、audience `agenticx-web-users` | 同文件 `parseIdentityFromJWT` | 1920 至 1957 |
| 内部令牌 issuer 为 `agenticx-enterprise-gateway` | `enterprise/apps/gateway/internal/identity/context.go` `Issuer` | 4 |
| 供应商快照读取远程 URL 或本地文件，缺文件时保持空快照 | `enterprise/apps/gateway/internal/runtimeconfig/runtimeconfig.go` `New` | 98 至 112 |
| 默认供应商快照路径为 `../../.runtime/admin/providers.json` | 同文件 `defaultProvidersFile` | 28 |
| 出站守护客户端 | `enterprise/apps/gateway/internal/egress/guard.go` `NewHTTPClient`、`ModeFromEnv` | 47 至 56、121 至 123 |
| 元数据地址在非 off 模式下始终拦截 | 同文件 `Decide` | 60 至 68 |
| MCP 托管已用同一守护拉上游 | `enterprise/apps/gateway/internal/mcphost/host.go` | 64 |
| configstatus 现有域只有 providers/channels/policy/mcp_servers | `enterprise/apps/gateway/internal/configstatus/status.go` | 17 至 21 |
| K-1 要求归因只来自已验证令牌或服务端反查 | 主规划 K-1 | 主规划 185 至 191 |

配置落点决定：管理台「信任来源」页与 configstatus 新域不在本步文件边界内。外部签发方沿用供应商快照同一条读取习惯：优先 `GATEWAY_REMOTE_EXTERNAL_ISSUERS_URL`，否则 `GATEWAY_EXTERNAL_ISSUERS_FILE`，否则 `${cwd}/../../.runtime/admin/external-issuers.json`。文件不存在或 `issuers` 为空时外部信任关闭，门户 JWT 路径不变。

## 3. In scope / Out of scope

### In scope

- `internal/identity` 增加外部签发方快照结构、JWKS 拉取与缓存、声明映射、算法白名单。
- JWKS HTTP 拉取走 `egress.NewHTTPClient`。
- `identityFromRequest` 在内部 Agent 令牌之后、门户 JWT 之前插入外部签发方分支。
- 写明并测试内部令牌与外部令牌的优先级和冲突语义。
- 拒绝 `alg=none`、HMAC 与 RSA 公钥混用、签发方不匹配。

### Out of scope

- 修改 `parseIdentityFromJWT` 的门户 issuer、audience、静态公钥。
- 管理台信任来源页面、configstatus 新域、schema 迁移。
- 改 AGW-20a 内部令牌签发、换发接口、Python 换发。
- 配额账本与 `GATEWAY_CONSUMER_MODE`。
- 跨企业 Agent 授权（主规划候选 C-04）。

## 4. 契约引用

实现 C-01。外部令牌映射结果写入同一 `InvocationContext` 字段：`tenant_id`、`auth_subject`、`user_id`、`billing_agent_id`、`executing_agent_id`、`agent_chain`、`session_id`、`thread_id`、`trace_id`、`token_id`。只能来自已验证令牌，不接受客户端自报。C-04：未配置外部签发方时行为与 20a 结束时一致。C-05 的 configstatus 新域本期不做，记入遗留。

### 关键决策与不变量

入口优先级（写进测试）：

1. Bearer 以 `agx-pat-` 开头：只走 PAT。
2. 内部签名钥已启用且未校验 `iss` 等于 `agenticx-enterprise-gateway`：只走内部 Agent 令牌；失败直接拒绝，不改试外部或门户。
3. 未校验 `iss` 等于某一已加载外部签发方的 `issuer`：只走该外部签发方；失败直接拒绝，不改试门户 JWT。
4. 其余：走现有 `parseIdentityFromJWT` 门户路径。

冲突语义：

- 外部快照里若某条 `issuer` 等于 `agenticx-enterprise-web-portal` 或 `agenticx-enterprise-gateway`，丢弃该条并视为配置无效项，不覆盖门户或内部信任。
- 同一 `issuer` 出现两次时保留先出现的一条。
- 外部令牌校验失败不得回落到门户静态公钥。

快照 JSON：

```json
{
  "issuers": [
    {
      "issuer": "https://idp.example.test",
      "jwks_url": "https://idp.example.test/jwks.json",
      "audience": "agx-gateway",
      "algorithms": ["RS256"],
      "claims": {
        "tenant_id": "tenant_id",
        "auth_subject": "sub",
        "user_id": "user_id",
        "billing_agent_id": "billing_agent_id",
        "executing_agent_id": "executing_agent_id",
        "agent_chain": "agent_chain",
        "session_id": "session_id",
        "thread_id": "thread_id",
        "trace_id": "trace_id",
        "token_id": "jti"
      }
    }
  ]
}
```

- `algorithms` 缺省 `["RS256"]`。允许集合只有 `RS256`、`RS384`、`RS512`、`ES256`、`ES384`。出现 `none`、`HS256`、`HS384`、`HS512` 的配置项整项丢弃。
- 令牌头 `alg` 必须落在该签发方允许列表；`none` 一律拒绝。
- 声明映射值为外部 JWT 的 claim 名；缺省映射与上表相同。`tenant_id` 与 `user_id` 映射结果为空则拒绝。
- `agent_chain` 若为字符串数组则原样使用；超过 5 级拒绝。缺省时若 `executing_agent_id` 非空则链为单元素列表。
- JWKS 缓存 TTL 300 秒；遇到未知 `kid` 立即再拉一次。拉取失败且无可用缓存时该外部令牌校验失败。
- JWKS URL 必须是 `http` 或 `https`。拉取客户端为 `egress.NewHTTPClient(..., egress.ModeFromEnv(), egress.AllowlistFromEnv(), nil)`。
- 映射成功后填充 `requestIdentity` 的 `BusinessUserID`、`BillingAgentID`、`ExecutionAgentID`、`AgentChain`、`SessionID`、`TokenID`；`UserID` 取映射后的 `auth_subject`（空则取 `user_id`），避免改配额账本口径。忽略请求头对 `SessionID`/`AgentID` 的覆盖，口径与内部 Agent 令牌相同。
- 外部路径设置 `AuthViaAgentToken=true`，从而跳过服务 PAT 反查归因。

威胁模型：

| 威胁 | 对策 |
| --- | --- |
| `alg=none` | 解析时拒绝 none |
| 把 RSA 公钥当 HMAC 密钥 | 拒绝 HS*；配置含 HS* 的签发方不加载 |
| 伪造外部 issuer 撞门户 issuer | 保留 issuer 的配置项丢弃 |
| JWKS 地址指向元数据或内网 | 出站守护拨号 |
| 内部令牌被拿到外部校验器 | 内部 issuer 不进入外部表，且内部失败不降级 |
| 外部失败后改用门户公钥误收 | 匹配外部 issuer 后失败即拒绝 |

## 5. 改动清单

### T-1 外部签发方快照与 JWKS 缓存

- 位置：新建 `internal/identity/external.go`、`jwks.go`。
- 改之前：没有外部签发方类型。
- 改之后：`LoadExternalIssuersFromEnv()` 读文件或空配置；`JWKSCache` 用出站守护客户端拉取并缓存；`VerifyExternal(token)` 按 kid 选钥、校验 alg/iss/aud/exp，输出 `Context`。

### T-2 入口优先级

- 位置：`server.go` `identityFromRequest`（1849 行）在内部 Agent 令牌分支之后、`parseIdentityFromJWT` 之前；`Server` 增加 `externalIssuers` 字段并在 `New` 装配；新建 `internal/server/external_issuer.go` 把映射结果写入 `requestIdentity`。
- 改之前：内部令牌之后直接门户 JWT。
- 改之后：若外部表命中 issuer，只走外部校验；门户函数保持原样。

### T-3 威胁测试

- 位置：`internal/identity/external_test.go`、`internal/server/external_issuer_test.go`。
- 改之前：无外部签发方测试。
- 改之后：覆盖 none、算法混淆、签发方不匹配、映射成功、JWKS 轮换、内部令牌不被外部路径吞掉、门户 JWT 仍走原校验、出站守护拒绝元数据 JWKS 地址。

## 6. FR / NFR / AC

- **FR-1**：WHEN 已加载外部签发方且令牌 issuer 匹配，THEN 用该签发方 JWKS 与允许算法验签，并把映射声明写入调用上下文。
  - AC-1.1 [map-ok]：`enterprise/apps/gateway/internal/server/external_issuer_test.go::TestExternalIssuerMapsInvocationContext`，本地 JWKS 签发 RS256 令牌，断言 `BusinessUserID`、`BillingAgentID`、`SessionID` 取映射值。
- **FR-2**：WHEN 令牌 `alg` 为 `none` 或 HMAC，THEN 拒绝。
  - AC-2.1 [alg-none]：`enterprise/apps/gateway/internal/identity/external_test.go::TestExternalRejectsAlgNone`，构造 `alg=none` 令牌，Verify 失败。
  - AC-2.2 [alg-confusion]：`enterprise/apps/gateway/internal/identity/external_test.go::TestExternalRejectsHMACConfusion`，用 JWKS 公钥材料做 HS256，Verify 失败。
- **FR-3**：WHEN 令牌 issuer 与配置不一致，THEN 拒绝；且不得改走门户静态公钥把该令牌收进来。
  - AC-3.1 [issuer-mismatch]：`enterprise/apps/gateway/internal/server/external_issuer_test.go::TestExternalIssuerMismatchDoesNotFallBackToPortalJWT`，外部 issuer 令牌在门户公钥环境下仍失败。
- **FR-4**：WHEN JWKS 增加新 kid，THEN 未知 kid 触发重新拉取后新令牌可通过；旧 kid 在 JWKS 仍公布期间继续可用。
  - AC-4.1 [jwks-rotate]：`enterprise/apps/gateway/internal/identity/external_test.go::TestExternalAcceptsRotatedJWKSKid`，先用 kid1，再发布 kid2，kid2 令牌校验成功。
- **FR-5**：WHEN 请求携带内部 Agent 令牌，THEN 仍走内部校验，不被外部签发方分支处理。
  - AC-5.1 [internal-priority]：`enterprise/apps/gateway/internal/server/external_issuer_test.go::TestInternalAgentTokenKeepsPriorityOverExternal`，内部令牌在外部表已加载时仍填充内部链字段。
- **FR-6**：WHEN 未配置外部签发方，THEN 门户 JWT 校验与 20a 结束时一致。
  - AC-6.1 [portal-unchanged]：`enterprise/apps/gateway/internal/server/external_issuer_test.go::TestPortalJWTStillUsesStaticKeyWhenNoExternalIssuer`，无外部配置时合法门户 JWT 认证成功。
- **FR-7**：WHEN JWKS URL 指向元数据地址且出站守护非 off，THEN 拉取失败，外部令牌不能通过。
  - AC-7.1 [jwks-ssrf]：`enterprise/apps/gateway/internal/identity/external_test.go::TestExternalJWKSFetchHonorsEgressGuard`，`GATEWAY_EGRESS_GUARD_MODE=enforce` 且 JWKS 为元数据地址，拉取失败。

- **NFR-1**：JWKS 响应体上限 1MiB，超时 5 秒。
- **NFR-2**：外部校验失败返回认证错误，不回落门户 JWT。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | map-ok | REQ | T-2 | enterprise/apps/gateway/internal/server/external_issuer_test.go::TestExternalIssuerMapsInvocationContext | 映射字段进入 requestIdentity |
| AC-2.1 | alg-none | REQ | T-1 | enterprise/apps/gateway/internal/identity/external_test.go::TestExternalRejectsAlgNone | alg none 被拒 |
| AC-2.2 | alg-confusion | REQ | T-1 | enterprise/apps/gateway/internal/identity/external_test.go::TestExternalRejectsHMACConfusion | HS256 被拒 |
| AC-3.1 | issuer-mismatch | REQ | T-2 | enterprise/apps/gateway/internal/server/external_issuer_test.go::TestExternalIssuerMismatchDoesNotFallBackToPortalJWT | 不回落门户校验 |
| AC-4.1 | jwks-rotate | REQ | T-1 | enterprise/apps/gateway/internal/identity/external_test.go::TestExternalAcceptsRotatedJWKSKid | 新 kid 校验成功 |
| AC-5.1 | internal-priority | REQ | T-2 | enterprise/apps/gateway/internal/server/external_issuer_test.go::TestInternalAgentTokenKeepsPriorityOverExternal | 内部令牌仍走内部路径 |
| AC-6.1 | portal-unchanged | REQ | T-2 | enterprise/apps/gateway/internal/server/external_issuer_test.go::TestPortalJWTStillUsesStaticKeyWhenNoExternalIssuer | 门户 JWT 成功 |
| AC-7.1 | jwks-ssrf | REQ | T-3 | enterprise/apps/gateway/internal/identity/external_test.go::TestExternalJWKSFetchHonorsEgressGuard | 元数据 JWKS 拉取失败 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/auth/... ./internal/server/... ./internal/identity/... -count=1 && go vet ./...
python -m pytest -o addopts="" -o asyncio_mode=auto tests/managed/test_gateway_llm.py -q
```

运行前：工作目录为仓库根。JWKS 测试用本机 `httptest` 服务，不访问外网。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/auth/... ./internal/server/... ./internal/identity/... -count=1 && go vet ./...`

## 8. 回滚方式

删除外部签发方快照文件并清空对应环境变量，外部信任关闭。代码回退本提交。门户 JWT 校验无需回滚，因为本步不改它。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/identity/*.go
enterprise/apps/gateway/internal/auth/*.go
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/external_issuer.go
enterprise/apps/gateway/internal/server/external_issuer_test.go
enterprise/apps/gateway/internal/server/agent_token.go
```

- 不得碰的文件或函数：`parseIdentityFromJWT`、`getPublicKey`、配额账本、`admin-console`、`agenticx/managed/gateway_llm.py`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。
