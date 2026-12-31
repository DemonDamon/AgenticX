# AGW-43 高风险调用人工批准

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw42-44-governance`，提交 `017f64f86`，2026-12-31。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

已发布访问规则可以把效果设为需批准；网关为高风险工具调用开出唯一一张审批单，批准一次且参数不变才能继续；拒绝或超时结束本次调用。策略 hold 规划不再另建第二张确认单。

## 2. 根因与证据

对应主规划 AGW-43，并与 `pending/2026-09-23-enterprise-policy-hold` 合并状态模型。

主规划原文：

- **FR-1** 审批绑定用户、Agent 链、工具、参数摘要和规则版本。任何一项变化都要重新批准。
- **FR-2** 批准只用一次，有有效期；拒绝和超时都结束本次调用。
- **FR-3** 写操作执行必须带幂等键；结果不明时停下来由人确认，不自动重试。
- **FR-4** 发起人不能批准自己的高风险请求，除非规则明确允许。
- **AC：** 参数替换、重复批准、并发批准、过期、发起人自批均有测试。
- **规划要求：** 开工前与 policy-hold 规划合并状态模型，只保留一张审批单。

| 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- |
| 访问规则 `effect` 只接受 `allow`/`deny` | `admin-console/src/lib/access-rules-shared.ts` `AccessRuleEffect`、`validateAccessRuleInput` | 4、80 |
| Go 求值只认 deny 与 allow，deny 优先 | `internal/authz/eval.go` `Evaluate` | 39 至 70 |
| 策略引擎动作只有 block/redact/warn，没有 hold | `enterprise/packages/policy-engine/types.go` `Action` | 12 至 18 |
| TS 策略动作同样没有 hold | `enterprise/features/policy/src/types.ts` `PolicyRuleAction` | 2 |
| policy-hold 规划尚未落地，仓库无 `enterprise_policy_holds` | 检索 `policy_holds` / `ActionHold` 无业务命中 | 无 |
| 跨境 `require_approval` 仍是硬拒绝，不是审批单 | `iam-core/src/compliance-service.ts`；`server/crossborder_integration.go` | compliance 8 |
| MCP 执行点在 `invokeTool`，访问守卫在配额之前 | `internal/mcphost/host.go` `invokeTool` | 226 至 229 |
| 工具元数据可带 Metadata，当前未标写操作 | `mcphost/types.go` `Tool.Metadata` | 16 |
| 门户聊天错误走通用失败标题 | `web-portal/src/components/MachiChatView.tsx` | 1165 |
| ECP `approval_requests` 服务能力上架，不是工具调用单 | `db-schema/src/schema/ecp-approval.ts` | 28 至 51 |
| IAM policy verbs 无 `approve` | `iam-core/src/scope-registry.ts` | 15 |
| 迁移水位 PG `0098`、MySQL `0072`、表数 129 | `migration-inventory.test.ts`；`schema-parity.test.ts` | inventory 22 至 34；parity 57 |
| AGW-42 已留审计事件类型 `approval` | `packages/core-api/src/audit.ts` | 11 |

### 与 policy-hold 规划的逐条取舍

| 冲突点 | policy-hold 原文 | 本规划取舍 |
| --- | --- | --- |
| 动作名 | 策略动作 `hold`，避开跨境 `require_approval` 字符串 | 访问规则效果用 `require_approval`。策略内容规则本期仍不增加 `hold`；若日后做内容确认，复用本表 `kind=policy_hold`，不建 `enterprise_policy_holds` |
| 表 | 新表 `enterprise_policy_holds` | 只建 `enterprise_approval_tickets` |
| 绑定摘要 | `tenant+user+model+last_user_text` | 访问规则单绑定 `tenant+user+agent_chain+tool+params_sha256+rule_version`。内容 hold 若接入，摘要算法另列 `kind` 字段，不混用 |
| 自批 | 允许提单人与批准人同一人 | 默认禁止自批；仅当命中规则 `allow_self_approve=true` 才允许 |
| 过期 | 15 分钟，读取时计算，status 留 pending | 同样 15 分钟、读取时计算；超时后本次调用结束，重试须开新单 |
| 批准入口 | 只在管理台，门户不提供批准路由 | 管理台提供批准；门户提供待批准列表与批准/拒绝（本期接通门户）。桌面个人模式审批不改，企业桌面入口延期 |
| 重试头 | `x-agenticx-policy-hold` | 工具重试头 `x-agenticx-approval-ticket`。内容 hold 日后用同一头或并列头，但只消费本表一行 |
| 同时命中 block 与 hold | block 优先 | deny 优先于 require_approval；require_approval 优先于 allow |
| 跨境 require_approval | 保持直接拒绝 | 维持，不改成审批单 |
| 员工自批门户 | 前台不提供自批 | 门户批准仍校验非本人，除非规则允许 |

## 3. In scope / Out of scope

### In scope

- 访问规则效果增加 `require_approval`，规则增加 `allow_self_approve`。
- 新表 `enterprise_approval_tickets` 双方言。
- 求值器：deny > require_approval > allow。
- MCP `invokeTool`：需批准时开单并拒绝执行；带有效已批准单则消费一次后执行。
- 写类工具要求 `Idempotency-Key`；同一键结果不明不自动重试。
- 管理台：规则可配需批准；审批列表与批准/拒绝。
- 门户：待批准卡片与批准入口；工具 409 显示等待批准而不是普通失败。
- 审计事件 `approval`。
- 网关内部批准 API 供门户/管理台调用，或管理台/门户直接写同一张表。本期门户与管理台各自 API 写同一 store 口径。

### Out of scope

- 实现策略内容 `hold` 的请求拦截（只预留 `kind=policy_hold`）。
- 改跨境 `require_approval`。
- 改桌面个人模式审批。
- 企业桌面收件箱（延期）。
- IM 批准入口（延期）。
- 多级会签。
- 改配额账本与选模。
- 模型入口的 require_approval（本期只拦工具；模型规则若配该效果，模拟返回 require_approval，模型入口按拒绝处理并写明）。

说明：主规划落点含访问规则效果。模型调用的人工批准若规则配在 model 资源上，`enforceAccessRules` 在 enforce 模式下视为未批准而拒绝，不自动开模型单。工具是本期执行点。

## 4. 契约引用

C-03：效果字段扩展为 `allow` / `deny` / `require_approval`，仍是结构化字段，不引入表达式。拒绝优先于需批准，需批准优先于允许。

C-04：仍受 `GATEWAY_ACCESS_RULES_MODE` 约束。`observe` 下需批准只记日志仍执行；`enforce` 下未持有效批准单则不调用 backend。

### 4.1 规则字段

`enterprise_access_rules.effect` 增加取值 `require_approval`。
新增列 `allow_self_approve` boolean NOT NULL 默认 false。

快照 JSON 增加 `allowSelfApprove`。

### 4.2 审批单表 `enterprise_approval_tickets`

| 列 | 口径 |
| --- | --- |
| id | ulid PK |
| tenant_id | 非空 |
| kind | `access_require_approval` / `policy_hold` |
| requester_id | 业务用户 |
| agent_chain | json 字符串数组 |
| resource_type | `tool` / `model` |
| resource_value | 如 `catalog/search` |
| params_sha256 | char(64) |
| rule_id | 命中规则 |
| rule_version | 快照 version |
| allow_self_approve | boolean |
| status | `pending` / `approved` / `rejected` |
| approver_id | 可空 |
| expires_at | created_at + 15min |
| decided_at | 可空 |
| consumed_at | 可空 |
| created_at / updated_at | 常规 |

索引 `(tenant_id, requester_id, status, created_at)`。

参数摘要：

```text
sha256_hex( canonical_json(args) )
```

`canonical_json`：对象键排序后的 UTF-8 JSON。数组保持顺序。

### 4.3 状态机

```mermaid
flowchart LR
  hit[命中 require_approval] --> pending[pending]
  pending -->|approve 未过期且非自批或规则允许| approved[approved]
  pending -->|reject| rejected[rejected]
  pending -->|now 大于 expires_at| expired[视为 expired]
  approved -->|参数摘要与绑定字段一致的一次重试| consumed[consumed_at 写入]
```

- 过期不改 status，读取时判定。批准过期单返回 409。
- 已 consumed 不能第二次放行。
- 并发批准：`UPDATE ... WHERE status=pending`，只有一行成功。
- 参数、用户、链、工具、规则版本任一变化：旧单不可用，重新开单。

### 4.4 网关行为

`mcpAccessGuard` 在 `Evaluate` 之后：

- `deny` / `default_deny`：保持现逻辑。
- `require_approval` 且 mode=observe：放行并打日志。
- `require_approval` 且 mode=enforce：
  1. 请求 context 或 MCP 头带来 ticket id 时，校验并消费。
  2. 否则插入 pending 单，返回错误 `mcp:approval_required`，HTTP 层 409，正文含 `ticket_id`。不调用 backend。

MCP 传输从 HTTP 头 `Idempotency-Key` 与 `X-Agenticx-Approval-Ticket` 读入 context。`protocol.go` / streamable 处理时写入。

写类工具判定：工具名匹配 `^(write|create|update|delete|put|post|remove|execute)_` 或 Metadata `write=true`。enforce 批准模式下写操作无幂等键：拒绝，错误 `mcp:idempotency_key_required`。

幂等：Host 内存记录 `tenant|tool|key` → `ok` / `unknown`。若上次 `unknown`，再次调用返回 `mcp:idempotency_unknown`，不自动重试 backend。

### 4.5 批准 API

管理台：

- `GET /api/approval-tickets` scope `policy:read`
- `POST /api/approval-tickets/[id]` body `{ "decision": "approve" | "reject" }` scope `policy:publish`（不新增 IAM 目录项，避免扩大 scope 表；policy-hold 曾要求 `policy:approve`，本规划用已有 publish 权限批准，并在取舍表说明）

门户：

- `GET /api/approval-tickets` 当前用户可见：本人发起的单，以及角色含 admin/owner 的待批单
- `POST /api/approval-tickets/[id]` 同上 decision；自批按单上 `allow_self_approve`

界面文案：「等待批准」「已批准，请用相同参数重试」「已拒绝」「已过期」。不出现内部路径。

### 关键决策与不变量

- 只有一张审批单表。
- 自批默认禁止。
- 批准一次有效。
- 观察模式不阻断。
- 不改 desktop。

## 5. 改动清单

### T-1 schema

- PG `0099_enterprise_approval_tickets.sql`，MySQL `0073_enterprise_approval_tickets.sql`；访问规则加 `allow_self_approve`；journal、inventory 98→99、SQL 100→101、parity 表数 129→130、MySQL 0073。

### T-2 求值与共用样例

- `authz.Evaluate` 识别 `require_approval`；`cases.json` 增加样例；TS `evaluateAccess` 同步。`Allowed` 在 require_approval 时为 false，`reason=require_approval`。

### T-3 网关开单、消费、幂等

- 新建 `internal/approval` 内存+可选数据库 store；`invokeTool` 接入；MCP 头注入。测试不连真实库时用内存 store。

### T-4 管理台与门户

- 规则表单 custom 效果可选需批准；审批页；门户列表与按钮；聊天 409 等待文案。

## 6. FR / NFR / AC

- **FR-1**：WHEN 已发布规则效果为需批准且模式为 enforce，THEN 工具不执行并产生 pending 单，单上绑定用户、链、工具、参数摘要、规则版本。
  - AC-1.0 [schema-table]：`schema-parity.test.ts::creates approval tickets table in both dialects`
  - AC-1.1 [open-ticket]：`internal/mcphost/approval_test.go::TestRequireApprovalOpensTicketAndSkipsBackend`
  - AC-1.2 [eval-require]：`internal/authz/eval_test.go::TestSharedCases/require-approval`
- **FR-2**：WHEN 批准后以相同绑定重试，THEN backend 调用一次且单被消费；WHEN 再次使用同一单，THEN 拒绝。拒绝或过期结束调用。
  - AC-2.1 [consume-once]：`internal/approval/ticket_test.go::TestConsumeOnce`
  - AC-2.2 [reject-ends]：`internal/approval/ticket_test.go::TestRejectEndsCall`
  - AC-2.3 [expire]：`internal/approval/ticket_test.go::TestExpiredTicketRejected`
  - AC-2.4 [concurrent]：`internal/approval/ticket_test.go::TestConcurrentApproveOnlyOnce`
- **FR-3**：WHEN 参数摘要变化，THEN 旧单不可用。WHEN 写工具无幂等键，THEN 拒绝。WHEN 上次结果不明，THEN 不自动重试。
  - AC-3.1 [param-change]：`internal/approval/ticket_test.go::TestParamChangeRequiresNewTicket`
  - AC-3.2 [idempotency-required]：`internal/mcphost/approval_test.go::TestWriteToolRequiresIdempotencyKey`
  - AC-3.3 [unknown-no-retry]：`internal/mcphost/approval_test.go::TestUnknownIdempotencyDoesNotRetry`
- **FR-4**：WHEN 发起人批准自己的单且规则未允许自批，THEN 拒绝；WHEN 规则允许自批，THEN 可通过。
  - AC-4.1 [no-self]：`internal/approval/ticket_test.go::TestSelfApproveDenied`
  - AC-4.2 [allow-self]：`internal/approval/ticket_test.go::TestSelfApproveAllowedByRule`
- **FR-5**：WHEN 门户用户打开待批准页，THEN 能看到 pending 单并提交决定。
  - AC-5.1 [portal-route]：`web-portal/src/app/api/approval-tickets/__tests__/route.test.ts::lists pending tickets`

- **NFR-1**：界面不出现内部路径与环境变量名。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.0 | schema-table | REQ | T-1 | enterprise/packages/db-schema/src/__tests__/schema-parity.test.ts::creates approval tickets table in both dialects | 双方言有表 |
| AC-1.1 | open-ticket | REQ | T-3 | enterprise/apps/gateway/internal/mcphost/approval_test.go::TestRequireApprovalOpensTicketAndSkipsBackend | CallTool 次数 0 |
| AC-1.2 | eval-require | REQ | T-2 | enterprise/apps/gateway/internal/authz/eval_test.go::TestSharedCases/require-approval | reason=require_approval |
| AC-2.1 | consume-once | REQ | T-3 | enterprise/apps/gateway/internal/approval/ticket_test.go::TestConsumeOnce | 第二次失败 |
| AC-2.2 | reject-ends | REQ | T-3 | enterprise/apps/gateway/internal/approval/ticket_test.go::TestRejectEndsCall | 拒绝后不可消费 |
| AC-2.3 | expire | REQ | T-3 | enterprise/apps/gateway/internal/approval/ticket_test.go::TestExpiredTicketRejected | 过期 409 语义 |
| AC-2.4 | concurrent | REQ | T-3 | enterprise/apps/gateway/internal/approval/ticket_test.go::TestConcurrentApproveOnlyOnce | 仅一次成功 |
| AC-3.1 | param-change | REQ | T-3 | enterprise/apps/gateway/internal/approval/ticket_test.go::TestParamChangeRequiresNewTicket | 摘要不同不可消费 |
| AC-3.2 | idempotency-required | REQ | T-3 | enterprise/apps/gateway/internal/mcphost/approval_test.go::TestWriteToolRequiresIdempotencyKey | 无键拒绝 |
| AC-3.3 | unknown-no-retry | REQ | T-3 | enterprise/apps/gateway/internal/mcphost/approval_test.go::TestUnknownIdempotencyDoesNotRetry | backend 不二次调用 |
| AC-4.1 | no-self | REQ | T-3 | enterprise/apps/gateway/internal/approval/ticket_test.go::TestSelfApproveDenied | 自批失败 |
| AC-4.2 | allow-self | REQ | T-3 | enterprise/apps/gateway/internal/approval/ticket_test.go::TestSelfApproveAllowedByRule | 允许时成功 |
| AC-5.1 | portal-route | REQ | T-4 | enterprise/apps/web-portal/src/app/api/approval-tickets/__tests__/route.test.ts::lists pending tickets | 返回 pending |

## 7. 测试命令

```bash
cd enterprise/apps/gateway && go test ./internal/authz/... ./internal/approval/... ./internal/mcphost/... ./internal/server/... -count=1 && go vet ./internal/authz/... ./internal/approval/... ./internal/mcphost/... ./internal/server/...
pnpm -C enterprise --filter @agenticx/db-schema test
pnpm -C enterprise --filter @agenticx/app-admin-console test -- access-rules
pnpm -C enterprise --filter @agenticx/app-web-portal test -- approval-tickets
```

### 7.1 完成判定

- 判定命令：`cd enterprise/apps/gateway && go test ./internal/authz/... ./internal/approval/... ./internal/mcphost/... ./internal/server/... -count=1 && go vet ./internal/authz/... ./internal/approval/... ./internal/mcphost/... && cd ../../.. && pnpm -C enterprise --filter @agenticx/db-schema test`

## 8. 回滚方式

将相关规则改回 allow/deny 并发布。`GATEWAY_ACCESS_RULES_MODE=off` 关闭本能力。回退本提交。

## 9. 越界边界（no-scope-creep）

```text
enterprise/packages/db-schema/**
enterprise/apps/admin-console/**
enterprise/apps/web-portal/**
enterprise/apps/gateway/internal/authz/**
enterprise/apps/gateway/internal/approval/**
enterprise/apps/gateway/internal/mcphost/**
enterprise/apps/gateway/internal/server/**
.cursor/plans/2026-12-31-agw-43-require-approval.plan.md
.cursor/plans/pending/2026-12-31-agw-43-require-approval.plan.md
```

- 不得碰：`desktop/**`、`internal/quota/**`、`internal/virtualmodel/select.go`、`internal/identity/**`、策略引擎 block/redact/warn 匹配器、跨境判定。
- 清单以外先问用户。

## 10. 观察到但未处理

- 策略内容 hold 未实施，只预留 kind。
- 企业桌面与 IM 批准入口延期。
- 模型资源上的 require_approval 在 enforce 下按拒绝处理，不开模型单。
- 未新增 `policy:approve` scope，批准复用 `policy:publish`。
