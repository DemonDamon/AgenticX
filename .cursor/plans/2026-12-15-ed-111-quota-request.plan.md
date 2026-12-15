# ED-111 超限额度申请

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `07ed63306`（已合入 ED-110 测试，`chore(delivery): integrate ED-110 quota checks`），2026-12-15，只读核对。下文行号是起草时的行号。

**口径优先级：** `../wave0/06-review.md` 优先于 `../wave0/06.md`。review:3 明示 111 **非首波硬前置**；review:9 明示 **111 超限申请不是 110 的前置**（纠正 06.md:5「ED-110 的网关执行侧联调是 ED-111 的前置」与 06.md:18 的旧表述）。本计划**只规划、不实施**：现有业务入口不存在（见 §2），需求标 `blocked`，列最小决策集，不写空壳测试、不预设策略。

---

## 1. Goal

为「超限额度申请」立项划清边界：在没有任何现成申请/审批/生效实体被误认为已实现的前提下，列明必需项、待决策略与解除阻塞的最小决策，使后续实施（另行授权后）能直接按裁决落地。本计划不新增任何代码、路由、表或测试。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-111（enterprise-delivery-master 未列 ED-111）。需求依据：`../wave0/06-review.md:3,9`（优先）、`../wave0/06.md:19`。

| # | 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- | --- |
| E1 | 两种数据库已有额度计划、作用域分配、运行时额度、智能体额度、池用量及流水。上述结构不等于申请单；在已核对的管理端计划入口及表定义中未见超限申请闭环。 | `enterprise/packages/db-schema/src/{schema,mysql-schema}/{quota-plans,runtime-config,ma-agent-quotas,quota-pool}.ts`；`enterprise/apps/admin-console/src/app/api/metering/plans/**` | 以表定义及路由名为锚点 |
| E2 | `pendingPlanId` 只是管理员侧换绑的待生效位：`assignPlanToScope` 在 `effectiveNextPeriod` 时写入，rollover 时（:484）以 `pendingPlanId ?? planId` 滚动生效。无申请人、无审批人、无金额/理由/到期字段，**不能代替申请单** | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/quota-plans-store.ts`（mysql 同构） | 51、276–281、484 |
| E3 | 可复用的审批框架在 ECP 侧：`ecp-approval-store` 有 `ApprovalResourceType`（enterprise_skill / platform_catalog_version/item / expert_package），**未接 quota 资源类型**。是否复用属待决（D2），不得默认套用 | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/ecp-approval-store.ts` | 43、255–280 |
| E4 | ED-110 遗留 blocked 两项直接影响本项设计：①租户计划键 `_plan_tenant` 网关不消费（selectRule/selectRuleExtended 只查具体角色与 staff）；②双库来源追踪缺陷（normalizeQuota 剥离 `_planSources`，顺序 apply 丢来源、错配 planId 仍误删）。映射可靠性未闭环前，申请生效路径无可信落点 | ED-110 已合入测试 `quota_chain_synthetic_test.go`（BlockedTenantPlanNotConsumed）、`quota-plans-store.test.ts`（两 Blocked 用例） | — |
| E5 | 清单定位：06.md 计为 C 类（2 项），review:3 定性为非首波硬前置 | `../wave0/06.md:4`；`../wave0/06-review.md:3` | 4 / 3 |

## 3. 清单要求 vs 内部建议（严格区分）

### 清单要求（wave0 原清单条目）

- 111 条目为超限申请。C 类仅为内部静态盘点分级，不是交付优先级；不阻塞 110 或首波验收。

### 内部建议（06.md:19 场景设计，非已核客户要求）

- 「用户提交提额申请 → 审批通过后额度即时上调且到期自动回收，拒绝则额度不变且留痕」为盘点时的场景建议，未经客户口径核实；其中临时提额、即时生效、自动回收、拒绝留痕四点均为**待决策略**，不是既定需求。任何一点被客户否决都不影响清单条目的存在，但会改变实施形态。

## 4. 分级：必需项与待决策略

### 必需项（缺任一则功能不成立，实施前须裁决形态）

- **R-1 申请实体与状态机**：申请人、经确认的作用域、申请额度、待审/通过/拒绝的状态流转、时间戳与操作人。到期状态仅适用于临时提额。
- **R-2 审批动作**：谁可审批、通过/拒绝如何落库；拒绝后额度不变且可审计（不预设审批层级，见 D2）。
- **R-3 生效落点**：通过后额度必须进入网关可选择的规则（经 ED-110 已证实的 user/dept 选择路径，或先修复 tenant 选择 B-1 后才可支持 tenant 作用域），不得只改台账数字。
- **R-4 条件项**：仅当 D3 选择临时提额，才按 D4 核对到期收回。应明确与 `pendingPlanId` 滚动周期的关系，不得用旧额度覆盖期间生效的新计划。

### 待决策略（不擅定，见 §8 决策集）

- 临时提额 vs 永久调额；增量式（原值+X）vs 绝对值覆盖。
- 有效期长度与回收触发（周期边界、定时任务、rollover 时顺带回收）。
- 审批层级（直属部门管理员 / 租户管理员 / 复用 ECP 框架）与申请人范围（仅本人 / 部门管理员代提）。
- 计量口径：仅月度 tokens，还是同时含预算（cost）与速率窗口。
- 上限护栏：单次申请额度上限、同时在途申请数、与租户总量关系。

## 5. 与 ED-110 的关系（引用，不重做）

- 110 结论引用：user/dept 规则经生产选择路径可命中、月度边界与预算/速率分记已验；**租户选择与来源追踪仍 blocked**（E4）。111 的 R-3 落点须以 110 已验路径为准：user/dept 作用域可规划，**tenant 作用域在 B-1 裁决前 blocked**。
- 110 的双库来源缺陷修复（若裁决修）会影响 111 映射写入的可靠性预期，111 实施计划须引用其结论，不得再以 sequential apply 结果宣称来源完整。

## In scope / Out of scope

### In scope

- 本计划文档本身：核实现状证据、区分清单要求与内部建议、列必需项/待决策略/最小决策集（§3、§4、§8）。
- 引用 ED-110 已合入结论（选择路径、来源缺陷、tenant blocked），不重复验证。

### Out of scope

- 一切实施：申请表与迁移、路由/UI、审批流、网关生效改动、空壳测试。
- 替客户拍板 §8 任一决策；把 06.md:19 场景建议当已确认需求。
- ED-110 blocked 两项的修复（另行裁决，不在本计划内实施）。
- 测试执行、联网、连库、起服务、改生产、动台账与树外脚本。

## 改动清单

### 5.0 本计划阶段（唯一）

- 位置：`.cursor/plans/pending/2026-12-15-ed-111-quota-request.plan.md`
- 改之前：既有空模板骨架（74 行占位）。
- 改之后：按 §2 证据填满为 blocked 规划；无代码改动。实施阶段的改动清单须在 §8 决策齐备后另立实施计划细化，届时按其 §9 范围执行。

## 契约引用

无主规划 C-编号（enterprise-delivery-master 未列 ED-111）。现行相关契约以代码为准：

- 既有计划映射：`applyPlanRuleToScope(config, scopeType, scopeId, rule, planId)`，tenant 写 `defaults.role["_plan_tenant"]`（网关不消费，见 ED-110 blocked）；`pendingPlanId` 为换绑待生效位（E2），禁止复用为申请字段。
- 审批框架契约（若 D2 裁决复用）：`ApprovalResourceType` 现枚举不含 quota（E3），新增资源类型须在实施计划中定名并同步双库。
- 网关选择契约：`selectRule`/`selectRuleExtended` 优先级见 ED-110 计划 §4；111 生效只能经既有选择路径（user/dept）或 B-1 修复后的 tenant 路径。


## 6. FR / AC（全部 blocked 条件式）

- **FR-1 申请与审批状态机**：WHEN 申请被提交，THEN 状态进入待审；审批通过/拒绝按裁决的审批人落库且留痕，非法迁移被拒。**Blocked**：依赖 D1/D2 裁决，无实体可测。
  - AC-1.1：`TestQuotaRequestStateMachine`（实施时定名）裁决后以合成离线用例断言状态迁移矩阵（合法迁移通过、非法迁移拒绝、拒绝后额度不变）；文件待实施计划定名，本计划不写空壳测试。
- **FR-2 生效与条件收回**：WHEN 已批准的调整达到生效条件，THEN 网关使用调整后的规则。**Blocked**：依赖 D3/D4 裁决与 110 B-1（tenant 作用域）。
  - AC-2.1：`TestQuotaRequestEffect`（实施时定名）裁决后以 `CheckRequest` 断言生效前后差异；仅临时模式追加到期后按届时有效计划计量的断言。
- **FR-3 与既有计划共存**：WHEN 提额生效期间发生 plan assignment 换绑/rollover，THEN 两者按裁决优先级作用且不互相吞没。**Blocked**：依赖 D4。
  - AC-3.1：`TestQuotaRequestCoexistence`（实施时定名）裁决后以纯函数/合成用例断言共存语义（`pendingPlanId` 不得被申请流程复用或覆盖，E2）。

## 7. 测试命令

本计划不执行测试。裁决落地后的定向命令形态（实施计划再定名，此处仅登记口径）：

```bash
# 网关合成入口（同 ED-110 隔离口径，实施时启用）
cd enterprise/apps/gateway && GOPROXY=off GOTOOLCHAIN=local GOFLAGS=-mod=readonly go test ./internal/quota/ -run 'TestQuotaRequest' -count=1
```

### 7.1 完成判定

- 本计划的完成判定 = 本文落盘且 `check-plan` 通过；功能完成判定须待 §8 决策齐备后另立实施计划，不在本计划内验收。

## 8. 最小决策集（解除 blocked 的前置，仅以下六项）

| 编号 | 决策 | 影响 |
| --- | --- | --- |
| D1 | 申请人与作用域：仅 user / 含 dept 代提 / tenant 作用域是否开放（tenant 须先解 B-1） | R-1、R-3 |
| D2 | 审批形态：复用 ECP approval（加 quota 资源类型）或独立轻状态机；审批人层级 | R-1、R-2 |
| D3 | 生效形态：临时增量/绝对值/永久调额；落点是否走既有 plan mapping | R-3 |
| D4 | 收回与共存：有效期、回收触发点、与 assignment/pendingPlanId/rollover 的优先级 | R-4、FR-3 |
| D5 | 计量口径：仅月度 tokens，或含预算 cost 与速率窗口 | R-3 |
| D6 | 110 blocked 前置处置：tenant 选择 B-1 与双库来源缺陷是否先行修复（111 user/dept 可先行，tenant 不得先行） | R-3、FR-2 |

## 9. 回滚方式

本计划仅规划文档，无代码/数据变更，无回滚对象；后续实施若按裁决落地，其回滚在实施计划中另行定义。

## 10. 越界边界（no-scope-creep）

本阶段允许写的文件仅本计划：

```text
.cursor/plans/pending/2026-12-15-ed-111-quota-request.plan.md
```

- 实施阶段（另立计划后）预计涉及：quota 申请 store（PG/MySQL 双实现）、db-schema 申请表与迁移、申请/审批路由、网关选择路径引用——均须按当时裁决细化并更新 §9，裁决前一律视为范围外。
- 不得碰：ED-110 已合入测试与 fixture、生产配额逻辑、台账 `.rdflow/`、树外脚本；不得以 `pendingPlanId` 顶替申请实体（E2）。

## 11. 明确不做（本计划）

- 不写任何空壳测试、不建申请表、不改路由、不改网关选择策略。
- 不替客户拍板临时/永久、审批人、有效期、计量口径（§8 待决）。
- 不把 06.md:19 场景建议表述为已确认需求。

## 决策记录（第三批 A）

- 决策记录（2026-12-15 第三批 A 用户确认）：D1 申请人范围与作用域：仅本人 user 作用域。D2 审批形态：复用 ECP approval 新增 quota 资源类型，审批人层级为直属部门管理员。D3 生效形态：临时增量（原值+X），经既有 plan mapping 生效，到期回收。D4 收回与共存：到期定时回收；提额优先于换绑计划，不被 rollover/pendingPlanId 吞没。D5 计量口径：仅月度 tokens。D6 前置处置：user 作用域先行（dept 代提不在本期），tenant 作用域待 ED-110 B-1 另行修复；双库来源缺陷不在本项修复。迁移文件创建与本地合成应用验证纳入实施范围，生产应用待发版窗口。
