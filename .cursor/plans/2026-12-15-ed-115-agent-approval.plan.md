# ED-115 智能体发布审批

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `035061770`，2026-12-15，只读核对。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**口径优先级：** `../wave0/06-review.md:7` 为准：**115 不以技能审批通过推定智能体及其他资产已接审批**。`../wave0/06.md:23` 将框架整体计为「A 已有待验」是内部盘点，其中技能/目录已接、智能体未接的区分须以本计划 §2 为准，不得混称。ED-090（企业技能发布审批门）与 ED-113（智能体 lifecycle/发布入口/可见范围）结论作为已核业务事实引用，不重做。只规划：禁账号凭据、联网、连库、执行测试、改其他文件或提交。

---

## 1. Goal

**复核裁决：保留 pending。** 当前审批资源类型及预设未覆盖智能体，不预建策略或测试。下文三条路径不是穷举：管理台 `enterprise/apps/admin-console/src/app/api/admin/agents/shared.ts:143,163` 创建和更新均解析 `lifecycle`，须另核状态转为 `published` 与新版本生效的关系。未发现技能审批函数调用不足以证明所有路径的实际行为。ED-113 实测仅为列表筛选与映射，不作为发布或审批实测证据。

核清「智能体发布审批」三层现状——通用审批框架（已存在）、技能审批（已接入，ED-090）、智能体发布（未接入）——并只为真实离线接缝规划条件式测试；智能体接入所需的资源类型与预设位属待决项，缺口标 blocked，不以技能审批通过冒充智能体已接审批，不自定审批策略。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-115。依据：`../wave0/06-review.md:7`（优先）、`../wave0/06.md:23`（内部盘点，已修正）、ED-090 与 ED-113 已合入结论。

| # | 事实 | 路径与锚点 | 行号 |
| --- | --- | --- | --- |
| E1 | 通用审批框架（纯逻辑）：`ApprovalResourceType = enterprise_skill \| platform_catalog_version \| platform_catalog_item \| expert_package`；`ApprovalAction = shelf_publish \| platform_introduce`；两内置预设（企管单级、企管+平台，auto_scan 先行）；`presetRequiredForAction(settings, action, resourceType)` 按设置位解析预设，无位返回 null | `enterprise/packages/config/src/ecp-approval-workflow.ts` | 8–97 |
| E2 | 框架既有覆盖：预设形状、scan 门禁、两步预设须已批未消费才可发布、拒绝留痕、按 action 解析预设、审批人范围判定，均在纯函数测试内 | `enterprise/packages/config/src/__tests__/ecp-approval-workflow.test.ts:13–106` | 13 |
| E3 | 门禁执行点仅技能/目录面：`assertShelfPublishApproval` 的调用方只有 capability-packs-store 与 platform-catalog-store（双库镜像）；租户设置位仅 `skillPublishPresetSlug`/`platformIntroducePresetSlug`，平台位仅 `catalogPublishPresetSlug`——**无智能体资源类型、无智能体预设位** | `ecp-approval-store.ts:572–600`（双库同构）；`presetRequiredForAction:73–97` | 572 |
| E4 | 技能审批已接入（ED-090 结论引用）：技能发布前经预设门禁校验已批请求并在发布时消费；已知边界为发布与消费两次独立写操作非单事务（090 D7）。该结论只证明技能面，不得外推智能体面（review:7） | ED-090 计划 D4/D7；`capability-packs-store.ts` 调用点 | — |
| E5 | 智能体发布入口均无审批门（ED-113 结论引用）：管理台版本创建、桌面 `publishEmployeeAgentVersion`、ma/v1 `createAgentWithInitialVersion` 三路均未见 `assertShelfPublishApproval` 调用；发布语义由 lifecycle（draft/published/recalled）与 assignmentKeys 表达，与审批无关 | `enterprise/apps/web-portal/src/lib/desktop-agent-publish.ts:89`；`ma/v1/agents/route.ts`（createAgentWithInitialVersion） | — |
| E6 | 审批单侧落库存在（approvalRequests/approvalSteps 双库与 admin approve 路由），但资源类型枚举封顶于 E1 四类；智能体若接入须先扩枚举与设置位，属生产改动而非测试可达 | `enterprise/packages/db-schema/src/schema/ecp-approval.ts:27,60`；`src/app/api/admin/approval-requests/[id]/approve/route.ts` | 27 |

三层区分：

| 层 | 状态 | 证据 |
| --- | --- | --- |
| 通用审批框架 | 已存在（纯逻辑 + 申请单/步骤落库 + 审批路由） | E1、E2、E6 |
| 技能审批 | 已接入并消费（ED-090）；目录上架同框架已接 | E3、E4 |
| 智能体发布审批 | **未接入**：无资源类型、无预设位、三发布入口零门禁调用 | E3、E5，blocked |

## 3. In scope / Out of scope

### In scope

- 本计划文档：三层证据、条件式离线切片设计（§5.2）、待决清单（§7）。
- 引用 ED-090（技能门禁与消费）与 ED-113（智能体发布入口与 lifecycle）的已合入结论，不重验。

### Out of scope

- 智能体资源类型/预设位/门禁调用的生产实现（待决，见 §7；本计划不先行设计字段细节）。
- 技能审批、多级流转超时催办等框架层运行验收（E2 已覆盖纯逻辑；DB/路由运行面不在本计划）。
- 改审批策略（哪些动作须审、审批人范围）——不自定，待决。

## 4. 契约引用

无主规划 C-编号。现行契约以代码为准：

- 资源类型与动作枚举：`ApprovalResourceType`（四类）、`ApprovalAction: shelf_publish|platform_introduce`（ecp-approval-workflow.ts:8–10）。
- 预设解析：`presetRequiredForAction({skillPublishPresetSlug, platformIntroducePresetSlug, catalogPublishPresetSlug}, action, resourceType): slug | null`，无对应设置位返回 null 即无门禁（:73–97）。
- 门禁消费语义（技能面，ED-090 已核）：已批未消费请求才可发布，发布时消费；拒绝留痕于步骤状态。

## 5. 改动清单

### 5.1 本计划阶段（唯一）

- 位置：`.cursor/plans/pending/2026-12-15-ed-115-agent-approval.plan.md`
- 改之前：空模板骨架（74 行占位）。
- 改之后：按 §2 三层证据填满；无代码改动。

### 5.2 条件式离线切片（仅当 D1 裁决落地智能体资源类型后实施）

- **真实接缝**：纯函数 `presetRequiredForAction`（config 包，无 IO、无 DB）。现行四类资源类型的解析已有覆盖（E2 的 it:86 一类用例），不重复。
- **落地后新增断言**（文件在实施时定，候选 `enterprise/packages/config/src/__tests__/ecp-approval-workflow.test.ts` 追加 describe）：智能体资源类型 + 对应新设置位 → 返回所设预设 slug；设置位为空/非法 slug → 返回 null（无门禁）；与技能位互不串扰（仅设技能位时智能体动作返回 null）。
- **blocked 条件**：D1 未裁决前智能体资源类型不存在，该组断言不可写；不存在时本节整体标 blocked，不以技能断言冒充智能体覆盖。不新造生产接缝迁就测试。

## 6. FR / NFR / AC

- **FR-1 三层不混报**：WHEN 报告 115 状态，THEN 框架层、技能层、智能体层分别给出证据，未接入层不以已接入层通过推定。
  - AC-1.1：实施报告逐层对照 §2 表（E3/E5 行号锚点）；以 `presetRequiredForAction` 的设置位清单证明智能体位缺席。
- **FR-2 智能体门禁接缝就绪（条件式）**：WHEN D1 落地智能体资源类型与预设位，THEN 纯函数解析对智能体动作返回所设预设、未设返回 null。
  - AC-2.1：`ecp-approval-workflow.test.ts` 新增智能体解析三断言（§5.2）——仅当 D1 已实施时有效；否则全节标 blocked。
- **FR-3 发布入口门禁未验明示**：WHEN 涉及三发布入口是否真正拒绝未批发布，THEN 标未验（需 DB/路由运行面），纯函数切片不冒充入口门禁。
  - AC-3.1：实施报告对照 `assertShelfPublishApproval` 调用方清单列三入口（E5）各自的门禁调用点核查结果；无调用点则登记缺口，不以门禁函数存在宣称入口已接。

- **NFR-1**：本计划与条件切片均离线：不连库、不触真实审批单据、不跑服务；纯函数断言不读真实设置位之外数据。

## 7. 测试命令

本计划不执行测试。D1 落地后的切片命令形态：

```bash
cd enterprise && ./node_modules/.bin/vitest run --no-cache packages/config/src/__tests__/ecp-approval-workflow.test.ts
```

### 7.1 完成判定

- 本计划：文档落盘且 `check-plan` 通过。条件切片判定须待 D1 裁决与实施授权后另行复跑，不在本计划内验收。

## 8. 待决事项（不擅定）

| 编号 | 事项 | 影响 |
| --- | --- | --- |
| D1 | 是否新增智能体资源类型与对应预设设置位（租户位/平台位归属），及命名 | FR-2 前置 |
| D2 | 门禁挂载点：管理台版本创建、桌面发布、ma/v1 创建三路中哪些须审（与 113 发布入口一一对应） | FR-3 |
| D3 | 触发语义：建版本即审、lifecycle 转 published 时审、或两者（与 113 lifecycle 语义衔接） | FR-3 |
| D4 | 智能体审批的步骤预设选型（单级/两级）与审批人范围 | 策略，不自定 |

## 9. 回滚方式

本计划仅文档，无代码/数据变更。条件切片仅测试文件新增 describe，回滚即删除。

## 10. 越界边界（no-scope-creep）

本阶段唯一允许写：

```text
.cursor/plans/pending/2026-12-15-ed-115-agent-approval.plan.md
```

- 实施阶段（D1 裁决后）：生产改动限于资源类型/设置位/门禁调用的既定落点（另立实施计划细化其 §9），测试限于 `ecp-approval-workflow.test.ts` 追加。
- 不得碰：ED-090 已合入技能门禁与测试、ED-113 发布入口测试、台账 `.rdflow/`、树外脚本；不以技能审批通过推定智能体已接（review:7）。

## 11. 明确不做（本计划）

- 不执行测试、不连库、不触账号凭据与真实审批单据。
- 不自定智能体审批策略（资源类型、预设位、挂载点、触发语义均待决）。
- 不把通用框架存在表述为智能体发布已审批。

## 决策记录（第三批 A）

- 决策记录（2026-12-15 第三批 A 用户确认）：D1 是否新增智能体资源类型与预设位：新增 agent 资源类型，预设位归属租户级。命名与双库同步在实施子计划中定名；技能审批已接入面不冒充智能体已接。

## 决策记录（第三批 B）

- 决策记录（2026-12-15 第三批B用户确认）：D2/D3 挂载点与触发语义：lifecycle 转 published 时审——管理台与桌面发布在转 published 时卡门禁，草稿新建/追加版本不审。D4 步骤预设：单级（直属部门管理员人工步，dept_admin_only 式样）。
