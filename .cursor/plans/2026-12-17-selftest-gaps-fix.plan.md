# 自测缺口修复（序号1/7/11/12 代码补齐 + 序号13 沙箱评估）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1（本计划由当前会话直接实施，跨栈但落点已收敛）

## 背景与证据链

《投标前自测执行清单》14 用例代码核查 + 本机 `agx serve` 实跑后，结论为部分通过 7（序号1/3/4/6/7/11/12）、不通过 1（序号13）。用户 2026-12-17 确认：真缺口排修复，序号1/7/11/12 代码补齐，序号13 单独立项评估。本计划只覆盖这 5 项；序号3/4/6 属待实测/弱保障，不在本计划代码范围（见 Out of scope）。

关键代码事实（2026-12-17 实读）：

- 序号7：企业项目存 PG 表 `enterprise_projects`（已有 `archived_at` 列），portal 与桌面端同走 `enterprise/apps/web-portal/src/lib/collab-room/sql-store.ts` 的 `SqlCollabRoomStore`；现有接口只有 `createProject/listProjects/getProject/addProjectMember`（`collab-room/index.ts:132-160`、`types.ts:153-170`），路由只有 GET（`src/app/api/projects/[projectId]/route.ts`、desktop 同名路由）。门禁先例：`addProjectMember` 用 `requireActiveMember(main_room_id)` 且要求 owner/admin（`sql-store.ts:1203-1216`）。
- 序号12：web-portal `src/lib/session.ts:65-99` 的 `hydrateFromDatabase` 已每请求回源 PG 并以 live scopes/dept 覆盖 JWT context，disabled/locked 立即拒绝；但 `getSessionAuthFromCookies` 返回的转发 Bearer 仍是原始 access token（`session.ts:130-139`），Go 网关按 JWT claims 判权，角色回收后旧 scopes 在 token TTL（3600s，`auth-runtime.ts:67-72`）内仍有效。`refreshTokens` 已有按 live user 重签模式可复用（`auth-runtime.ts:544-587`）。
- 序号11：网关飞书连接器为声明式定义 `enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json`（client_credentials 租户 token，动作：wiki 搜索/文档读取/邮件列表/日历/发消息），通用 HTTP action 执行器驱动，假上游测试齐备（`internal/mcphost/backend_connector_feishu_test.go`）。缺：群聊历史读取动作、文档元信息（标题/revision，引用溯源用）、用户 OAuth（框架仅 remote-MCP backend 支持 authorization_code + refresh token，见 `backend_remote_mcp.go:345-350`；connector 定义切 grant 会破坏存量租户连接，且真实租户不可在本机验证）。
- 序号1：桌面端已有企业模式通道（`desktop/src` 企业登录/bootstrap 消费、`/api/desktop/bootstrap` 同源下发 identity/models/policy、collab projects 同走 PG store）。剩余差距是本地模式（`agx serve` + `~/.agenticx`）与企业模式会话/配置双轨、额度仅下发 tokenLimits 策略无统一用量展示、无原生移动端——属架构决策项，本计划只做分阶段方案，不写冒充式代码。
- 序号13：`agenticx/runtime/command_sandbox.py` 为命令/会话级沙箱，无任务级标识、结束销毁调度与就绪时延埋点；企业网关无任务沙箱。本计划只产出评估（现状/差距/目标/候选路径/验证口径），不实施。

## 子规划 → 推荐模型

| 子项 | 推荐模型 | 理由 |
|---|---|---|
| FR-7 项目重命名/删除 | Muse Ember 1.1 | 落点收敛、单 store 双路由 |
| FR-12 会话 Bearer 重签 | Muse Ember 1.1 | 鉴权链路需精确无副作用 |
| FR-11 飞书动作扩展 | Muse Ember 1.1 | Go 网关定义+假上游测试同包邻接 |
| FR-1/FR-13 评估 | Muse Ember 1.1 | 路线与差距分析，无代码 |

## In scope / Out of scope

- In：FR-7 完整落地；FR-12 portal 会话转发链路即时生效；FR-11 新增两个只读动作 + 假上游测试；FR-1 分阶段方案；FR-13 评估结论（写在本文件 FR-13 节，可单独拆立项）。
- Out：序号3/4/6 的 GUI/云端实测；移动端原生 App；飞书用户 OAuth 完整流程与真实租户联调；网关直连 Bearer 的 token_version 强校验（二期，见 FR-12 注）；沙箱任务级实现；desktop 本地模式与企业模式的会话迁移实现。
- 红线：`desktop/` 与 `enterprise/` 作用域隔离，逐 FR 单独提交；不触碰 `examples/agenticx-for-finance/FinnewsHunter` 子模块与无关已修改文件（`pyproject.toml`）。

## FR-7 企业项目重命名与删除（序号7 细项3）

落点：

1. `enterprise/apps/web-portal/src/lib/collab-room/types.ts`：`CollabRoomStore` 接口在 `addProjectMember` 后新增：
   - `renameProject(ctx, projectId, input: { name: string }): Promise<CollabProject>`
   - `deleteProject(ctx, projectId): Promise<void>`（软归档语义，名字保持 delete 便于路由层理解）
2. `sql-store.ts`：
   - `loadProject`（:893）与 `listProjects`（:1136）的 SQL 增加 `p.archived_at is null`（PG/MySQL 同用模板字符串 + `this.p` 占位符风格照抄现有）。
   - `renameProject`：name trim、空→BadRequest、长度> `PROJECT_NAME_MAX`(32)→BadRequest（与 createProject:1030 同口径）；`loadProject` 为空→NotFound；无 main_room_id→BadRequest；`requireActiveMember(main_room_id)` 角色须 owner/admin（照抄 addProjectMember:1211-1214）；事务内 `update enterprise_projects set name, updated_at` + `update enterprise_collab_rooms set title=name, updated_at`（主房间 id=main_room_id，列名照 insertRoom :346 的 title）；回读 loadProject(tx) 返回。
   - `deleteProject`：权限 owner-only——有 main_room_id 走 `requireActiveMember` 要求 role=owner，无 main_room_id 时要求 `project.owner_user_id === ctx.userId`；事务内 `update enterprise_projects set archived_at=now, updated_at=now where id/tenant 且 archived_at is null`。
3. `collab-room/index.ts`：导出 `renameProject`、`deleteProject` 委托函数（与 :154 addProjectMember 同形）。
4. 路由（两处同形）：
   - `src/app/api/projects/[projectId]/route.ts` 新增 `PATCH`（body `{name}` 非空字符串校验→400）与 `DELETE`，鉴权与现有 GET 相同（cookie session + mustChangePassword）。
   - `src/app/api/desktop/projects/[projectId]/route.ts` 新增 `PATCH`/`DELETE`，鉴权 `resolveDesktopIdentity`，成功后 `recordCollabAudit` 写 `project.rename`/`project.delete`（照抄 desktop projects POST :101-109 的 audit 形状；portal 侧路由暂不加 audit，与其 GET-only 先例一致）。
5. 错误映射复用 `collabRoomErrorResponse`/`desktopRoomErrorResponse`（NotFound/Forbidden/BadRequest 已有）。

AC-7：`sql-store.test.ts` 新增用例（需先看内存 client 的 SQL 分发方式，新增 update 语句按其模式补齐）：owner 改名成功且主房间 title 同步；member 改名 Forbidden；admin 改名成功；非 owner（admin）删除 Forbidden；owner 删除后 `listProjects` 不含、`getProject` NotFound；跨租户改名/删除 NotFound；空名/超长 BadRequest。路由层有现成 route 测试模式则补 mixed：PATCH 无鉴权 401、无 sessionm mustChange 40302。

验收命令：`pnpm -C enterprise --filter web-portal exec vitest run src/lib/collab-room/sql-store.test.ts`（以仓内实际脚本为准）+ web-portal typecheck。

## FR-12 角色回收后转发 Bearer 即时重签（序号12 细项1/3 的 portal 链路）

落点：

1. `enterprise/apps/web-portal/src/lib/auth-runtime.ts`：新增导出 `signAccessTokenForContext(context: AuthContext): Promise<{ accessToken: string; expiresInSeconds: number }>`，内部 `getRuntime()` 后调 `runtime.jwtService.signAccessToken(context)`（与 refreshTokens:568 同调用）。
2. `enterprise/apps/web-portal/src/lib/session.ts`：
   - 新增纯函数 `accessTokenStale(jwtCtx, hydratedCtx): boolean`——scopes 集合不等（无序比较）、deptId 不等、mustChangePassword 不等任一为 true（导出以便测试）。
   - access token 命中路径：hydrate 后若 stale → `signAccessTokenForContext(hydrated)` 重签，`persistAuthCookies(cookieStore, newAccess, refreshToken ?? "", expiresInSeconds)` 写回（refresh cookie 保持原值；若原无 refresh 则只 set access——注意 persistAuthCookies 会把空串写成 refresh cookie，需小改：仅当 refreshToken 非空时写 refresh），返回新 bearer。非 stale 保持现行为不变。
   - DB 不可用时 hydrate 返回 JWT context 本身→不 stale→行为不变（与现有 fallback 语义一致）。
3. admin-console：`admin-session.ts` 的 cookie 不含 scopes，路由判权走 admin-auth 回源（登录时 `authenticateAdminConsoleUser` 已回源，`admin-pg-auth.ts:10-20`）；本计划不动 admin-console，仅在验证节确认其判权回源后记录结论。若发现 admin 路由按 cookie scopes 判权则另开 FR（本计划先核实再定）。

AC-12：`session` 纯函数单测（scopes 乱序相等不重签、增删 scope 重签、dept 变化重签）；既有 session/auth 相关测试全绿；手动链路验证（起 infra+portal，登录→管理员收回 scope→再次请求转发网关的 bearer scopes 为新值）若环境允许则实测并记录，否则注明未实测。

注（二期）：直连 Bearer 客户端（非 cookie 会话）仍有 ≤3600s 窗口；根治需 JWT 加 `authz_version` claim + users 表版本列 + 网关校验，本计划仅记录，不实施。

## FR-11 飞书连接器新增只读动作（序号11 细项1/2 的可编码部分）

落点：`enterprise/apps/gateway/internal/connectorstore/definitions/feishu.json` 新增两动作（照抄现有 read_document/list_mail_messages 形状）：

1. `feishu.list_chat_messages`：`GET /im/v1/chats/{chat_id}/messages`，requiredScopes `["feishu.im.history.read"]`（本地命名风格与既有 `feishu.im.send` 对齐），inputs：`chat_id`（path)、`container_id`、`container_id_type`、`sort_type`、`start_time`、`end_time`、`page_size`、`page_token`（均 query 透传；真实飞书参数必备性本机无法验证，透传设计保证可调）。
2. `feishu.get_document_meta`：`GET /docx/v1/documents/{document_id}`（不带 lang），requiredScopes `["feishu.docs.read"]`（与 read_document 共用 scope），用途：引用溯源时取 title/revision_id。
3. 描述文案：更新 connector `description`（现枚举五类操作→补“群聊历史读取、文档元信息”）；`feishu.send_message` 的人工授权提示保持不动。

测试：`backend_connector_feishu_test.go` 扩展假上游两条新路径与只读连接 scope 列表（`feishuReadConns` GrantedScopes 增加 `feishu.im.history.read`），用例：list_chat_messages 成功透传、未授予 history scope 时门控拒绝；get_document_meta 成功返回 title；既有五类用例不回归。命令：`go test ./internal/mcphost/ -run Feishu`（gateway 目录）。

Out（记录待办）：用户 OAuth 连接类型（authorization_code + per-user refresh token 存储 + 管理台授权流 + 真实租户联调）、邮件正文读取（现仅列表）、来源引用字段结构化（框架层 response 透传，上层 agent 引用规范二期）。

## FR-1 多端一致性分阶段方案（本轮不写代码）

现状：企业模式通道已通（bootstrap 同源：identity/models/capabilities/tokenLimits；projects 同走 PG collab store；桌面端有企业登录与 collab 项目 UI）。差距：① Near 本地模式会话/配置（`~/.agenticx`）与企业模式（PG）双轨，同账号两端看到的会话不一致；② 额度只有 per-session tokenLimits 策略，无账号级用量/remaining 的统一展示三端同源；③ 无原生移动端（口径上只作评分参考）。

分阶段：P1 企业模式下桌面会话全面走 PG（chat sessions 与 portal 同源）并明确本地模式为离线/个人空间；P2 bootstrap 增加账号用量摘要（used/remaining，与 portal 展示同源 ledger）；P3 移动端 H5 门户或明确不支持并在测试说明中注明。每阶段单独立项，本计划不预估工时冒充承诺。

## FR-13 动态沙箱评估（单独立项输入）

现状：`agenticx/runtime/command_sandbox.py` 为命令/会话级隔离（工作区作用域），无 per-task 沙箱标识、无结束销毁调度、无就绪时延埋点，egress 默认 inherit；企业网关只代理模型与连接器动作，无任务执行沙箱；managed host（`agenticx/managed/host/tasks.py`）为另一套宿主任务模型，与用例预期的“每任务独立远程沙箱”不是同一物。

差距对预期 4 细项：独立沙箱_+标识（无）、跨任务/跨用户隔离（仅本地文件系统层面部分成立）、结束销毁（无）、30 次 P95≤1s/P99≤2s（不可测，无埋点）。

候选路径（评估不拍板）：A 网关侧任务沙箱服务（容器 per-task，标准最全，工程量最大）；B 复用 managed host 任务模型补标识/销毁/埋点；C 桌面 worker claim 链路（已有 `/api/desktop/worker/tasks/*`）节点本地容器化。无论哪条，先补：sandbox_id 透传到任务记录、创建/就绪时间戳打点、结束销毁钩子三件套，再谈隔离强度。立项前需确认：部署形态（云端集中 vs 客户私有网络）、并发量级、是否允许容器运行时。

## 验证与回填

1. 每 FR 独立跑关联测试 + typecheck（enterprise 前端）/ `go test`（gateway），失败先与基线对照（既有失败不归因本计划）。
2. 全部完成后回填飞书《14个必测用例》M 列序号7/12/11 三行结论（1/13 只更新为方案/评估状态说明），J 列同步等级，逐格回读校验计数。
3. 提交按 FR 拆分，trailers：Plan-Id/Plan-File 指向本文件，Impl-Model 由实施会话记录（当前会话模型名由用户确认后填入），Made-with: Damon Li。
