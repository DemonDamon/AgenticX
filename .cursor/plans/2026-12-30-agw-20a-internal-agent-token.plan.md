# AGW-20a 内部 Agent 令牌

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw20-agent-identity`，提交 `269faa96d`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

托管运行时用服务凭证和会话 ID 向网关换取短期 Agent 令牌；网关只根据已验证令牌填写调用上下文的业务归因字段，未配置签名密钥时行为与现在一致。

## 2. 根因与证据

对应主规划 AGW-20 与证据 E-05、E-08、E-09。主规划原文：`GW/server/consumer_identity.go` 能由服务凭证反查 `ma_sessions`，得到业务用户、计费 Agent、执行 Agent。`GATEWAY_CONSUMER_MODE` 默认 `off`，用途是配额和归因，不是授权。`identityFromRequest` 的 JWT 分支是固定 RS256、单一静态公钥、固定签发方；没有 JWKS。`/ma/v1` 由门户分流到管理台和运行时，不经过 Go 网关。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 服务 PAT 凭会话反查归因，默认关闭 | `enterprise/apps/gateway/internal/server/consumer_identity.go` `ConsumerResolver.Resolve`、`applyConsumerAttribution`、`ConsumerModeFromEnv` | 211 至 251、449 至 487、428 至 437 |
| 会话反查 SQL 不读 `status`/`archived_at` | 同文件 `consumerDBStore.SessionAttribution` | 67 至 83 |
| 用户部门查询不读 `status`/`is_deleted` | 同文件 `consumerDBStore.UserDept` | 121 至 137 |
| 入口认证：PAT 前缀否则门户 JWT | `enterprise/apps/gateway/internal/server/server.go` `identityFromRequest`、`parseIdentityFromJWT`、`accessClaims` | 1837 至 1941 |
| 门户 JWT 固定 RS256、issuer `agenticx-enterprise-web-portal`、audience `agenticx-web-users` | 同文件 `parseIdentityFromJWT` | 1904 至 1915 |
| 追踪头可覆盖空 SessionID，AgentID 始终取请求头 | `enterprise/apps/gateway/internal/server/trace_context.go` `enrichTraceFromRequest` | 35 至 48 |
| 聊天入口先认证再归因 | `server.go` `handleChatCompletions` | 811 至 816 |
| 权限版本快照：未配置 URL 时 `IsStale` 恒 false | `enterprise/apps/gateway/internal/auth/authz_epoch.go` `AuthzEpochStore.IsStale` | 53 至 66 |
| 用户表有 `status`（active/disabled/locked）与 `authz_version` | `enterprise/packages/db-schema/src/schema/users.ts` | 19、24 |
| 会话表有 `status` 与 `archived_at`；归档状态字面量 `archived` | `enterprise/packages/db-schema/src/schema/ma-sessions.ts`；`agenticx/managed/protocol.py` `SessionStatus` | ma-sessions 17、26；protocol 30 |
| 运行时用 `gateway_token` 作 LiteLLM `api_key`，关联字段走请求头 | `agenticx/managed/gateway_llm.py` `GatewayLLMFactory.create`、`gateway_headers` | 21 至 33、110 至 120 |
| 企业运行时构造工厂只传 base_url 与 token | `enterprise/apps/agent-runtime/ma_agent_runtime/app.py` `GatewayLLMFactory(...)` | 107 至 111 |
| 成员线程用成员自己的 `agent_id` 建 `LLMCallContext` | `agenticx/managed/host/threads.py` `_ensure_bundle` | 385 至 393 |
| MCP 入口走同一 `identityFromRequest`；`toMCPIdentity` 不含 Agent 字段（AGW-22） | `mcp_handlers.go` `handleMCPRegistry`、`toMCPIdentity` | 34 至 43、119 至 130 |
| 内部管理接口用 `GATEWAY_INTERNAL_TOKEN`，与运行时服务 PAT 不是同一凭证 | `channel_handlers.go` `gatewayInternalAuthorized` | 271 至 282 |
| `/ma/v1` 不经过 Go 网关，换发必须由运行时主动调用网关 | 主规划 E-09 | 主规划 113 |

## 3. In scope / Out of scope

### In scope

- 新建 `enterprise/apps/gateway/internal/identity/`：`InvocationContext`、内部令牌签发与校验、kid 双密钥、换发前置检查接口。
- `POST /internal/agent-token`：服务 PAT 认证后签发短期令牌。
- `identityFromRequest` 识别内部 Agent 令牌，填充 `requestIdentity` 的业务归因字段；忽略客户端自报的会话/Agent 头。
- 按请求路径校验受众：模型入口 `agx-gateway-model`，工具入口 `agx-gateway-tool`。
- `agenticx/managed/gateway_llm.py`：换发、缓存、透传；失败不回退到服务 PAT 冒充业务身份。
- 威胁测试：伪造链、跨受众重放、过期、跨租户、已停用用户、链超长、未登记 Agent。

### Out of scope

- 外部签发方、JWKS、声明映射（AGW-20b）。
- 管理台「信任来源」页、configstatus 新域。
- 改门户 JWT 的 RS256/issuer/audience 校验。
- 改配额账本、`quotaContext`、`GATEWAY_CONSUMER_MODE` 语义。
- MCP `Identity` 补齐 K-1 字段、运行时 MCP 出口改走网关（AGW-22）。
- 用户到 Agent 到工具的访问规则（AGW-21）。
- 网关到上游模型供应商时改写供应商密钥；上游仍用渠道密钥。透传指运行时到网关这一跳携带 Agent 令牌。

## 4. 契约引用

实现 C-01（主规划 K-1 调用上下文）。字段原样：`tenant_id`、`auth_subject`（凭证主体）、`user_id`（业务发起人，可空）、`billing_agent_id`、`executing_agent_id`、`agent_chain`（从入口 Agent 到当前 Agent 的有序列表，最多 5 级）、`session_id`、`thread_id`、`trace_id`、`token_id`。

- 只能来自已验证的令牌或服务端反查，不接受客户端自报。
- 凭证主体、业务用户、计费 Agent、执行 Agent 四者分开。
- 明确无效的归属拒绝；依赖不可用返回可重试错误；普通无 Agent 请求保持原路径。

C-04：未配置 `GATEWAY_AGENT_TOKEN_SIGNING_KEY` 时功能关闭，与升级前行为一致。本能力用密钥是否配置作为开关，不另做 observe。

### 关键决策与不变量

威胁模型（开工前自检）：

| 威胁 | 对策 |
| --- | --- |
| 客户端伪造 `agent_chain` 或业务用户 | 链与归因只由网关在换发时写入并签名；入口忽略 `X-AgenticX-Session-Id`、`X-Agenticx-Agent-Id` 对已验证令牌的覆盖 |
| 把模型受众令牌拿到工具入口重放 | `aud` 必须等于该路径要求的受众 |
| 过期令牌继续调用 | 校验 `exp`，缺省 TTL 300 秒 |
| 租户 A 的 PAT 为租户 B 的会话换发 | 会话查询带 PAT 的 `tenant_id` |
| 用户停用后继续换发或调用 | 换发与校验都读 `users.status`，非 `active` 或 `is_deleted` 拒绝 |
| 会话归档后继续换发 | 读 `ma_sessions.status` 与 `archived_at`，`archived` 或 `archived_at` 非空拒绝 |
| 权限回收后旧令牌继续用 | 令牌带 `azv`；校验时对比 `users.authz_version`；若配置了 `GATEWAY_REMOTE_AUTHZ_EPOCHS_URL`，同时走现有 `AuthzEpochStore.IsStale` |
| 未登记或未启用 Agent 入链 | `enterprise_agents.status='active'` 且租户匹配；非会话计费 Agent 时必须出现在钉扎清单 `multiagent.agents` |
| 链超过 5 级 | 换发时 `len(agent_chain)>5` 拒绝 |
| 运行时换发失败后改用服务 PAT 调模型 | Python 在判定功能已开启后，任何换发失败都抛错，不改用 PAT 发模型请求 |
| 密钥轮换窗口旧令牌全部失效 | 同时接受当前与上一把公钥，按 JWT 头 `kid` 选钥 |

不变量：

- 工作负载身份等于 `enterprise_agents.id`，不新建表。
- 内部令牌：RS256；`iss=agenticx-enterprise-gateway`；`typ=agx-agent`；`aud` 为 `agx-gateway-model`、`agx-gateway-tool`、`agx-gateway-agent` 之一。
- 换发认证只用 `agx-pat-` 服务凭证，不用 `GATEWAY_INTERNAL_TOKEN`（运行时持有前者）。若 `GATEWAY_CONSUMER_SERVICE_PAT_IDS` 非空，PAT id 必须在名单内；名单为空时，任意通过校验且租户匹配的 PAT 可换发。
- 首跳：请求不带 `parent_token`，`agent_id` 必须等于会话 `agent_id`（计费 Agent），`agent_chain=[agent_id]`。
- 委派跳：必须带 `parent_token`；父令牌校验通过且 `session_id`、租户一致；新 `agent_id` 不得已在父链中；新链为父链追加一级。
- `requestIdentity.UserID` 保持换发 PAT 的属主（凭证主体），业务用户写入 `BusinessUserID`，避免改配额账本口径。`AgentID` 取令牌的 `executing_agent_id`。
- 已验证 Agent 令牌路径不再走 `applyConsumerAttribution` 的服务 PAT 反查；归因字段已由令牌给出。PAT/门户 JWT 路径保持原样。
- 签名密钥环境变量：`GATEWAY_AGENT_TOKEN_SIGNING_KEY`（PKCS#1 或 PKCS#8 PEM 私钥）、`GATEWAY_AGENT_TOKEN_KID`（缺省 `agx-agent-1`）、可选 `GATEWAY_AGENT_TOKEN_PREV_SIGNING_KEY` 与 `GATEWAY_AGENT_TOKEN_PREV_KID`。
- Python：先 `POST {gatewayRoot}/internal/agent-token`。HTTP 404 或正文含 `agent_token_disabled` 视为功能关闭，继续用服务 PAT。其它失败抛 `AgentTokenExchangeError`，模型请求不得发出。
- `gatewayRoot`：`base_url` 去掉末尾 `/v1`。
- 同一工厂实例按 `session_id` 记住首跳模型令牌；同一会话里 `agent_id` 与首跳不同时，换发请求带上该首跳令牌作为 `parent_token`。

## 5. 改动清单

### T-1 内部令牌签发与校验

- 位置：新建 `enterprise/apps/gateway/internal/identity/token.go`、`keys.go`、`context.go`。锚点：尚无此包。
- 改之前：网关没有 Agent 令牌类型。
- 改之后：
  - `InvocationContext` 含 K-1 全部字段。
  - `LoadKeysFromEnv()`：当前私钥为空则 `Enabled()==false`。
  - `Issue(claims, audience, ttl)` 写入 `kid`，默认 ttl 300s。
  - `Verify(token, expectedAud)`：拒绝非 RS256、未知 kid、错误 iss/aud/typ、过期。
  - 当前钥与上一把钥同时可用于校验。

### T-2 换发前置检查

- 位置：新建 `internal/identity/lookup.go`；`consumer_identity.go` 的会话/用户查询保持原函数给旧归因路径用，换发走独立查询。
- 改之前：`SessionAttribution` 只取 `agent_id` 与 `created_by_user_id`。
- 改之后：换发查询读取会话 `status`、`archived_at`、`agent_id`、`created_by_user_id`；用户 `status`、`is_deleted`、`authz_version`、`dept_id`；Agent `status='active'`。归档、停用、删除、版本稍后在校验路径重查。依赖库错误返回 unavailable。

### T-3 换发接口与入口认证

- 位置：`server.go` `Router`（约 755 行）在 `/internal/security/incident-action` 之后增加 `r.Post("/internal/agent-token", s.handleAgentTokenExchange)`；`identityFromRequest`（1837 行）在 PAT 分支之后、门户 JWT 之前：若内部钥已启用且未校验载荷 `iss` 为 `agenticx-enterprise-gateway`，走 Agent 令牌校验。新建 `internal/server/agent_token.go` 放 handler。`requestIdentity` 增加 `AuthSubject`、`AgentChain`、`TokenID`、`ThreadID`、`AuthViaAgentToken`。
- 改之前：非 PAT 一律按门户 JWT 校验。
- 改之后：Agent 令牌校验成功后写入归因字段，再按路径检查受众（`/mcp/` 与 `/v1/mcp/` 要 `agx-gateway-tool`，其余已认证业务入口要 `agx-gateway-model`）。`enrichTraceFromRequest` 之后把 `SessionID`/`AgentID` 恢复为令牌值。功能关闭时本分支不执行。`Server` 增加 `agentKeys` 与 `agentLookup` 字段并在 `New` 中装配。`handleChatCompletions` 在 `AuthViaAgentToken` 时跳过 `applyConsumerAttribution`。`parseProtocolRequest` 同样跳过。

### T-4 Python 换发与透传

- 位置：`agenticx/managed/gateway_llm.py` `GatewayLLMFactory`、`GatewayLiteLLMProvider._inject`。
- 改之前：`api_key=self.token`（服务 PAT），只附加关联头。
- 改之后：工厂增加换发；`create` 仍接收原参数。provider 在 `_inject` 时确保持有未过期模型受众令牌，把 `Authorization` 设为该令牌；关联头仍发送但不作为网关归因来源。换发失败且非 disabled 时抛错。`tests/managed/test_gateway_llm.py` 现有用例因假网关对换发路径返回 404，继续断言 PAT。新增失败用例断言不会带着 PAT 打到 `/v1/chat/completions`。

### T-5 威胁与轮换测试

- 位置：`internal/identity/token_test.go`、`internal/server/agent_token_test.go`。
- 改之前：无这些测试。
- 改之后：覆盖伪造链、跨受众、过期、跨租户、停用用户、链超长、未登记 Agent、密钥关闭零行为变化、kid 轮换旧令牌仍可用。

## 6. FR / NFR / AC

- **FR-1**：WHEN 已配置签名密钥且服务 PAT 携带合法会话 ID 请求换发，THEN 返回 5 分钟内有效的内部令牌，声明含 K-1 字段且 `aud` 为请求的受众。
  - AC-1.1 [exchange-ok]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenExchangeIssuesK1Claims`，合法 PAT 与会话换发 `aud=agx-gateway-model`，断言 200、声明含 tenant/user/billing/executing/chain/session/jti，且 `exp-iat` 为 300 秒。
- **FR-2**：WHEN 请求携带已验证的内部 Agent 令牌，THEN `identityFromRequest` 用令牌填充业务归因，忽略请求头自报的会话与 Agent。
  - AC-2.1 [ignore-client-headers]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenIgnoresClientAttributionHeaders`，令牌内 session/agent 与请求头不同，断言 identity 取令牌值。
- **FR-3**：WHEN 模型受众令牌用于工具入口，或工具受众令牌用于模型入口，THEN 认证失败。
  - AC-3.1 [cross-audience]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsCrossAudienceReplay`，模型令牌请求 `/mcp/registry` 路径校验失败。
- **FR-4**：WHEN 下游 Agent 持父令牌换发，THEN 链追加一级；超过 5 级、链上出现未登记成员、或请求体自报与父链矛盾时拒绝。
  - AC-4.1 [delegate-append]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenDelegationAppendsChain`，父链 `[MAIN]` 且成员 `MEM` 在清单中，断言新链 `[MAIN MEM]`。
  - AC-4.2 [forged-chain]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsForgedChain`，无父令牌却把 `agent_id` 设为非计费 Agent，断言拒绝。
  - AC-4.3 [chain-too-long]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsChainLongerThanFive`，父链已 5 级再追加，断言拒绝。
  - AC-4.4 [unregistered-agent]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsUnregisteredAgent`，执行 Agent 不在 `enterprise_agents` 活动行，断言拒绝。
- **FR-5**：WHEN 会话已归档、业务用户停用、或用户 `authz_version` 与令牌 `azv` 不一致，THEN 不能换发，已发出令牌也不能通过校验。
  - AC-5.1 [archived-session]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsArchivedSession`，会话 `status=archived`，换发失败。
  - AC-5.2 [disabled-user]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsDisabledUser`，用户 `status=disabled`，换发失败。
  - AC-5.3 [stale-azv]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsStaleAuthzVersion`，签发后把查找器中的版本加一，校验失败。
- **FR-6**：WHEN 未配置 `GATEWAY_AGENT_TOKEN_SIGNING_KEY`，THEN 换发接口返回关闭，PAT 与门户 JWT 路径与现在一致。
  - AC-6.1 [feature-off]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenDisabledKeepsPATPath`，无密钥时 PAT 请求 `identityFromRequest` 仍成功且 `AuthViaPAT` 为真。
- **FR-7**：WHEN 配置了上一把签名钥，THEN 用上一把钥签发且仍在有效期内的令牌可以通过校验。
  - AC-7.1 [kid-overlap]：`enterprise/apps/gateway/internal/identity/token_test.go::TestVerifyAcceptsPreviousKidDuringRotation`，当前钥与上一把钥同时加载，上一把签发的令牌 Verify 成功。
- **FR-8**：WHEN Python 运行时换发失败且网关未声明功能关闭，THEN 抛出明确错误，不向模型入口发送服务 PAT。
  - AC-8.1 [python-fail-closed]：`tests/managed/test_gateway_llm.py::test_exchange_failure_does_not_fall_back_to_pat`，假网关换发返回 401，断言抛错且 completions 调用次数为 0。
  - AC-8.2 [python-disabled-keeps-pat]：`tests/managed/test_gateway_llm.py::test_invoke_sends_gateway_headers`，现有用例在换发 404 时仍发送 `Bearer agx-pat-test`。
- **FR-9**：WHEN 过期令牌或跨租户会话被用于换发或调用，THEN 拒绝。
  - AC-9.1 [expired]：`enterprise/apps/gateway/internal/identity/token_test.go::TestVerifyRejectsExpiredToken`，`exp` 为过去时间，Verify 失败。
  - AC-9.2 [cross-tenant]：`enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsCrossTenantSession`，PAT 租户 T1 请求租户 T2 的会话，换发失败。

- **NFR-1**：内部令牌只接受 RS256；校验失败不回落到门户 JWT 解析同一串。
- **NFR-2**：换发与校验的会话/用户查找失败（存储错误）返回 503，不签发、不放行。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | exchange-ok | REQ | T-3 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenExchangeIssuesK1Claims | 200 且声明含 K-1 字段，TTL 300 秒 |
| AC-2.1 | ignore-client-headers | REQ | T-3 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenIgnoresClientAttributionHeaders | SessionID 与 AgentID 取令牌值 |
| AC-3.1 | cross-audience | REQ | T-3 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsCrossAudienceReplay | 模型令牌不能通过工具入口认证 |
| AC-4.1 | delegate-append | REQ | T-3 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenDelegationAppendsChain | 新链为父链追加成员 |
| AC-4.2 | forged-chain | REQ | T-5 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsForgedChain | 无父令牌的非计费 Agent 被拒 |
| AC-4.3 | chain-too-long | REQ | T-5 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsChainLongerThanFive | 第 6 级被拒 |
| AC-4.4 | unregistered-agent | REQ | T-5 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsUnregisteredAgent | 未登记 Agent 被拒 |
| AC-5.1 | archived-session | REQ | T-2 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsArchivedSession | 归档会话不能换发 |
| AC-5.2 | disabled-user | REQ | T-2 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsDisabledUser | 停用用户不能换发 |
| AC-5.3 | stale-azv | REQ | T-2 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsStaleAuthzVersion | 权限版本变化后旧令牌校验失败 |
| AC-6.1 | feature-off | REQ | T-3 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenDisabledKeepsPATPath | 无密钥时 PAT 路径不变 |
| AC-7.1 | kid-overlap | REQ | T-1 | enterprise/apps/gateway/internal/identity/token_test.go::TestVerifyAcceptsPreviousKidDuringRotation | 上一把 kid 的未过期令牌校验成功 |
| AC-8.1 | python-fail-closed | REQ | T-4 | tests/managed/test_gateway_llm.py::test_exchange_failure_does_not_fall_back_to_pat | 抛错且 completions 次数为 0 |
| AC-8.2 | python-disabled-keeps-pat | REQ | T-4 | tests/managed/test_gateway_llm.py::test_invoke_sends_gateway_headers | Authorization 仍为服务 PAT |
| AC-9.1 | expired | REQ | T-1 | enterprise/apps/gateway/internal/identity/token_test.go::TestVerifyRejectsExpiredToken | 过期令牌 Verify 失败 |
| AC-9.2 | cross-tenant | REQ | T-5 | enterprise/apps/gateway/internal/server/agent_token_test.go::TestAgentTokenRejectsCrossTenantSession | 跨租户会话换发失败 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/auth/... ./internal/server/... ./internal/identity/... -count=1 && go vet ./...
python -m pytest -o addopts="" -o asyncio_mode=auto tests/managed/test_gateway_llm.py -q
python -m pytest -o addopts="" -o asyncio_mode=auto enterprise/apps/agent-runtime/tests/test_quota.py enterprise/apps/agent-runtime/tests/test_config.py -q
```

运行前：工作目录为仓库根；Go 测试不依赖外部数据库，查找器用内存假实现。

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/auth/... ./internal/server/... ./internal/identity/... -count=1 && go vet ./... && cd ../../.. && python -m pytest -o addopts="" -o asyncio_mode=auto tests/managed/test_gateway_llm.py enterprise/apps/agent-runtime/tests/test_quota.py enterprise/apps/agent-runtime/tests/test_config.py -q`

## 8. 回滚方式

去掉 `GATEWAY_AGENT_TOKEN_SIGNING_KEY` 即关闭签发与校验，入口回到 PAT 与门户 JWT。代码回退本提交。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/identity/*.go
enterprise/apps/gateway/internal/auth/*.go
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/agent_token.go
enterprise/apps/gateway/internal/server/agent_token_test.go
enterprise/apps/gateway/internal/server/consumer_identity.go
enterprise/apps/gateway/internal/server/trace_context.go
agenticx/managed/gateway_llm.py
tests/managed/test_gateway_llm.py
```

- 不得碰的文件或函数：`parseIdentityFromJWT` 的门户 issuer/audience/RS256 校验、`quotaContext` 与配额账本、`toMCPIdentity` 字段集、`enterprise/apps/admin-console/**`、`desktop/**`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。
