# AGW-44 发布前历史回放

Planned-with: grok-4.7-xhigh-fast
Suggested-Impl-Model: grok-4.7-xhigh-fast
Plan-Kind: sub
Parent-Plan: 2026-12-30-enterprise-agent-gateway-master
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/agw42-44-governance`，提交 `53c8e1b9e`，2026-12-31。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

管理员在发布访问规则或路由规则前，用只读历史审计做回放：列出新增拒绝、新增放行和受影响对象；路由回放给出模型分布与成本估算并标明估算。不重放真实调用，不调上游，不执行工具。缺字段计入「无法判断」。

## 2. 根因与证据

对应主规划 AGW-44，依赖 AGW-11、AGW-21。

- **FR-1** 对草稿访问规则回放：列出新增拒绝、新增放行、受影响的用户、Agent 和工具。
- **FR-2** 对草稿路由规则回放：估算模型分布和成本变化。时延与质量只能给历史参考，界面注明是估算。
- **FR-3** 不重放真实调用，不调用上游，不执行工具。
- **FR-4** 历史记录缺少判定字段时单列「无法判断」，不计入通过。
- **AC：** 固定数据集结果可复现；回放期间上游与工具的调用数为 0；一份会误伤的规则能在发布前显示受影响清单。

| 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- |
| 访问规则仅有单次模拟，没有批量历史回放 | `admin-console/src/app/api/access-rules/simulate/route.ts` | 全文 |
| TS 求值器 `evaluateAccess` 可对草稿规则重算 | `admin-console/src/lib/access-rules-eval.ts` | 29 至 45 |
| 审计查询可读历史事件，含 user/model/mcp 字段 | `features/audit/src/services/pg-store.ts` `rowToAuditEvent` | 29 至 76 |
| 审计事件尚未向前端映射 `business_user_id`、`agent_id` | 同上；schema 已有列 | gateway-audit-events.ts 43 至 45 |
| 选模决策在 `virtualmodel.Select`，会读 sticky/时延 | `internal/virtualmodel/select.go` `Select` | 94 |
| 管理台虚拟模型草稿存在 store，发布前可读取 | `admin-console/src/lib/virtual-models-store.ts` | 全文 |
| 当前无回放任务表或页面 | 检索 replay 无管理台页 | 无 |

## 3. In scope / Out of scope

### In scope

- 管理台回放任务：创建、查询结果。
- 访问规则草稿回放与路由草稿回放。
- 审计映射补上 `business_user_id`、`agent_id`、`execution_agent_id`，只读。
- 固定数据集单测。
- 页面注明成本与分布是估算。

### Out of scope

- 调用上游模型或 MCP。
- 改选模运行时语义、sticky、配额账本。
- 自动发布规则。
- 桌面端。
- 把回放结果写回审计链。

## 4. 契约引用

依赖 AGW-21 求值语义与 AGW-11 决策记录字段。回放使用草稿规则，不读取运行中快照作为唯一输入。

### 4.1 任务接口

`POST /api/replay-jobs` scope `policy:read`

```json
{ "kind": "access_rules" | "routing", "draftAccessRules": [], "draftVirtualModels": [] }
```

同步计算并返回 job id。`GET /api/replay-jobs/[id]` 返回结果。任务存在进程内存，重启丢失；测试不依赖持久化。

### 4.2 访问规则回放

对每条历史事件：

1. 若缺少用户 id（`business_user_id` 与 `user_id` 都空）或缺少资源（model 与 mcp 工具都空），计入 `unknown`。
2. 资源：有 `mcp_tool_name` 则为 tool `{mcp_server}/{mcp_tool_name}`，否则 model=`model`。
3. Agent 链：有 `execution_agent_id` 则 `[execution_agent_id]`，否则空链。
4. 分配键：`all` + 用户 id。缺部门/组信息不因此判无法判断。
5. 用**当前已发布规则**算 baseline，用**草稿规则**算 draft。
6. baseline 允许且 draft 拒绝 → `newly_denied`；baseline 拒绝且 draft 允许 → `newly_allowed`。
7. `require_approval` 视为未直接放行，计入 newly_denied 若 baseline 为允许。

输出：计数、受影响 `userIds`/`agentIds`/`tools`/`models`。

### 4.3 路由回放

对 `event_type=chat_call` 且有 `model` 的历史：

1. 缺 model → unknown。
2. 草稿虚拟模型若包含该请求模型名，按草稿 targets 的 weight 归一化分配计数；否则保持历史模型。
3. 成本估算：`total_tokens * 0.000001` 美元，按目标模型汇总。界面写「估算」。
4. 不调用 `Select`，避免改 sticky。分布算法是确定性的：按事件 id 排序后处理。

### 4.4 页面

`/admin/replay`：选择访问规则或路由、粘贴/加载当前草稿、运行、展示结果。文案含「估算」「无法判断」。不出现内部路径。

### 关键决策与不变量

- 回放只读。
- 同一输入得到同一输出。
- 无法判断不计入通过。

## 5. 改动清单

### T-1 审计字段映射

- `core-api` AuditEvent 与 pg/mysql/local store 增加 `business_user_id`、`agent_id`、`execution_agent_id`。

### T-2 回放引擎与 API

- 新建 `admin-console/src/lib/history-replay.ts` 与 API、内存 job 表。

### T-3 页面与导航

- `/admin/replay` 页面；平台导航。

## 6. FR / NFR / AC

- **FR-1**：WHEN 草稿访问规则比已发布更严，THEN 回放列出新增拒绝及受影响用户/Agent/工具。
  - AC-1.1 [newly-denied]：`admin-console/src/lib/__tests__/history-replay.test.ts::lists newly denied users and tools`
  - AC-1.2 [audit-fields]：`enterprise/apps/admin-console/src/lib/__tests__/history-replay.test.ts::reads business user and agent fields`，事件含 `business_user_id` 与 `agent_id` 时回放使用这些字段。
- **FR-2**：WHEN 回放草稿路由，THEN 返回模型分布与成本估算，结果对象含 `estimate: true`。
  - AC-2.1 [routing-estimate]：`history-replay.test.ts::estimates routing distribution and cost`
- **FR-3**：WHEN 运行回放，THEN 不发起 HTTP 上游或工具调用。引擎为纯函数，测试注入事件数组，不创建网络客户端。
  - AC-3.1 [no-side-effects]：`history-replay.test.ts::does not require network`
- **FR-4**：WHEN 历史缺用户或资源字段，THEN 计入 unknown，不计入 newly_allowed。
  - AC-4.1 [unknown-fields]：`history-replay.test.ts::counts missing fields as unknown`
- **FR-5**：WHEN 同一数据集跑两次，THEN 结果深相等。
  - AC-5.1 [reproducible]：`history-replay.test.ts::is reproducible for the same dataset`
- **FR-6**：WHEN 管理员打开回放页，THEN 导航含该入口。
  - AC-6.1 [nav-replay]：`enterprise/apps/admin-console/src/lib/__tests__/admin-platform-sections.test.ts::accepts the platform slugs that share /admin/[section]`，列表含 `replay`。

- **NFR-1**：界面注明估算与无法判断。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | newly-denied | REQ | T-2 | enterprise/apps/admin-console/src/lib/__tests__/history-replay.test.ts::lists newly denied users and tools | 受影响清单非空 |
| AC-1.2 | audit-fields | REQ | T-1 | enterprise/apps/admin-console/src/lib/__tests__/history-replay.test.ts::reads business user and agent fields | 使用 business_user_id 与 agent_id |
| AC-2.1 | routing-estimate | REQ | T-2 | enterprise/apps/admin-console/src/lib/__tests__/history-replay.test.ts::estimates routing distribution and cost | estimate true |
| AC-3.1 | no-side-effects | REQ | T-2 | enterprise/apps/admin-console/src/lib/__tests__/history-replay.test.ts::does not require network | 纯函数返回 |
| AC-4.1 | unknown-fields | REQ | T-2 | enterprise/apps/admin-console/src/lib/__tests__/history-replay.test.ts::counts missing fields as unknown | unknown=1 |
| AC-5.1 | reproducible | REQ | T-2 | enterprise/apps/admin-console/src/lib/__tests__/history-replay.test.ts::is reproducible for the same dataset | 两次相等 |
| AC-6.1 | nav-replay | REQ | T-3 | enterprise/apps/admin-console/src/lib/__tests__/admin-platform-sections.test.ts::accepts the platform slugs that share /admin/[section] | 含 replay |

## 7. 测试命令

```bash
pnpm -C enterprise --filter @agenticx/app-admin-console test -- history-replay
pnpm -C enterprise --filter @agenticx/feature-audit test
```

### 7.1 完成判定

- 判定命令：`pnpm -C enterprise --filter @agenticx/app-admin-console test -- history-replay`

## 8. 回滚方式

回退本提交。回放为只读，不影响线上放行。

## 9. 越界边界（no-scope-creep）

```text
enterprise/packages/core-api/**
enterprise/features/audit/**
enterprise/apps/admin-console/**
.cursor/plans/2026-12-31-agw-44-history-replay.plan.md
.cursor/plans/pending/2026-12-31-agw-44-history-replay.plan.md
```

- 不得碰：`internal/quota/**`、`internal/virtualmodel/select.go`、`desktop/**`、网关转发路径。

## 10. 观察到但未处理

- 回放任务存在进程内存，多副本不共享。
- 未把部门/组分配键纳入历史回放，缺这些键时仍按用户 id 与 all 判定。
