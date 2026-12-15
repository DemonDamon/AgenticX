# ED-112 智能体能力组合与创建

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `07ed63306`，2026-12-15，只读核对。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**口径优先级：** `../wave0/06-review.md:10` 优先。112 的正确口径是**组合工作流、技能、知识库、连接器创建一个智能体**，不是组合多个智能体；`../wave0/06.md:20` 的内部盘点把专家包/能力包分发误读为多智能体编排，该表述**不能称原文/需求原文**，仅为内部盘点记录，本计划不引用其多智能体场景。本计划只规划，不实施、不跑测试、不连库、不执行能力、不启服务。

---

## 1. Goal

复核决定：保留 pending，整项 blocked。组合能力不等于四类引用必须同时填写。下文的缺维报错、版本挂载仅为候选设计，未批准，不新增契约或自定义夹具自测。待明确绑定语义后再针对真实创建、保存、执行入口设计验证。

按「组合四类能力创建一个智能体」的正确口径，逐项核清现有链路在四个维度（工作流、技能、知识库、连接器）上的三层状态——**展示（编辑入口可见）/ 配置（创建保存落库）/ 使用（运行时真实消费）**，并切一个正常合成元数据、离线可验的最小切片；存储与执行层面的结论不得由替身自证，缺口与必要决策须显式列明。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-112（enterprise-delivery-master 未列）。依据：`../wave0/06-review.md:10`（优先）、`../wave0/06.md:20`（内部盘点，已按 review 修正）。

| # | 事实 | 路径与锚点 | 起草时的行号 |
| --- | --- | --- | --- |
| E1 | 智能体注册表 `enterprise_agents` 只有 `capabilityIds`（`skill:<ulid>` / `mcp:<ulid>` 引用）一类能力绑定列，外加 model/runtime/assignmentKeys/systemPrompt/`metadata`（无结构 jsonb）/defaultEnvironmentId/版本路由；无知识库绑定列、无工作流绑定列 | `enterprise/packages/db-schema/src/schema/agents.ts` | 1–52 |
| E2 | 编辑入口存在：管理台智能体区使用 `capabilityIds`；创建走 `POST /api/admin/agents` → `createAgent`（iam-core），列表走 `listAgentsWithMa` | `enterprise/apps/admin-console/src/app/admin/_sections/agents.tsx`；`src/app/api/admin/agents/route.ts` | POST 18–28 |
| E3 | 消费侧现有证据集中在 iam-core 仓储/清单层：`repos/agents.ts`、`agent-versions.ts`、`agent-manifest-legacy.ts`、`agent-version-ops.ts` 引用 `capabilityIds`（含既有校验/清单测试）；本次只读检索未在 gateway 侧找到 `capabilityIds` 消费点，网关执行期是否按智能体解析技能/连接器**未证实** | `enterprise/packages/iam-core/src/repos/*` | — |
| E4 | 连接器另有独立定义面：`connector_definitions` / `connector_connections` 表存在；它与 `capabilityIds` 的 `mcp:` 引用是否同一绑定语义，未在只读核对中确证 | `enterprise/packages/db-schema/src/schema/connector-gateway.ts` | 6、23 |
| E5 | 06.md:20 所引专家包（`platform-catalog.ts` expert_package 成员仅 skill/mcp capabilityId）与能力包（`capability-packs.ts` origin=platform）是**打包分发**机制，不是「组合能力创建智能体」的入口/保存/消费链路，不得互相替代 | `../wave0/06.md:20`；`enterprise/packages/db-schema/src/schema/platform-catalog.ts:52`、`capability-packs.ts:82` | — |
| E6 | 知识库与工作流维度在本轮只读核对中未找到智能体级绑定（agents/agent-versions schema 无 kb/workflow 字段，agents 路由面无对应入参证据） | `enterprise/packages/db-schema/src/schema/agents.ts`、`agent-versions.ts` | — |

四维三层现状（展示/配置/使用）：

| 维度 | 展示（编辑入口） | 配置（创建保存） | 使用（运行时消费） |
| --- | --- | --- | --- |
| 技能 | 有（管理台智能体区 capabilityIds） | 有落点（capabilityIds skill: 引用，DB 保存未验） | iam-core 清单层有引用；网关执行消费未证实 |
| 连接器 | 部分（mcp: 引用与连接器定义面并存，语义关系待决） | mcp: 引用可落 capabilityIds；connector_definitions 独立 | `enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts:274–303` 按智能体引用加载并传入执行器，`agent-executor.ts:93` 收集工具。仅为静态接线，不能证明独立连接器定义生效或真实执行成功。 |
| 知识库 | 未见智能体级入口 | 无绑定字段（blocked） | 未证实 |
| 工作流 | 未见智能体级入口 | 无绑定字段（blocked） | 未证实 |

## 3. In scope / Out of scope

### In scope

- 本计划文档：四维三层证据表、离线可验切片设计、缺口清单与必要决策（§5–§8）。
- 切片仅限**合成元数据**层面：以静态合成配置/元数据文档核对「组合四类能力创建一个智能体」的配置契约形状（引用格式、必填字段、版本挂载点），不触存储与执行。

### Out of scope

- 多智能体编排/成组分发（06.md:20 误读口径，明确排除）。
- 建表、改 schema、改路由/仓储/网关选择逻辑；用 fake store/替身冒充创建保存或运行时执行已验。
- 连真实 DB、启服务、执行技能/连接器/工作流、联网、装依赖。
- ED-113 发布形态与 ED-115 审批接入（仅在决策 §8 中登记依赖，不展开）。

## 4. 契约引用

无主规划 C-编号。现行契约以代码为准：

- 能力引用格式：`skill:<ulid>` / `mcp:<ulid>`，存于 `enterprise_agents.capability_ids`（agents.ts:5、35）。
- 智能体创建入口：`POST /api/admin/agents`（scope `provider:update`）→ `createAgent(tenantId, input)`；列表 `listAgentsWithMa`（agents/route.ts:18–28）。
- 版本挂载：`enterprise_agent_versions` + `latestVersion` CAS、`versionRouting: follow_latest|pinned`（agents.ts:47–50）——组合配置的版本归属待决（D3）。
- 连接器定义：`connector_definitions`/`connector_connections`（connector-gateway.ts:6、23），与 `mcp:` 引用的关系待决（D2）。

## 5. 改动清单

### 5.1 本计划阶段（唯一）

- 位置：`.cursor/plans/pending/2026-12-15-ed-112-agent-composition.plan.md`
- 改之前：空模板骨架（74 行占位）。
- 改之后：按 §2 证据填满；无代码改动。

### 5.2 离线可验切片（实施阶段，须另行授权后按本节落地）

- 位置：新增合成元数据夹具 + 契约断言测试（文件在实施计划中定名，须落在 §10 范围内）。
- 内容：一份「四类能力各一」的合成智能体配置元数据（技能引用、连接器引用、工作流引用、知识库引用各一，均为合成标识），断言：①引用格式与命名空间（skill:/mcp: 等）校验口径一致；②缺失任一维引用时契约层明确报错或明确标未绑定（不静默吞）；③版本挂载字段（latestVersion/versionRouting）与组合元数据的关系符合 §4 契约。
- 红线：该切片只验元数据契约形状，不验落库（无 DB 替身自证）、不验运行时执行（无能力执行）。

## 6. FR / NFR / AC

- **FR-1 四维三层证据不混报**：WHEN 报告 112 状态，THEN 每维分别标注展示/配置/使用层级与行号证据，配置层存在不推断使用层成立。
  - AC-1.1：实施报告逐维对照 §2 表格复核，新增证据须给出文件与锚点；以 `agents.ts`、`connector-gateway.ts` 契约字段为据，不得以专家包分发证据（E5）填充任一维度。
- **FR-2 合成元数据契约切片**：WHEN 以合成四维引用配置创建元数据，THEN 契约断言确认四类引用形状、必填与版本挂载字段；知识库/工作流维度在绑定字段存在前只能断言「未绑定」显式状态。
  - AC-2.1：实施时以合成夹具断言测试文件（实施计划定名，如 `agent-composition-contract.test.ts`）覆盖四维引用校验与缺维显式报错；断言点限元数据层，不含存储/执行结论。
- **FR-3 存储与使用层未验明示**：WHEN 涉及创建保存、读回、运行时消费，THEN 逐项标未验或 blocked 并引用所需环境（真实 DB/服务/执行面授权），不得以替身结果替代。
  - AC-3.1：实施报告列未验清单（创建保存、版本读回、网关技能/连接器执行消费、知识库/工作流绑定）并与 §2 表格对账；以 `agents/route.ts` 的 `createAgent` 调用链为据说明未验原因。

- **NFR-1**：切片全程离线合成元数据：不连 DB、不启服务、不执行任何技能/连接器/工作流、不联网、不装依赖、不读真实业务数据。

## 7. 测试命令

本计划不执行测试。实施阶段的定向形态（实施计划再定名）：

```bash
# 元数据契约断言（离线，实施时以既有 harness 定向该测试文件）
python3.12 ../ed078-local-check.py <既有分支>  # 只定向新增的组合契约测试文件
```

### 7.1 完成判定

- 本计划：文档落盘且 `check-plan` 通过。切片功能判定须待实施授权后按 §6 AC 复跑，不在本计划内验收。

## 8. 必要决策（另行裁决，本计划不擅定）

| 编号 | 决策 | 影响维度 |
| --- | --- | --- |
| D1 | 知识库绑定的落点：新增绑定列 / metadata 约定 / 既有会话级 KB 机制复用 | 知识库配置与使用 |
| D2 | 连接器绑定语义：`mcp:` capabilityId 与 `connector_definitions` 的关系（同一面还是两面） | 连接器配置与使用 |
| D3 | 工作流绑定形态与组合配置的版本归属（随智能体版本快照还是独立引用） | 工作流配置、读回 |
| D4 | 运行时消费缺口处置：网关执行期按智能体解析技能/连接器的责任面与验证方式（须真实环境授权，非替身） | 技能/连接器使用 |
| D5 | 创建保存的验证环境：真实 DB 合成租户数据授权范围（本计划不连库） | 配置层实证 |

## 9. 回滚方式

本计划仅文档，无代码/数据变更，无回滚对象。切片实施的回滚在实施计划中定义。

## 10. 越界边界（no-scope-creep）

本阶段唯一允许写：

```text
.cursor/plans/pending/2026-12-15-ed-112-agent-composition.plan.md
```

- 实施阶段预计范围（裁决后细化）：合成夹具与契约测试文件；schema/仓储/路由改动须待 D1–D3 裁决另立子计划。
- 不得碰：专家包/能力包分发链路（E5，非 112 入口）、ED-110 已合入测试、台账 `.rdflow/`、树外脚本；不得以多智能体编排口径立项。

## 11. 明确不做（本计划）

- 不跑测试、不连库、不启服务、不执行技能/连接器/工作流、不改生产代码。
- 不用替身自证创建保存与运行时执行。
- 不把 06.md:20 内部盘点称为原文或客户需求。

## 决策记录（第二批）

- 决策记录（2026-12-15 第二批用户确认）：一期只做技能+连接器两个维度（现有 capabilityIds 字段），知识库/工作流维度延后另立；连接器以 capabilityIds 的 mcp 引用为一期绑定语义。
