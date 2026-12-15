# ED-102 资产审批范围扩展核验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 06-platform 分支 `035061770`，2026-12-15，只读核对。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

**口径优先级：** `../wave0/06-review.md:7` 为准（102 不以技能审批通过推定其他资产已接审批）。`../wave0/06.md:11` 为内部盘点建议，其「仅两绑定位」表述已过时——平台级 `catalogPublishPresetSlug` 实际存在（见 §2 E1/E3）。本计划与 ED-090（技能发布门）、ED-115（智能体发布审批）分工：090 管技能、115 管智能体，本计划只核**资产×动作矩阵**中尚未接入或未覆盖的单元格与预设解析分支，不重复已合入结论，不替用户定义审批政策。只规划：禁联网、账号凭据、真实审批、连库、启服务、跑测试。

---

## 1. Goal

按资产与动作逐格核对审批六层（配置、预设解析、申请、审批决定、消费、业务生效）：指出哪些（资产×动作）已全链接入、哪些仅有枚举或申请入口而无预设位/门禁、哪些纯解析分支尚无覆盖；只为未覆盖的真实纯业务逻辑（`presetRequiredForAction` 矩阵分支）规划离线验证，资产接入扩围本身列待决，不擅自新增绑定位或门禁。

## 2. 根因与证据

无主规划 G/C 编号对应 ED-102。依据：`../wave0/06-review.md:7`（优先）、`../wave0/06.md:11`（内部建议，已修正）、ED-090/115 已合入结论。

| # | 事实 | 路径与锚点 | 行号 |
| --- | --- | --- | --- |
| E1 | 配置位共三处（非 06.md 所述两处）：租户级 `skillPublishPresetSlug`、`platformIntroducePresetSlug`（`ecp_approval_settings`）；平台级 `catalogPublishPresetSlug`（`ecp_platform_approval_settings` 单行） | `enterprise/packages/db-schema/src/schema/ecp-approval.ts` | 85–101 |
| E2 | 预设解析 `presetRequiredForAction` 分支：`shelf_publish` 仅认 `enterprise_skill`（技能位）与 `platform_catalog_version`（目录位）；`platform_introduce` 认任意资源类型走引入位；其余（catalog_item/expert_package 的 shelf_publish）返回 null；slug 非内置预设返回 null | `enterprise/packages/config/src/ecp-approval-workflow.ts` `presetRequiredForAction` | 73–97 |
| E3 | 既有纯函数覆盖仅两格：技能 shelf_publish 命中技能位、enterprise_skill 的 platform_introduce 命中引入位；目录位命中、非法 slug、其余资源 shelf_publish 的 null、位间隔离均**无覆盖** | `enterprise/packages/config/src/__tests__/ecp-approval-workflow.test.ts:86–103` | 86 |
| E4 | 申请入口：`submitShelfPublishApprovalRequest` 对四类资源都可调用，但预设解析为 null 时直接抛「workflow is not enabled」——expert_package / platform_catalog_item 的 shelf 申请恒被拒（枚举存在 ≠ 已接入）；`submitPlatformIntroduceRequest` 固定资源类型为 platform_catalog_item。两入口经 admin approval-requests 路由暴露 | `ecp-approval-store.ts:607–665`；`app/api/admin/approval-requests/route.ts:35,50` | 607 |
| E5 | 消费与生效（已接入格）：技能 `publishSkill`（capability-packs-store.ts:289）与目录版本 `publishCatalogVersion`（platform-catalog-store.ts:450）均走 assert→更新 shelf 状态→`consumeApprovalRequest`；expert_package 分发面无 assertShelfPublishApproval 调用 | `capability-packs-store.ts:289–300`；`platform-catalog-store.ts:450–478` | 289、450 |
| E6 | 未接入资产：智能体（ED-115 已核：无资源类型/无预设位）、MCP、模型——枚举与设置位均不存在，属扩围待决而非测试缺口 | ED-115 计划 E3/E5；review:7 | — |

资产×动作矩阵（配置位 / 预设解析 / 申请 / 决定 / 消费生效）：

| 资产 × 动作 | 配置位 | 预设解析 | 申请 | 决定 | 消费与生效 |
| --- | --- | --- | --- | --- | --- |
| enterprise_skill × shelf_publish | 租户技能位 | 命中（已测） | submitShelfPublish… | 步骤流（已测纯逻辑） | publishSkill assert→生效→consume（090 已核） |
| platform_catalog_version × shelf_publish | 平台目录位 | 命中（**未测**） | submitShelfPublish… | 同上 | publishCatalogVersion assert→生效→consume |
| platform_catalog_item × platform_introduce | 租户引入位 | 本轮补验目录项形态 | submitPlatformIntroduce… | 同上 | 实际消费与生效未验 |
| platform_catalog_item × shelf_publish | 无 | 恒 null（**未测**） | 恒抛未启用 | — | 无门禁、无生效关联 |
| expert_package × shelf_publish | 无 | 恒 null（**未测**） | 恒抛未启用 | — | 分发面无门禁调用 |
| expert_package × platform_introduce | 引入位 | 按解析函数可命中（未测该组合） | 无专用入口（走 catalog_item 固定类型） | — | 无 |
| 智能体/MCP/模型 × 任意 | 无 | 类型不存在 | 无 | — | 无（115 blocked） |

## 3. In scope / Out of scope

### In scope

- 本计划文档：矩阵证据、未覆盖纯解析分支的离线切片设计（§5.2）。
- 引用 ED-090（技能格全链结论）与 ED-115（智能体格 blocked），不重验。

### Out of scope

- 为 expert_package/MCP/模型/智能体新增预设位、资源类型或门禁（政策待决，见 §7）。
- DB-backed 的 assert/consume/审批路由运行面复验（090 与既有 e3/e5 测试已覆盖技能/目录面）。
- 改预设解析逻辑本身；以枚举存在宣称资产已接入。

## 4. 契约引用

无主规划 C-编号。现行契约以代码为准：

- 设置位：`ecpApprovalSettings{skillPublishPresetSlug, platformIntroducePresetSlug}`（租户）、`ecpPlatformApprovalSettings{catalogPublishPresetSlug}`（平台单行）（ecp-approval.ts:85–101）。
- 解析规则：E2 分支表（ecp-approval-workflow.ts:73–97）；非法/未设 slug 一律 null（无门禁）。
- 申请入口语义：预设解析为 null 时 submit* 抛 `ApprovalWorkflowError`（未启用），不静默放行（ecp-approval-store.ts:619–621、649–651）。

## 5. 改动清单

### 5.1 本计划阶段（唯一）

- 位置：`.cursor/plans/pending/2026-12-15-ed-102-asset-approval.plan.md`
- 改之前：空模板骨架（74 行占位）。
- 改之后：按 §2 矩阵填满；无代码改动。

### 5.2 离线切片：presetRequiredForAction 未覆盖分支（实施阶段）

- **文件（精确）**：扩展 `enterprise/packages/config/src/__tests__/ecp-approval-workflow.test.ts` 的 "resolves preset per action from tenant settings" describe 邻接处新增用例（纯函数，无 IO）。
- **真实运行函数**：`presetRequiredForAction(settings, action, resourceType)`（ecp-approval-workflow.ts:73），入参均为合成设置对象。
- **独立断言（E3 未覆盖分支，不重复既有两格）**：
  1. 目录位命中：`{catalogPublishPresetSlug:"enterprise_admin_only"}` + `shelf_publish` + `platform_catalog_version` → `"enterprise_admin_only"`。
  2. 非法 slug 归零：技能位设为非内置 slug + `shelf_publish` + `enterprise_skill` → null（对目录位同理可附一例）。
  3. 无位资源恒 null：三位全设时，`shelf_publish` + `expert_package` → null；`shelf_publish` + `platform_catalog_item` → null。
  4. 位间隔离：仅设目录位时 `platform_introduce` + `platform_catalog_item` → null；再为引入位设置不同合法预设，同一请求返回引入预设，目录版本发布仍返回目录预设。只证明解析，不说明审批已生效。
- **边界**：只验解析层；矩阵中「申请恒抛错」「消费生效」属 DB 调用链，由 090/既有路由测试覆盖或在实施报告中按 E4/E5 登记，不在切片内以假 store 复写。

## 6. FR / NFR / AC

- **FR-1 矩阵逐格不混报**：WHEN 报告 102 状态，THEN 按资产×动作逐格对照六层（配置/解析/申请/决定/消费/生效），枚举存在或单格接入不推定其他格成立。
  - AC-1.1：实施报告对照 §2 矩阵与 E1 三设置位复核；以 `presetRequiredForAction` 分支行号（73–97）为解析层证据。
- **FR-2 未覆盖解析分支**：WHEN 以合成设置调用纯函数，THEN 目录位命中、非法 slug 归零、无位资源恒 null、位间隔离四组断言成立。
  - AC-2.1：`ecp-approval-workflow.test.ts` 新增用例逐项断言 §5.2 的 1–4 组；既有两格（技能 shelf、引入 enterprise_skill）不重测。
- **FR-3 未接入格明示**：WHEN 资产无预设位或无类型（expert_package shelf、智能体/MCP/模型），THEN 报告标 blocked/未接入并登记所需政策决策，不以枚举或申请入口存在宣称已接。
  - AC-3.1：实施报告对照 `submitShelfPublishApprovalRequest`（ecp-approval-store.ts:607）引用 E4「submit 恒抛错」、E5「分发面无门禁调用」、ED-115 结论登记三格缺口。

- **NFR-1**：切片纯离线：合成设置对象、无 DB、无真实审批单据、无网络与凭据。

## 7. 测试命令

本计划不执行测试。实施阶段定向命令：

```bash
cd enterprise && ./node_modules/.bin/vitest run --no-cache packages/config/src/__tests__/ecp-approval-workflow.test.ts
```

### 7.1 完成判定

- 本计划：文档落盘且 `check-plan` 通过。切片判定（AC-2.1）须待实施授权后复跑上列命令，不在本计划内验收。

## 8. 待决事项（不擅定）

| 编号 | 事项 | 影响 |
| --- | --- | --- |
| D1 | expert_package 是否需要 shelf_publish 预设位与门禁接入（现恒 null 且分发面无调用） | 矩阵第 5 格 |
| D2 | MCP/模型等资产是否纳入审批范围（资源类型与设置位扩围） | 矩阵第 7 格（与 115 D1 同源） |
| D3 | platform_introduce 的消费落点（引入执行的 assert/consume 调用点）须在实施时以代码行号登记，不预设结论 | 矩阵第 3 格消费层 |

## 9. 回滚方式

本计划仅文档。切片仅在既有测试文件新增用例，回滚即删除新增用例。

## 10. 越界边界（no-scope-creep）

本阶段唯一允许写：

```text
.cursor/plans/pending/2026-12-15-ed-102-asset-approval.plan.md
```

- 实施阶段唯一允许改：`enterprise/packages/config/src/__tests__/ecp-approval-workflow.test.ts`（新增 §5.2 用例）。
- 不得碰：生产代码（ecp-approval-workflow.ts、ecp-approval-store.ts、capability-packs/platform-catalog store）、ED-090/115 已合入测试、台账 `.rdflow/`、树外脚本；不替用户定义任何资产的审批政策。

## 11. 明确不做（本计划）

- 不跑测试、不连库、不触真实审批单据与账号凭据。
- 不以技能/目录已接推定专家包、智能体、MCP 已接审批。
- 不新增预设位或资源类型，不改预设解析逻辑。
