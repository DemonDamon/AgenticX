# ED-113 智能体多端发布与可见范围

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `07ed63306`，2026-12-15，只读核对。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**口径优先级：** `../wave0/06-review.md:10` 为准：113 原表已明确**网页、手机网页、接口及可见范围**，均为已明确的内部核验，取消外部澄清；ED-114（飞书机器人渠道）单列，不在本计划内。`../wave0/06.md:21` 的「代码无三形态枚举」为内部盘点表述，已被 review 覆盖——不新造形态契约。只规划，不实施：禁联网、账号凭据、连库、启服务、浏览器探测、改生产。本版已按独立复核退修：既有 mock 测试不能证明筛选、后台版本 GET 不负责选择，接口面以 ma/v1 实际用途为准（§2、§5）。

---

## 1. Goal

按原表四项（网页、手机网页、接口、可见范围）分层核验智能体发布：**发布配置**（lifecycle/版本/assignmentKeys 配置面）、**各端实际展示**（读面）、**各端实际使用**（执行消费）严格分开。首轮只规划一个可离线成立的切片——合成行替换最底层查询、真实执行 iam-core 的 `listAgentsVisibleToKeys` 及行映射，证明可见范围交集与 lifecycle/status 门禁；其余项按证据标 blocked 或引用既有覆盖，不新造实现、不重复既有测试。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-113。依据：`../wave0/06-review.md:10`（优先）、`../wave0/06.md:21`（内部盘点，已修正）。

| # | 事实 | 路径与锚点 | 行号 |
| --- | --- | --- | --- |
| E1 | 发布配置契约：`lifecycle: draft\|published\|recalled`（draft 仅管理台可见、published 下发命中范围）、`versionRouting: follow_latest\|pinned`、`latestVersion` CAS | `enterprise/packages/db-schema/src/schema/agents.ts` | 38–50 |
| E2 | 可见范围过滤的真实实现：`listAgentsVisibleToKeys(tenantId, keys)` 先以 status=active 拉取，再 `isVisibleToEmployees`（status≠disabled 且 lifecycle=published）与 `assignmentKeys.some(k => wanted.has(k))` 交集过滤；keys 为空直接返回 [] 不查库。行映射经 `mapAgent` | `enterprise/packages/iam-core/src/repos/agents.ts` `listAgentsVisibleToKeys` / `isVisibleToEmployees` | 770–782、212 |
| E3 | 既有测试的证明力边界：`agents-validate.test.ts` 已覆盖 `isVisibleToEmployees` 四象限与 `validateAgentInput` 的 assignmentKeys 格式校验；portal `me/agents/route.test.ts` **mock 了** `listAgentsVisibleToKeys`（只证明路由接线与 keys 解析为 `["all", userId]`）；桌面 agents route/detail 测试同样 mock 该函数。**均不能证明真实筛选逻辑** | `enterprise/packages/iam-core/src/repos/__tests__/agents-validate.test.ts`；`enterprise/apps/web-portal/src/app/api/me/agents/route.test.ts` | 63–66；12、67、82 |
| E4 | 最底层查询接缝：`listAgents → listRows` 的 PG 分支直调 `getIamDb()`（`../db`，agents.ts:14 导入）的 drizzle 链 `select().from(pgAgents).where(...).orderBy(...)`，MySQL 分支走 `mysqlListAgents`（isMysql 由 `resolveDatabaseConfig().dialect` 决定，agents.ts:161）。既有测试接缝 `peekTestAgents`/`__setAgentVersionOpsForTests`（agent-version-ops.ts:302–315）**只覆盖 getAgentWithMa 与版本 ops，不覆盖 listRows**，不能据此验 list 路径 | `enterprise/packages/iam-core/src/repos/agents.ts`；`agent-version-ops.ts` | 14、161、444、472 |
| E5 | admin `[agentId]/versions` GET 仅透传：`listAgentVersions(limit/beforeVersion)` + `getAgentWithMa` 后原样返回 `{agent, versions}`，不做版本选择（选择语义在 iam-core 的 effectiveVersion 映射内，已有 `agent-versions.test.ts` 覆盖）；该路由既有测试在 `__tests__/versions-route.test.ts`。此接口是管理台读面，不是发布 API | `enterprise/apps/admin-console/src/app/api/admin/agents/[agentId]/versions/route.ts` | 19–32 |
| E6 | 接口面的实际用途在 ma/v1：`ma/v1/agents` 为 PAT 鉴权（requireMaPat）的外部程序化接口，提供 list 与 `createAgentWithInitialVersion` 创建（含 manifest 入参、snake_case 键、lifecycle/status 过滤枚举），并以 `toMaAgentEnvelope/toMaAgentVersionRecord` 出参。发布/创建的接口证据应引此类，而非 admin versions GET | `enterprise/apps/admin-console/src/app/api/ma/v1/agents/route.ts` | 1–45 |
| E7 | assignment key 实际格式：`all`、用户 ulid（裸值）、`dept:<id>`、`email:<x>`、`group:<ulid>`（schema 注释与 validate 清洗/去重一致）；me 路由传入的键为 `["all", userId]`（route.test.ts:82 断言） | `agents.ts` schema:5、36；iam-core repos/agents.ts:385–387、424 | — |
| E8 | 手机网页：无需独立发布入口——发布动作与网页共用 lifecycle/版本配置面，手机网页只是 portal 对同一读面的窄屏使用。所需证据是「同一 portal 智能体列表/对话在手机视口实际可用」，不是新入口；响应式不溢出本身不算发布证据 | `../wave0/06-review.md:10`（原表含「手机网页」项）；E1 共用配置面 | — |
| E9 | 回滚：wave0 原表与 review 均未见回滚要求（06.md:21 的「版本、可见范围与回滚行为一致」为内部盘点场景扩写）。无原文要求则**不设硬门**，仅在未验清单登记 | `../wave0/06.md:21`；`../wave0/06-review.md:10` | — |

## 3. In scope / Out of scope

### In scope

- 本计划文档：分层证据、离线切片设计（§5）、blocked/未验清单（§6 FR-4）。
- 实施阶段唯一切片：iam-core 层合成行 + 真实 `listAgentsVisibleToKeys` 执行（§5.2），不重复 E3 已覆盖项。

### Out of scope

- 手机网页独立入口/独立发布（E8：共用配置面，只需实际可用证据）。
- 114 机器人渠道、回滚硬门（E9）、各端实际执行消费验收（需真实环境）。
- 新造形态枚举、改 assignmentKeys 契约、改生产代码；以 admin versions GET 充当发布 API（E5）。

## 4. 契约引用

无主规划 C-编号，不新造契约。现行契约：

- `assignmentKeys` 元素格式 `all | <userUlid> | dept:<id> | email:<x> | group:<ulid>`（E7）。
- 可见判定：`status === "active"`（listAgents 层）∧ `isVisibleToEmployees`（非 disabled 且 lifecycle=published）∧ assignmentKeys 与请求 keys 有交集（E2）。
- 接口面：ma/v1 PAT 接口 `createAgentWithInitialVersion` / list（E6）；admin versions GET 只读透传（E5）。
- 版本选择：`versionRouting: follow_latest|pinned` + `pinnedVersion` 及读面 `effectiveVersion`，由 iam-core 映射负责（已有 `agent-versions.test.ts` 覆盖，本计划不重复）。

## 5. 改动清单

### 5.1 本计划阶段（唯一）

- 位置：`.cursor/plans/pending/2026-12-15-ed-113-agent-channels.plan.md`
- 改之前：初版规划（误以 mock 路由测试与 admin versions GET 充当筛选/选择证据）。
- 改之后：按 §2 证据退修：筛选证据收敛到 iam-core 真实函数、接口面归位 ma/v1、手机网页改为共用面实际可用证据、回滚降为未验登记。

### 5.2 离线切片：合成行驱动真实 listAgentsVisibleToKeys（实施阶段）

- **新文件（精确路径）**：`enterprise/packages/iam-core/src/repos/__tests__/agents-visible-to-keys.test.ts`
- **依赖接缝（精确）**：`vi.mock("../../db")` 替换 `getIamDb`（agents.ts:14 的导入源），返回链式 fake `select().from().where().orderBy()`，`orderBy` 返回 Promise<合成 AgentRow[]>；环境方言保持 PG 默认（`resolveDatabaseConfig().dialect !== "mysql"`，agents.ts:161），使 listRows 走 PG 分支进 fake 链。不得改生产代码增设接缝；若 fake 链与 drizzle 实际调用形态不符（实施时以 listRows:444 附近代码为准），该切片记 blocked，不强行适配。
- **合成行**：按 `AgentRow` 字段形状构造（id/tenantId/status/lifecycle/assignmentKeys 等必填项参照 `mapAgent` 读取字段），覆盖矩阵独立于既有测试：
  - 交集：keys=`["all"]` 命中 assignmentKeys=`["all"]`；keys=`["dept:d1"]` 命中 `["dept:d1"]` 不命中 `["dept:d2"]`；裸 ulid 键命中同值 assignmentKeys。
  - 门禁与交集叠加：命中键但 lifecycle=draft/recalled 的行被排除；status=disabled 行被排除。
  - 空 keys：返回 `[]` 且 fake 的 select 未被调用（验 E2 早返回）。
  - 映射：返回元素为 `mapAgent` 输出（assignmentKeys 原样、lifecycle/status 语义正确）。
- **不覆盖（诚实边界）**：fake 链不执行 drizzle `where`，故 tenantId/status 的 SQL 层过滤不可验——status 门禁在 listAgents(status=active) 的 where 内，fake 返回行含 disabled 时靠 `isVisibleToEmployees` 二次门禁排除，断言口径如实注明；tenant SQL 过滤标未验。
- **不重复既有覆盖**：`isVisibleToEmployees` 纯函数四象限（agents-validate.test.ts:63–66）、me 路由接线与 keys 解析（me/agents/route.test.ts:67–105）、版本选择（agent-versions.test.ts）均不重测。

## 6. FR / AC

- **FR-1 可见范围真实筛选**：WHEN 以合成行经真实 `listAgentsVisibleToKeys` 查询（接缝见 §5.2），THEN 交集、lifecycle/status 门禁与空 keys 早返回均按 E2 语义成立，tenant SQL 过滤除外（未验）。
  - AC-1.1：`enterprise/packages/iam-core/src/repos/__tests__/agents-visible-to-keys.test.ts` 断言 §5.2 矩阵四组（交集三键形、门禁叠加、空 keys 不查库、映射输出）。
- **FR-2 接口面归位**：WHEN 描述接口渠道，THEN 以 ma/v1 PAT 接口（创建含初始版本/list）为据；admin versions GET 仅登记为管理台读面透传，不作发布或选择证据。
  - AC-2.1：实施报告引用 `ma/v1/agents/route.ts` 的 `createAgentWithInitialVersion`/`requireMaPat` 锚点（E6）与 versions GET 透传行（E5）；以 `ma/v1/__tests__/agents-route.test.ts` 既有覆盖为据，不新增重复用例。
- **FR-3 手机网页实际可用**：WHEN 核验手机网页，THEN 以同一 portal 读面在手机视口实际可用的既有证据（窄屏视口测试）为据，不要求独立入口，不以「无溢出」单独冒充发布。
  - AC-3.1：实施报告引用既有窄屏视口测试证据文件 `viewport` 用例并说明其与 agent 列表/对话读面的关系；证据不足则 FR-3 标 blocked，不新造浏览器测试。
- **FR-4 blocked/未验明示**：WHEN 涉及各端实际执行消费、tenant SQL 过滤、回滚，THEN 标 blocked 或未验（回滚无原文要求，不设硬门，仅登记）。
  - AC-4.1：实施报告对照 `listAgentsVisibleToKeys`（agents.ts:770）逐项列：实际执行消费（需真实环境）、tenant SQL 过滤（§5.2 fake 边界）、回滚（E9 无原文要求）。

- **NFR-1**：切片离线合成：fake 仅替换 `getIamDb` 最底层查询，不连库、不启服务、不触真实数据与凭据；合成行不含真实租户标识。

## 7. 测试命令

本计划不执行测试。实施阶段定向命令（沿用既有 harness 的定向方式，只跑新文件）：

```bash
# 在 06-platform 的 enterprise 根下以既有映射运行单个 iam-core 测试文件
cd enterprise && ./node_modules/.bin/vitest run --no-cache packages/iam-core/src/repos/__tests__/agents-visible-to-keys.test.ts
```

### 7.1 完成判定

- 本计划：文档落盘且 `check-plan` 通过。切片判定（FR-1 的 AC-1.1）须待实施授权后复跑上列命令，不在本计划内验收。

## 8. 回滚方式

本计划仅文档，无代码/数据变更。切片仅新增测试文件，回滚即删除该文件，不涉及生产行为。

## 9. 越界边界（no-scope-creep）

本阶段唯一允许写：

```text
.cursor/plans/pending/2026-12-15-ed-113-agent-channels.plan.md
```

- 实施阶段唯一允许新增：`enterprise/packages/iam-core/src/repos/__tests__/agents-visible-to-keys.test.ts`
- 不得碰：生产代码（iam-core repos、portal/admin 路由、schema）、既有测试文件（只引用不改）、114 机器人渠道、112 组合面、台账 `.rdflow/`、树外脚本；不得为接缝而改生产实现。

## 10. 明确不做（本计划）

- 不跑测试、不连库、不启服务、不用浏览器、不触真实账号凭据。
- 不以 mock 的 `listAgentsVisibleToKeys` 测试冒充筛选已验（E3）。
- 不以 admin versions GET 冒充发布 API 或版本选择（E5）。
- 不把回滚设为硬门（E9），不为手机网页新造独立入口（E8）。
