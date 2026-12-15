# ed-109-feature-usage

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品树分支 `feat/ed-platform`，提交 `f31d4b3cd`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本稿为独立复核退修版（2026-12-15）：D1 口径保留，用户同日新裁决允许在现有消息元数据新增提问来源标记并解阻问答项（历史未标记单列不回填）；技能键审计结论写死；三项口径回归复核原文「技能次数、问答次数、用量」。

---

## 1. Goal

技能次数、问答次数、用量三项分别按各自真实来源计数且互不代替：技能取桌面上报工具步总量、用量复用既有计量面同窗对账、问答按已保存用户提问以消息主键去重并以新来源标记排除深研（历史未标记单列、失败/中断照计）；搜索/深研计数维持既有回归。

## 2. 根因与证据

对应主规划差距 **G-04** 与 W2 波次 WT06（104–115 组）。口径以复核为准：`../wave0/06-review.md`「109 分别核技能次数、问答次数和用量」——三项是**技能、问答、用量**，搜索与深研是既有趋势面的两项，只能作回归基线，不得充当问答或技能。与 ED-108 解耦：公司维裁决未定（108 保持 pending），本规划不加公司分组、不改计量分组口径。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| D1 裁决（用户 2026-12-15 确认，保留）：门户普通聊天按已保存的用户提问去重计数，回答失败或中断也计一次，同一消息重试不重计；深研、独立搜索、托管任务分开统计。同日新裁决：允许在**现有消息元数据**（`chat_messages.metadata` JSON 列，不改表）新增提问来源标记，历史未标记消息单列「历史未分类」、不猜测回填、不计入普通问答。以下证据表明排除键须来自写入侧标记而非事后配对（E1 反例） | 本文件 §5.3 D1 与 E1 记录；写入面证据见下两行 | — |
| 普通问答持久化与稳定键：前端经 `POST /api/chat/sessions/[sessionId]/messages` 提交消息，服务端 `appendChatMessages` 以 `operation_id`(ULID)+`payload_hash` 幂等账本防重放（同 operation 同载荷直接返回、异载荷同 id 抛冲突），消息行以客户端稳定 `id` 落库 `chat_messages(role,status,session_id,tenant_id,user_id,model,metadata,created_at)`，`chat_sessions.message_count` 由写入侧刷新。同一消息重试（同 operation_id/同消息 id）不重复落库；相同文本的不同消息因 id 不同照常分行落库。用户行在回答产生前已可持久化，故「回答失败/中断也计一次」以用户行本身计数、不依赖 assistant 行存在 | `enterprise/apps/web-portal/src/app/api/chat/sessions/[sessionId]/messages/route.ts`：`POST` 与 operation 校验；`enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts`：`appendChatMessages` 幂等段与 `refreshSessionStats`；表 `chat-messages.ts`/`chat-sessions.ts` | route 43–95；sql-store 553–640；schema 两文件 |
| **E1 真实反例与标记的选型结论**：前端状态库 `enterprise/features/chat/src/store.ts:1362–1409` 的深研计划修订反馈生成无标记 user 行（单独先行持久化、更新的是更早的 assistant 行），服务端序列化只认消息自带字段，故该行落库元数据无标记——事后邻接配对必然失效，本次解法为**写入侧统一补来源标记**（§5.1 五入口逐一赋值），历史无标记行不猜测回填；同会话混合、跨窗切分随行内标记自然消解（标记按行自带、不依赖相邻行），`replace_all` 整表替换沿用同一序列化写入、标记随行往返保留（见 §5.1 持久化段） | `enterprise/features/chat/src/store.ts` 计划修订段；`sql-store.ts` `serializeMessageMetadata` 135–155 与 replace 分支；标记类型落点 `enterprise/packages/core-api/src/chat.ts` 的 `ChatMessage` | store 1362–1409；sql-store 135–155；core-api chat 185–215 |

| trace 不是问答轮次（已证伪，勿再用）：网关由请求头填 trace，深研编排器以同 trace 串联子调用递增 step，`count(distinct trace_id)` 只能证顶层请求数。问答禁止以 trace 去重或 trace 总数冒充 | `enterprise/apps/gateway/internal/server/trace_context.go`：`enrichTraceFromRequest`；`enterprise/apps/web-portal/src/lib/deep-research/orchestrator.ts`：`gatewayCallHeaders`；总览 `session_count` 出处 `enterprise/features/metering/src/services/metering.ts` `queryOverviewStats` | trace_context 35–48；orchestrator 415–435；metering 448 |
| 技能键审计结论（写死，不留猜键）：桌面上报点在 `agenticx/runtime/enterprise_trace.py`，`_tool_draft` 写工具步 `metadata={"tool_name": _tool_name(...), "parent_step_no": ...}`，`_tool_name` 取载荷 `name`/`tool_name`/`title` 依次回落、缺省 `"tool"`；Near 技能调用的工具名恒为 `"skill_use"`（技能名只存在于工具入参，而上报器规则明文排除工具参数落库，文件头注释）。摄入侧只统一注入 `user_id/source` 并按策略剥内容键，`tool_name` 原样透传；库面 `(tenant,trace,step)` 唯一键防重报。故可信口径仅为总量：`step_kind="tool"` 且 `metadata.tool_name="skill_use"`，按 `status` 三列分开。逐技能拆分无源（B2 停报）；A2A 协议技能的 `"{agent}/{skill}"` 工具名是另一总体（`agenticx/protocols/tools.py`），不计入 | `agenticx/runtime/enterprise_trace.py`：文件头规则、`_tool_name/_tool_draft`、父步回填；`agenticx/cli/agent_tools.py`：`skill_use` 定义与分发；`enterprise/apps/web-portal/src/lib/desktop-agent-traces.ts` 与摄入路由 `enterprise/apps/web-portal/src/app/api/desktop/agent-traces/route.ts`；表 `agent-token-traces.ts` | enterprise_trace 4–10、250–271、587–632；agent_tools 1815、9554；route 70–123；schema 1–29 |
| 技能读取落点（真实取数位）：admin 趋势路由的响应构造在 `feature-usage-report.ts`（`readFeatureUsageTrend`），其读面只有日计数表查询（PG/MySQL 双路）；技能行须从 `agent_token_traces` 按租户+工具步+时间窗直查（元数据键提取二选一：SQL 方言 `->>`/`JSON_EXTRACT` 或整行取回纯函数提取，实施时定死并登记），字段映射为 `step_kind/status/trace_id/step_no/metadata.tool_name/metadata.user_id/created_at`。技能源隔离面：技能读取失败只降级技能字段（置 null 并带不可用原因），禁止拖垮既有搜索/深研统计、禁止以空行集填充为 0（见 §4 契约与 FR-1） | `enterprise/apps/admin-console/src/lib/feature-usage-report.ts`：`readFeatureUsageTrend` 与 PG/MySQL 双路查询；路由 `enterprise/apps/admin-console/src/app/api/metering/feature-usage/route.ts` 的 catch 段；既有 trace 读面 `enterprise/apps/admin-console/src/lib/db-stores/postgresql/agent-trace-store.ts`（仅最近列表/详情，无时间窗过滤，不可直接复用为窗口查询） | report 100–184；route 55–65；agent-trace-store 44–130 |
| 用量真实取数位（复用 ED-108 既有面，不另开查询）：金额唯一权威源为 `MeteringService.query/queryOverviewStats`（`usage_records`，窗口 `time_bucket >= start AND <= end` 两端闭区间，租户由 `metering-service.ts` 的 `resolveTenantId()` 注入）；同轮次多模型/故障转移、重试多次供应商调用均以多行落表，金额按行累加为真实用量（重试消耗同样计入金额），与轮次去重互不干扰。无 `session_id` 列，逐轮关联不可靠，窗口级对账为上限 | `enterprise/features/metering/src/services/metering.ts`：`buildUsageFilters/query/queryOverviewStats/recordUsage`；`enterprise/apps/admin-console/src/lib/metering-service.ts`：`resolveTenantId/queryMetering/queryOverviewStats`；表 `usage-records.ts` | metering 120–135、217–280、436–490；service 27–55、144–175；schema 5–36 |
| 搜索/深研既有链（仅回归）：两项在 `METERED_FEATURES` 中以独立单位计数（搜索数供应商调用预留、深研数运行预留），预留在调用前发生、上游失败仍计数、计数器写失败逆序回滚；日计数个人行部门快照被同日后次调用覆盖。趋势读取与路由租户口径已有测试钉住 | `enterprise/apps/web-portal/src/lib/feature-usage/counters.ts` 与 `gate.ts`；`enterprise/packages/config/src/feature-usage-limits.ts`；`feature-usage-report.ts` | counters 442–590；gate 101–196；limits 13–24 |

缺口归纳：技能有总量键可数（总体仅桌面上报运行，须登记），用量有现成权威查询面可对账；问答计数对象（已保存用户行）可信、深研排除标记随本次写入侧补齐（反例路径已纳入五入口），禁止邻接猜测与历史回填猜测。三项继续分源呈现，各自交付面独立判定。

## 3. In scope / Out of scope

### In scope（离线可先行，合成样本）

- 技能总量：`foldSkillUsageRows` 纯聚合（审计键 `tool_name="skill_use"`、三态分列、步级去重、缺键未归属、A2A 名排除）+ 趋势响应新增 `totals.skillCalls/skillFailures/skillCancelled/skillUnattributed`，真实读取落点见 §2 技能行（同租户/日期窗/用户过滤，失败抛错不报 0）。
- 用量对账：同窗同过滤下以既有总览/主查询面取金额合计，与趋势窗参数一致性做路由层透传断言（只复用既有查询，不新增用量字段、不改计量口径）。
- 搜索/深研回归：既有计数器与趋势用例补四条语义断言（重试多次预留、失败已计、深研一轮一票、部门同日覆盖）登记现状，不得借此改语义。
- 问答轮次（D1 已裁决 + 标记补裁）：写入侧在现有消息元数据新增来源标记（五入口赋值 + 客户端出站序列化 + 服务端净化白名单三段全链，见 §5.1），服务端接收时对新行缺失标记显式 stamp `unknown` 并在检查点重存时保留已有标记，读取侧按标记聚合新增 `totals.qaRounds/deepResearchRounds/historicalUnclassified/unknownSource`；管理端计量页新增独立状态的问答/技能展示段（见 §5.4）。

### Out of scope

- 以 distinct trace、消息内容、会话数或行邻接配对充当轮次/排除依据：全部禁止；给历史行猜测回填来源标记同样禁止。
- 逐技能拆分（B2）、双源逐轮关联（B3）、技能总体扩围到门户/网关直调面（B1 上报端变更）。
- 表结构与迁移：`chat_messages` 不加列、不新建会话 kind 列、不回填历史行；标记只写入既有 `metadata` JSON 列（见 §5.1），历史行来源结论只由读取聚合按 §4 规则分桶，不改历史数据。
- 与 ED-108 公司维的任何绑定；真实库/真实流量/真实账号验证（后续授权轮）。
- 主规划第 3.2 节非目标相关条目：不改无关默认值、不复制外部资产、不自动提交/推送/合并/部署、不以任一项冒充另一项。

## 4. 契约引用

实现主规划 **C-01** 与 **C-03**，字段原样照抄；不实现 C-02。与 ED-108 分开验收，互不引用结论。

- **C-01 交付记录**：`.rdflow/local/enterprise-delivery/ED-109/<完整提交SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`status` 取 `blocked|failed|passed`。问答项按 D1+标记口径计入交付面，但配对排除之外的证据缺口（§5.3 E1/E2）须在 `reason` 分栏声明；技能逐项拆分单列 `blocked`（B2）。
- **C-03 目标环境**：同目录旁 `environment.json`，字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref`；离线轮次 `runtime_ref` 只写合成别名（如 `ed109-offline-synthetic`）。
- **冻结接口字段（只读不改名）**：
  - 既有趋势响应不变：`POST /api/metering/feature-usage` → `data:{points:[{day,searchCalls,researchRuns,searchUsers,researchUsers}], totals:{searchCalls,researchRuns,searchUsers,researchUsers}}`。
  - 新增技能字段（本规划）：`totals.skillCalls`（`status="ok"` 的 `skill_use` 去重步数）、`totals.skillFailures`（`status="error"` 步数）、`totals.skillCancelled`（`status="cancelled"` 步数）、`totals.skillUnattributed`（桌面来源工具步中无 `tool_name` 键行数）；技能行只取 `metadata.source="near"` 的桌面摄入行（网关侧行无此来源标记不计入），总体恒为桌面上报 `agent_token_traces` 摄入行。选部门（`deptIds` 非空）时技能无部门列可用：四键一律置 `null` 并附 `totals.skillUnavailableReason="dept_filter_unsupported"`，禁止返回全租户技能数、禁止以 0 填充；技能读取失败同样置 null 并附 `skillUnavailableReason="skill_source_unavailable"`，既有搜索/深研两键照常返回（不拖垮）。响应层不得改述技能总体为全平台技能总量。
  - 问答字段（D1+标记裁决）：`totals.qaRounds` = 窗口内普通门户聊天已保存用户提问去重数（源 `chat_messages` 中 `role="user"`、租户命中、`metadata.source="ordinary_chat"`、主键 `id` 去重；回答失败/中断照计，`control="continue_report"` 控制行不计）；`totals.deepResearchRounds` = 同口径 `source="deep_research"` 的去重数（分开统计）；`totals.historicalUnclassified` = 元数据中无来源标记键的用户行去重数（历史行：不猜测、不回填、不计入普通问答）；`totals.unknownSource` = 接收时新写入缺失标记、由服务端在落库时显式 stamp `source="unknown"` 的用户行去重数，与历史桶分列、不得混称历史（stamp 只发生在新插入行，旧行读回与重写不补 stamp）。禁止以首条带标记行时间推断启用界限：删除、重写与延迟同步都会使该时间漂移，任何日期界限都不构成可证依据。窗口按消息 `created_at` 的 UTC 日 ∈ [fromDay,toDay]，租户必过滤；部门过滤经用户当前部门连接仅作展示过滤（登记为当前部门口径），用户过滤按行 `user_id`。既有总览 `session_count` 维持原名原语义（distinct trace），不改名、不迁移、不与问答相加。
  - 用量复用面：金额取 ED-108 主查询/总览行（`total_tokens/input_tokens/output_tokens/cached_tokens/cost_usd` 等既有列名），本规划不新增金额字段。

## 5. 改动清单

### 5.1 来源标记写入、持久化与聚合读取（本轮主体）

标记契约：消息级新字段 `source?: "ordinary_chat" | "deep_research"`，落在既有 `metadata` JSON 列内（不改表）。类型落点 `enterprise/packages/core-api/src/chat.ts` 的 `ChatMessage` 加可选 `source`；服务端 `MessageMetadata` 与 `serializeMessageMetadata/parseMetadata` 同步透传，读回时映射到行对象 `source`。未标记行读回为 `undefined`，保持历史行原样（不补默认）。

五处写入入口逐一赋值（前端状态库 `enterprise/features/chat/src/store.ts` 为唯一赋值面，服务端只校验枚举，不猜测改写）：

```ts
// ① 普通发送 (stagedUser, store ~2264): source = deepResearchEnabled ? "deep_research" : "ordinary_chat"
//    (webSearch 开关不改变普通聊天归属; 深研开关同入口分流与现行 deepResearchEnabled 同源)
// ② 深研检查点续存 (checkpointDeepResearchTurn [u,a] 同 id 重存): 行对象原样携带 ① 的标记, 不重写
// ③ 深研计划修订反馈 (store 1362-1409 反例路径): 新 userMessage 显式 source="deep_research"
//    (本次 E1 的根因修复点: 此前该行无标记且单独先行持久化)
// ④ 继续报告控制行 (store ~2979, control="continue_report"): source="deep_research" 且因 control 标记不进任何轮次桶
// ⑤ 中断/停止落盘 (store ~3703 stopped) 与失败回滚重发: 不新建用户行, 既有行标记原样保留; 重准备发送复用同 id+标记
// 服务端校验: sessions messages POST 入参 source 接受 ordinary_chat/deep_research/unknown 三值或缺省 (其余值 400 显式报错);
//   unknown 为服务端 stamp 后的读回值, 客户端读回再发 (检查点重存/replace_all 重放) 必须无损往返, 不得因只接受二值被拒.
```

全链透传（三段缺一不可，任一段丢字段则标记失效）：① 客户端出站序列化 `stripToAppendPayload`（`enterprise/features/chat/src/history-outbox.ts`）当前显式组装白名单字段，须增 `source` 透传；② 服务端入参净化 `sanitizeInboundMessages`（`enterprise/apps/web-portal/src/lib/chat-message-sanitize.ts:282–340`）当前显式白名单组装行对象、不在名单的字段一律丢弃，须增 `source` 的枚举校验后透传（非法值整批显式报错，不静默归类）；③ 存储序列化 `serializeMessageMetadata`/`parseMetadata` 同步增键。持久化/读取往返：`append` 与 `replace_all` 两条写路径均经同一序列化落库、读回经同一解析映射，标记随行往返保留（含整表替换后仍带标记）。三处具体点位：(a) `replaceAllChatSessionMessages` 现状先 `delete` 全会话行再插入——保留合并必须在 delete **之前**按行 id 快照既有来源标记（同事务内、仿其既有 `snapshotWebFeedback` 的读取时点），删除后按 snapshot 逐行合并，禁止删除后才发现无源可保；(b) `updateMessagesCheckpoint` 现状整行覆盖元数据——缺标记时须先读既有行元数据再合并（只允许显式给值覆盖）；(c) 读回映射 `mapMessage` 现状逐字段显式映射，须增 `source: metadata?.source` 一项，否则读回即丢标记。

旧行保留规则（服务端合并面）：`updateMessagesCheckpoint` 现状整行覆盖元数据——入参缺标记时必须保留库内既有 `source`（按行 id 读取旧元数据合并，只允许写入侧显式给值才覆盖），禁止旧客户端重放把已标记行刷成无标记；`replace_all` 对既有 id 同理按行合并保留。无标记**新插入**行由服务端在落库时 stamp `source="unknown"`（接收时缺失的显式记录），此 stamp 只加在本次新行上；旧行读回与重写一律不补 stamp、不猜来源。继续报告控制行：客户端出站前已由 `persistAppendMessagesNow` 过滤（`control !== "continue_report"` 才发送，本来不写库），聚合侧不假设库中存在控制行、也不为其设列；其排除仅指内存行集口径（纯函数对合成控制行的处置断言保留，但真实库中该类行不存在）。

聚合读取（`feature-usage-report.ts`）：

- 技能行：按租户、`step_kind='tool'`、时间窗取 `agent_token_traces` 行并在纯函数层提取 `metadata.tool_name`/`metadata.source`（SQL 层提取与整行提取二选一，定死后登记）；只计 `metadata.source="near"` 的桌面摄入行。`deptIds` 非空时不发起技能读取，直接置不可用（见 §4）。技能读取异常只降级技能四键为 null 并附原因，不影响搜索/深研两键（与日计数读取失败整响应错误面分离登记）。
- 问答行：按租户、`role='user'`、时间窗取 `chat_messages` 行（`id/created_at/user_id/session_id/metadata.source/control`），纯函数 `foldQaMessageRows` 按 §4 分桶规则聚合；部门过滤经用户当前部门连接（登记当前部门口径），无部门列可查时该过滤对问答字段同样不可用——实施时以同技能规则置问答四键不可用并附 `qaUnavailableReason="dept_filter_unsupported"`（不得返回未过滤全量冒充筛选结果）。若实施核对发现消息行可经会话行稳定取部门快照，则回填本节并删除此不可用分支（以代码为准，届时登记）。
- 方法论禁令：两路读取都不做行邻接配对、不按内容去重、不以 trace 关联消息行；聚合只在单行字段与主键集合上进行。

```ts
// foldSkillUsageRows(traceRows, input):
//   只取 step_kind === "tool" 且 metadata.source === "near"; 按 (tenantId, traceId, stepNo) 去重;
//   toolName = metadata.tool_name (缺失/非字符串 -> unattributed, 仅桌面来源行计入);
//   skillCalls/Failures/Cancelled 按 status 三列分开 (ok/error/cancelled, 互不汇总);
//   A2A 形状名 (含 "/" 且非 "skill_use") 计 otherToolSteps, 不进技能三列; 窗口按行 created_at 的 UTC 日含两端;
//   user 过滤取 metadata.user_id; dept 维不支持 (调用方在 deptIds 非空时整维不可用, 不在此函数内过滤).
// foldQaMessageRows(messageRows, input): // D1+标记口径
//   只取 role === "user" 且 id 非空; 按 (tenantId, id) 去重 (同 id 重放/重试只计一次, 同文本不同 id 各计一次);
//   control === "continue_report" -> 排除 (不进任何桶);
//   source === "ordinary_chat" -> qaRounds; source === "deep_research" -> deepResearchRounds;
//   无标记键 -> historicalUnclassified (历史行原样分桶, 不以任何日期界限推断启用时间);
//   source === "unknown" (服务端接收时 stamp) -> unknownSource 单独桶, 不进问答/深研/历史三桶;
//   sessionId 缺失行进 unattributed 单独计数, 不进以上四桶.
```

- 为什么这样改：E1 的根因是写入侧无标记，补标记在写入面一次性解决排除问题且不触表结构；历史行按无标记键原样分桶、接收时 stamp 区分新缺失，不以任何日期界限推断启用时间。技能侧 `source="near"` 隔离桌面总体并与部门不可用语义捆绑，防止拿全租户数或假 0 冒充筛选结果。

### 5.2 既有计数语义回归（扩既有测试文件，不改实现）

- 位置一：`enterprise/apps/web-portal/src/lib/feature-usage/__tests__/counters.test.ts` 追加四例（镜像既有内存替身装配）：搜索两次预留计 2（含一次抛错后重试路径的预留已计断言）、深研一次预留后多次搜索预留不增深研数、同日换部门后日行部门覆盖、计数器写失败逆序回滚已增量的现状登记。
- 位置二：`enterprise/apps/admin-console/src/app/api/metering/feature-usage/route.test.ts` 追加：技能三列分开 + 桌面来源过滤 + 选部门不可用 + 读取失败降级断言；问答四桶断言（普通/深研/历史未分类/新未标记，含同 id 重放、失败照计、控制行排除）；用量透传断言（同窗同过滤下趋势与总览入参一致，金额取总览既有行字段）。
- 位置三：`enterprise/apps/web-portal/src/lib/chat-history/append-idempotent.test.ts` 追加标记往返与保留用例：`source` 经 append 与 `replace_all` 两路写入后读回一致、无标记旧行读回仍无标记、旧客户端缺标记重放既有 id 时库内标记不丢（检查点合并保留）、新行缺标记落库为 `unknown`。
- 位置四：`enterprise/apps/web-portal/src/app/api/chat/sessions/[sessionId]/messages/__tests__/route.test.ts`（新建）：经真实入口断言净化透传合法 `source`、拒绝非法枚举；`enterprise/features/chat/src/store.continue-checkpoint.test.ts` 追加控制行过滤用例（`continue_report` 行不进入出站 payload）。
- 改之前：计数器只测基础增减，预留语义与部门覆盖无钉子；路由只测租户与过滤类型。

### 5.3 裁决、证据缺口与停报清单

- **D1 已裁决（2026-12-15 用户确认，2026-12-15 新裁决补充标记方案）**：门户普通聊天按已保存的用户提问计数，回答失败或中断也计一次，同一消息重试不重计；深研、独立搜索、托管任务分开统计。允许在现有消息元数据新增提问来源标记；历史未标记消息单列「历史未分类」，不猜测回填、不计入普通问答。
- **E1 已解阻路径**：原邻接配对排除因计划修订反馈无标记用户行（store.ts:1362–1409 先行单独持久化、更新前序 assistant 行）结构性失效，本轮以写入侧标记替代配对逻辑；跨窗与同会话混合问题随行内标记消解，不再依赖相邻行。标记未覆盖的旧客户端新写入行由服务端 stamp `unknown` 单列，不会被猜测归类。
- **E2 历史策略已定**：历史未标记 = 元数据中无来源标记键的行（不以首条带标记行时间或任何日期界限推断启用时间——删除、重写与延迟同步都会使该时间漂移）；接收时新写入缺失标记由服务端显式 stamp `unknown` 单列，不得与历史桶合并表述、不得冒充历史。旧行读回与检查点重写不补 stamp、不猜来源。
- **B1 技能总体**：桌面上报总体（`metadata.source="near"`）不含门户普通聊天与网关直调的技能使用（若有），`skillCalls` 须带总体声明，不得表述为全平台技能总量；总体扩围属上报端变更。
- **B2 逐技能拆分**：工具入参永不落元数据（隐私规则）使逐技能名不可考；拆分须上报端新增技能键并经隐私确认，停报另立。
- **B3 双源关联**：用量行无 `session_id`、trace 步无金额关联键，逐轮关联不可靠；窗口级聚合对账为上限，逐轮 join 不做。

### 5.4 管理端可见展示（计量页既有面内的独立状态段）

- 位置：`enterprise/apps/admin-console/src/app/metering/page.tsx`——现状核对：该页当前**无** `feature-usage` 趋势调用（仅总览/主查询/公司行独立状态 `companyRows/companyError` 与请求序号模式），本轮在其既有独立状态模式（独立 `useState`+请求序号防竞态+独立错误面）上新增功能用量状态段，以页面现有部门/用户/日期筛选为入参调用既有趋势路由并展示新增字段（技能三列、问答四桶）。
- 适用范围与不可用呈现：选部门时技能字段按 §4 显示不可用原因（不显示全租户数、不显示 0）；历史未分类与 unknown 桶以独立行呈现并标注口径（历史桶注「历史未分类（无来源标记）」、未知桶注「新写入缺失标记」），不与问答轮次合并成单数字；功能段请求失败只让该段显示错误面，不影响原计量各面板（独立 catch，不进页面级失败态）。
- 改之前：趋势响应无页面消费方，三项新增字段无可见面；改之后：页面新增一段功能用量卡（范围=现有筛选联动：日期窗与用户过滤直接复用，部门筛选触发技能不可用态），原计量面板与既有请求逻辑零改动。

## 6. FR / NFR / AC

- **FR-1**：技能总量按审计键聚合且三态分列、来源与部门语义隔离。WHEN 窗口内桌面来源（`metadata.source="near"`）工具步行集含 `skill_use` 三态步、其他工具步、缺键行、非桌面来源行与重复步，THEN 三列分别计数（互不汇总）、缺键进未归属、非桌面来源与 A2A 名不进技能列；选部门时技能四键置 null 并附不可用原因（不返回全租户数、不填 0）；技能读取失败只降级技能四键（null+原因），搜索/深研两键照常返回（不拖垮、不得以整响应错误或零填充替代）。
  - AC-1.1：`enterprise/apps/admin-console/src/app/api/metering/feature-usage/route.test.ts::foldSkillUsageRows counts skill_use steps only and separates failures` 以合成行集断言五值与来源过滤（标题逐字使用；行集含同 `(trace,step)` 重复行、一个 `"tool"` 回落名行、一个 `"agent/skill"` 行、一条非桌面来源同名行与三态步各一）。
  - AC-1.2：`enterprise/apps/admin-console/src/app/api/metering/feature-usage/route.test.ts::skill read failure degrades skill fields only` 断言读取桩抛错与选部门两种情形下：HTTP 200、搜索/深研键不变、技能四键为 null 且 `skillUnavailableReason` 分别为 `skill_source_unavailable`/`dept_filter_unsupported`（标题逐字使用）。
- **FR-2**：问答轮次按标记归属分桶（D1+标记裁决）。WHEN 同窗消息行集含同 id 重放行、同文本不同 id 行、深研标记轮、计划修订反馈轮、继续报告控制行、失败/中断轮、无标记历史行与无标记新行，THEN `qaRounds` 只计 `source="ordinary_chat"` 的主键去重用户行（失败/中断照计）、`deepResearchRounds` 只计 `source="deep_research"`、无标记键行进历史未分类、`unknown` stamp 行单列单独桶、控制行不进任何桶；深研/托管/独立搜索均不进 `qaRounds`。
  - AC-2.1：`enterprise/apps/admin-console/src/app/api/metering/feature-usage/route.test.ts::qaRounds counts distinct saved user questions including failed answers` 以合成行集断言：同 id 重放只计一轮、同文本不同 id 计两轮、assistant 失败轮照计、窗口外行不计（标题逐字使用）。
  - AC-2.2：`enterprise/apps/admin-console/src/app/api/metering/feature-usage/route.test.ts::foldQaMessageRows buckets by source marker including revision feedback` 以镜像 §2 反例的合成行集断言：计划修订反馈用户行带 `deep_research` 标记时只进 `deepResearchRounds`、同会话普通轮照常进 `qaRounds`、无标记键行进历史未分类、`unknown` stamp 行单列单独桶、控制行不进任何桶（标题逐字使用）。
  - AC-2.3：`enterprise/apps/web-portal/src/lib/chat-history/append-idempotent.test.ts::source marker survives append and replace_all roundtrip` 四项断言：①带标记行经 append 写入后读回标记一致；②`replace_all` 重写同 id 且入参缺标记时库内原标记保留（删除前快照合并）；③检查点重存缺标记时既有标记不丢；④无标记旧行读回仍无标记键、新插入缺标记行落库为 `unknown`（标题逐字使用）。
  - AC-2.4：`enterprise/apps/web-portal/src/app/api/chat/sessions/[sessionId]/messages/__tests__/route.test.ts::sanitize preserves valid source and rejects invalid source` 断言净化后合法 `source`（含 `unknown` 读回值）透传、非法枚举整批拒绝（标题逐字使用；新文件）。
  - AC-2.5：`enterprise/features/chat/src/store.continue-checkpoint.test.ts::continue_report rows are filtered before persistence` 断言控制行不进入出站 payload（既有过滤行为钉住，不假设库中有控制行）（标题逐字使用）。
- **FR-3**：用量同窗复用对账（与 ED-108 边界）。WHEN 以同租户、同时间窗、同部门/用户过滤分别取趋势面与用量总览面，THEN 两面入参窗与过滤逐项一致，用量金额由总览既有行字段汇总（多模型与重试行按行累加计入金额，深研子调用行同样计入金额但不进问答）。
  - AC-3.1：`enterprise/apps/admin-console/src/app/api/metering/feature-usage/route.test.ts::usage totals reuse overview window and filters` 以桩合成行集断言转发窗/过滤一致与金额字段映射（标题逐字使用；金额期望由行集逐项加总导出）。
- **FR-4**：搜索/深研预留语义回归（非本项三指标）。WHEN 同一用户同日两次搜索（含一次失败尝试）与一次深研运行，THEN 日计数为搜索 2（失败已计）、深研 1，运行内多次搜索不增深研数；同日换部门后个人行归属为新部门。
  - AC-4.1：`enterprise/apps/web-portal/src/lib/feature-usage/__tests__/counters.test.ts::reservation counts attempts and runs separately` 与 `::same-day department change overwrites daily row attribution` 按 §5.2 构造断言（标题逐字使用）。
- **FR-5**：分源不合并。WHEN 技能、用量与搜索/深研两计数同窗呈现，THEN 各走源文件（工具步行集 / 计量底表 / 日计数器），改动任一源行集只改变其对应字段。
  - AC-5.1：`enterprise/apps/admin-console/src/app/api/metering/feature-usage/route.test.ts::feature counts are not derived from each other` 以合成行集断言四键同窗不同值且逐源扰动只影响对应字段（标题逐字使用）。

- **FR-6**：管理端可见展示。WHEN 管理员在计量页以既有筛选（日期/用户/部门）查看功能用量段，THEN 技能三列、问答四桶按 §4 口径呈现；选部门时技能段显示不可用原因而非数值；历史未分类与 unknown 桶分行标注；功能段请求失败不影响原计量面板。
  - AC-6.1：`enterprise/apps/admin-console/src/app/metering/__tests__/feature-usage-panel.test.tsx::metering page shows qa and skill buckets with dept-filter unavailable state` 以桩响应断言四桶与不可用态呈现（标题逐字使用；无既有页面测试装配时以该包既有组件测试惯例新建，装配面以实施时可用的页面测试基建为准登记）。

- **NFR-1**：阻断分账。技能/用量/问答三项各自交付面独立判定；问答的 E1 配对缺口已由标记解法替代（§5.3），剩余阻塞仅 B1/B2/B3 与新未标记异常量级登记，整项 C-01 记录按分栏填写、不得以其余项通过抵扣阻塞栏；全部断言离线合成替身。
  - AC-NFR1.1：第 7 节命令无 `real-db` 文件；实施记录按 B1/B2/B3/E2 分栏填写，技能总体声明（桌面来源）与问答四桶口径逐字登记。

## 7. 测试命令

运行前准备：仅需既有依赖安装状态，不需环境变量、账号、网络、数据库或已启动服务；技能键审计已在本规划 §2 写死结论，实施轮不重复猜键。

```bash
pnpm --dir enterprise --filter @agenticx/app-web-portal exec vitest run src/lib/feature-usage/__tests__/counters.test.ts src/lib/chat-history/append-idempotent.test.ts "src/app/api/chat/sessions/[sessionId]/messages/__tests__/route.test.ts"
pnpm --dir enterprise --filter @agenticx/feature-chat exec vitest run src/store.continue-checkpoint.test.ts
pnpm --dir enterprise --filter @agenticx/app-admin-console exec vitest run src/app/api/metering/feature-usage/route.test.ts
```

### 7.1 完成判定

本判定覆盖三项交付面（技能总量、问答分桶、用量复用对账与既有回归）；逐技能拆分（B2）、技能总体扩围（B1）与双源逐轮关联（B3）不在判定内，验收记录按 C-01 分栏登记。

- 判定命令：`pnpm --dir enterprise --filter @agenticx/app-web-portal exec vitest run src/lib/feature-usage/__tests__/counters.test.ts src/lib/chat-history/append-idempotent.test.ts "src/app/api/chat/sessions/[sessionId]/messages/__tests__/route.test.ts" && pnpm --dir enterprise --filter @agenticx/feature-chat exec vitest run src/store.continue-checkpoint.test.ts && pnpm --dir enterprise --filter @agenticx/app-admin-console exec vitest run src/app/api/metering/feature-usage/route.test.ts`

## 8. 回滚方式

删除新增纯函数与用例、还原趋势响应新增技能/问答字段即回滚；已写入消息的来源标记为既有元数据列内的附加键，回滚读取代码后旧标记行只是未被识别的元数据、无需迁移清理（新未标记/历史桶规则在无读取方时自然失效）。技能与问答读取均为新增直查路径，回滚后恢复既有响应面；日计数与计量底表未改，无数据需撤销。既有测试文件的追加用例与新增纯函数分开登记回滚范围。

## 9. 越界边界（no-scope-creep）

```text
enterprise/apps/admin-console/src/lib/feature-usage-report.ts
enterprise/packages/core-api/src/chat.ts
enterprise/features/chat/src/store.ts
enterprise/apps/web-portal/src/lib/chat-history/sql-store.ts
enterprise/apps/web-portal/src/lib/chat-history/append-idempotent.test.ts
enterprise/apps/admin-console/src/app/api/metering/feature-usage/route.test.ts
enterprise/apps/admin-console/src/app/api/metering/feature-usage/route.ts
enterprise/apps/web-portal/src/lib/feature-usage/__tests__/counters.test.ts
enterprise/apps/web-portal/src/lib/chat-message-sanitize.ts
enterprise/features/chat/src/history-outbox.ts
enterprise/features/chat/src/store.continue-checkpoint.test.ts
enterprise/apps/admin-console/src/app/metering/page.tsx
enterprise/apps/admin-console/src/app/metering/__tests__/feature-usage-panel.test.tsx
enterprise/apps/web-portal/src/app/api/chat/sessions/[sessionId]/messages/__tests__/route.test.ts
```

精确路径说明：`feature-usage-panel.test.tsx` 与 messages 路由测试为**新建**（路径不存在，实施时新建），其余路径经核对均存在于产品树当前提交，缺失即停报不猜路径。

- 不得碰的文件或函数：`enterprise/apps/web-portal/src/lib/session.ts` 与聊天持久化写端中标记透传段以外的逻辑（append 幂等与 replace 语义只读不改）、`enterprise/apps/web-portal/src/lib/feature-usage/counters.ts` 与 `gate.ts` 预留实现、`enterprise/packages/config/src/feature-usage-limits.ts` 特征定义、`enterprise/packages/db-schema/**` 表结构、`agenticx/runtime/enterprise_trace.py` 上报端（审计已定论，不在本轮改上报）、`enterprise/apps/gateway/**`、`.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
