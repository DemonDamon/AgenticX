# ed-116-usage-reports

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 树分支 `feat/ed-platform` 已快进合入 `integration/enterprise-delivery`，提交 `5a11a104a8f188a1b542a713388a261ed0b32800`（07-integration 树同一提交），2026-12-15。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在既有按智能体用量查询面（`ma_session_usage` 源、页面表格已含请求/会话两列）之上补齐报表导出与成功路径核验：同一筛选窗下 JSON 行、CSV 报表与合成源行三方对账一致，调用次数按已核实的落库口径计数（每个模型请求结束事件一行、`(session_id,event_seq)` 去重），且查询失败不再静默冒充零用量空报表。

## 2. 根因与证据

对应主规划 WT06 平台线（`06-review.md` 第 10 行：「116、117 中标后再做；分别核智能体用量与调用次数」——本条只核 116 的用量与调用次数，不含 117 的按智能体管理会话增删改查/收藏/分享）。主规划第 119 行将 116 列为中标后事项、不进入当前开发队列（`2026-12-15-enterprise-delivery-master.plan.md:119`），本子规划为先行起草、未激活。需求原文 seq116「各智能体用量、调用次数报表」。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 按智能体用量查询面已存在且口径完整：`AgentUsageService.query()` 查 `ma_session_usage`，部门维经 `LEFT JOIN users` 取用户**当前** `dept_id`、智能体名取当前 `enterprise_agents.display_name`，返回 `input/output/total/cache_read_input_tokens`、`COUNT(*) AS requests`、`COUNT(DISTINCT session_id) AS sessions`，按 `total_tokens DESC`、`LIMIT 1000`；类型面 `AgentUsageGroupKey = agent/user/dept/model/day`，`AgentUsageRow{dims,...,requests,sessions}` | `enterprise/features/metering/src/services/agent-usage.ts` 的 `dimension/query/mapRow`；`enterprise/features/metering/src/types.ts` 的 `AgentUsageGroupKey/AgentUsageRow` | agent-usage 187–210、213–254、256–290；types 213、224–232 |
| 调用次数的落库口径可钉死：运行时仅在事件 type 为 `span.model_request_end` 时向 `ma_session_usage` 追加一行（`tool_calls` 恒写 0、`is_error` 取 payload），写入走 `_insert_ignore` 于唯一键 `(session_id,event_seq)`，重放同事件不双计。故 `requests` = 窗内落库的模型请求结束事件数，`sessions` = 其去重会话数；`tool_calls` 列与本报表「调用次数」无关，禁止混用 | `enterprise/apps/agent-runtime/ma_agent_runtime/pg_event_store.py` 的事件循环与插入段；表定义 `enterprise/packages/db-schema/src/schema/ma-sessions.ts` 的 `maSessionUsage`（含 `sessionEventUq` 与 tenant/agent、tenant/user、tenant/agent/user 索引） | pg_event_store 301、305–329、341–346；ma-sessions 86–115 |
| 管理端链路已通但只有 JSON：`queryAgentUsage()` 注入 `resolveTenantId()`（环境 `DEFAULT_TENANT_ID` 或固定回落值）后调服务，缺省窗为近 30 天；路由 `POST /api/metering/agents/usage` 要求 `metering:read`、`group_by` 1–3 项且只能取五键，成功返回 `{rows,timezone,windows}`；页面 `/metering/agents` 用量 Tab 以同筛选渲染表格，表头含「请求」「会话」，筛选区只有查询按钮、无导出入口 | `enterprise/apps/admin-console/src/lib/metering-service.ts` 的 `queryAgentUsage`；`src/app/api/metering/agents/usage/route.ts` 的 `POST/parseGroupBy`；`src/app/metering/agents/page.tsx` 的 `loadUsage` 与用量表 | service 204–224；route 13–58；page 137–168、402、420–437 |
| 既有导出面均不覆盖按智能体报表，禁止借用冒充：全量导出 `POST /api/metering/export` 的 CSV 头为 `dept,user,pat,provider,model,day` 加金额列，无 `agent/agent_name/requests/sessions`，数据源是 `usage_records` 主查询；ROI 导出 `GET /api/metering/roi?format=csv` 的维度集合为 `dept/user/model/pat/provider`，无智能体维，业务收入记录亦无 `agent_id` 字段 | `enterprise/apps/admin-console/src/app/api/metering/export/route.ts`；`src/app/api/metering/roi/route.ts` 的 `DIMENSIONS` 与 csv 分支；`metering-service.ts` 的 `exportRoiReportCsv` | export 27、30–76；roi 12、66–75；service 92–108 |
| 成功路径无核验钉子：路由测试对 usage 只覆盖两个负例（无 `metering:read` 得 403、未知 group 得 400），未 mock `metering-service`、未断言成功转发与行形状；服务测试只有一例罐头行断言 SQL 形态与数字映射、一例时区窗口。页面与 CSV 三方对账（06.md 场景：导出某智能体上月报表与页面聚合、CSV 明细三方对账一致）在离线面尚无用例 | `enterprise/apps/admin-console/src/app/api/metering/agents/__tests__/routes.test.ts`；`enterprise/features/metering/tests/agent-usage.test.ts` | routes 80–104；agent-usage.test 21–85 |
| 查询失败静默变空：`AgentUsageService.query()` 的 try/catch 在执行器抛错时返回 `{rows: []}`，路由已有的 50001 错误分支对库错误不可达，页面/报表无法区分「零用量」与「查询失败」。同文件 `windowTotals()`（配额视图消费者）有同样的降级捕获，二者须分开处置（见 §5.1） | `enterprise/features/metering/src/services/agent-usage.ts` 的 `query` 捕获段（`return { rows: [] }`）与 `windowTotals` 捕获段；路由错误分支 `agents/usage/route.ts` | agent-usage 248–253、293–351；route 51–58 |
| 与 ED-108（已集成，`e0a24690c`）不重复：108 在主计量面新增 `company` 维（快照部门连 `organizations`），其契约明言智能体维留在 `ma_session_usage` 独立源、两源禁止相加；`usage_records` 无 `agent_id` 列。本条不给主查询加 agent 维、不改 company 语义，报表只消费智能体源 | `enterprise/features/metering/src/types.ts` 的 `MeteringGroupKey`（含 `company`、无 `agent`）；`src/services/metering.ts` 的 company 分组；ED-108 计划 §4 对账口径 | types 1；metering 40、78、233 |
| 与 ED-109（已集成，`d0a24690c`）不重复：109 的功能用量趋势是租户级计数（`searchCalls/researchRuns/skillCalls/...`、问答四桶），技能行取 `agent_token_traces` 的 `tool_name="skill_use"` 且无智能体归属列，无法拆到智能体；其「技能次数/问答次数」与本条「智能体调用次数（模型请求数）」是不同总体。本条不碰 `/api/metering/feature-usage` 与 `feature-usage-report.ts` | `enterprise/apps/admin-console/src/lib/feature-usage-report.ts` 的 `foldSkillUsageRows/foldQaMessageRows/readFeatureUsageTrend`；`src/app/api/metering/feature-usage/route.ts` | report 87、147、319 起 |
| 与 ED-110（已集成，`c3057961d` 及既有按智能体配额面）不重复：110 是限额计划（tenant/dept/user 作用域）与网关执行核验；按智能体配额（`ma_agent_quotas`）是单智能体单用户的日/周/月上限配置与当前窗用量（`listAgentQuotaView/windowTotals`），在同一页面配额 Tab。本条是任意时间窗、任意组合维度的历史报表查询与导出，不碰配额路由与 `windowTotals` 语义 | `enterprise/apps/admin-console/src/lib/metering-service.ts` 的 `listAgentQuotaView`（224 起）；`agents/page.tsx` 配额 Tab（450 起）；网关链测试 `enterprise/apps/gateway/internal/quota/quota_chain_synthetic_test.go` | service 224–243；page 450–502 |
| 无定期生成与订阅推送面：2026-12-15 对 `admin-console/src/app/api/metering`、`src/lib/metering-service.ts`、`features/metering/src` 全文检索 scheduled/subscription/定期生成/报表推送均无命中；06.md 对 116 的待验项「定期生成与订阅推送、业务收入未录入时 ROI 口径」在本条标停报，不新造调度器与收入归属 | 检索范围见左列（起草时核对，零命中） | — |

结论：查询、展示、落库口径三面已存在，缺口只有三处——按智能体 CSV 报表导出面不存在、成功路径与三方对账无离线钉子、查询失败静默空报表。本条只补这三处，不新增查询逻辑、不新增数据源、不新增端点路径。

## 3. In scope / Out of scope

### In scope

- CSV 报表导出：既有 `POST /api/metering/agents/usage` 增加 `format:"csv"` 分支，复用同参 `queryAgentUsage` 结果渲染 CSV（见 5.2）；纯函数 CSV 构建器落 `metering-service.ts`，页面用量 Tab 增加导出按钮（见 5.3）。
- 查询失败显性化：`AgentUsageService.query()` 取消静默空行捕获，错误经既有路由 50001 分支与页面错误面透出；`windowTotals()` 捕获保持不变（见 5.1）。
- 离线核验钉子：服务层 SQL 形态与计数映射、路由 JSON 成功转发、CSV 与 JSON 同源对账、页面导出请求形状，全部以 mock/内存替身与合成行集完成（见 5.4）。

### Out of scope

- 新增端点路径或给主查询/ROI/全量导出加智能体维（ED-108 独立源契约；既有三导出面维持原口径）。
- 定期生成、订阅推送、报表调度（零现存面，停报见 §5.5）；按智能体 ROI 与业务收入归属（收入记录无 `agent_id`，归属口径停报）。
- 改配额面（ED-110 与按智能体配额路由、`windowTotals` 降级语义）、功能用量面（ED-109）、网关与 agent-runtime 写入侧、底表结构与索引。
- `LIMIT 1000` 截断提示面（现状按 `total_tokens DESC` 取前 1000 组，基线不变，超限提示停报见 §5.5）。
- 真实库/真实流量/真实账号验证（后续授权轮：直查 `ma_session_usage` 三方对账、真实导出下载）。
- 主规划非目标相关条目：不改无关默认值、不复制外部资产、不自动提交/推送/合并/部署。

## 4. 契约引用

实现主规划 C-01 与 C-03，字段原样照抄；不实现 C-02（本条无跨端联验，管理端单端面）。

- **C-01 交付记录**：`.rdflow/local/enterprise-delivery/ED-116/<完整提交SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失记 `blocked`，断言不符记 `failed`，仅独立复跑退出 0、无必测跳过且证据齐全才可记 `passed`。定期生成/订阅与按智能体 ROI 为停报项，须在 `reason` 分栏声明未覆盖；真实库对账单列后续授权轮，离线全绿不得记真实库完成。
- **C-03 目标环境**：同目录旁 `environment.json`，字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录；缺实际执行环境记 `blocked`。离线轮次 `runtime_ref` 只写合成装配别名（如 `ed116-offline-synthetic`）。
- **冻结接口字段（只读不改名）**：
  - 既有 JSON 面不变：`POST /api/metering/agents/usage`，入参 `{start?,end?,agent_id?,user_id?,group_by}`，`group_by` 为 1–3 项且每项属于 `agent/user/dept/model/day`（去重保序）；成功 `200 {code:"00000",message:"ok",data:{rows,timezone,windows}}`；校验失败 `400 {code:"40001"}`；无 `metering:read` 由既有 guard 返回 403；`QuotaTimeZoneError` 与查询错误 `500 {code:"50001"}`。缺省窗（近 30 天）与租户解析（`resolveTenantId`）维持现状。
  - 新增 CSV 面（本规划）：同一 POST 入参增 `format:"csv"` 时（仅精确值 `"csv"` 触发，其余值走既有 JSON 面），成功返回 `200`、`content-type: text/csv; charset=utf-8`、`content-disposition: attachment; filename="agent-usage-report-<YYYY-MM-DD>.csv"`（日期为响应日 UTC 日期，镜像 ROI 路由既有命名）；校验与鉴权错误仍走上方 JSON 错误面、错误文本不进 CSV。CSV 列序冻结：先按 `group_by` 顺序展开维度列（`agent` 展开为 `agent,agent_name` 两列，其余键同名一列），再接 `input_tokens,output_tokens,total_tokens,cache_read_input_tokens,requests,sessions`；每字段双引号包裹、内引号翻倍（镜像既有全量导出序列化），空维为 `""`，行间以 `\n` 连接、无尾随空行；零行时只输出表头一行。
  - 行字段不变：`AgentUsageRow{dims,input_tokens,output_tokens,total_tokens,cache_read_input_tokens,requests,sessions}`，`dims.agent_name` 仅在 `group_by` 含 `agent` 时出现；`requests` 为窗内 `ma_session_usage` 落库行数（模型请求结束事件数）、`sessions` 为其去重 `session_id` 数，任何面不得改称工具调用次数、不得与 `usage_records` 行数相加。
  - 窗口与分组语义不变：`created_at >= start AND <= end` 两端闭区间（时刻粒度）、过滤 `agent_id/user_id` 为 IN 列表、部门维为用户当前部门（历史部门变迁不回溯，沿用 ED-108 对智能体源的登记口径）。

## 5. 改动清单

### 5.1 `enterprise/features/metering/src/services/agent-usage.ts`：`query()` 失败显性化（唯一生产语义改动）

- 位置：`query()` 尾部 try/catch 段（248–253 起，行号以锚点 `return { rows: [] }` 为准）。
- 改之前：执行器抛错被吞为 `{rows: []}`，报表与「零用量」不可区分。
- 改之后：删除该 try/catch，保留 SQL 与 `mapRow` 逐字不变：

```ts
// 改之后（伪代码，实施时按此结构落地）:
const result = await this.database.query(sql, params);
return { rows: result.rows.map((row) => this.mapRow(row, input.group_by)) };
// windowTotals() 的 try/catch 原样不动（配额视图降级语义，ED-110 消费面）.
```

- 为什么这样改：路由已有 50001 错误分支（非时区错误透传 message、`data:{rows:[]}` 仅为错误体形状）、页面 `loadUsage` 已有错误面承接 `envelopeMessage`，显性化后无需新增错误面；唯一调用方是 `metering-service.ts` 的 `queryAgentUsage`（全仓检索确认无其他消费方），影响面收敛。`windowTotals` 服务于配额 Tab 的「读不到就按零显示上限」，保留降级并以用例钉住边界，防止顺手改坏。

### 5.2 CSV 构建器与路由分支：`metering-service.ts` + `agents/usage/route.ts`

- 位置一：`enterprise/apps/admin-console/src/lib/metering-service.ts` 在 `queryAgentUsage`（204–224）之后新增纯函数 `buildAgentUsageCsv(rows, groupBy)`（导出供路由与测试引用），实现 §4 列序与引号规则；不经 DB、不读环境变量。
- 位置二：`enterprise/apps/admin-console/src/app/api/metering/agents/usage/route.ts` 的 `POST` 在 `queryAgentUsage` 成功后判 `body.format === "csv"`：是则以 `buildAgentUsageCsv(data.rows, groupBy)` 生成响应体并按 §4 返回 CSV 头，否则走既有 JSON 返回。校验、鉴权、错误分支位置与形状全部不动（`format` 只在成功后生效）。
- 改之前：同参请求只能得到 JSON，页面筛选条件无法导出。

```ts
// buildAgentUsageCsv(rows, groupBy) 伪代码:
//   dims = groupBy.flatMap(k => k === "agent" ? ["agent", "agent_name"] : [k])
//   header = [...dims, "input_tokens", "output_tokens", "total_tokens",
//             "cache_read_input_tokens", "requests", "sessions"]
//   cell(v) = `"${String(v ?? "").replace(/"/g, '""')}"`
//   每行 = [...dims.map(d => cell(row.dims[d])), ...metrics.map(m => cell(row[m]))].join(",")
//   结果 = [header, ...rows].map(join(",")).join("\n")
// route.ts POST 成功段:
//   if (body.format === "csv") return new NextResponse(buildAgentUsageCsv(data.rows, groupBy), { headers: {...} });
//   return NextResponse.json({ code: "00000", message: "ok", data });
```

- 为什么这样放：纯函数进 `metering-service.ts` 与既有 `exportRoiReportCsv`（92–108）同文件同层级，路由保持薄层透传；不新增路由文件、不改 `features/metering` 类型面，导出面与页面查询共用同一 `queryAgentUsage`，天然保证同参同源。

### 5.3 页面导出按钮：`enterprise/apps/admin-console/src/app/metering/agents/page.tsx`

- 位置：用量 Tab 筛选卡内、既有「查询」按钮（402）旁新增导出按钮，文案沿用本文件既有双语内联写法（`isZh ? "导出 CSV" : "Export CSV"`），`disabled={loadingUsage}` 与查询按钮同步。
- 改之后：新增 `exportUsageCsv`，入参逐字复用 `loadUsage` 的组装（`start/end` 的 `new Date(...).toISOString()` 换算、`agent_id: selectedAgents`、`group_by: groups`）并增 `format: "csv"`，POST `/api/metering/agents/usage`；响应非 2xx 时把 `envelopeMessage` 写入既有 `usageError`（表格区独立错误面，不整页报错）；成功时镜像主计量页 `exportCsv`（`metering/page.tsx:597–620`）的 Blob 下载：`new Blob([csv], {type:"text/csv;charset=utf-8"})`、临时 anchor、`agent-usage-report-<当日>.csv` 文件名后点击并回收。不新增成功 toast（用量 Tab 现状以行内状态反馈，查询按钮同区）。
- 改之前：筛选后只能看表、不能带走报表；改之后：同一筛选一键导出，导出行集与当前表格同参同源（两者都经同一路由与同一 `queryAgentUsage`）。

### 5.4 离线测试（合成行集 + mock/内存替身，零真实库）

- 位置一：扩展 `enterprise/features/metering/tests/agent-usage.test.ts`。既有 `recordingExecutor` 罐头行模式不变，新增多智能体行集（两行不同 `agent`、`agent_name` 其一含逗号与引号只供纯函数面不在此文件——本文件侧只用无逗号名）：断言 SQL 含 `COUNT(*) AS requests`、`COUNT(DISTINCT u.session_id) AS sessions`、`FROM ma_session_usage` 且不含 `usage_records`，窗口参数按 `[tenant,start,end,...]` 顺序绑定，字符串数字映射为 number，`agent_name` 缺失时为 `null`。
- 位置二：扩展 `enterprise/apps/admin-console/src/app/api/metering/agents/__tests__/routes.test.ts`。该文件现 mock `admin-auth` 与 `@agenticx/iam-core`，本轮增 hoisted mock 并 `vi.mock("../../../../../lib/metering-service", ...)` 仅替换 `queryAgentUsage`（其余导出若被引用以实际 import 面为准补桩，缺失即停报不猜路径）；既有配额用例与两个 usage 负例保持原样全绿。
- 位置三：新建 `enterprise/apps/admin-console/src/app/metering/agents/__tests__/page.test.tsx`，镜像 `src/app/metering/__tests__/feature-usage-panel.test.tsx` 的装配（`// @vitest-environment jsdom`、`createRoot`+`act` 真实挂载、只 mock `admin-client-auth` 的 `adminFetch` 与 `next-intl`，`URL.createObjectURL` 替身）：`/api/admin/agents` 返回合成智能体清单，usage JSON 返回合成行，断言导出点击发出 `format:"csv"` 且 start/end/group_by 与当前筛选一致。挂载所需 ui 组件以真实 `@agenticx/ui` 为准（同 metering 页面测试先例），禁止为迁就测试改生产组件结构。
- 合成行集口径（位置二对账用）：两个智能体、会话互不重叠（如 A 用 s1/s2、B 用 s3），每行预置 `input/output/total/cache_read/requests/sessions`；测试侧独立逐项求和得总量，JSON rows、CSV 解析行（简单 split 即可，因对账行集的维值不含逗号/引号）、独立求和三者逐项相等。引号转义单独由位置二的含逗号 `agent_name` 用例断言，不进对账行集。

```ts
// 对账断言形状（routes.test.ts 新增用例内）:
//   const jsonRows = (await jsonRes.json()).data.rows;
//   const csvLines = (await csvRes.text()).split("\n");
//   expect(sum(jsonRows, "requests")).toBe(sum(csvParsed, "requests")); // = 合成行集独立求和
//   expect(csvLines[0]).toBe('\"agent\",\"agent_name\",\"input_tokens\",...\"requests\",\"sessions\"');
```

### 5.5 停报项（裁决前不实施）

- **停报① 定期生成与订阅推送**：仓内零现存面（§2 末行）。频率、收件人、渠道、报表留存与失败重试均未定，须裁决后另立子规划；本条验收记录按 C-01 分栏声明未覆盖，不得以手动导出绿冒充定期报表绿。
- **停报② 按智能体 ROI**：业务收入记录无智能体归属字段（`createBusinessRevenue` 入参只有 scenario/period/revenue/notes），把租户级收入摊到智能体的规则未定；本条不给 ROI 加 agent 维。
- **停报③ 千组截断提示**：查询 `LIMIT 1000` 且按 `total_tokens DESC` 截断现状不变；智能体数超千时尾部低用量组不可见，是否加截断标记或分页须产品裁决，裁决前报表口径登记为「窗内用量前 1000 组」。
- **停报④ 真实库三方对账**：页面聚合、导出 CSV、直查 `ma_session_usage` 明细三方一致的真实环境核验（06.md 场景原文）须后续授权轮执行，本条离线面对账仅覆盖同源合成行集。

## 6. FR / NFR / AC

- **FR-1**：调用次数口径冻结。WHEN 按任意 `group_by` 查询智能体用量，THEN `requests` 为窗内 `ma_session_usage` 行数、`sessions` 为去重会话数，金额为四列求和，查询只落 `ma_session_usage` 源、不含 `usage_records`。
  - AC-1.1：`enterprise/features/metering/tests/agent-usage.test.ts::requests count stored spans and sessions count distinct sessions per agent` 以双智能体罐头行集断言 SQL 含 `COUNT(*) AS requests` 与 `COUNT(DISTINCT u.session_id) AS sessions`、不含 `usage_records`，且两行数字映射与独立求和一致（标题逐字使用；既有 `groups managed-session usage by agent and local day` 用例保持全绿）。
- **FR-2**：JSON 成功路径透传。WHEN 具 `metering:read` 的请求以合法 `group_by`（含重复项）调 usage 路由，THEN 路由把解析后的 start/end/agent_id/user_id/group_by 原样传入 `queryAgentUsage` 并以既有信封返回其 rows/timezone/windows。
  - AC-2.1：`enterprise/apps/admin-console/src/app/api/metering/agents/__tests__/routes.test.ts::returns agent usage rows for authorized metering read` 以 mock `queryAgentUsage` 返回合成行断言入参逐字一致、重复 group 去重、响应 `code:"00000"` 且 data 三字段透传（标题逐字使用）。
- **FR-3**：CSV 导出与 JSON 同源。WHEN 同参请求带 `format:"csv"`，THEN 返回 §4 列序的 CSV（content-type 与文件名如冻结），维值含逗号/引号时按翻倍规则转义，零行时只输出表头。
  - AC-3.1：`enterprise/apps/admin-console/src/app/api/metering/agents/__tests__/routes.test.ts::exports agent usage csv matching json rows` 断言表头逐字、含逗号智能体名行转义后可核、每行 requests/sessions 与 JSON 同参行逐项相等（标题逐字使用）。
  - AC-3.2：`enterprise/apps/admin-console/src/app/api/metering/agents/__tests__/routes.test.ts::exports header-only csv when no usage rows` 断言 mock 返回空 rows 时响应体仅一行表头（标题逐字使用）。
- **FR-4**：页面导出入口。WHEN 管理员在用量 Tab 以当前筛选点击导出，THEN 页面发出同筛选加 `format:"csv"` 的请求并触发 CSV 下载，失败只写用量区错误面、不影响表格既有行。
  - AC-4.1：`enterprise/apps/admin-console/src/app/metering/agents/__tests__/page.test.tsx::agents page exports usage csv with current filters` 以真实挂载断言导出请求体 format/start/end/group_by 与当前筛选一致且创建下载 Blob（标题逐字使用；新建文件，装配镜像 §5.4 位置三）。
- **FR-5**：失败显性化与配额降级隔离。WHEN 服务执行器抛错，THEN `query()` 向上抛出、路由返回 50001 信封透传错误信息；`windowTotals()` 同样失败时仍返回零 totals 供配额视图降级。
  - AC-5.1：`enterprise/features/metering/tests/agent-usage.test.ts::query propagates executor failure instead of empty rows` 与 `::windowTotals still degrades to zero totals on failure` 分别以抛错替身断言 reject 与零 totals（标题逐字使用）。
  - AC-5.2：`enterprise/apps/admin-console/src/app/api/metering/agents/__tests__/routes.test.ts::returns 50001 envelope when agent usage query fails` 以 mock reject 断言状态 500、`code:"50001"`、message 含底层错误（标题逐字使用）。
- **FR-6**：三方对账（离线面）。WHEN 对同一合成窗取 JSON 行、CSV 解析行与独立求和，THEN 三者总量（四金额列 + requests + sessions）逐项相等；真实库三方对账单列 §5.5 停报④。
  - AC-6.1：`enterprise/apps/admin-console/src/app/api/metering/agents/__tests__/routes.test.ts::reconciles json csv and source totals over the same synthetic window` 以 §5.4 合成行集断言三方六列合计相等（标题逐字使用；期望由行集独立求和导出，不抄实现常量）。
- **NFR-1**：源隔离与不造面。报表全程只读 `ma_session_usage` 源，不与 `usage_records` 相加、不给既有三导出面加智能体维、不新增端点路径与表结构；全部断言离线合成替身。
  - AC-NFR1.1：`enterprise/features/metering/tests/agent-usage.test.ts::requests count stored spans and sessions count distinct sessions per agent` 的不含 `usage_records` 断言（同 FR-1 用例）加 `git diff --name-only` 与第 9 节清单逐字核对、无依赖与 schema 文件变更。

## 7. 测试命令

运行前准备：仅需既有依赖安装状态（工作目录为 06-platform 树仓库根），不需环境变量、账号、网络、数据库或已启动服务；mock 与合成行集随测试文件落地。

```bash
pnpm --dir enterprise --filter @agenticx/feature-metering exec vitest run tests/agent-usage.test.ts
pnpm --dir enterprise --filter @agenticx/app-admin-console exec vitest run src/app/api/metering/agents/__tests__/routes.test.ts src/app/metering/agents/__tests__/page.test.tsx
```

### 7.1 完成判定

- 判定命令：`pnpm --dir enterprise --filter @agenticx/feature-metering exec vitest run tests/agent-usage.test.ts && pnpm --dir enterprise --filter @agenticx/app-admin-console exec vitest run src/app/api/metering/agents/__tests__/routes.test.ts src/app/metering/agents/__tests__/page.test.tsx`

本判定只覆盖离线交付面（计数口径、JSON/CSV 同源、页面导出、失败显性化）；§5.5 四项停报不在判定内，验收记录按 C-01 分栏登记，真实库三方对账待后续授权轮。

## 8. 回滚方式

整体回退本条实施提交即完成回滚：删除新增 CSV 构建器与路由分支、页面导出按钮、新增测试文件并还原扩展用例；`query()` 的 try/catch 恢复为提交前形态（失败回落空行，属有意回退、须在回滚记录中注明报表错误面退化）。改动为纯读面增量，无数据迁移、无底表与配置变更需撤销；既有 JSON 调用方在回滚前后同参同形（`format` 分支 additive）。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
enterprise/features/metering/src/services/agent-usage.ts
enterprise/features/metering/tests/agent-usage.test.ts
enterprise/apps/admin-console/src/lib/metering-service.ts
enterprise/apps/admin-console/src/app/api/metering/agents/usage/route.ts
enterprise/apps/admin-console/src/app/api/metering/agents/__tests__/routes.test.ts
enterprise/apps/admin-console/src/app/metering/agents/page.tsx
enterprise/apps/admin-console/src/app/metering/agents/__tests__/page.test.tsx
```

- 不得碰的文件或函数：`enterprise/features/metering/src/types.ts` 与 `services/metering.ts`、`services/sql/**`（类型面与方言层只读）、`agent-usage.ts` 的 `windowTotals` 与时区窗口函数（只读，ED-110 配额消费面）、`enterprise/apps/admin-console/src/app/api/metering/export/route.ts`、`roi/route.ts`、`feature-usage/**` 与 `lib/feature-usage-report.ts`（ED-108/109 既有面）、`api/metering/agents/quotas/**` 配额路由、`enterprise/apps/gateway/**`、`enterprise/apps/agent-runtime/**` 写入侧、`enterprise/packages/db-schema/**` 表结构、`.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（第三批 B）

- 决策记录（2026-12-15 第三批B用户确认）：队列准入：已准入（第三批B用户确认全部准入，中标后清单取消本项限制）；实施时机按波次排定，激活前仍须核对停报项 D1-D5。
