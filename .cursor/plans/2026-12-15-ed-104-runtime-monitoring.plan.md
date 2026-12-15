# ED-104 任务与运行时看板

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `26acd0ca4`，2026-12-15，只读核对。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**口径优先级：** `../wave0/06-review.md:9` 为准：**网关指标不能替代任务与运行时看板**；104 与 105（trace 串联）、106（证据导出）、107（告警通知）按**同一次普通业务异常**关联核对，但三者数据源不同、不得互证。`../wave0/06.md:12` 的内部盘点行把网关指标与告警分发并入 104 条目，本计划拆分纠正：网关 Prometheus 指标只算网关面证据来源之一，任务/运行时看板须以各自数据面（agent spans、调度任务）为据。只规划：禁真实数据、账号凭据、联网、启服务、浏览器、集群操作、跑测试、改台账或提交。

---

## 1. Goal

分清三面数据源与证据等级：**任务看板**（调度任务面）、**运行时看板**（agent spans 聚合面）、**网关指标**（Prometheus 注册表面），并设计「同一次普通业务异常」串联核对路径（运行时 span 报错 → trace_id 串联 105 → 告警分发 107 → 证据导出 106 的关联键一致性）。只规划有真实纯逻辑接缝的非重复离线切片；跨系统真实串联与部署面结论标 blocked。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-104。依据：`../wave0/06-review.md:9`（优先）、`../wave0/06.md:12–15`（内部盘点，已修正）。

| # | 事实 | 路径与锚点 | 行号 |
| --- | --- | --- | --- |
| E1 | 网关指标面：Prometheus Registry（含请求阶段/终态、TTFT、TPS、缓存命中、通道健康、活跃流、失败等指标族）经 `/metrics` Handler 暴露；这是网关进程数据，不含任务执行与智能体运行时语义 | `enterprise/apps/gateway/internal/observability/metrics.go` Registry / Handler | 20–30、277 |
| E2 | 运行时看板面（真实纯逻辑）：`buildRuntimeDashboard(spans, agents, users, query, now)` 纯函数聚合——按 trace_id 分组（run 步 metadata 优先取 agent_id/user_id）、trace_id 前缀 `near:` 或 metadata.source=near 判 desktop、24h 窗对前 24h、错误态与趋势、token 分桶、按 agent·model 调用数。路由 `/api/dashboard/runtime` 拉近 2000 条 agent spans 后调用该函数，`RuntimeObserve.tsx` 为展示面 | `enterprise/apps/admin-console/src/lib/runtime-dashboard.ts`；`src/app/api/dashboard/runtime/route.ts`；`src/components/RuntimeObserve.tsx` | 195、41、74 |
| E3 | 任务看板面：调度任务的管理面在 ma-schedules 路由（既有 route 测试），执行引擎在 agent-runtime（scheduler.py/cron.py）；任务列表/运行记录与运行时 spans 是不同数据源，互不替代 | `enterprise/apps/admin-console/src/app/api/admin/ma-schedules/__tests__/route.test.ts`；`enterprise/apps/agent-runtime/ma_agent_runtime/scheduler.py`、`cron.py` | — |
| E4 | 运行时看板既有覆盖仅三例：24h 对前日计数、空前窗不虚构百分比、按用户过滤不丢选项列表。未覆盖：source 过滤（desktop/web 判定）、model/service 过滤下的 countedModelSpans 计数收窄、token 分桶边界（恰 100 落 100-500） | `enterprise/apps/admin-console/src/lib/__tests__/runtime-dashboard.test.ts:30–121` | 30 |
| E5 | 串联关联键：运行时 span 的 `trace_id` 与 105 的调用链详情、107 的告警分发（alertdispatch 按来源 policy_hit/budget/chain 自检触发）共享同一 trace/来源语义，但三面落点不同（spans 表、traces 详情路由、告警通道），同一次异常的跨面一致性无现成离线用例 | `runtime-dashboard.ts` TraceBundle（:88）；`enterprise/apps/gateway/internal/alertdispatch/`；ED-105/107 计划 | 88 |
| E6 | 告警分发纯逻辑已覆盖（去重窗口、过期重发、通道限流、MinSeverity 过滤、链自检防篡改），属 107 面，本计划不重复 | `enterprise/apps/gateway/internal/alertdispatch/alertdispatch_test.go`（TestDedupWindow 等 10 例） | 156 |

三面分工（展示 / 统计 / 数据来源）：

| 面 | 展示 | 统计逻辑 | 数据来源 |
| --- | --- | --- | --- |
| 任务看板 | ma-schedules 管理面 | 任务 CRUD/运行记录（既有 route 测试） | agent-runtime scheduler/cron 落库 |
| 运行时看板 | RuntimeObserve | `buildRuntimeDashboard` 纯聚合（E2/E4） | agent spans 近 2000 条（route 拉取） |
| 网关指标 | `/metrics`（Prometheus 抓取） | registry 指标族（E1） | gateway 进程内计数器 |

## 3. In scope / Out of scope

### In scope

- 本计划文档：三面证据拆分、同一次异常串联设计、§5.2 离线切片。
- 切片仅限 `buildRuntimeDashboard` 中 E4 未覆盖的真实纯分支。

### Out of scope

- 网关 `/metrics` 抓取真值、部署拓扑、告警真实送达（107）、证据包导出实装（106 口径未定）、trace 全量采样口径（105 待确认）。
- 新增看板页面、改聚合口径（窗口/分桶/过滤语义）、以网关指标数值给运行时看板背书。

## 4. 契约引用

无主规划 C-编号。现行契约以代码为准：

- 运行时看板入参：`RuntimeSpan{trace_id, step_kind, status, model, provider, input/output/total_tokens, duration_ms, created_at, metadata}` 与 `RuntimeDashboardQuery{userId?, agentId?, model?, service?, source?: ""|"desktop"|"web"}`（runtime-dashboard.ts:1–35、route.ts:18–24）。
- 来源判定：`trace_id` 前缀 `near:` 或任一 span 的 `metadata.source === "near"` 为 desktop，其余 web（:140–145 附近 bundleSpans）。
- 模型计数收窄：`countedModelSpans` 只计 step_kind=model 且满足 model/service 过滤的 spans（:174–182）；token 分桶下界含、上界不含（:76–83、:262）。
- 串联键：`trace_id`（105 详情路由与运行时分组共用）。

## 5. 改动清单

### 5.1 本计划阶段（唯一）

- 位置：`.cursor/plans/pending/2026-12-15-ed-104-runtime-monitoring.plan.md`
- 改之前：空模板骨架（74 行占位）。
- 改之后：按 §2 三面证据填满；无代码改动。

### 5.2 离线切片：buildRuntimeDashboard 未覆盖分支（实施阶段）

- **文件（精确）**：扩展 `enterprise/apps/admin-console/src/lib/__tests__/runtime-dashboard.test.ts`（沿用既有合成 span 夹具风格，不新建文件）。
- **真实运行函数**：`buildRuntimeDashboard(spans, agents, users, query, now)` 纯函数；无 DB、无网络、无 fetch（route/controller 不参与）。
- **独立断言（E4 未覆盖，不重复既有三例）**：
  1. 来源过滤：三条独立 trace 分别仅有 `near:` 前缀、仅有 `metadata.source="near"`、两者均无。分别筛选 desktop/web，断言请求数为 2/1，核对各自不同的 token 合计，`filters.sources` 均列两类。
  2. 模型过滤计数收窄：一条 trace 含 model=A、B 两步，`query.model="A"` 时 tokens 只计 A 步、错误步计数随之收窄。
  3. 分桶边界：trace 总 token 恰 99 与恰 100 两条，断言分别落 `<100` 与 `100-500` 桶各 1。
- **串联设计（不落测试）**：同一次异常的关联键登记为 trace_id + span.status=error；105 详情、107 告警、106 导出的跨面一致性须在有真实数据面时另行验证，本切片不以合成夹具冒充串联已验。

## 6. FR / NFR / AC

- **FR-1 运行时聚合纯逻辑**：WHEN 以合成 spans 调用 buildRuntimeDashboard，THEN 来源/模型过滤与分桶边界按 §4 契约成立，既有三例语义不被改动。
  - AC-1.1：`runtime-dashboard.test.ts` 新增三用例断言 §5.2 的 1–3 组；既有用例（计数/空前窗/用户过滤）仅回归不重写。
- **FR-2 三面不互证**：WHEN 报告 104 状态，THEN 任务、运行时、网关三面分别给数据源证据，任一面数值不给另一面背书。
  - AC-2.1：实施报告对照 `buildRuntimeDashboard`（runtime-dashboard.ts:195）与 §2 三面表登记各自入口行号（metrics Handler、dashboard route、ma-schedules 路由），缺面标 blocked。
- **FR-3 同一次异常串联口径**：WHEN 描述 104 与 105/106/107 的关联，THEN trace_id 只作为运行时分组键与跨面候选线索；同一 trace 中可能存在多次错误，不推定唯一关联。各面无法定位同一次异常时标 blocked。
  - AC-3.1：实施报告列串联登记表（键、每面落点、未验原因）；以 `bundleSpans` 的 trace_id 分组与 alertdispatch 来源枚举为据。

- **NFR-1**：切片纯离线合成：内存 spans、无真实 trace 数据、不抓 /metrics、不启服务不连库。

## 7. 测试命令

本计划不执行测试。实施阶段定向命令：

```bash
cd enterprise && ./node_modules/.bin/vitest run --no-cache apps/admin-console/src/lib/__tests__/runtime-dashboard.test.ts
```

### 7.1 完成判定

- 本计划：文档落盘且 `check-plan` 通过。切片判定（AC-1.1）须待实施授权后复跑上列命令，不在本计划内验收。

## 8. 待决事项（不擅定）

| 编号 | 事项 | 影响 |
| --- | --- | --- |
| D1 | 运行时看板采样口径（近 2000 条截断是否接受为看板口径，与 105 全量/采样待确认联动） | 运行时面统计可信度 |
| D2 | 任务看板与运行时看板是否同页呈现及口径（现为两套面） | 展示层 |
| D3 | 106 证据包口径与 107 三档通知定版后，串联硬门何时设立 | FR-3 升格条件 |

## 9. 回滚方式

本计划仅文档。切片仅在既有测试文件新增用例，回滚即删除新增用例。

## 10. 越界边界（no-scope-creep）

本阶段唯一允许写：

```text
.cursor/plans/pending/2026-12-15-ed-104-runtime-monitoring.plan.md
```

- 实施阶段唯一允许改：`enterprise/apps/admin-console/src/lib/__tests__/runtime-dashboard.test.ts`（新增 §5.2 三用例）。
- 不得碰：生产代码（runtime-dashboard.ts、dashboard 路由、gateway observability/alertdispatch）、台账 `.rdflow/`、树外脚本；不以网关指标替代任务/运行时证据。

## 11. 明确不做（本计划）

- 不跑测试、不连库、不启服务、不抓指标、不开浏览器、不触集群。
- 不改聚合口径（窗口、分桶、来源判定），不新造看板页面。
- 不把同一次异常串联写成已验（跨面一致性 blocked）。
