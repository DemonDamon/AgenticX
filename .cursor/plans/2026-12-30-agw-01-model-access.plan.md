# AGW-01 网关侧模型授权

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `main`，提交 `94e0a1ed3`，2026-12-30。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

PAT 直连网关时，模型不在该令牌允许范围内就被拒绝；门户对裸名（虚拟）模型执行与带前缀模型相同的可见性校验。

## 2. 根因与证据

对应主规划 E-01。缺口有两处，能用代码直接证明。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 聊天入口只检查 `workspace:chat` scope，不校验模型 | `enterprise/apps/gateway/internal/server/server.go` `handleChatCompletions` | 807 起，scope 检查约 825 行 |
| PAT 身份只有 scopes，没有模型范围 | 同上 `identityFromRequest` PAT 分支；`internal/auth/pat.go` `PATIdentity` 与 `Verify` 的 SQL | server.go 1832 起；pat.go 17 至 24、132 至 155 |
| `api_tokens` 表没有模型范围列 | `enterprise/packages/db-schema/src/schema/api-tokens.ts` `apiTokens` | 全表 |
| 门户可见性校验只在 model 含 `/` 时执行，裸名原样转发 | `enterprise/apps/web-portal/src/app/api/chat/completions/route.ts` | 约 256 至 282 行 |
| 门户已有模型访问测试可扩展 | `.../completions/__tests__/model-access.test.ts`（mock `listAvailableModelsForUser`） | 全文件 |

## 3. In scope / Out of scope

### In scope

- `api_tokens` 新增可空列 `allowed_models`（PG jsonb、MySQL json），双言迁移与 schema 定义。
- 网关 `auth.PATIdentity` 读取该列；新增 `internal/modelaccess` 包做匹配与模式判定。
- 全部模型入口在解析请求模型后、调用上游与配额预留前执行校验：`handleChatCompletions` 与 `protocolComplete`（含流式共用段，进场时核对调用链后把校验放在最上游的共同位置，若无共同位置则两处都放）。
- 门户 `completions/route.ts` 对不含 `/` 且非空的模型名执行同样的可见性校验。
- 环境变量 `GATEWAY_MODEL_ACCESS_MODE`，取值 `off|observe|enforce`，缺省 `observe`。

### Out of scope

- 管理台 PAT 创建与编辑界面增加允许模型字段：另立 AGW-01b，本期列可为空，由数据库或后续界面写入。
- JWT 直连网关时的用户级可见模型复刻：需要可见性快照，归 AGW-10；本期 JWT 路径行为不变。
- 虚拟模型目标解析规则（AGW-03、AGW-11）与配额规则。

## 4. 契约引用

实现 C-01（调用上下文中增加令牌模型范围）、C-04（`off|observe|enforce`，缺省 `observe`，`off` 时与升级前一致）。

### 关键决策与不变量

- `allowed_models` 为 null 或空数组表示不限制（存量令牌行为不变）；非空表示仅允许列表内模型。
- 校验对象是请求中的原始模型名（虚拟名按入口名校验，不展开目标模型）。
- 匹配规则写死为：入口去空白；请求名与任一入口完全相等，或入口等于请求名最后一个 `/` 之后的部分，或请求名无 `/` 且入口最后一个 `/` 之后的部分等于请求名。大小写敏感，与现有渠道模型名口径一致。
- `observe` 时拒绝不发生，只写一条 warn 日志含 `model_access_denied` 与 token id、模型名；`enforce` 时返回 `openai.Forbidden("model not allowed for this token")` 对应的 403。
- 校验失败不得占用配额、不得调用上游、不得写成功用量。

## 5. 改动清单

### T-1 PAT 模型范围列（双言迁移）

- 位置：`enterprise/packages/db-schema/src/schema/api-tokens.ts` 的 `apiTokens` 表尾；MySQL 对应 `src/mysql-schema/api-tokens.ts`；迁移目录最新为 PG `0092`、MySQL `0066`，顺延为 `0093_api_token_allowed_models.sql` 与 `0067_api_token_allowed_models.sql`，并更新两套 `meta/_journal.json`。
- 改之前：无此列。
- 改之后：`allowed_models` 可空，PG `jsonb`、MySQL `json`，无缺省约束。跑 `schema-parity.test.ts` 与 `migration-inventory.test.ts` 并按其断言调整。

### T-2 网关读取与匹配

- 位置：`enterprise/apps/gateway/internal/auth/pat.go` 的 `PATIdentity`（约 17 行）与 `Verify` 的 SQL（约 140 行）；新建 `internal/modelaccess/modelaccess.go`。
- 改之前：SQL 只取 `id, tenant_id, user_id, dept_id, status, scopes, expire_at`；身份无模型范围。
- 改之后：SQL 增加 `allowed_models`，扫描为 `[]byte` 后用与 `parseScopesJSON` 相同的写法解析进 `PATIdentity.AllowedModels []string`。新包提供 `ModeFromEnv() Mode` 与 `Allowed(allowed []string, requested string) bool`，纯函数。`identityFromRequest` PAT 分支把 `AllowedModels` 带入 `requestIdentity` 新增字段 `TokenAllowedModels`。

### T-3 入口校验

- 位置：`server.go` 的 `handleChatCompletions` 中模型非空校验之后、`decider.Decide` 之前；`protocol_handlers.go` 的 `protocolComplete` 开头模型校验之后。
- 改之前：只校验 scope、模型非空、消息非空。
- 改之后：先取模式；`off` 直接放行。`AuthViaPAT` 且 `TokenAllowedModels` 非空时用 `modelaccess.Allowed` 判定：允许放行；不允许时 `observe` 记 warn 后放行，`enforce` 用 `writeAPIError(w, openai.Forbidden("model not allowed for this token"))` 返回并结束。JWT 与无 PAT 身份不拦。

### T-4 门户裸名校验

- 位置：`enterprise/apps/web-portal/src/app/api/chat/completions/route.ts` 的 `else` 分支（模型不含 `/` 时）。
- 改之前：`else { forwardBody = JSON.stringify(withoutFlag); }`，不查可见列表。
- 改之后：模型名非空时调用已有的 `listAvailableModelsForUser(session.userId, session.email, session.deptId ?? undefined)`，其 `id` 全集不包含请求模型名则返回与现有分支相同的 403、错误码 `40301`、消息 `该模型已不在您的可见范围内，请刷新页面重新选择模型`；包含则按原样转发。虚拟模型 id 本就是裸名，天然被此分支覆盖。

## 6. FR / NFR / AC

- **FR-1**：WHEN PAT 的允许模型非空且请求模型不匹配，THEN `enforce` 返回 403 且不调用上游；`observe` 放行并记日志；`off` 行为与升级前一致。
  - AC-1.1 [pat-denied]：`enterprise/apps/gateway/internal/modelaccess/modelaccess_test.go::TestAllowedMatching`，表驱动覆盖完全相等、`provider/model` 与入口互含段、虚拟裸名、大小写不同五例，逐例断言布尔结果。
  - AC-1.2 [pat-enforce]：`enterprise/apps/gateway/internal/server/model_access_test.go::TestEnforceModelAccessRejectsOutsidePATScope`，构造允许列表不含请求模型的 PAT 身份调用入口辅助 `enforceModelAccess`，断言返回不放行且状态码 403（入口在返回前不调用上游）。
  - AC-1.3 [pat-observe]：同文件 `TestEnforceModelAccessObserveAllows`，环境变量设 `observe`，断言放行且不返回 403。
- **FR-2**：WHEN PAT 允许模型为空或为 null，THEN 任意模型按原路径放行。
  - AC-2.1 [pat-unrestricted]：`modelaccess_test.go::TestAllowedUnrestrictedWhenEmpty`，空列表对任意模型名断言放行。
  - AC-2.2 [pat-column]：双言迁移后两套 journal 各多一条记录且 schema parity 通过，验证位置 `enterprise/packages/db-schema/src/__tests__/migration-inventory.test.ts::journal has exactly 102 entries and must not be renumbered`，断言 journal 含本条迁移且该测试通过（条目总数随后续迁移增长，schema-parity 在整套 db-schema 测试中验证）。
- **FR-3**：WHEN 门户收到不在可见列表内的裸名模型，THEN 返回 40301；可见裸名放行。
  - AC-3.1 [portal-bare-denied]：`enterprise/apps/web-portal/src/app/api/chat/completions/__tests__/model-access.test.ts::裸名不可见模型返回40301`，mock 可见列表只含 `gpt-visible-a`，请求模型 `gpt-hidden-a`，断言状态码 403 与错误码 `40301`。
  - AC-3.2 [portal-bare-allowed]：同文件 `裸名可见虚拟模型放行`，mock 可见列表含虚拟名，断言不再返回 40301（下游 mock 的响应透传）。
- **NFR-1**：校验在配额预留与策略评估之前，不新增任何数据库查询轮次（允许模型随 PAT 验证一次读取）。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | pat-denied | REQ | T-2 | enterprise/apps/gateway/internal/modelaccess/modelaccess_test.go::TestAllowedMatching | 五例匹配布尔与期望一致 |
| AC-1.2 | pat-enforce | REQ | T-3 | enterprise/apps/gateway/internal/server/model_access_test.go::TestEnforceModelAccessRejectsOutsidePATScope | 返回不放行且状态码 403 |
| AC-1.3 | pat-observe | REQ | T-3 | enterprise/apps/gateway/internal/server/model_access_test.go::TestEnforceModelAccessObserveAllows | 放行且状态码不是 403 |
| AC-2.1 | pat-unrestricted | REQ | T-2 | enterprise/apps/gateway/internal/modelaccess/modelaccess_test.go::TestAllowedUnrestrictedWhenEmpty | 空列表任意模型均放行 |
| AC-2.2 | pat-column | REQ | T-1 | enterprise/packages/db-schema/src/__tests__/migration-inventory.test.ts::journal has exactly 102 entries and must not be renumbered | journal 含 0093 条目且该测试通过 |
| AC-3.1 | portal-bare-denied | REQ | T-4 | enterprise/apps/web-portal/src/app/api/chat/completions/__tests__/model-access.test.ts::裸名不可见模型返回40301 | 状态码 403 且错误码 40301 |
| AC-3.2 | portal-bare-allowed | REQ | T-4 | enterprise/apps/web-portal/src/app/api/chat/completions/__tests__/model-access.test.ts::裸名可见虚拟模型放行 | 不返回 40301 |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/modelaccess/... ./internal/auth/... ./internal/server/... && go vet ./...
pnpm -C enterprise --filter @agenticx/db-schema test
pnpm -C enterprise --filter @agenticx/app-web-portal test -- model-access
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/modelaccess/... ./internal/server/... -run 'TestAllowed|TestEnforceModelAccess|TestModeFromEnv' -count=1 && pnpm -C enterprise --filter @agenticx/app-web-portal test -- model-access`

## 8. 回滚方式

`GATEWAY_MODEL_ACCESS_MODE=off` 即回到升级前行为；列保留为空不影响旧代码路径。门户裸名校验回滚需回退该提交。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/gateway/internal/modelaccess/**
enterprise/apps/gateway/internal/auth/pat.go
enterprise/apps/gateway/internal/server/server.go
enterprise/apps/gateway/internal/server/protocol_handlers.go
enterprise/apps/gateway/internal/server/model_access_test.go
enterprise/apps/gateway/internal/server/desktop_audit_handlers_test.go
enterprise/apps/gateway/internal/server/model_access.go
enterprise/apps/gateway/internal/modelaccess/**
enterprise/packages/db-schema/src/schema/api-tokens.ts
enterprise/packages/db-schema/src/mysql-schema/api-tokens.ts
enterprise/packages/db-schema/drizzle/0093_*.sql
enterprise/packages/db-schema/drizzle-mysql/0067_*.sql
enterprise/packages/db-schema/drizzle/meta/_journal.json
enterprise/packages/db-schema/drizzle-mysql/meta/_journal.json
enterprise/packages/db-schema/src/__tests__/**
enterprise/apps/web-portal/src/app/api/chat/completions/route.ts
enterprise/apps/web-portal/src/app/api/chat/completions/__tests__/model-access.test.ts
```

- 不得碰：虚拟模型解析（`internal/virtualmodel/`、`internal/relay/`）、配额判定（`internal/quota/`）、策略评估入口、管理台 PAT 页面。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`。
