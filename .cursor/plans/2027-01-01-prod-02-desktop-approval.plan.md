# PROD-02 桌面端企业审批入口

Planned-with: grok-4.7-xhigh
Suggested-Impl-Model: grok-4.7-xhigh
Plan-Kind: sub
Parent-Plan: 2027-01-01-enterprise-gateway-production-hardening
Trace: 1

**起草时核对过的仓库状态：** 分支 `feat/prod02-desktop-approval`，提交 `a53dd8f03`，2027-01-01。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

已登录企业账号的桌面用户，能在现有待审批收件箱里看到自己有权处理的调用审批单，查看工具、参数摘要和过期时间，并批准或拒绝；决定记在该桌面用户名下，企业令牌不进入渲染进程。

## 2. 根因与证据

对应主规划差距 **G-02**：桌面端无企业审批入口。AGW-43 完成记录写明门户批准已接通，桌面入口延期。审批单状态机、自批规则、一次消费语义保持 AGW-43 原文，本包只补桌面读写入口。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 门户列表用 Cookie 会话，任意登录用户能看到租户内全部 pending 单 | `enterprise/apps/web-portal/src/app/api/approval-tickets/route.ts` `GET` | 5 至 14 |
| 门户决定只校验登录与自批，不校验批准权 | `enterprise/apps/web-portal/src/app/api/approval-tickets/[id]/route.ts` `POST`；`lib/approval-tickets-store.ts` `decideApprovalTicket` | route 5 至 24；store 39 至 72 |
| 管理台列表要 Cookie + `policy:read`，决定要 `policy:publish` | `admin-console/src/app/api/approval-tickets/route.ts`；`[id]/route.ts` | GET 6；POST 6 |
| 管理台 store 返回字段不含 `paramsSha256` | `admin-console/src/lib/approval-tickets-store.ts` `ApprovalTicketRecord`、`toRecord` | 5 至 27 |
| 审批单表已有 `params_sha256`、`expires_at`、`approver_id` | `db-schema/src/schema/approval-tickets.ts` `enterpriseApprovalTickets` | 6 至 28 |
| 桌面 PAT 缺省 scope 是 `workspace:chat` 与 `desktop:managed` | `web-portal/src/lib/desktop-auth.ts` `DESKTOP_MANAGED_PAT_SCOPES` | 4 |
| 管理台内部快照路由用 `GATEWAY_INTERNAL_TOKEN` | `admin-console/src/lib/gateway-internal-auth.ts` `isGatewayInternalAuthorized`；`api/internal/access-rules-snapshot/route.ts` | auth 8 至 15；route 9 |
| 管理台已能校验 PAT | `admin-console/src/lib/ma/pat-auth.ts` `requireMaPat`；`iam-core` `verifyPat` | pat-auth 25 至 51 |
| 本地 serve 已用配置里的 PAT 代理企业接口，渲染进程只带桌面 token | `agenticx/runtime/enterprise_agent_sync.py` `_settings`；`desktop/src/components/ApprovalInbox.tsx` 请求头 `x-agx-desktop-token` | sync 20 至 34；inbox 124 至 126 |
| 现有收件箱只拉个人模式 parked 单与托管会话确认，按钮在 total 为 0 时隐藏 | `ApprovalInbox.tsx` `ApprovalInboxButton` | 91 至 151、279 至 280 |
| 网关 enforce 下 `require_approval` 开单，错误信息为 `mcp:approval_required:<ticketId>` | `mcphost/host.go` `invokeTool`；`approval_gate.go` `enforceApproval`；`protocol.go` `tools/call` | host 286 至 290；gate 79；protocol 183 至 194 |
| 访问规则快照只从 `GATEWAY_REMOTE_ACCESS_RULES_URL` 拉取 | `gateway/internal/authz/loader.go` `NewLoader` | 41 至 50 |
| 内置 MCP `demo` 提供 `echo`，非写工具名，开单不要求幂等键 | `enterprise/docs/runbooks/mcp-hosting.md`；`approval_gate.go` `isWriteTool` | runbook 29；gate 35 至 40 |
| 种子超管用户 `01J00000000000000000000004` 角色 scopes 为 `*` | `db-schema/scripts/db-seed.mjs` `ids` | 7 至 13、80 |

门户 Cookie 接口与管理台 Cookie 接口都不能给桌面 PAT 直接用。本包文件边界不含门户与网关源码，因此新增管理台内部接口，由本地 serve 持 PAT 去调用。

## 3. In scope / Out of scope

### In scope

- 管理台内部接口：`GET /api/internal/desktop/approval-tickets`、`POST /api/internal/desktop/approval-tickets/[id]`。内部令牌守卫，再用 PAT 识别当前企业用户。
- 管理台 store 为桌面列表补 `paramsSha256`，并增加按用户过滤的列出函数；决定仍走现有 `decideApprovalTicket`。
- 本地 serve：`GET /api/enterprise-approval-tickets`、`POST /api/enterprise-approval-tickets/{id}`，读 `enterprise.token` 与 `enterprise.admin_url`，把内部令牌和 PAT 发给管理台，响应不含令牌。
- 桌面 `ApprovalInboxButton` 增加企业调用分区：列表、详情摘要、批准、拒绝、刷新。
- 中英文文案。
- 后端测试、桌面 vitest、网关 approval 回归、实机 GUI 记录。

### Out of scope

- 改审批单状态机、过期算法、一次消费、自批默认禁止。
- 改桌面个人模式 parked 审批与托管会话确认的请求路径。
- 改门户 `/approvals` 与门户 Cookie 接口。
- 改网关开单、消费、访问规则求值。
- 新增 PAT scope 或 IAM 目录项。
- 新建数据库表。
- IM 批准入口。
- 主规划第 3.2 节：不改已冻结契约；不做生产部署与压测；不接真实第三方 OAuth；不改 IM 渠道会话协议。

## 4. 契约引用

实现主规划：

- **C-01**：数据库容器端口段 156xx；容器名统一前缀 `agw-prod`。本包使用容器 `agw-prod-pg2`、宿主端口 `15622`。
- **C-03**：每包在 `docs/verification/2027-01-02-production-hardening/` 下留记录：环境、命令、退出码、关键输出、截图（如适用）。界面结论必须有同轮次截图；接口结果不能冒充界面结果。

沿用 AGW-43 已冻结字段，不改名：

- 表 `enterprise_approval_tickets`
- `status`：`pending` / `approved` / `rejected`
- 过期：读取时判定，`now > expires_at` 视为过期，批准过期单失败
- 自批：`approverId === requesterId` 且 `allowSelfApprove` 为 false 时拒绝
- 决定正文：`{ "decision": "approve" | "reject" }`
- 管理台原批准权：`policy:publish`

### 关键决策与不变量

**身份：** 列出和决定都使用当前桌面已登录的企业用户。身份来自本机 `enterprise.token` 对应 PAT 的 `userId`，不是管理台 Cookie，也不是请求体里的用户字段。

**链路：**

```mermaid
flowchart LR
  ui[桌面收件箱] -->|x-agx-desktop-token| serve[本地 serve]
  serve -->|内部令牌加 PAT| admin[管理台内部接口]
  admin --> db[(enterprise_approval_tickets)]
  caller[申请人 PAT] --> gw[网关 MCP]
  gw --> db
```

不走门户 Cookie 接口，不走管理台现有 Cookie 接口。网关继续只负责开单与消费。

**PAT scope：** PAT 必须含 `desktop:managed`。不新增 PAT scope。批准权看该用户 IAM 角色 scopes 是否含 `policy:publish` 或 `*`，与现有管理台决定接口一致。

**可见与可决定：**

- PAT 无效：401
- PAT 缺少 `desktop:managed`：403
- 内部令牌缺失或不匹配：401
- 列表：`requesterId` 等于当前用户的单，加上当前用户具备 `policy:publish` 或 `*` 时的全部 `pending` 单
- 决定：仅当当前用户具备 `policy:publish` 或 `*`；`approverId` 写成 PAT 的 `userId`
- 申请人可以看见自己的单；没有批准权时不出现批准、拒绝按钮

**收件箱形态：** 复用现有 `ApprovalInboxButton` 同一弹出层，在个人模式与托管会话条目之外增加「企业调用」分区。个人模式 `/api/approvals/pending` 与 `/api/confirm` 路径不改。

**令牌：** 渲染进程只持有本地 `x-agx-desktop-token`。PAT 与内部令牌只存在于本机配置、环境变量和 serve 出站请求。列表与决定的 JSON 响应不得出现 `agx-pat-` 或内部令牌原文。

**参数摘要可读呈现：** 库内只有 `paramsSha256`。界面展示标签「参数摘要」加完整 64 位十六进制，等宽字体，可换行。不还原原始参数。

**配置：**

- `enterprise.admin_url`：管理台根地址，无尾斜杠。未配置时本地接口返回 409，`detail` 为 `enterprise_admin_unconfigured`
- 内部令牌读取顺序：环境变量 `GATEWAY_INTERNAL_TOKEN`，否则 `enterprise.internal_token`
- 未登录企业账号：本地接口返回 409，`detail` 为 `enterprise_login_required`

## 5. 改动清单

### T-1 管理台 store 补字段与桌面过滤

- 位置：`enterprise/apps/admin-console/src/lib/approval-tickets-store.ts`，锚点 `export type ApprovalTicketRecord` 与 `function toRecord`
- 改之前：记录不含 `paramsSha256`；只有 `listApprovalTickets(tenantId)` 返回租户全量
- 改之后：`ApprovalTicketRecord` 增加 `paramsSha256: string`。`toRecord` 写入 `row.paramsSha256`。新增：

```ts
export function ticketVisibleToDesktopUser(
  ticket: ApprovalTicketRecord,
  userId: string,
  canApprove: boolean,
): boolean {
  if (ticket.requesterId === userId) return true;
  return canApprove && ticket.status === "pending";
}

export async function listDesktopApprovalTickets(
  tenantId: string,
  userId: string,
  canApprove: boolean,
): Promise<ApprovalTicketRecord[]> {
  const tickets = await listApprovalTickets(tenantId);
  return tickets.filter((ticket) => ticketVisibleToDesktopUser(ticket, userId, canApprove));
}
```

现有 Cookie 路由继续调用 `listApprovalTickets`，管理台页面行为不变。`decideApprovalTicket` 函数体不改状态机。

- 测试文件：`enterprise/apps/admin-console/src/lib/__tests__/approval-tickets-desktop-filter.test.ts`，覆盖员工只看见自己的单、批准人看见他人 pending 单。

### T-2 管理台内部列表与决定路由

- 新建：`enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/route.ts`
- 新建：`enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/[id]/route.ts`
- 新建：`enterprise/apps/admin-console/src/lib/desktop-approval-auth.ts`
- 鉴权顺序固定：
  1. `isGatewayInternalAuthorized(request)` 为 false 则 401 `{ code: "40101", message: "unauthorized" }`
  2. 读请求头 `x-agx-pat`。不以 `agx-pat-` 开头则 401
  3. `verifyPat` 失败则 401
  4. PAT `scopes` 不含 `desktop:managed` 则 403 `{ code: "40301", message: "desktop:managed required" }`
  5. `getAdminUser(tenantId, userId)` 为空或 `status !== "active"` 则 403
  6. `canApprove = hasEveryScope(user.scopes, ["policy:publish"])`
- GET 成功：`{ code: "00000", message: "ok", data: { tickets, actor: { userId, canApprove } } }`。每张 ticket 含 `id`、`requesterId`、`resourceType`、`resourceValue`、`paramsSha256`、`status`、`allowSelfApprove`、`expiresAt`
- POST 成功前：`canApprove` 为 false 则 403 `{ code: "40300", message: "forbidden" }`。然后调用现有 `decideApprovalTicket(tenantId, id, userId, decision)`。失败 409
- 测试文件：`enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/__tests__/route.test.ts`

列表路由测试至少覆盖：无内部令牌 401；PAT 无 `desktop:managed` 403；普通员工只看到自己的单；批准人看到他人 pending 单；响应 JSON 不含 PAT 原文。

决定路由测试至少覆盖：无批准权 403；批准权用户批准后 `approverId` 为 PAT 用户；自批在 `allowSelfApprove=false` 时 409。

### T-3 本地 serve 代理

- 新建：`agenticx/studio/enterprise_approval_routes.py`，函数 `register_enterprise_approval_routes(app, check_token)`
- 修改：`agenticx/studio/enterprise_worker_routes.py` 的 `register_enterprise_worker_routes` 末尾调用 `register_enterprise_approval_routes(app, check_token)`。锚点：文件末尾 `post_enterprise_edge_confirm`。不改 `server.py` 导入块
- GET `/api/enterprise-approval-tickets`：`check_token` 后，用配置 PAT 请求 `{admin_url}/api/internal/desktop/approval-tickets`，头为 `Authorization: Bearer <internal>` 与 `x-agx-pat: <pat>`，`trust_env=False`，超时 8 秒
- POST `/api/enterprise-approval-tickets/{id}`：正文只转发 `decision`
- 出站失败：管理台 401/403/409 原状态回传；网络失败 502，`detail` 为 `enterprise_admin_unavailable`
- 响应清洗：若 JSON 文本含配置中的 PAT 或内部令牌，改为 502，不把原文返回
- 测试文件：`tests/test_enterprise_approval_routes.py`。用假 HTTP 服务断言：未登录 409；未配 admin_url 409；成功列表不含 PAT；决定请求带内部令牌与 PAT；桌面 token 校验失败时不发企业请求

### T-4 桌面收件箱企业分区

- 修改：`desktop/src/components/ApprovalInbox.tsx` `ApprovalInboxButton`
- 改之前：只请求 `/api/approvals/pending`；`total = items.length + managedItems.length`；`total === 0 && !open` 时返回 null
- 改之后：增加轮询 `GET ${apiBase}/api/enterprise-approval-tickets`，头仍为 `x-agx-desktop-token`。`enterpriseItems` 只把 `status === "pending"` 计入 badge。`total` 加上企业 pending 数量。弹出层在托管与 parked 列表之后渲染企业分区。每条显示 `resourceValue`、状态「等待批准」、过期时间。点击条目展开详情：工具 `resourceValue`、参数摘要 `paramsSha256`、过期时间 `expiresAt`。`actor.canApprove` 为 true 时显示拒绝、批准，POST `${apiBase}/api/enterprise-approval-tickets/${id}`，正文 `{ decision }`。成功后重新拉取列表。失败时在该条下方显示错误。企业请求失败时保留上一次成功列表
- 修改：`desktop/src/components/ApprovalInbox.test.tsx` 的 fetch mock，使未知 URL 返回 `{ tickets: [], actor: { canApprove: false } }`，避免旧用例被新轮询打断
- 新建：`desktop/src/components/ApprovalInbox.enterprise.test.tsx`：有企业 pending 时显示按钮与工具名；展开后可见参数摘要和过期时间；点击拒绝发出 `decision=reject`；无 `canApprove` 时不渲染批准按钮
- 修改：`desktop/locales/zh/sidebar.json` 与 `desktop/locales/en/sidebar.json` 的 `approvals` 对象，新增键：
  - `sourceEnterprise`：企业调用 / Enterprise call
  - `enterpriseWaiting`：等待批准 / Waiting for approval
  - `paramsDigest`：参数摘要 / Parameter digest
  - `expiresAt`：过期时间 / Expires
  - `enterpriseDetail`：审批详情 / Approval details
  - `approvedRetry`：已批准，请用相同参数重试 / Approved. Retry with the same parameters
  - `rejected`：已拒绝 / Rejected
  - `expired`：已过期 / Expired

### T-5 验证记录

- 新建目录 `docs/verification/2027-01-02-production-hardening/prod-02-evidence/`
- 新建 `docs/verification/2027-01-02-production-hardening/prod-02-desktop-approval.md`
- 实机步骤见第 7 节。界面步骤必须用计算机控制点击。接口探测只能作旁证

## 6. FR / NFR / AC

- **FR-1**：WHEN 桌面已登录企业账号且 PAT 含 `desktop:managed`，THEN 本地列表只返回该用户自己的单，以及该用户具备批准权时的他人 pending 单。
  - AC-1.1 [list-own]：`tests/test_enterprise_approval_routes.py::test_list_returns_visible_tickets_without_pat`，假管理台返回过滤后列表，断言 200 且正文不含 PAT
  - AC-1.2 [list-scope]：`enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/__tests__/route.test.ts::hides others tickets from employee`，员工 PAT 下列表不含他人 pending 单
  - AC-1.3 [list-approver]：`enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/__tests__/route.test.ts::approver sees others pending tickets`，批准人能看到他人 pending 单
  - AC-1.4 [store-filter]：`enterprise/apps/admin-console/src/lib/__tests__/approval-tickets-desktop-filter.test.ts::filters tickets for desktop user`，员工过滤后不含他人 pending，批准人过滤后含他人 pending
- **FR-2**：WHEN 内部令牌缺失、PAT 无效或 PAT 缺少 `desktop:managed`，THEN 管理台内部接口拒绝，不返回工单。
  - AC-2.1 [internal-auth]：`enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/__tests__/route.test.ts::rejects missing internal token`
  - AC-2.2 [pat-scope]：`enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/__tests__/route.test.ts::rejects pat without desktop managed`
- **FR-3**：WHEN 具备批准权的桌面用户批准或拒绝一张 pending 单，THEN 状态变为 `approved` 或 `rejected`，`approverId` 为该 PAT 用户。
  - AC-3.1 [decide-approve]：`enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/__tests__/route.test.ts::approve records desktop user`
  - AC-3.2 [decide-reject]：`tests/test_enterprise_approval_routes.py::test_decide_forwards_reject`
  - AC-3.3 [no-approve-scope]：`enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/[id]/__tests__/route.test.ts::employee cannot decide`
- **FR-4**：WHEN 发起人批准自己的单且规则未允许自批，THEN 返回 409，单仍为 pending。
  - AC-4.1 [no-self]：`enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/[id]/__tests__/route.test.ts::self approve denied`
- **FR-5**：WHEN 收件箱拉到企业 pending 单，THEN 按钮出现，展开后能看到工具、参数摘要和过期时间，批准人能点批准或拒绝。
  - AC-5.1 [inbox-list]：`desktop/src/components/ApprovalInbox.enterprise.test.tsx::shows enterprise pending ticket`
  - AC-5.2 [inbox-detail]：`desktop/src/components/ApprovalInbox.enterprise.test.tsx::expands digest and expiry`
  - AC-5.3 [inbox-decide]：`desktop/src/components/ApprovalInbox.enterprise.test.tsx::posts reject decision`
  - AC-5.4 [inbox-readonly]：`desktop/src/components/ApprovalInbox.enterprise.test.tsx::hides decide buttons without approve right`
  - AC-5.5 [no-token-ui]：`desktop/src/components/ApprovalInbox.enterprise.test.tsx::fetch headers omit enterprise pat`，断言 fetch 头不含 `agx-pat-`
- **FR-6**：WHEN 实机用申请人 PAT 经网关调用受 `require_approval` 约束的工具，THEN 产生 pending 单；批准人在桌面拒绝后，申请人再次调用收到拒绝结果；再开一张并在桌面批准后，相同参数重试返回工具结果。
  - AC-6.1 [live-reject]：`manual:docs/verification/2027-01-02-production-hardening/prod-02-desktop-approval.md` 拒绝步骤，界面截图加调用方错误正文
  - AC-6.2 [live-approve]：`manual:docs/verification/2027-01-02-production-hardening/prod-02-desktop-approval.md` 批准步骤，界面截图加调用方成功正文
- **NFR-1**：界面文案不出现内部路径、环境变量名、PAT 原文。
- **NFR-2**：渲染进程请求只带 `x-agx-desktop-token`。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | list-own | REQ | T-3 | tests/test_enterprise_approval_routes.py::test_list_returns_visible_tickets_without_pat | 200 且正文无 PAT |
| AC-1.2 | list-scope | REQ | T-2 | enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/__tests__/route.test.ts::hides others tickets from employee | 员工看不到他人 pending |
| AC-1.3 | list-approver | REQ | T-2 | enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/__tests__/route.test.ts::approver sees others pending tickets | 批准人看得到他人 pending |
| AC-1.4 | store-filter | REQ | T-1 | enterprise/apps/admin-console/src/lib/__tests__/approval-tickets-desktop-filter.test.ts::filters tickets for desktop user | 员工过滤后不含他人 pending，批准人过滤后含他人 pending |
| AC-2.1 | internal-auth | REQ | T-2 | enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/__tests__/route.test.ts::rejects missing internal token | 401 |
| AC-2.2 | pat-scope | REQ | T-2 | enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/__tests__/route.test.ts::rejects pat without desktop managed | 403 |
| AC-3.1 | decide-approve | REQ | T-2 | enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/__tests__/route.test.ts::approve records desktop user | approverId 为 PAT 用户 |
| AC-3.2 | decide-reject | REQ | T-3 | tests/test_enterprise_approval_routes.py::test_decide_forwards_reject | 转发 decision=reject |
| AC-3.3 | no-approve-scope | REQ | T-2 | enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/[id]/__tests__/route.test.ts::employee cannot decide | 403 |
| AC-4.1 | no-self | REQ | T-2 | enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/[id]/__tests__/route.test.ts::self approve denied | 409 |
| AC-5.1 | inbox-list | REQ | T-4 | desktop/src/components/ApprovalInbox.enterprise.test.tsx::shows enterprise pending ticket | 出现工具名 |
| AC-5.2 | inbox-detail | REQ | T-4 | desktop/src/components/ApprovalInbox.enterprise.test.tsx::expands digest and expiry | 可见摘要与过期时间 |
| AC-5.3 | inbox-decide | REQ | T-4 | desktop/src/components/ApprovalInbox.enterprise.test.tsx::posts reject decision | POST decision=reject |
| AC-5.4 | inbox-readonly | REQ | T-4 | desktop/src/components/ApprovalInbox.enterprise.test.tsx::hides decide buttons without approve right | 无批准按钮 |
| AC-5.5 | no-token-ui | REQ | T-4 | desktop/src/components/ApprovalInbox.enterprise.test.tsx::fetch headers omit enterprise pat | fetch 头无 agx-pat- |
| AC-6.1 | live-reject | REQ | T-5 | manual:docs/verification/2027-01-02-production-hardening/prod-02-desktop-approval.md | 界面拒绝后调用失败 |
| AC-6.2 | live-approve | REQ | T-5 | manual:docs/verification/2027-01-02-production-hardening/prod-02-desktop-approval.md | 界面批准后调用成功 |

## 7. 测试命令

先失败后实现。自动化：

```bash
cd /Users/damon/myWork/agx-prod2-desktop
/opt/miniconda3/bin/python -m pytest tests/test_enterprise_approval_routes.py --override-ini addopts= -q
cd desktop && npx vitest run src/components/ApprovalInbox.test.tsx src/components/ApprovalInbox.enterprise.test.tsx
cd ../enterprise && pnpm --filter @agenticx/app-admin-console test -- src/app/api/internal/desktop/approval-tickets src/lib/__tests__/approval-tickets-desktop-filter.test.ts
cd apps/gateway && go test ./internal/approval/... ./internal/mcphost/... ./internal/authz/... -count=1
```

实机（C-01 / C-03）：

1. 备份 `~/.agenticx/config.yaml`。软链主仓 `desktop/node_modules`；迁移前软链主仓 `enterprise/node_modules` 与 `enterprise/packages/db-schema/node_modules`。
2. 启动 `agw-prod-pg2`，映射 `15622`。`DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:15622/agenticx` 后执行 migrate 与 seed。
3. 插入申请人员工用户（无 `policy:publish`）及其 PAT（`workspace:chat`、`desktop:managed`、`mcp:*`）。给种子超管另发一张含 `desktop:managed` 的 PAT，供桌面登录。明文只放 `/tmp/agx-prod02-secrets/`。
4. 插入已发布规则：`subject_kind=all`，`resource_type=tool`，`resource_value=demo/echo`，`effect=require_approval`，`allow_self_approve=false`，`status=published`。
5. 启动管理台，端口自选但写入记录；设置同一 `GATEWAY_INTERNAL_TOKEN` 与 `DATABASE_URL`。
6. 启动网关，端口自选：`GATEWAY_MCP_HOSTING=on`，`GATEWAY_ACCESS_RULES_MODE=enforce`，`GATEWAY_REMOTE_ACCESS_RULES_URL=http://127.0.0.1:<admin>/api/internal/access-rules-snapshot`，`DATABASE_URL` 指向 15622。
7. 启动本 worktree 的 `agx serve` 与桌面开发版。配置写入批准人 PAT、`enterprise.admin_url`、`enterprise.enabled=true`。
8. 申请人 PAT 调用 `demo/echo`，确认开单。
9. 计算机控制打开 Near 收件箱，点开详情，截图后点拒绝。申请人再次调用，记录拒绝结果。
10. 申请人再次调用产生新单。界面点批准。申请人带 `X-Agenticx-Approval-Ticket` 以相同参数重试，记录成功结果。
11. 截图存 `docs/verification/2027-01-02-production-hardening/prod-02-evidence/`，检查无令牌明文。
12. 停进程，删容器，删软链，还原 config.yaml。

GUI 做不到的步骤如实写入记录，不得用接口冒充界面通过。

### 7.1 完成判定

- 判定命令：`cd /Users/damon/myWork/agx-prod2-desktop && /opt/miniconda3/bin/python -m pytest tests/test_enterprise_approval_routes.py --override-ini addopts= -q && cd desktop && npx vitest run src/components/ApprovalInbox.test.tsx src/components/ApprovalInbox.enterprise.test.tsx && cd ../enterprise && pnpm --filter @agenticx/app-admin-console test -- src/app/api/internal/desktop/approval-tickets src/lib/__tests__/approval-tickets-desktop-filter.test.ts && cd apps/gateway && go test ./internal/approval/... ./internal/mcphost/... ./internal/authz/... -count=1`

## 8. 回滚方式

回退本包提交。将 `demo/echo` 规则改回 allow 或 deny 并重新发布。`GATEWAY_ACCESS_RULES_MODE=off` 可关闭访问规则。桌面未登录企业账号时企业分区不出现。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/components/ApprovalInbox.tsx
desktop/src/components/ApprovalInbox.test.tsx
desktop/src/components/ApprovalInbox.enterprise.test.tsx
desktop/locales/zh/sidebar.json
desktop/locales/en/sidebar.json
agenticx/studio/enterprise_approval_routes.py
agenticx/studio/enterprise_worker_routes.py
tests/test_enterprise_approval_routes.py
enterprise/apps/admin-console/src/lib/approval-tickets-store.ts
enterprise/apps/admin-console/src/lib/desktop-approval-auth.ts
enterprise/apps/admin-console/src/lib/__tests__/approval-tickets-desktop-filter.test.ts
enterprise/apps/admin-console/src/app/api/internal/desktop/approval-tickets/**
docs/verification/2027-01-02-production-hardening/**
.cursor/plans/pending/2027-01-01-prod-02-desktop-approval.plan.md
.cursor/plans/2027-01-01-prod-02-desktop-approval.plan.md
```

- 不得碰的文件或函数：`desktop/**` 中除上列文件外的个人模式审批实现；`agenticx/runtime/parked_approvals.py`；`enterprise/apps/web-portal/**`；`enterprise/apps/gateway/**`；`enterprise/packages/db-schema/**`；`decideApprovalTicket` 的状态判断与自批判断；`ApprovalInbox.tsx` 里 parked 与 managed 的决定函数语义。
- 清单以外的改动一律先问用户。
