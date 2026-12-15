# ED-105 调用链追踪核验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `de0335f6b`，2026-12-15，只读核对。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**口径边界：** 与 ED-104 分界：104 是聚合统计面（`buildRuntimeDashboard`），105 是单 trace 详情面。按复核口径：**trace_id 只是分组/关联键，不等于唯一错误**（同 trace 可含多步错误）；不用 104 聚合或网关指标代证详情完整性。上一版漏查实际详情入口（admin metering agent-traces 页面与桌面写入格式），本版退修：详情面实际有**两个**并存入口（见 §2 E3/E4），不得由单一路由的校验限制推定桌面 trace 不可查，也不得预设需要放宽该校验。只规划：禁真实数据、账号凭据、联网、启服务、集群操作、浏览器、跑测试、改台账或提交。

---

## 1. Goal

核清普通业务链路追踪的实际路径——**来源写入**（网关与桌面两路）、**两套详情面读回**（metering agent-traces 页与 /api/traces 详情页，消费者与组装逻辑各异）、**关联**（trace_id 与会话/104 聚合的键关系及错误计数口径差异）、**缺口**（步序完整性、采样口径）——优先为实际详情路径中未覆盖的非重复纯逻辑规划离线证据，保留详情组装纯逻辑范围，不新造完整性契约。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-105。依据：`../wave0/06-review.md:9`、`../wave0/06.md:13`（内部盘点）、ED-104 已合入结论。

**来源（写入）两路：**

- 网关路：`TraceReporter.ReportAsync`（gateway/internal/metering/trace_reporter.go:51）异步 upsert `agent_token_traces`，键 (tenant_id, trace_id, step_no)；tenant 非法/trace 空/step_no≤0 静默丢弃；无采样门（调用方口径未核）。
- 桌面路：portal `POST /api/desktop/agent-traces`，逐 span 校验 `trace_id` 匹配 `^near:[A-Za-z0-9._:-]{1,120}$`（route.ts:7、34）、step_no 为 ≥1 整数、step_kind/status 枚举、整数非负、model/provider/error_message 长度上限；通过后覆写 metadata 的 user_id/source、按租户策略剥离 content 摘录（失败默认剥离），批量上限 200。既有测试覆盖：401、非法 trace_id、批量超限、metadata 覆写、摘录剥离/保留/失败剥离。

**详情两面（并存，互不替代）：**

| 面 | 入口与消费者 | 组装逻辑 | 适用 trace 家族 |
| --- | --- | --- | --- |
| A. metering agent-traces 页 | 页面 `agent-traces-page.tsx:333`（列表详情 loadDetail）与 `:1575`（会话选中联动详情）均调 `GET /api/agent-traces?trace_id=`；路由（api/agent-traces/route.ts:11–14）以 `getAgentTrace(traceId)` 直查并按 step_no 升序（db-stores/postgresql/agent-trace-store.ts:85–92），**无 ULID 格式限制**；`catalog=1` 时经 `buildObservationCenter` 聚合列表 | store 直查排序 + observation-center 分组 | 桌面 `near:` 家族（写入格式见上）与网关 spans 并存同一表 |
| B. traces 详情页 | 页面 `app/traces/[traceId]/page.tsx:47` 调 `GET /api/traces/${traceId}`；路由先 26 位 ULID 校验（route.ts:9），再并行组装 portalLogs + modelSpans + deepResearchRun 经 `assembleTraceTimeline`（trace-timeline.ts:291） | 纯组装函数：log 按 log_time、span 按 step_no 排序，主挂载点为 chat.completions.finish → chat.completions → 首请求；无 log 时模型步升顶层；时间窗/甘特为独立纯函数（:240、:263） | ULID 家族（portal/网关链路） |

| # | 事实 | 路径与锚点 | 行号 |
| --- | --- | --- | --- |
| E1 | 桌面写入格式与既有测试（见上「来源」段）；spanError 的 step_no/step_kind/status/整数字段/长度分支未见独立用例（既有 7 例集中在鉴权、trace_id、批量、覆写与摘录策略） | `enterprise/apps/web-portal/src/app/api/desktop/agent-traces/route.ts`；`__tests__/route.test.ts:55–182` | 7、34 |
| E2 | 详情面 A 无 ULID 限制、按 step_no 升序直查（上表）；其目录聚合 `buildObservationCenter`（observation-center.ts:116）为纯函数：按 trace_id 分组、step_no 排序、状态取**首个非 ok 步**的 status、error_labels 按 step_kind 去重、session_id 由 trace 解析或 metadata 兜底；该文件**无现有测试** | `getAgentTrace`（db-stores/postgresql/agent-trace-store.ts:85）；`observation-center.ts:116–160` | 85、116 |
| E3 | 详情面 B 的 ULID 限制只作用于该路由，不能推定桌面 trace 不可查（面 A 实际可查），也不预设应放宽 B 的校验；两面消费者分离：A 为 metering 页（量测/观测），B 为 traces 详情页（链路树） | `traces/[traceId]/route.ts:9`；`agent-traces-page.tsx:333,1575` | 9 |
| E4 | 详情面 B 既有覆盖 8 例（树组装与消毒、无 DR 两级树、startedAt 映射、甘特定位、dr_lane 时长、stage 标签）；未覆盖：无 portal log 时模型步升顶层分支、step_no 缺号行为、`computeTraceTimeWindow` 空集与负时长钳制 | `src/lib/__tests__/trace-timeline.test.ts:51–356`；`trace-timeline.ts:240,291` | 51 |
| E5 | 与 104 错误计数口径差异（供 AC 对照）：104 面 `model_errors` 计被计数模型步中的错误步数、`trace.error` 为任一步错误；详情面 A 的 trace 状态取首个非 ok 步、error_labels 按 kind 去重；详情面 B 逐节点保留 status。三面同一 trace 的错误表述不互等，trace_id 不构成唯一错误身份 | `runtime-dashboard.ts` bundleSpans/consume；`observation-center.ts:131–145`；`trace-timeline.ts` modelChildren | — |

## 3. In scope / Out of scope

### In scope

- 本计划文档：双来源、双详情面、关联与缺口证据（§2）、切片设计（§5.2）。
- 离线切片优先实际详情路径（面 A）：桌面写入校验未覆盖分支、观察中心纯聚合；保留面 B 组装未覆盖分支。

### Out of scope

- 放宽 `/api/traces` 的 ULID 校验、新造统一详情契约（E3 面分离为现状，不擅改）。
- 采样口径裁决、步序完整性校验新契约、ReportAsync 静默丢弃语义变更。
- 真实对话回放、DB 落表验证、跨面串联验收（104↔105 一致性 blocked）。

## 4. 契约引用

无主规划 C-编号，不新造完整性契约。现行契约以代码为准：

- 桌面写入：`trace_id ^near:[A-Za-z0-9._:-]{1,120}$`、step_no ≥1 整数、批量 ≤200、metadata user_id/source 由服务端覆写、摘录策略失败默认剥离（portal route.ts:7、34–60 及既有测试断言）。
- 面 A 读回：`getAgentTrace(traceId)` 无格式校验、step_no 升序（agent-trace-store.ts:85–92）；目录聚合 `buildObservationCenter`（observation-center.ts:116）。
- 面 B 读回：26 位 Crockford ULID 校验（traces route.ts:9）；组装排序 logs 按 log_time、spans 按 step_no（trace-timeline.ts:293–294）。
- 写入键：`(tenant_id, trace_id, step_no)` upsert（trace_reporter.go），与桌面路共用同一 spans 表。

## 5. 改动清单

### 5.1 本计划阶段（唯一）

- 位置：`.cursor/plans/pending/2026-12-15-ed-105-runtime-trace.plan.md`
- 改之前：初版规划（漏查面 A，把面 B 的 ULID 限制误作桌面不可查断点）。
- 改之后：按实际双面路径退修 §2/§5/§6/§9–§10；无代码改动。

### 5.2 离线切片（实施阶段，按优先级）

- **切片 1（实际详情路径·桌面写入校验）**：扩展 `enterprise/apps/web-portal/src/app/api/desktop/agent-traces/__tests__/route.test.ts`（沿用既有鉴权/存储替身装配）：`spanError` 未覆盖分支各一例——step_no 为 0/非整数、step_kind 不在枚举、status 不在枚举、整数字段为负、model 超 128 字符，均断言 400 且不写存储。真实运行函数为该路由的校验与处理链；边界替身仅既有 token/存储替身，不触真实凭据与全局网关（注意：该路由的校验函数与 §5.2 既有摘录策略用例同文件，避免重复既有 7 例）。
- **切片 2（实际详情路径·目录聚合）**：新增纯函数测试 `enterprise/apps/admin-console/src/lib/__tests__/observation-center.test.ts`，真实运行 `buildObservationCenter(spans)`：同一 `near:case:a:turn` 按 5、1、3、2 乱序输入，步 1 run/ok、2 tool/cancelled、3 tool/error、5 model/error。断言按步序首个非 ok 状态为 cancelled、error_kind 为 tool、error_labels 严格等于 `["tool","model"]`，独立给出各步 token 合计期望，session_id 为 `case:a`（末个冒号前的主体，优先于不同的合成 metadata.session_id）。
- **切片 3（面 B 组装纯逻辑，保留）**：扩展 `trace-timeline.test.ts`：无 portal log 时模型步升顶层（乱序入参按 step_no 升序）、step_no 缺号保序不补位（仅固化现状观察）、`computeTraceTimeWindow` 空集与负时长钳制。
- **不可自证项**：三组均止步各自边界替身，不证明真实 WS/桌面端上报、落表与跨面一致性。

## 6. FR / NFR / AC

- **FR-1 桌面写入校验分面**：WHEN 桌面 spans 入口收到非法 step_no/kind/status/负值/超长字段，THEN 拒绝该 span（400）且不写存储。
  - AC-1.1：`desktop/agent-traces/__tests__/route.test.ts` 新增五组非法输入断言（§5.2 切片 1）；既有 7 例不重测。
- **FR-2 双详情面读回与聚合**：WHEN 以同一 trace_id 读面 A 与目录聚合，THEN 面 A 按 step_no 升序返回、观察中心首错状态与去重标签符合 E2 语义；面 B 仅对 ULID 家族组装（E3）。
  - AC-2.1：`observation-center.test.ts` 新增多错误 trace 断言（§5.2 切片 2）；面 A 的 DB 排序本身标未验（无离线接缝，不以替身冒充）。
- **FR-3 组装未覆盖分支**：WHEN 以合成 logs/spans 调用组装函数，THEN 升顶层、缺号保序、时间窗边界按现行语义成立（面 B 对照面）。
  - AC-3.1：`trace-timeline.test.ts` 新增三例断言 §5.2 切片 3；既有 8 例仅回归。
- **FR-4 错误口径分面登记**：WHEN 同 trace 含多步错误，THEN 104 面（步计数）、面 A（首错+去重标签）、面 B（逐节点 status）三义分开登记，trace_id 不作唯一错误身份。
  - AC-4.1：实施报告对照 `buildRuntimeDashboard`、`buildObservationCenter` 与 `assembleTraceTimeline` 三处登记；跨面「同一次异常」一致性标 blocked。

- **NFR-1**：切片纯离线合成：内存 spans/合成请求、无真实 trace 数据、不连库不联网、替身不接触真实凭据。

## 7. 测试命令

本计划不执行测试。实施阶段定向命令：

```bash
cd enterprise && ./node_modules/.bin/vitest run --no-cache apps/admin-console/src/lib/__tests__/observation-center.test.ts apps/admin-console/src/lib/__tests__/trace-timeline.test.ts
cd enterprise && ./node_modules/.bin/vitest run --no-cache apps/web-portal/src/app/api/desktop/agent-traces/__tests__/route.test.ts
```

### 7.1 完成判定

- 本计划：文档落盘且 `check-plan` 通过。切片判定（AC-1.1/2.1/3.1）须待实施授权后复跑上列命令，不在本计划内验收。

## 8. 待决事项（不擅定）

| 编号 | 事项 | 影响 |
| --- | --- | --- |
| D1 | 双详情面是否统一入口/校验（面 B ULID 与面 A 无校验的差异去留） | 详情面 B 定位 |
| D2 | 采样口径：网关 ReportAsync 调用方是否全量上报（桌面路批量上限 200 为既定规则） | 来源完整性 |
| D3 | 步序完整性是否设校验（缺号告警/拒绝）——现仅固化现状 | FR-3 后续 |
| D4 | 静默丢弃（网关 ReportAsync）的可观测性 | 来源可核性 |

## 9. 回滚方式

本计划仅文档。切片仅测试文件新增（两处扩展、一处新文件），回滚即删除新增用例/文件。

## 10. 越界边界（no-scope-creep）

本阶段唯一允许写：

```text
.cursor/plans/pending/2026-12-15-ed-105-runtime-trace.plan.md
```

- 实施阶段唯一允许改：`enterprise/apps/web-portal/src/app/api/desktop/agent-traces/__tests__/route.test.ts`、`enterprise/apps/admin-console/src/lib/__tests__/observation-center.test.ts`（新）、`enterprise/apps/admin-console/src/lib/__tests__/trace-timeline.test.ts`。
- 不得碰：生产代码（两详情路由、agent-trace-store、observation-center.ts、trace-timeline.ts、trace_reporter.go）、ED-104 已合入测试、台账 `.rdflow/`、树外脚本；不以 104 聚合代证详情，不以单路由限制推定桌面不可查。

## 11. 明确不做（本计划）

- 不跑测试、不连库、不启服务、不触集群与浏览器。
- 不把 trace_id 当唯一错误身份，不新造步序完整性契约。
- 不预设放宽 `/api/traces` 校验，不改详情面分工。
