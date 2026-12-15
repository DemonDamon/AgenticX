# ed-108-usage-dimensions

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 产品树分支 `feat/ed-platform`，提交 `1bdc9b4df`（以 `git rev-parse --short HEAD` 在 06 树核对为 `1bdc9b4df`），2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

同一时间窗内按公司、部门、个人、智能体四维分别给出可对账的用量合计：公司维先定口径（组织而非租户）再经部门快照归属聚合，部门/个人维走网关用量底表、智能体维走托管会话用量表，两源各自分维对账且绝不跨源相加冒充同一批调用。

## 2. 根因与证据

对应主规划差距 **G-04** 与 W2 波次 WT06（100–102 同批，108 在 104–115 组）。口径以复核为准：`../wave0/06-review.md`「108 原文为公司、部门、个人、智能体四维，不用模型替代公司」，优先于 `../wave0/06.md` 第 16 行（该行把四维读成 agent/user/dept/model 并以「是否此四维待确认」收尾，复核已裁定原文四维，模型维只是既有查询面的附加维）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 主计量查询面：`MeteringGroupKey = dept/user/provider/model/day/pat`，无公司维、无智能体维；`query()` 对 `usage_records` 按 `tenant_id` 与 `time_bucket >= start AND <= end` 过滤后分组求和（窗口两端闭区间、入参为时刻而非日期），`day` 维经 `dateBucket("day","time_bucket")`；管理端 `/api/metering/query` 路由把此查询面透传，页面预设分组为 `["day","dept","user","pat","provider","model"]` 等组合 | `enterprise/features/metering/src/types.ts`：`MeteringGroupKey/MeteringQueryInput`；`enterprise/features/metering/src/services/metering.ts`：`groupColumn/query/buildUsageFilters`；`enterprise/apps/admin-console/src/app/api/metering/query/route.ts`；页面 `enterprise/apps/admin-console/src/app/metering/page.tsx` 预设分组行 | types 1–12；metering 69–80、120–135、217–280；page 279、451 |
| 智能体维在另一张底表：`AgentUsageGroupKey = agent/user/dept/model/day`，`AgentUsageService.query()` 查 `ma_session_usage`（别名 u），部门维不是表内列而是 `LEFT JOIN users usr` 取用户**当前** `dept_id`，智能体名亦为当前 `enterprise_agents.display_name`；日维按显式时区 `MA_QUOTA_TIMEZONE`（`resolveQuotaTimeZone`）用 `AT TIME ZONE/CONVERT_TZ` 换算，窗口为 `created_at >= start AND <= end`。既有测试已断言其 SQL 不含 `usage_records` | `enterprise/features/metering/src/services/agent-usage.ts`：`dimension/query/dayBucket`；`enterprise/features/metering/tests/agent-usage.test.ts` 既有用例 | agent-usage 141–255、180–210；test 21–68 |
| 底表缺位：`usage_records` 只有 `tenant_id/dept_id/user_id/api_token_id/provider/model/time_bucket/trace_id/trace_step` 与金额列，**无 org_id、无 agent_id**；索引仅 `(tenant_id,time_bucket)` 与 `(tenant_id,dept_id,user_id,provider)`，无 trace 唯一键。网关行（普通对话）落此表，托管智能体行落 `ma_session_usage`，同一托管调用可能两表皆有痕——跨源相加必然重复计数本规划禁止 | `enterprise/packages/db-schema/src/schema/usage-records.ts` 全表定义；`enterprise/features/metering/src/services/metering.ts` `recordUsage` 插入段 | schema 1–36；metering 382–430 |
| 公司口径的实体面：`organizations` 与租户一对多（`tenant_id` 外键 + `(tenant_id,name)` 唯一），部门表带 `org_id` 且 `(tenant_id,org_id,name)` 唯一——租户下可有多个组织（公司），租户总数不等于任一组织数。既有 `getDefaultOrgId` 只取默认组织供建部门/建用户用，不改变用量侧无 org 列的事实。**「租户=公司」是未证假设，本规划不采** | `enterprise/packages/db-schema/src/schema/organizations.ts`；`departments.ts` 的 `org_id` 与唯一索引；`enterprise/packages/iam-core/src/repos/departments.ts` `getDefaultOrgId` | orgs 全文件；departments 13、22；repos 36 |
| 写入去重现状：`recordUsage` 以调用方 `id`（缺省现生成 ULID）走方言 `insertIgnore("id")`——只防同 id 重放，网关重试若换新 id 仍双写；插入列甚至不含 `trace_id`， 步级去重在写入面无锚点。离线轮只能钉住「同 id 的 insertIgnore 形态被生成」，库面唯一性属真实待验 | `enterprise/features/metering/src/services/metering.ts`：`recordUsage`；方言 `insertIgnore`：`services/sql/postgresql.ts` 与 `mysql.ts` | metering 382–430；mysql 31–37 |
| 时区三套语义并存：主查询 PG 侧 `date_trunc('day', time_bucket)` 用数据库会话时区、MySQL 侧 `DATE_FORMAT(time_bucket,'%Y-%m-%d 00:00:00')` 用存入时刻的墙钟，智能体侧显式 `MA_QUOTA_TIMEZONE` 换算。同一「按日」在三条路径上可落不同日期桶，统一时区属语义裁决（见 §5.4 待确认），本轮离线用例避开日界构造数据 | `enterprise/features/metering/src/services/sql/postgresql.ts` `dateBucket`；`mysql.ts` `dateBucket`；`agent-usage.ts` `resolveQuotaTimeZone/dayBucket` | pg 39；mysql 31–35；agent-usage 34–107、180–187 |
| 缺失归属现状：主查询分组含 `null` 维值行（`dims[key]=null` 保留），热力图路径以 `coalesce(...,'(none)')` 替代空维；智能体侧部门经 LEFT JOIN 用户表，行被删/无用户时维值为 `null` 但 `user_id` 与金额仍在。两套空维呈现不一致（`null` vs `(none)`），对账时须把空维桶显式计入总量而非丢弃 | `metering.ts` 主查询行映射与热力图 `coalesce` 段；`agent-usage.ts` `dimension/mapRow` | metering 138–145、248–259；agent-usage 190–290 |
| 管理端入口现状：`metering-service.ts` 的 `queryMetering` 以 `resolveTenantId()`（环境 `DEFAULT_TENANT_ID` 或固定回落值）注入租户后调 `MeteringApi.query`，`queryAgentUsage` 同理走 `AgentUsageService`；智能体用量页 `agents/usage` 路由与既有路由单测已存在。页面分组选项只有既有键，无公司 | `enterprise/apps/admin-console/src/lib/metering-service.ts`：`resolveTenantId/queryMetering/queryAgentUsage`；`src/app/api/metering/agents/__tests__/routes.test.ts` | service 27–55、204–224 |

缺口归纳：四维里三维已有查询面且各有底表，唯独**公司维无列无键**，且两源底表口径（快照部门 vs 当前部门、日桶时区、窗口闭区间）不一致。最小增量是查询面加公司分组（经部门快照连接组织），不动底表结构；时区统一与库面去重属语义/结构裁决，先停报定口径再动。

## 3. In scope / Out of scope

### In scope（离线可先行，合成样本 + 内存替身）

- 主计量查询新增 `company` 分组维：`MeteringGroupKey` 加 `"company"`，`query()` 以 `LEFT JOIN departments` 取快照部门的 `org_id` 分组，部门为空时公司维为 `null` 桶并计入总量；管理端页面分组预设补 `company` 选项。
- `MeteringService` 增加与 `AgentUsageService` 同形的可选执行器注入缝（仅测试缝，无行为变更），使离线测试可捕获 SQL/参数并喂合成行集。
- 离线测试：公司维 SQL 形态与空桶、部门/个人/公司三维在同一合成行集上的总量对账（纯求和核对）、窗口两端闭区间参数、四维口径声明文案断言（两源不相加）、`recordUsage` 的同 id 去重形态断言。
- 既有智能体维测试与路由测试纳入回归（不改其断言）。

### Out of scope

- 真实库待验（后续授权轮）：真实 `usage_records` 与 `ma_session_usage` 直查对账、库面唯一约束与真实幂等、时区日界在真实库的落桶、页面真机四维切换。
- 底表结构变更：给 `usage_records` 加 `org_id`/`agent_id` 快照列、加 `(trace_id,trace_step)` 唯一键——属跨线数据模型变更，停报待确认（§5.4）。
- 时区统一：PG 会话时区、MySQL 墙钟、智能体显式时区三套语义的归一——语义裁决，停报待确认（§5.4）。
- 智能体维回填到 `usage_records` 或两源合并报表：跨源相加双计风险未定口径前不做合并合计。
- 热力图/ROI 维度扩展：`HeatmapDimension` 不加 `company`（本轮只动主查询分组面），ROI 口径不变。
- 主规划第 3.2 节非目标相关条目：不改无关默认值、不复制外部资产、不自动提交/推送/合并/部署、不以内存行集冒充真实库对账。

## 4. 契约引用

实现主规划 **C-01** 与 **C-03**，字段原样照抄；不实现 C-02。

- **C-01 交付记录**：`.rdflow/local/enterprise-delivery/ED-108/<完整提交SHA>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失记 `blocked`，断言不符记 `failed`，仅独立复跑退出 0、无必测跳过且证据齐全才可记 `passed`。本规划完成判定仅覆盖离线交付面（§7.1）；真实库对账单列未覆盖，验收记录双栏分记，离线全绿不得记真实库对账完成。
- **C-03 目标环境**：同目录旁 `environment.json`，字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录；缺实际执行环境记 `blocked`。离线轮次 `runtime_ref` 只写合成装配别名（如 `ed108-offline-synthetic`）。
- **冻结接口字段（只读不改名）**：
  - 主查询入参：`{tenant_id, dept_id?, user_id?, api_token_id?, provider?, model?, start, end, group_by}`，`group_by` 新增合法值 `"company"`（与既有 `dept/user/provider/model/day/pat` 并列）；窗口语义恒为 `time_bucket >= start AND time_bucket <= end`（两端闭区间、时刻粒度）。
  - 主查询出参行：`dims` 以组键为名逐维取值（空维为 `null`，公司维键名恒 `"company"`），金额列 `input_tokens/output_tokens/total_tokens/cached_tokens/cache_read_input_tokens/cache_creation_input_tokens/cost_usd` 不变。
  - 智能体查询入参/出参：`AgentUsageGroupKey` 与 `AgentUsageRow{dims,input/output/total,cache_read_input_tokens,requests,sessions}` 原样，不加公司维。
  - 对账口径（本规划冻结）：部门、个人、公司三维同源同窗同过滤时，三次分组的金额合计（含空维桶）必须彼此相等且等于无分组总量；智能体维在 `ma_session_usage` 源内自洽（其部门维为用户当前部门，历史部门变迁不回溯，与主查询快照部门不可直接差值对账）。

## 5. 改动清单

### 5.1 `enterprise/features/metering/src/services/metering.ts` 与 `types.ts`（公司维最小增量）

- 位置一：`enterprise/features/metering/src/types.ts` 的 `MeteringGroupKey` 联合类型加 `"company"`。
- 位置二：`enterprise/features/metering/src/services/metering.ts`：`ALIAS` 加 `company: "company"`；`groupColumn` 对 `company` 返回部门连接后的组织列表达式；`query()` 的 `from usage_records` 改为连接部门表（仅当分组含 company 时连接，避免无谓改动其余查询的 SQL 形态）；构造函数新增可选执行器注入缝（与 `AgentUsageService` 同形：`opts?: {executor?, sql?}`，缺省仍按当前方言构造），供离线测试捕获 SQL 与喂合成行。`queryFromUsageLog` 回落路径不提供公司分组结果（`company` 维恒 `null` 单桶），仅登记为已知降级面，不在本轮改回落路径。
- 改之前：`group_by` 无公司键；给 `usage_records` 无连接、构造器无注入缝，离线只能测 JSONL 回落与热力图纯函数。
- 改之后（伪代码，实施时按此结构落地）：

```ts
// types.ts: MeteringGroupKey = "dept"|"user"|"provider"|"model"|"day"|"pat"|"company"
// metering.ts query():
//   const hasCompany = groups.includes("company");
//   groupColumn: company -> "d.org_id" (ALIAS.company = "company")
//   from: hasCompany ? "usage_records u left join departments d on d.id = u.dept_id" : "usage_records u"
//         其余列引用在连接时保持非限定名 (dept_id/user_id 等在两表不冲突的列), company 表达式单独用限定名.
//   窗口/过滤/合计列不变; 行映射对 company 走既有 raw==null -> dims.company=null 分支.
//   空 dept_id 或部门行缺失 -> org_id 为 null -> company 维落入 null 桶并计入该行金额 (不丢弃).
// 构造器: constructor(opts?: { executor?: SqlExecutor; sql?: MeteringSqlBuilder; connectionString?: string })
//   opts.executor/sql 缺省时与现状一致.
```

- 为什么这样改：组织是公司唯一有实体锚点的口径（租户可含多组织，§2），用快照 `dept_id` 连接取 `org_id` 不加列、不回填历史，空归属显式成桶；注入缝与智能体服务既有测试缝同形，不引入新测试框架。

### 5.2 离线测试（合成行集 + 内存执行器）

- 位置一：新文件 `enterprise/features/metering/tests/metering-company.test.ts`，以注入的内存执行器捕获 `query()` 生成的 SQL/参数并返回按合成底表行集预分组的罐头结果（分组由测试侧对同一行集计算后喂入，断言对账恒等式与 SQL 形态，不冒充真实库执行）。
- 位置二：新文件 `enterprise/apps/admin-console/src/app/api/metering/query/__tests__/route.test.ts`，镜像既有 metering 路由测试惯例：`vi.mock` 会话/租户解析与 `queryMetering` 透传桩，断言 `group_by` 含 `"company"` 时入参原样转发。
- 位置三：`enterprise/apps/admin-console/src/app/metering/page.tsx` 分组预设两处补 `"company"` 选项（仅选项列表，不改取数逻辑）。
- 改之后（伪代码）：

```ts
// 合成底表行集 (同租户同窗, 时刻取正午避日界):
//   r1 dept=d1 org=o1 user=u1 p/new 100; r2 dept=d1 org=o1 user=u2 p/new 50;
//   r3 dept=d2 org=o2 user=u1 p/old 70;  r4 dept=null user=u3 p/old 30; r5 dept=dX(部门行缺失) user=null 20
// 罐头执行器按被测维度返回分组行后断言:
//   company 维: o1=150, o2=70, null=50 (r4+r5); dept 维: d1=150,d2=70,null=30,缺失部门键计其快照值行;
//   user 维: u1=170,u2=50,u3=30,null=20; 三维金额合计恒等于总量 270 与无分组查询 270.
// 窗口参数: 捕获 SQL 含 "time_bucket >=" 与 "<=" 且 params 中 [tenant, start, end] 顺序不变.
// SQL 形态: 含 company 时出现 left join departments 且分组含 org 列表达式; 不含 company 时不出现 departments 连接.
// recordUsage: 同 id 两次调用的 SQL 均含方言 insertIgnore 形态 (离线只钉形态, 库面唯一性待验).
```

### 5.3 停报项（结构与语义裁决，未确认前不实施）

- **裁决① 公司口径（2026-12-15 已确认）**：按用量记录的 `dept_id` 在同一租户内关联部门当前所属组织，缺少部门、组织或关联未命中均保留并单列未归属。部门转移后历史用量按当前所属组织重新汇总，不按当前用户部门、消费时公司快照或租户总量替代。§5.1 可实施；AC 补验部门转移后同一历史记录仅归入新组织且总量不变。
- **停报② 时区归一**：三套日桶语义（PG 会话时区/MySQL 墙钟/智能体显式时区）统一到哪个时区、以谁为准，属报表语义裁决；本轮只避开日界构造数据并登记差异，裁决后另立时区改造。
- **停报③ 底表结构**：给 `usage_records` 加 `org_id`/`agent_id` 快照列，或加 `(trace_id, trace_step)` 唯一键，均为跨线结构变更；查询时连接是本轮替代方案，结构变更须走数据模型评审。
- **停报④ 双源合并**：托管调用在两表皆有痕时公司/部门总量若要合并去重，需要关联键与去重规则裁决；在裁决前两源分开呈现、禁止相加（§4 对账口径）。

## 6. FR / NFR / AC

- **FR-1**：公司维分组。WHEN 主查询 `group_by` 含 `"company"`，THEN 每行以快照部门连接出的 `org_id` 为维值分组求和，部门为空/部门行缺失的行落入 `company=null` 桶且金额不丢失；不含 company 时 SQL 不出现部门连接、既有维结果不变。
  - AC-1.1：`enterprise/features/metering/tests/metering-company.test.ts::company grouping joins departments and buckets missing attribution` 按 §5.2 行集断言 o1/o2/null 三桶金额（150/70/50）与不含 company 时 SQL 无 `departments` 连接（捕获 SQL 文本断言）。
- **FR-2**：同源同窗三维总量对账。WHEN 对同一合成行集同窗同过滤分别按 company/dept/user 分组，THEN 三次分组金额合计（含空维桶）彼此相等且等于无分组总量。
  - AC-2.1：`enterprise/features/metering/tests/metering-company.test.ts::company dept and user totals reconcile over the same window` 以 §5.2 行集逐维求和断言三维合计与总量恒等（270 口径由行集逐项加总导出，不断言写死总数以外的来源）。
- **FR-3**：智能体维源隔离。WHEN 查智能体维，THEN 查询只落 `ma_session_usage` 源且结果不与 `usage_records` 合计；既有智能体测试的「不含 usage_records」断言保持全绿。
  - AC-3.1：`enterprise/features/metering/tests/agent-usage.test.ts` 既有两例回归通过（见第 7 节命令），且 `company` 未被加入 `AgentUsageGroupKey`（类型面断言以编译期联合为准，运行时以查询入参拒绝未知维的既有抛错路径覆盖）。
- **FR-4**：窗口闭区间与参数顺序。WHEN 以合成 start/end 发起主查询，THEN 生成 SQL 含 `time_bucket >=` 与 `<=` 且参数按 `[tenant, start, end, ...过滤]` 顺序绑定（两端时刻均可命中同窗行集）。
  - AC-4.1：`enterprise/features/metering/tests/metering-company.test.ts::window bounds are inclusive and bound in order` 捕获 SQL 与参数逐项断言（内存执行器返回空行集亦可，只核形态）。
- **FR-5**：写入去重形态。WHEN 以同一 `id` 两次调 `recordUsage`，THEN 两次生成的插入 SQL 均含方言 insertIgnore 形态（离线只证明形态；库面唯一性与真实幂等在真实环境轮验证）。
  - AC-5.1：`enterprise/features/metering/tests/metering-company.test.ts::recordUsage emits insert-ignore for repeated id` 断言捕获 SQL 含方言忽略片段且金额/模型参数不变。
- **FR-6**：管理端路由透传。WHEN 页面以含 `"company"` 的 `group_by` 调 `/api/metering/query`，THEN 路由把该维原样传入 `queryMetering` 且租户解析结果不变。
  - AC-6.1：`enterprise/apps/admin-console/src/app/api/metering/query/__tests__/route.test.ts::POST forwards company grouping to queryMetering` 断言透传入参 `group_by` 含 `"company"` 且响应结构与既有行形状一致。

- **NFR-1**：离线分账。全部新断言只用合成行集与内存执行器，不连数据库、不启服务；真实库对账（直查底表合计、唯一约束、日界落桶）单列后续授权轮次，验收记录双栏分记。
  - AC-NFR1.1：第 7 节命令清单中无 `real-db` 文件，且 `company` SQL 的连接-only-when-selected 形态由 AC-1.1 的反向断言覆盖（不含 company 时无连接）；任一新用例若需真实库，整轮记 `blocked` 而非在离线轮内连库。

## 7. 测试命令

运行前准备：仅需既有依赖安装状态，不需环境变量、账号、网络、数据库或已启动服务；合成行集与罐头执行器随测试文件落地。

```bash
pnpm --dir enterprise --filter @agenticx/feature-metering exec vitest run tests/metering-company.test.ts tests/agent-usage.test.ts
pnpm --dir enterprise --filter @agenticx/app-admin-console exec vitest run src/app/api/metering/query/__tests__/route.test.ts src/app/api/metering/agents/__tests__/routes.test.ts
```

### 7.1 完成判定

本判定只覆盖离线交付面（公司维查询面 + 合成对账 + 路由透传）；真实库四维对账与时区/去重结构裁决为后续授权轮次，不在本判定内，验收记录按 C-01 双栏分记（离线结论 / 真实库待验）。

- 判定命令：`pnpm --dir enterprise --filter @agenticx/feature-metering exec vitest run tests/metering-company.test.ts tests/agent-usage.test.ts && pnpm --dir enterprise --filter @agenticx/app-admin-console exec vitest run src/app/api/metering/query/__tests__/route.test.ts src/app/api/metering/agents/__tests__/routes.test.ts`

## 8. 回滚方式

删除新增测试文件即回滚离线面；`types.ts` 的联合类型、`metering.ts` 的连接与注入缝、页面预设选项为同一实施提交的三个文件，回滚为整体回退该提交——回退后 `group_by` 含 `"company"` 的请求恢复为既有行为（未知维按现行路径处理），无数据迁移、无底表变更需撤销。注意：本规划全部文件均为新增或单点增量，无既有测试文件修改。

## 9. 越界边界（no-scope-creep）

```text
enterprise/features/metering/src/types.ts
enterprise/features/metering/src/services/metering.ts
enterprise/features/metering/tests/metering-company.test.ts
enterprise/apps/admin-console/src/app/api/metering/query/__tests__/route.test.ts
enterprise/apps/admin-console/src/app/metering/page.tsx
```

- 不得碰的文件或函数：`enterprise/features/metering/src/services/sql/**`（时区与 insertIgnore 方言实现，停报②③裁决前只读）、`agent-usage.ts` 与 `types.ts` 中智能体/热力图类型面（`company` 只加主查询联合）、`enterprise/packages/db-schema/src/schema/usage-records.ts` 与 `organizations.ts`/`departments.ts` 结构（只读参照）、`enterprise/apps/gateway/**` 写入侧、`enterprise/apps/admin-console/src/lib/metering-service.ts` 租户解析逻辑（只读）、`.cursor/plans/2026-12-15-enterprise-delivery-master.plan.md`、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
