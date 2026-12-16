# ED-115 智能体发布审批剩余接缝（create-as-published 门禁、agent 提交端点、dept_admin 部门归属）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 源码树 `06-platform` 分支 `feat/ed-platform`，起草前已 `git merge --ff-only integration/enterprise-delivery` 快进到 `60c7efef9`（be7aa14ea..60c7efef9，成功）；规划树 `07-integration` 分支 `integration/enterprise-delivery` 同在 `60c7efef9`；桌面树 `03-desktop` 分支 `feat/ed-desktop` 在 `0d71c10d1`，只读核对、未合并未编辑，2026-12-16。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

`Planned-with` 按本次 `new-plan --plan-model` 命令填写。

---

## 1. Goal

补齐 ED-115 已接入部分之外的三处真实接缝，使「智能体转已发布须经已批准的 shelf_publish 审批单」在管理台 HTTP 面上无绕过、且 dept_admin_only 预设可真正走通提交与审批：(1) 管理台 `POST /api/admin/agents` 带 `lifecycle:"published"` 直建已发布被拒绝，智能体只能先以草稿创建、再经已门禁的 PATCH 转已发布；(2) 新增智能体专属提交端点 `POST /api/admin/agents/[agentId]/publish-request`（镜像技能端点），租户预设为 `dept_admin_only` 时由服务端按会话用户真实部门盖章 `contextJson.deptId`，无部门则拒绝提交，客户端自带 deptId 一律不采信；(3) 通用审批 approve/reject 路由把会话用户真实部门作为 `actorDeptId` 传入，使同部门 dept_admin 能批准、跨部门仍被既有纯逻辑拒绝。桌面端发布链经核实只产出草稿（见 §2 接缝 (a)），本切片不改桌面代码，只钉死该事实并记录桌面身份够不到管理台门禁的精确接缝。

清单原文「智能体发布审批流程」（sheet seq 115，`建议完成` 状态）保持黄色，直到实施切片完成且第 10 节 D-A 的桌面自助口径有裁决；本计划不先行替业务裁决。

## 2. 根因与证据

主规划无 ED-115 专属 G/C 编号（原 ED-115 计划 §2、§4 已声明）；记账沿用主规划 C-01。依据：`../wave0/06-review.md:7`（优先）「102、115 不以技能审批通过推定智能体及其他资产已接审批」；`../wave0/06.md:23` 把框架整体记为「A 已有待验」是内部盘点，智能体面以本计划 §2 为准。原计划 `.cursor/plans/2026-12-15-ed-115-agent-approval.plan.md` 决策记录：第三批 A 决定新增 `agent` 资源类型、预设位归租户级；第三批 B 决定「lifecycle 转 published 时审——管理台与桌面发布在转 published 时卡门禁，草稿新建/追加版本不审」，步骤预设「单级（直属部门管理员人工步，dept_admin_only 式样）」。已合入实现（本计划不重做）：`50cba52d2` 新增 agent 资源类型与租户预设位 `agentPublishPresetSlug`（双库迁移 0085/0059）；`0682269b2` 管理台 PATCH 转 published 门禁（assert 后 update 再 consume，40901）；`4b2319eaa` 整合，两提交信息均明示桌面接缝与 create-as-published 语义留待后续，即本计划。

```mermaid
flowchart LR
  ui["桌面 AvatarEnterprisePublishTab"] --> studio["Studio POST /api/avatars/:id/enterprise-publish"]
  studio --> py["publish_avatar_draft（python）"]
  py --> portal["web-portal POST /api/desktop/agents/publish<br/>resolveDesktopIdentity（员工身份）"]
  portal --> pub["publishEmployeeAgentVersion<br/>新建 lifecycle=draft / 追加版本"]
  pub --> draft["草稿（含新版本）"]
  adm["管理台 adminFetch"] --> patch["PATCH /api/admin/agents/:id<br/>requireAdminScope provider:update"]
  patch -->|"draft/recalled -> published"| gate["assertShelfPublishApproval<br/>agent 预设 + 已批未消费单"]
  gate --> consume["updateAgent 后 consumeApprovalRequest"]
  post["POST /api/admin/agents（直建）"] -.-x|"lifecycle=published 无门禁"| pub2["直接已发布（探针证实）"]
```

| # | 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- | --- |
| E1 | 纯逻辑已备齐：`ApprovalResourceType` 含 `"agent"`；`dept_admin_only` 预设为单个 manual/dept_admin 步、无 auto_scan；`presetRequiredForAction` 对 `shelf_publish`+`agent` 读租户位 `agentPublishPresetSlug`，无位或非法 slug 返回 null（无门禁）；`canActorApproveManualStep` 的 dept_admin 分支要求 `actorDeptId` 与 `requestDeptId` 均非空且相等、同租户、且 scopes 含 `*`/`audit:read:dept`/`metering:manage` | `enterprise/packages/config/src/ecp-approval-workflow.ts` 预设表、`presetRequiredForAction`、`canActorApproveManualStep` | 15、60–66、107–110、191–201 |
| E2 | store 层 agent 提交已可用：`assertShelfPublishApproval:595` 与 `submitShelfPublishApprovalRequest:629`（postgresql/mysql 双库同行号同构）都把 `agentPublishPresetSlug` 传入 `presetRequiredForAction`，未配置预设时 assert 返回 null 放行、submit 抛 `ApprovalWorkflowError("approval workflow is not enabled for this action")`。agent 无 scan 判定需要（`resolveScanVerdict` 对 agent 返回 null），`dept_admin_only` 也无 auto_scan 步 | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/ecp-approval-store.ts`（mysql 同） | 595–614、629–650 |
| E3 | 已门禁的唯一转已发布路径：PATCH 在 `patch.lifecycle==="published"` 且现存生命周期非 published 时 assert（resourceType agent、resourceId=agentId），update 成功后才 consume；`ApprovalRequiredError` 经 `agentErrorResponse` 映射 409/code 40901。管理台 UI 的发布按钮正是走这条 PATCH（`setLifecycle(agent,"published")`），创建表单固定发 `lifecycle:"draft"` | `enterprise/apps/admin-console/src/app/api/admin/agents/[agentId]/route.ts` `PATCH`；`.../shared.ts` `agentErrorResponse`；`src/app/admin/_sections/agents.tsx` `save`/`setLifecycle` | route.ts 34–47；shared.ts 51–54；agents.tsx 303、326–330、426 |
| E4 | **接缝 (b) 直建已发布无门禁**：`POST /api/admin/agents` 仅 `createAgent(tenantId, await prepareCreateInput(request))`，全文件不 import 审批 store；`prepareCreateInput` 经 `readLifecycle(body.lifecycle) ?? "draft"` 接受 `published`/`recalled` | `enterprise/apps/admin-console/src/app/api/admin/agents/route.ts` `POST`；`.../shared.ts` `prepareCreateInput`/`readLifecycle` | route.ts 19–25；shared.ts 87–92、148 |
| E5 | **接缝 (c-1) agent 提交 HTTP 面不存在**：通用 `POST /api/admin/approval-requests` 白名单只收 `enterprise_skill` 与 `platform_catalog_version`，agent 请求落 400 `invalid approval request payload`，store 永不被调用。技能有专属镜像端点 `POST /api/admin/skills/[id]/publish-request`，智能体没有对应端点；管理台智能体列表页也只有发布按钮、无申请按钮 | `enterprise/apps/admin-console/src/app/api/admin/approval-requests/route.ts` `POST`；`.../skills/[id]/publish-request/route.ts`；`src/app/admin/_sections/agents.tsx` | approval-requests/route.ts 44–60；skills publish-request 14–20 |
| E6 | **接缝 (c-2) 部门归属在 HTTP 层断链**：通用提交把客户端 `body.contextJson` 原样透传给 store（探针 C2 证实 `deptId:"dept-forged"` 可原样到达 store 入参），而审批侧 `approveApprovalRequest`/`rejectApprovalRequest` 从 `record.contextJson.deptId` 取 `requestDeptId`——若把 agent 加进白名单而不做服务端盖章，申请人可伪造 deptId；同时通用 approve/reject 路由从不传 `actorDeptId`（只传 scopes），会话对象本身也没有部门字段，dept_admin 步对 HTTP 调用方恒为 false（纯逻辑测试 `ecp-approval-workflow.test.ts:246–252` 已钉「legacy callers without dept context never pass a dept_admin step」） | `.../approval-requests/route.ts` 56；`ecp-approval-store.ts` `approveApprovalRequest`/`rejectApprovalRequest`；`.../approval-requests/[id]/approve/route.ts`、`reject/route.ts`（全文无 `actorDeptId`/`getAdminUser`） | store 465、481–483、510、528–530 |
| E7 | 正确范式已在 quota 流落地（ED-111）：提交时 `getAdminUser(tenantId, requesterUserId)` 取真实 `deptId`，无部门抛 400「requester has no department; quota increment requires a direct department admin」，盖章进 `contextJson.deptId`；批准/拒绝时再取 actor 的 `deptId` 传 `actorDeptId`，并前置「同部门 + dept_admin 资格 + 非本人」校验。本计划只把前两段（盖章、actorDeptId 透传）移植到 agent 通用面，不移植 quota 的非本人校验（见 D-SELF） | `enterprise/apps/admin-console/src/lib/quota-increment-service.ts` `submitQuotaIncrementRequest`/`loadActorAndRequest`/`approveQuotaIncrementRequest` | 63–71、90–104、123–136、154、212 |
| E8 | **接缝 (a) 桌面链只产草稿、够不到门禁**：桌面 UI 两次 `studioFetch` 到本机 Studio `POST /api/avatars/{id}/enterprise-publish`；Python `publish_avatar_draft` POST web-portal `/api/desktop/agents/publish`；该路由用 `resolveDesktopIdentity`（员工桌面身份，非 admin 会话），请求体白名单 `ALLOWED` 无 lifecycle 字段；`publishEmployeeAgentVersion` 新建时硬编码 `lifecycle:"draft"`（origin employee），追加版本走 `createAgentVersion`（iam-core `agent-version-ops.ts` 全文无 `lifecycle` 引用）；已发布+follow_latest 时先 pin 路由再追加版本，生效率版本不变。ma/v1 建智能体同样硬编码 draft | `desktop/src/components/AvatarEnterprisePublishTab.tsx`（03-desktop 树，只读）；`agenticx/studio/enterprise_worker_routes.py`；`agenticx/runtime/enterprise_agent_publish.py` `publish_avatar_draft`；`enterprise/apps/web-portal/src/app/api/desktop/agents/publish/route.ts`；`enterprise/apps/web-portal/src/lib/desktop-agent-publish.ts`；`enterprise/apps/admin-console/src/app/api/ma/v1/agents/route.ts` | Tab 102–110、147–155；worker_routes 144–200；publish.py 231、252；portal route 14、56–57；desktop-agent-publish 116、160–165；ma/v1 109 |
| E9 | 会话身份来源：admin session 只有 `tenantId/userId/email/scopes`，无部门；真实部门要经 `@agenticx/iam-core` 的 `getAdminUser(tenantId, userId)` 取 `deptId: string \| null`（`AdminUserDto`）。approve/reject 路由已 import 同包的 `aggregateScopesForUser`，加 `getAdminUser` 是同包增补 | `enterprise/packages/iam-core/src/repos/users.ts` `getAdminUser`/`AdminUserDto`；`enterprise/apps/admin-console/src/lib/admin-auth.ts`（requireAdminScope 返回形态） | users.ts 20、266 |
| E10 | 租户预设位已有 HTTP 面：`approval-settings` 路由接受 `agentPublishPresetSlug`，三预设 slug（含 `dept_admin_only`）均可写入，故 dept_admin_only 的 agent 流程是「可配置」状态而非假想配置 | `enterprise/apps/admin-console/src/app/api/admin/ecp/approval-settings/route.ts`；`lib/ecp-approval-store.ts` 包装层 | route.ts 23；wrapper 18–23 |

起草时探针（06-platform，HEAD `60c7efef9`，临时 vitest 文件已删、不入库；基线 `agents/__tests__/route.test.ts` 16 passed、`desktop-agent-publish`+工作台 publish 路由+`ecp-approval-workflow` 共 26 passed）：

- **探针 B（接缝 b，证实绕过）**：`POST /api/admin/agents {slug,displayName,model,lifecycle:"published"}`（admin 合成会话 + fake iam-core）→ `status=200 code=00000`，`createAgent` 入参含 `lifecycle:"published"`，`assertShelfPublishApproval` 调用次数 0。**直建已发布当前完全绕过门禁。**
- **探针 C1（接缝 c-1）**：`POST /api/admin/approval-requests {action:"shelf_publish",resourceType:"agent",resourceId:"a1",contextJson:{deptId:"dept-other"}}` → `status=400`，store submit 调用次数 0。**跨部门提交被拒，但同部门合法提交同样被拒——是全量拒绝而非部门校验。**
- **探针 C2（伪造面）**：同端点 `resourceType:"enterprise_skill"` + `contextJson:{deptId:"dept-forged"}` → 200，store 入参原样带 `deptId:"dept-forged"`。**若直接把 agent 加进白名单，伪造 deptId 将直达审批侧的 requestDeptId 比较。**
- **探针 C3（接缝 c-2 审批侧）**：通用 approve 路由调用时 `approveApprovalRequest` 入参 `actorDeptId=undefined`。**即使提交侧打通，dept_admin 步在 HTTP 面也永远批不了（fail-closed 死路，只能改预设绕行）。**
- **探针 A（接缝 a，桌面序列）**：桌面 publish 序列的每一步在现有测试中均已断言且起草时复跑通过——新建入参 `lifecycle:"draft"`（`desktop-agent-publish.test.ts`「creates a draft employee agent on first publish」）、已发布 follow_latest 先 pin 后追加（「pins routing before adding a version…」）。**桌面身份没有任何一步能到达 published 或改变生效率版本；所谓「桌面向导发布」实际是提交草稿版本，与函数名 `publish_avatar_draft` 一致。**

结论：三处接缝的现状分别是「直建绕过（真绕过）」「提交端点不存在 + 部门盖章与 actorDeptId 两处断链（死路而非绕过）」「桌面只产草稿、与管理台门禁分属两套身份（够不到门禁）」。本计划只修前两类（管理台 HTTP 面），第三类按第 10 节 D-A 记录决策，不在本切片动桌面树。

## 3. In scope / Out of scope

### In scope

- `enterprise/apps/admin-console/src/app/api/admin/agents/route.ts` 的 `POST`：`lifecycle==="published"` 直建拒绝（400）。
- 新增 `enterprise/apps/admin-console/src/app/api/admin/agents/[agentId]/publish-request/route.ts`：智能体 shelf_publish 提交端点，dept_admin_only 预设时服务端盖章 `contextJson.deptId`。
- `enterprise/apps/admin-console/src/app/api/admin/approval-requests/[id]/approve/route.ts` 与 `reject/route.ts`：透传 `actorDeptId`（getAdminUser）。
- 上述三面的 route 级测试（扩展 agents route.test.ts，新增 publish-request 与 approve/reject 测试文件）。

### Out of scope

- 桌面链任何代码（03-desktop 桌面 UI、Studio Python 路由、web-portal desktop publish 路由与 `publishEmployeeAgentVersion`）：只读核对结论写进 §2/§10，桌面自助申请发布审批留待 D-A 裁决后另立计划。
- 管理台智能体列表页「申请发布」按钮（agents.tsx）：是否同切片做见 D-UI，默认不做。
- 追加版本即生效的门禁（admin versions POST 对 published+follow_latest 追加、ma-settings 从 pinned 切 follow_latest）：维持第三批 B 裁决「追加版本不审」，见 D-VER；本计划不改 versions/ma-settings 路由。
- 通用 approval-requests 白名单扩 agent：不扩（见 D-WL）；技能/目录既有透传行为不顺手改（探针 C2 的伪造面在技能预设为 dept_admin_only 时同样存在，但不在本切片范围，登记在 §10）。
- 新审批引擎、新预设、新状态机、DB 迁移：`agentPublishPresetSlug` 列已存在（0085/0059），`approvalRequests.resourceType` 为自由 varchar，`contextJson.deptId` 键已被 quota 流使用。无迁移决策，见 §4。
- 改 `assertShelfPublishApproval`/`submitShelfPublishApprovalRequest` 双库实现、纯逻辑预设解析与 `canActorApproveManualStep`：既有行为不动，只在其上加 HTTP 接线。
- 非本人审批禁止（quota 流有、通用流没有）：见 D-SELF，默认不做。

## 4. 契约引用

实现主规划 C-01 记账口径（`id/commit/plan/impl/verifier/command/stdout_file/status/reason`，offline 证据齐全才可 passed；.rdflow 台账格式不在本计划展开，沿用主规划原文）。其余契约以现行代码为准，原样抄录：

- 资源类型/动作/预设：`ApprovalResourceType` 含 `"agent"`，`ApprovalAction` shelf_publish，预设 slug `enterprise_admin_only | enterprise_admin_platform | dept_admin_only`（`ecp-approval-workflow.ts:15、20–23`）。
- 预设解析：`presetRequiredForAction({agentPublishPresetSlug}, "shelf_publish", "agent")`，无位/非法 slug 返回 null（同文件 107–110）。
- 门禁错误：`ApprovalRequiredError` → HTTP 409、`code:"40901"`（`shared.ts:51–54`，PATCH 已用，本计划直建拒绝不复用此码，见下）。
- 直建拒绝（新增）：HTTP 400、`code:"40000"`、`message:"智能体须先以草稿创建，再经发布审批转为已发布"`，且 `createAgent` 不被调用。与 `AgentValidationError` 的既有映射一致（`shared.ts:27–29`）。
- 提交端点（新增）：`POST /api/admin/agents/{agentId}/publish-request`，鉴权 `requireAdminScope(["provider:update"])`，成功 200 `code:"00000"`、`data.item` 为 store 返回的审批单记录；预设未启用时透传 store 的 `ApprovalWorkflowError` → 400/`40000`；dept_admin_only 且会话用户无部门 → 400/`40000`、`message:"requester has no department; agent publish approval requires a direct department"`（对照 quota 流同义句式，quota 原句为 `quota increment requires...`）。
- 审批侧部门语义（既有，不改）：`canActorApproveManualStep` dept_admin 分支 scopes 含 `*`/`audit:read:dept`/`metering:manage` 且 `actorDeptId===requestDeptId`（`ecp-approval-workflow.ts:191–201`）；通用 approve/reject 的 `forbidden` 前缀错误已映射 403/`40300`（两路由既有代码）。
- 无新增 DB 列、无新增环境变量、无新错误码常量。`contextJson.deptId` 为既有键（quota 流 `quota-increment-service.ts:99` 已在用）。

## 5. 改动清单

### 5.1 管理台 POST 直建已发布拒绝

- 位置：`enterprise/apps/admin-console/src/app/api/admin/agents/route.ts` 函数 `POST`（19–25），锚点为 `createAgent(requiredTenantId(), await prepareCreateInput(request))` 一行。相对 `prepareCreateInput` 的选择：`shared.ts` 的 `prepareCreateInput` 除本 POST 外无其他调用方，但拒绝语义属于入口策略、与纯解析分离，放在 route.ts 显式拦截；`shared.ts` 不动（lifecycle 解析仍归它）。
- 改之前：POST 对 `lifecycle` 不做任何分支，`published` 直达 `createAgent`（探针 B）。
- 改之后：

```ts
import { createAgent, listAgentsWithMa, AgentValidationError } from "@agenticx/iam-core";
// ...
export async function POST(request: Request) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  try {
    const input = await prepareCreateInput(request);
    // ED-115 seams: 发布前置状态只能经已门禁的 PATCH 进入，直建已发布拒绝。
    if (input.lifecycle === "published") {
      throw new AgentValidationError("智能体须先以草稿创建，再经发布审批转为已发布");
    }
    const agent = await createAgent(requiredTenantId(), input);
    // ... emitMaResourceEvent 不动 ...
  }
}
```

为什么拒绝而不做「断言后创建」：审批单以 `resourceId=agentId` 关联已存在智能体，直建时 agent id 尚未生成，无可核对的已批单；以 slug 关联要改 store 查找语义，超出最小接线（见 D-B）。为什么拒绝而不静默降级为 draft：静默改写调用方意图会让「我已发布」的调用方误以为成功。管理台 UI 创建固定发 draft（agents.tsx:303），ma/v1 硬编码 draft，均不受影响。`recalled` 直建保持现状（非发布态，无审批含义）。

### 5.2 新增智能体 publish-request 提交端点（服务端盖章）

- 位置：新建 `enterprise/apps/admin-console/src/app/api/admin/agents/[agentId]/publish-request/route.ts`，整体镜像 `enterprise/apps/admin-console/src/app/api/admin/skills/[id]/publish-request/route.ts`（14–20）的形态，差异只在下述盖章逻辑。读租户设置的入口使用包装层已导出的 `getTenantApprovalSettings`（`lib/ecp-approval-store.ts:18–19`），纯逻辑用 `@agenticx/config` 的 `presetRequiredForAction`（admin-console 已依赖该包，store/quota 流均在用）。
- 改之前：无此端点；agent 提交只能走通用端点而被白名单拒绝（探针 C1）。
- 改之后：

```ts
export async function POST(_request: Request, context: { params: Promise<{ agentId: string }> }) {
  const auth = await requireAdminScope(["provider:update"]);
  if (!auth.ok) return auth.response;
  const { agentId } = await context.params;
  const tenantId = auth.session.tenantId;
  try {
    const settings = await getTenantApprovalSettings(tenantId);
    const presetSlug = presetRequiredForAction(
      { agentPublishPresetSlug: settings.agentPublishPresetSlug },
      "shelf_publish",
      "agent",
    );
    let contextJson: Record<string, unknown> | undefined;
    if (presetSlug === "dept_admin_only") {
      // 部门只能来自服务端身份，不采信请求体（本端点不读 body）。
      const requester = await getAdminUser(tenantId, auth.session.userId);
      if (!requester?.deptId) {
        throw new ApprovalWorkflowError(
          "requester has no department; agent publish approval requires a direct department",
        );
      }
      contextJson = { deptId: requester.deptId };
    }
    const item = await submitShelfPublishApprovalRequest({
      tenantId,
      resourceType: "agent",
      resourceId: agentId,
      requesterUserId: auth.session.userId,
      requesterEmail: auth.session.email,
      contextJson,
    });
    return NextResponse.json({ code: "00000", message: "ok", data: { item } });
  } catch (error) {
    if (error instanceof ApprovalWorkflowError) {
      return NextResponse.json({ code: "40000", message: error.message }, { status: 400 });
    }
    const message = error instanceof Error ? error.message : "submit failed";
    return NextResponse.json({ code: "40000", message }, { status: 400 });
  }
}
```

要点：(1) 预设未配置（presetSlug null）时不预检、直接委托 store，由 store 抛「approval workflow is not enabled for this action」，单一事实源不重复实现。(2) 非 dept_admin_only 预设不盖章：`contextJson` 为 undefined，与技能端点现行形态一致，审批侧对 enterprise_admin/platform 步不读 deptId。(3) 双库安全：本端点只经包装层 `lib/ecp-approval-store`（按环境分发 postgresql/mysql 实现），不直连任一 dialect store。(4) 不校验 agent 是否存在：与技能 publish-request 一致，存在性由后续 assert 按 resourceId 核对；提交给不存在 agent 的审批单无法被 PATCH 消费（PATCH 先 getAgent 404）。此点与技能端点同口径，不在本切片收紧。

### 5.3 通用 approve/reject 透传 actorDeptId

- 位置：`enterprise/apps/admin-console/src/app/api/admin/approval-requests/[id]/approve/route.ts` 的 `POST`（12 行 aggregateScopes 一带）与 `.../[id]/reject/route.ts` 的 `POST`（12 行同）。两文件均已 `import { aggregateScopesForUser } from "@agenticx/iam-core"`，增补同包的 `getAdminUser`。
- 改之前：两路由调用 `approveApprovalRequest`/`rejectApprovalRequest` 时不传 `actorDeptId`（探针 C3），dept_admin 步在 HTTP 面恒被拒。
- 改之后：两路由在取 scopes 处增取 actor 记录并传入：

```ts
import { aggregateScopesForUser, getAdminUser } from "@agenticx/iam-core";
// ...
const scopes = await aggregateScopesForUser(auth.session.tenantId, auth.session.userId);
const actor = await getAdminUser(auth.session.tenantId, auth.session.userId);
// ...
actorDeptId: actor?.deptId ?? null,
```

要点：`getAdminUser` 返回 null（用户已删/不存在）时传 null——dept_admin 步 fail-closed，enterprise_admin/platform 步不读该字段，行为不变；不在路由层对 null 提前报错，避免改变既有非部门流程的错误形态。纯逻辑与 store 一字不改；quota 流走专用 service、不经这两个路由，不受影响但须回归其测试（§7）。

### 5.4 桌面接缝：只钉死不改代码

- 位置：无文件改动。核对结论即 §2 E8 与探针 A；验收时复跑既有 `desktop-agent-publish.test.ts` 与工作台 publish 路由测试，断言点为「新建入参 lifecycle=draft」「已发布 follow_latest 先 pin 后追加」。桌面身份够不到门禁的精确原因：门禁在 admin-console 应用内、以 `requireAdminScope(["provider:update"])` 的管理员会话为前提（gated PATCH）；桌面链在 web-portal 应用、以 `resolveDesktopIdentity` 的员工身份运行，且 `publishEmployeeAgentVersion` 从不调用任何 lifecycle 转移。若未来要在桌面侧发起审批，须先裁决 D-A 并另立跨树计划，本切片实施者不得顺手在桌面树加按钮或在 web-portal 复制审批 store。

## 6. FR / NFR / AC

- **FR-1 直建已发布拒绝**：WHEN 管理员以 `lifecycle:"published"` 调用 `POST /api/admin/agents`，THEN 返回 400/code 40000/message「智能体须先以草稿创建，再经发布审批转为已发布」，`createAgent` 与审批断言均不被调用；WHEN 以 draft（或缺省）调用，THEN 行为与现状一致；WHEN 以 `recalled` 调用，THEN 保持现状放行（仅 published 受限）。
  - AC-1.1：`enterprise/apps/admin-console/src/app/api/admin/agents/__tests__/route.test.ts` 新增用例断言 published 直建的 status/code/message 与 `createAgentMock` 未调用；`recalled` 直建断言 200 且入参 lifecycle 为 recalled。
- **FR-2 智能体提交端点**：WHEN 管理员（provider:update）POST `/api/admin/agents/{agentId}/publish-request` 且租户已配置 agent 发布预设，THEN 以会话身份（tenantId/userId/email 均取自 session，不取请求体）调用 `submitShelfPublishApprovalRequest({resourceType:"agent", resourceId:agentId, ...})` 并返回 200/`data.item`；WHEN 无 provider:update 作用域，THEN store 不被调用（40101 既有形态）。
  - AC-2.1：新增 `.../agents/[agentId]/publish-request/__tests__/route.test.ts` 镜像技能端点测试三件（登记成功、ApprovalWorkflowError 映射 40000、无作用域不调用），mock 包装层 `lib/ecp-approval-store` 的 submit 与 `getTenantApprovalSettings`、`@agenticx/iam-core` 的 `getAdminUser`，按现有 `skills/[id]/publish-request/__tests__/route.test.ts` 的 vi.mock 形态写。
- **FR-3 部门盖章与伪造拒绝**：WHEN 预设为 `dept_admin_only` 且会话用户有部门，THEN 提交的 `contextJson` 恰为 `{deptId:<会话用户真实部门>}`，请求体中任何 deptId 都被忽略（端点不读 body）；WHEN 预设为 `dept_admin_only` 且会话用户无部门（或 getAdminUser 为 null），THEN 返回 400/code 40000/message「requester has no department; agent publish approval requires a direct department」，store submit 不被调用；WHEN 预设非 dept_admin_only，THEN `contextJson` 为 undefined（不盖章）。
  - AC-3.1：同文件新增用例：dept 预设+有部门（断言 submit 入参 contextJson 与盖章值一致，请求体带伪造 deptId 的 Request 仍以盖章为准）、dept 预设+无部门（400 且 submit 未调用）、非 dept 预设（contextJson undefined）。设置预设值通过 mock 的 `getTenantApprovalSettings` 返回 `agentPublishPresetSlug` 控制，覆盖 `dept_admin_only`/`enterprise_admin_only`/null 三态；null 态断言委托 store 抛错后映射 40000。
- **FR-4 审批侧 actorDeptId 透传**：WHEN 管理员在通用 approve/reject 端点操作审批单，THEN 路由以 `getAdminUser(session.tenantId, session.userId)` 的 `deptId` 作为 `actorDeptId` 传入 store（用户不存在时传 null）；同部门 dept_admin 步可过、跨部门步仍由既有纯逻辑返回 forbidden→403 的语义不变。
  - AC-4.1：新增 `.../approval-requests/[id]/approve/__tests__/route.test.ts` 与 `.../reject/__tests__/route.test.ts`：mock `getAdminUser` 返回 `{deptId:"dept-1"}`，断言 store 入参 `actorDeptId==="dept-1"`；mock 返回 null 时断言 `actorDeptId===null`。既有 route 测试（skills publish-request、agents）保持全绿。
- **FR-5 桌面接缝钉死（无代码改动）**：WHEN 复跑桌面 publish 既有测试，THEN 新建断言 lifecycle=draft、已发布 follow_latest 先 pin 后追加两项仍通过；实施报告中按 §2 E8 给出「桌面身份（web-portal resolveDesktopIdentity）≠ 管理台门禁身份（admin-console requireAdminScope）」的接缝说明，不以桌面提交冒充已发布。
  - AC-5.1：第 7 节命令包含 `apps/web-portal/src/lib/desktop-agent-publish.test.ts` 与 publish 路由测试，起草时基线为全部通过（26 项组合内含此二文件，实施时以复跑输出为准）。
- **NFR-1 零迁移零新引擎**：不新增 DB 列/迁移、不改双库 store 与纯逻辑；新端点只经包装层分发，mysql/postgresql 两路行为一致。
  - AC-NFR1.1：`git diff --name-only` 中无 `drizzle/**`、`db-schema/**`、`ecp-approval-store.ts`（双库）、`ecp-approval-workflow.ts` 变更（见 §9 清单核对）。
- **NFR-2 失败关闭**：dept_admin_only 链路在「无部门提交」「actorDeptId 缺失」「跨部门审批」三点均拒绝且不产生已发布副作用；拒绝发生在 createAgent/updateAgent 之前，不消耗审批单。
  - AC-NFR2.1：FR-1/FR-3/FR-4 用例中断言相应 mock 未被调用；既有 PATCH 门禁测试（consume 顺序、失败不 consume）复跑全绿。

## 7. 测试命令

运行前准备：在 `06-platform` 树根的 `enterprise/` 目录执行；需已安装依赖（`pnpm install --prefer-offline` 即可，起草时在该树实测 15 秒级完成、无网络强制）。不需要数据库、网络、模型凭据或已启动服务——全部用例为 route 级合成会话 + vi.mock（沿用既有测试文件形态）。不要在规划树 07-integration 跑这些用例。

```bash
cd enterprise
./node_modules/.bin/vitest run --no-cache \
  apps/admin-console/src/app/api/admin/agents/__tests__/route.test.ts \
  apps/admin-console/src/app/api/admin/agents/\[agentId\]/publish-request/__tests__/route.test.ts \
  apps/admin-console/src/app/api/admin/approval-requests/\[id\]/approve/__tests__/route.test.ts \
  apps/admin-console/src/app/api/admin/approval-requests/\[id\]/reject/__tests__/route.test.ts \
  apps/admin-console/src/app/api/admin/skills/\[id\]/publish-request/__tests__/route.test.ts \
  apps/admin-console/src/lib/__tests__/quota-increment-request.test.ts \
  apps/web-portal/src/lib/desktop-agent-publish.test.ts \
  apps/web-portal/src/app/api/desktop/agents/publish/__tests__/route.test.ts \
  packages/config/src/__tests__/ecp-approval-workflow.test.ts
```

### 7.1 完成判定

- 判定命令：上列整条 vitest 命令（在 06-platform 的 `enterprise/` 下执行）。
- 说明：退出码 0、无 failed、无 skipped（新增用例不得 skip/xfail）。其中 agents route.test.ts 起草时基线 16 passed，加入 FR-1 两用例后应为 18 passed；其余文件以实施后复跑计数写入 C-01 记录，计数变化须能逐项对应本计划新增用例。任一既有套件变红即未完成，不得以「与本切片无关」放行（quota 与 skills 套件在内，因为 5.3 改了通用审批路由）。desktop 两文件在本切片预期零改动、输出与基线一致。

## 8. 回滚方式

回退本切片提交即恢复：直建 published 再次可达（与切片前一致）、publish-request 端点消失、approve/reject 不再传 actorDeptId。无 DB 迁移、无配置键新增，回退不需要数据处理；切片期间按新端点盖章生成的审批单（contextJson 含 deptId）在回退后仍是普通审批单行，旧代码只在 dept_admin 步上 fail-closed，不产生错误副作用。无开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 06-platform，路径相对该仓库根：

```text
enterprise/apps/admin-console/src/app/api/admin/agents/route.ts
enterprise/apps/admin-console/src/app/api/admin/agents/[agentId]/publish-request/route.ts
enterprise/apps/admin-console/src/app/api/admin/agents/[agentId]/publish-request/__tests__/route.test.ts
enterprise/apps/admin-console/src/app/api/admin/agents/__tests__/route.test.ts
enterprise/apps/admin-console/src/app/api/admin/approval-requests/[id]/approve/route.ts
enterprise/apps/admin-console/src/app/api/admin/approval-requests/[id]/reject/route.ts
enterprise/apps/admin-console/src/app/api/admin/approval-requests/[id]/approve/__tests__/route.test.ts
enterprise/apps/admin-console/src/app/api/admin/approval-requests/[id]/reject/__tests__/route.test.ts
```

- 不得碰的文件或函数：`enterprise/apps/admin-console/src/app/api/admin/agents/shared.ts`（解析与错误映射不动，拒绝逻辑落在 route.ts）；`.../agents/[agentId]/route.ts` 的 PATCH 门禁本体（`assertShelfPublishApproval` 调用与 consume 顺序）；`enterprise/apps/admin-console/src/lib/db-stores/*/ecp-approval-store.ts` 双库与 `lib/ecp-approval-store.ts` 包装层；`enterprise/packages/config/src/ecp-approval-workflow.ts` 纯逻辑；`.../approval-requests/route.ts` 通用 POST 白名单（D-WL：不扩）；`.../skills/[id]/publish-request/route.ts`；`lib/quota-increment-service.ts`；`versions/route.ts` 与 `ma-settings/route.ts`（D-VER：追加版本不审维持裁决）；`desktop/**` 与 web-portal 的 `desktop-agent-publish`（03-desktop 树整体只读）；`src/app/admin/_sections/agents.tsx`（D-UI 未裁决前不加按钮）；db-schema 与全部迁移文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 待决事项（不擅定）与清单划线口径

| 编号 | 事项 | 本计划默认 | 若改选的影响 |
| --- | --- | --- | --- |
| D-A | 桌面自助：桌面用户能否在桌面端发起智能体发布审批（web-portal 侧提交 + 状态回显） | 不做，只记录接缝（§2 E8、§5.4） | 须扩 scope 到 03-desktop + web-portal，解决员工身份提交且防伪造部门的新接缝，另立子计划 |
| D-B | create-as-published 语义：拒绝（本计划选定）/ 静默降级 draft / 以 slug 关联审批后创建 | 拒绝并报错引导先建草稿 | slug 关联要改 store 查找语义，超出最小接线 |
| D-WL | 是否同时把 `agent` 加入通用 approval-requests 白名单 | 不加，专属端点替代；通用端点的 contextJson 透传不顺手改 | 加白名单必须先做服务端盖章，否则探针 C2 的伪造面直接对 agent 生效 |
| D-UI | 管理台列表页「申请发布」按钮（agents.tsx 调新端点并 toast） | 不做，API 闭环先行 | 一按钮的顺带改动，但该文件当前无组件测试，须补测试或接受目视验收 |
| D-SELF | dept_admin 提交人兼审批人（同一人）是否禁止自批 | 不做，与通用技能流一致（quota 流的非本人校验是其专用服务规则） | 要在提交单 requesterUserId 与 actorUserId 上加判，属策略项 |
| D-VER | 追加版本使已发布智能体的生效率版本变化（admin versions POST + follow_latest、ma-settings 切 follow_latest）是否纳入审批 | 不做，维持原计划第三批 B「追加版本不审」 | 改触发语义为「建版本即审」，与已合入 PATCH 门禁的行为预期冲突，须重新裁决 D3 |

**清单划线结论（供实施后按 C-01 记录）**：本切片完成后可划掉的行按如下口径——管理台面（直建拒绝 + 专属提交端点 + dept 盖章/审批透传 + 既有 PATCH 门禁消费）已闭环，dept_admin_only 预设可经 API 完整走通提交→同部门审批→转已发布；桌面面仍是草稿提交、须管理员在管理台完成发布。若业务口径接受「桌面提交草稿版本、管理台审批发布」为智能体发布审批流程的完整形态，sheet seq 115 可划线；若要求桌面端自助发起审批，则保持黄色待 D-A 落地。两种口径二选一须在实施报告中明示，不得以离线测试通过默认划线。

## 决策记录（ED-115 接缝，协调方 2026-12-16 确认）

- D-B 直建已发布拒绝（40000，createAgent 不调用）。
- 部门提交走专属端点、服务端盖章，不扩通用白名单；approve/reject 透传 actorDeptId，缺失 fail-closed。
- D-A 桌面自助审批不做：桌面交草稿版本、管理台生命周期 PATCH 为唯一发布门，即完整形态。D-UI 申请按钮、D-SELF 自批禁止本期不做，单列后续。D-VER 追加版本不审维持。
