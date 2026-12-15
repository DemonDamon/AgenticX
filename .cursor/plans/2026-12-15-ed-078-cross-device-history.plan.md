# ed-078-cross-device-history

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。2026-12-15 二审退修：已核实桌面创建写入路径确将当前租户与创建人落库、事件落入同一仓储表；响应面改为两条计划共用的服务端白名单 DTO，禁止向普通用户直返管理员 DTO 与原始事件流。

---

## 1. Goal

同一企业账号在桌面发起托管云任务后，电脑网页与手机网页（同一门户）能找到并打开同一会话、读到同一历史事件序列，且模型、能力与额度配置与桌面端回显一致。

## 2. 根因与证据

对应主规划 G-03（子规划清单 ED-078 内容「桌面发起、网页与手机网页复核同一任务」）；网页线复核 `../wave0/04-review.md`（优先于同目录 `04.md` 原判断）第 6 行定调：同一企业账号在桌面发起云任务，电脑网页与手机网页分别核对同一会话、历史和配置，再比较额度及配置变更后的回显；比对任务、会话标识或映射，不预设必须迁到同一物理库，先验证桌面与门户是否存在真实断点。串行顺序（主规划 W1b）：ED-079（W1a 普通网页多轮历史，已过规划门并在 04 树实施）→ **ED-078（本条）** → ED-081（任务实时进度，依赖本条的门户托管会话视图）。静态考证结论：断点真实存在且可定位——桌面托管会话与门户普通会话是两套存储、两套标识，门户侧没有任何面向终端用户的托管会话入口；配置回显已有同源读取器，但桌面仅在启动就绪/登录完成/手动 IPC 时同步，无实时推送。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 桌面托管会话经独立 MA 运行时创建，请求体固定 `source: "desktop"`，端点需企业开关加 `agx-pat-` 令牌 | `desktop/electron/ma-session-client.ts` 的 `resolveMaEndpoint`、`buildCreateSessionBody` | 30、54 |
| 桌面事件历史与实时流走 MA 运行时 `/ma/v1/sessions/:id/events` 与 `/events/stream`，带断线退避与空闲超时 | `desktop/electron/ma-session-client.ts` 的 `MaStreamRegistry.pump`（流 URL 与 `Last-Event-ID` 续传）；`desktop/electron/main.ts` 的 `ma-create-session`、`ma-list-events` IPC 处理器 | 170、219；9042、8983 |
| 桌面 PAT 身份解析为与门户 Cookie 同一用户键：验 PAT 后取 `tenantId`、`userId`、`deptId`，同账号映射的锚点即此二键 | `enterprise/apps/web-portal/src/lib/desktop-auth.ts` 的 `resolveDesktopIdentity` | 26 |
| 托管会话与事件落独立表（仅运行时写入，iam-core 只读），与门户普通会话表 `chat_sessions` 分属两套标识空间 | `enterprise/packages/db-schema/src/schema/ma-sessions.ts` 的 `maSessions`、`maSessionEvents` | 7、38 |
| iam-core 已有双数据库只读仓储：按租户列会话（支持 `userId` 过滤）、按租户取详情、按 `afterSeq` 增量列事件；事件列表在满页时才给出下一游标，未满即表示已到底 | `enterprise/packages/iam-core/src/repos/ma-sessions-read.ts` 的 `listMaSessions`、`getMaSession`、`listMaSessionEvents`（游标规则见其 `nextAfterSeq` 计算段） | 259、298、312、337 |
| 桌面创建的写入路径确有落库证据：PAT 内省要求租户与用户非空，服务建会话时把当前租户与创建人写进会话记录，桌面 PAT 仅能读本人记录 | `enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py` 的 PAT 内省段（非空校验）；`agenticx/managed/host/service.py` 的 `create_session`（记录构造）；`enterprise/apps/agent-runtime/ma_agent_runtime/desktop_access.py` 的桌面访问中间件本人校验 | 376 至 385；231、235；157 至 161 |
| 事件写入与上述读取同表：运行时事件存储直接插入 `ma_session_events` 并按租户加会话加序号读取，生产表由同一套迁移创建，与 iam-core 读取的表为同一逻辑表（同库部署假设须现场反证，见 5.4） | `enterprise/apps/agent-runtime/ma_agent_runtime/pg_event_store.py` 的 `create_session`、`append_events`、`list_events`；`enterprise/apps/agent-runtime/ma_agent_runtime/tables.py` 的表定义与模块说明 | 151 至 157；339、362 至 368；文件头 |
| 上述只读仓储目前仅供管理员后台使用（管理员作用域守卫），门户终端用户侧无任何托管会话路由 | `enterprise/apps/admin-console/src/app/api/admin/ma-sessions/route.ts` 的 `GET` 与同目录 `[sessionId]/events/route.ts` 的 `GET`；门户 `src/app/api/` 下无 ma 会话路由（已核对）；门户历史面板只展示普通聊天会话 | 路由 13、事件路由 12；`enterprise/apps/web-portal/src/components/WorkspaceShell.tsx` HistorySessionsPanel 挂载 728 |
| 配置同源读取已成立：桌面 bootstrap 与门户共用同一模型/能力读取器，额度按 JWT 租户加用户下发且忽略客户端传入身份 | `enterprise/apps/web-portal/src/app/api/desktop/bootstrap/route.ts` 的 `GET`（`listAvailableModelsForUser`、`listAvailableCapabilitiesForUser`、`loadDesktopManagedPolicy`）；`enterprise/apps/web-portal/src/app/api/workspace/quota/summary/route.ts` 的 `GET` | bootstrap 23；quota 7 |
| 桌面配置回显只在三个时点同步：Studio 就绪通知、登录轮询成功、手动 IPC；同步失败仅告警并保留本机既有配置，无周期推送 | `desktop/electron/main.ts` 的 `scheduleEnterpriseCapabilitySync` 与三处调用点 | 2398；2354、8154、9314 |
| 手机网页形态已定：同一门户的响应式布局与抽屉，非原生移动端；原生 `mobile/` 接口与门户不同源，不在本条范围 | `enterprise/apps/web-portal/src/components/WorkspaceShell.tsx` 窄屏抽屉（复核文件第 4 行引用 393-402）；复核文件第 5 行对原生客户端的处置 | 393 附近 |

结论：最小产品方案分两个阶段，且两阶段的证据性质必须分开。离线可证阶段（可先行开发）：在无真实环境时即可用组件/业务路径测试先红后绿——门户无托管路由与入口为当前红点，新增本人限定只读路由（全部经服务端白名单 DTO 映射）、转录视图与离线断言构成绿点；写入路径代码（上表）已证实桌面创建确会落租户与创建人、事件确落同一仓储表，故离线开发不取决于现场结果。现场复验阶段（上线门槛，缺一不通过）：同账号三端核对须实际证明「桌面 PAT 用户 == 门户 Cookie 用户 == 记录中的创建人」且两服务同读一库；未经此核对的身份关联一律不认可，核对不成立时不展示该会话、不回退租户全量列表、整条记 `blocked`。第二段在离线绿后实施上述门户面；不做物理合库、不做门户内续聊写入、不改桌面端。配置回显只做同源核对与桌面重同步验证；若回显缺口落在桌面同步策略，需另立 WT03 授权计划，不在本条顺手改。物理合并 `chat_sessions` 与 `ma_sessions`、门户内向托管会话续发消息，均属重大架构变化，标为待授权项（见第 3 节 Out of scope），未经授权不得实施。

## 3. In scope / Out of scope

### In scope

- 门户只读托管会话三条新路由（Cookie 身份限定本人，响应全部经服务端白名单 DTO 映射，禁止直返仓储原始对象）：列表 `GET /api/ma-sessions`、详情 `GET /api/ma-sessions/:sessionId`、事件 `GET /api/ma-sessions/:sessionId/events`（见 5.1）。
- 共用服务端白名单 DTO 映射文件 `enterprise/apps/web-portal/src/lib/ma-public-dto.ts`（新增）：两条计划共用，ED-081 的流路由只读引用同一映射（见 5.1 的 DTO 定义）。
- 门户只读转录映射纯函数与视图组件：把服务端 DTO 行分组为可读行（用户/助手文本与工具摘要行），无状态变更（见 5.2）。
- `WorkspaceShell` 历史区新增托管任务入口：电脑与手机网页共用同一组件与同一数据（见 5.2）。
- 配置回显核对用例：同账号下门户额度/模型读数与桌面 bootstrap 读数同源一致，管理员侧变更后桌面重同步回显（见 5.3）；无代码改动则只留用例与现场证据。
- 路由与映射的离线单元测试（三文件，见 5.5），以及同账号三端现场核对证据（C-02，同 5.4）。

### Out of scope

- 物理合库：不合并 `chat_sessions` 与 `ma_sessions` 两套表、不做数据迁移、不改两套标识空间（重大架构变化，待授权另立计划）。
- 门户内续聊托管会话：不向 MA 会话发消息、不做审批交互（待授权；续聊语义以 ED-079 的普通会话为准，实时进度归 ED-081）。
- 桌面端代码改动：桌面仅作发起方与回显核对端；同步策略问题不在本条修（归 WT03，待授权另立）。
- 原生移动端（`mobile/` 目录）、手机网页独立形态设计、单点登录与飞书免登验证（归 ED-073 联验）、关页推送（归 ED-074）。
- 额度统一口径改造（用户级额度与桌面 `tokenLimits` 的字段级统一归 ED-026）；本条只核对同源变更两端可见，不定义新口径。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不以替身冒充实测（现场三端核对缺一端即 `blocked`）、不预建原生应用。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），字段原样照抄：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-078`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。无服务接口、无开关，退回前一已验版本（本条为记录文件本身，不新增业务开关）。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。本条按此执行：`account_ref` 为同一企业账号的脱敏别名，`session_ref` 为桌面创建的托管会话标识的脱敏别名（映射表只存在于本地证据文件，不回写线上数据），`task_ref` 与 `kernel` 沿用同一映射填写，三端看到的均为同一 `session_ref` 指向的事件序列；既有接口字段零改动，新增的三条只读路由为缺口修复面（新端点，不改既有字段与语义）。
- 本条 `passed` 还须满足：C-02 的 `task.json` 位于本条 C-01 记录同目录规则下的当前完整提交 SHA 目录（`.rdflow/local/enterprise-delivery/ED-078/<SHA>/`）、`terminal_state` 已落终态、现场证据非空且含 5.4 规定的机检标记，并经独立验收人实际核对；离线单测全绿不等于 `passed`，缺三端任一端现场证据时上限 `blocked`。

共用白名单 DTO（两条计划的唯一响应面，定义于本条 5.1，ED-081 只读引用同一文件 `enterprise/apps/web-portal/src/lib/ma-public-dto.ts`）：禁止向普通用户直返管理员 `page.items`、详情对象或原始事件流。会话 DTO 只允许字段 `id`、`title`、`status`、`source`、`createdAt`、`updatedAt`、`lastSeq`；事件 DTO 行只允许 `seq`、`kind`（`user`/`assistant`/`tool`/`status`，流响应另行允许 `ignored` 控制帧）、`createdAt`、`text`（仅 user/assistant 行）、`toolUseId`（仅工具行，关联标识不含载荷）、`toolName`、`toolStatus`、`resultSummary`（仅工具结果行，服务端生成的纯文本摘要、截断至 200 字）。明文禁止进入 DTO 的内容：内部思考（`agent.thinking` 一律不映射为行）、原始工具输入参数、原始工具输出全文（只允许上述摘要）、配置类字段（模型/策略/额度等一律不在会话与事件 DTO 内）、内部元数据（租户标识、创建人标识、环境标识、保险库与资源、用量与遥测、原始载荷与线程标识）。事件游标恒按原始事件序号推进：仓储满页时 `nextAfterSeq` 取原始末行序号，即使该页无任何可公开行也不得停滞或丢弃后续页。

复用的既有取值（原样）：门户错误码沿用 `40101` 未登录、`40401` 不存在、`50001` 服务端错误（文案不回显内部细节）；分页参数沿用管理员先例的 `after_seq`（非负整数十进制）与 `limit`（1..500，默认 500）、列表游标 `before_id`/`nextBeforeId`；托管会话状态字段沿用仓储原名 `status`、`source`，不另造状态枚举。

## 5. 改动清单

### 5.0 串行位置

ED-079（普通会话真实持久化，前置）→ ED-078（本条：托管会话跨端可见与配置回显）→ ED-081（托管任务实时进度）。本条实施启动条件：ED-079 已合入当前基线（以实施时仓库实际合入状态为准，合入前不得据 04 树未提交文件起草或实施本条代码）。

### 5.1 门户只读托管会话路由（新增三文件）

- 位置：`enterprise/apps/web-portal/src/app/api/ma-sessions/route.ts`、`enterprise/apps/web-portal/src/app/api/ma-sessions/[sessionId]/route.ts`、`enterprise/apps/web-portal/src/app/api/ma-sessions/[sessionId]/events/route.ts` 与白名单映射 `enterprise/apps/web-portal/src/lib/ma-public-dto.ts`（均新增）。
- 改之前：只有管理员后台的同名只读路由（管理员作用域 `audit:read:all`），门户终端用户无入口；门户历史列表只查 `chat_sessions`。
- 改之后：三条路由统一模式，四步顺序写死。第一步身份非空校验：以与额度路由相同的 Cookie 会话守卫取身份，未登录返回 `40101`；随后校验身份非空——`tenantId` 或 `userId` 去空白后为空即按未登录返回 `40101`，不以空租户或空用户发任何仓储查询。第二步本人限定查询：`userId` 强制取 Cookie 中的用户（忽略客户端传入的任何用户参数）。第三步白名单映射：所有响应都先经 `ma-public-dto.ts` 的服务端映射（字段清单见第 4 节共用白名单 DTO），列表与详情不得直返仓储原始对象，事件不得直返原始行。第四步游标推进：事件游标恒按仓储原始末行序号计算（仓储满页时 `nextAfterSeq` 为原始末行序号），本页即使无可公开行也照常推进，客户端拉满循环不得因空页丢失后续记录：

```ts
// route.ts（列表）
const session = await getSessionFromCookies();
if (!session) return chatHistoryUnauthorized(); // 复用 chat-history-http 同码助手
const page = await listMaSessions(session.tenantId, {
  userId: session.userId, // 强制本人，忽略 query 中的 userId/user_id
  beforeId: parsedBeforeId, limit: parsedLimit,
});
return NextResponse.json({ code: "00000", message: "ok",
  data: { items: page.items.map(toPublicMaSession), nextBeforeId: page.nextBeforeId } });
```

```ts
// [sessionId]/route.ts（详情）与 [sessionId]/events/route.ts（事件）
if (!ULID_RE.test(sessionId)) return chatHistoryNotFound();
const detail = await getMaSession(session.tenantId, sessionId);
if (!detail || detail.createdByUserId !== session.userId) return chatHistoryNotFound(); // 非本人按不存在处理
const page = await listMaSessionEvents(session.tenantId, sessionId,
  { afterSeq: parseAfterSeq(query), limit: parseLimit(query) }); // 解析规则照抄管理员先例
return NextResponse.json({ code: "00000", message: "ok", data: {
  items: page.items.map(toPublicMaEventRow), // 仅白名单行；思考/原始输入输出/内部元数据不进 DTO
  nextAfterSeq: page.nextAfterSeq,           // 原始序号游标，无公开行时仍推进
} });
```

为什么这样改：仓储层已按租户过滤且支持 `userId` 与 `afterSeq`，缺的只是终端用户入口；本人限定在路由层强制，避免门户端必须信任前端过滤。他人会话回 40401 而非 40301，与普通会话路由既有行为一致且不泄露存在性。禁止在此透传服务令牌或直连 MA 运行时——历史读走同库只读仓储，与管理员先例同路。详情路由同样只返回 `toPublicMaSession(detail)` 的白名单 DTO，不直返详情对象；事件映射中思考类与未知类型事件不产生行、原始工具输入与输出全文不进 DTO（结果只保留服务端截断摘要），但其序号仍计入游标推进（见第 4 节）。

### 5.2 转录映射与门户入口（新增映射与组件，修改 WorkspaceShell）

- 位置：新文件 `enterprise/apps/web-portal/src/lib/ma-transcript-map.ts` 与 `enterprise/apps/web-portal/src/components/MaSessionPeek.tsx`；修改 `enterprise/apps/web-portal/src/components/WorkspaceShell.tsx` 的历史区（`HistorySessionsPanel` 挂载点 728 行附近）。
- 改之前：门户无事件转录映射，历史面板只有普通会话。
- 改之后：客户端映射只消费服务端 DTO 行（5.1 已过滤内部字段），纯函数 `mapMaPublicRowsToDisplay(rows: MaPublicEventRow[]): MaTranscriptRow[]` 按 `seq` 升序分组：`user`/`assistant` 行原样展示文本，`tool` 行按 `toolUseId` 把调用行与结果行合并为同一行（显示名称、最终状态与截断摘要，跨分页到达的结果行靠同一标识归并，不靠相邻位置猜测），`status` 行原样展示状态文本；DTO 之外的任何字段都不在客户端出现，本函数不接触原始事件载荷。`WorkspaceShell` 历史区新增「托管任务」分段：拉取 5.1 列表渲染标题与状态，点击以 `MaSessionPeek` 只读打开（内部循环拉事件分页：只要响应 `nextAfterSeq` 非空就续拉下一页并拼接 DTO 行，空公开页不得提前停止，直至游标为空才认为齐全；全量按 `toolUseId` 分配合并后展示，不提供输入框与发送按钮），窄屏与宽屏共用同一组件与同一数据请求，状态样式沿用既有历史列表层级，不新增移动端专用分支。若本人列表为空（写入路径未记录创建人或同库假设不成立）则分段显示空态，禁止回退为租户全量列表冒充可见。

```ts
// ma-transcript-map.ts 骨架（输入已是服务端 DTO 行，见第 4 节白名单）
export function mapMaPublicRowsToDisplay(rows) {
  const display = []; const openTools = new Map();
  for (const r of [...rows].sort((a, b) => a.seq - b.seq)) {
    if (r.kind === "tool" && r.toolStatus !== "done" && r.toolStatus !== "error") {
      const line = { kind: "tool", seq: r.seq, toolUseId: r.toolUseId, name: r.toolName, status: "running" };
      openTools.set(r.toolUseId, line); display.push(line);
    } else if (r.kind === "tool") {
      const line = openTools.get(r.toolUseId);
      if (line) { line.status = r.toolStatus; line.resultSummary = r.resultSummary; }
      else display.push({ kind: "tool", seq: r.seq, toolUseId: r.toolUseId, name: r.toolName, status: r.toolStatus, resultSummary: r.resultSummary });
    } else if (r.kind === "user" || r.kind === "assistant" || r.kind === "status") {
      display.push({ kind: r.kind, seq: r.seq, text: r.text });
    }
    // kind 为 ignored 的行只推进序号，不产生展示行
  }
  return display;
}
```

### 5.3 配置回显核对（无预期代码改动）

- 位置：核对面为既有路由 `enterprise/apps/web-portal/src/app/api/desktop/bootstrap/route.ts` 的 `GET` 与 `enterprise/apps/web-portal/src/app/api/workspace/quota/summary/route.ts` 的 `GET`，桌面侧为 `desktop/electron/main.ts` 的 `scheduleEnterpriseCapabilitySync`（2398 行）及其三处触发点。
- 改之前：模型与能力清单在 bootstrap 与门户侧同读同一批读取器（`listAvailableModelsForUser`、`listAvailableCapabilitiesForUser` 按用户/部门下发），额度在门户按 JWT 下发；桌面下发后落本机配置，变更后须等待再次同步（启动就绪、登录轮询成功或手动同步）才回显。
- 改之后：不改代码。现场与用例的判定口径定死：以同一账号比较两组读数——门户 Cookie 侧的额度摘要与模型清单、桌面 PAT 侧 bootstrap 的模型清单/能力清单/令牌预算策略。同一来源变更（管理员改模型分配或能力开关）后，门户立即读新值、桌面在下一次同步触发后读新值，两端在各自同步完成后读数一致即通过；若桌面任一同步触发点都未刷新或读数仍不一致，按 5.6 停工并把缺口归属记清（桌面同步策略属 WT03，本条不顺手改桌面代码），不得以「重启桌面即可」冒充常态回显通过。

### 5.4 C-02 现场对齐与断点复现（人工证据）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-078/<当前完整提交SHA>/`（含 `task.json`、`onsite-evidence.md` 与截图），不新增仓库文件。
- 改之前：无任何同账号三端同任务记录，桌面与门户断点未经实测确认（04.md 仅静态判断）。
- 改之后：按序执行并逐项留痕：先在基线代码上复现——桌面以企业账号新建托管会话发两轮，记录其会话标识（脱敏别名 `session_ref`）与事件序列号清单；电脑网页与手机网页分别登录同一账号，核对历史列表（预期复现缺失则记断点位置：列表接口、详情接口均无本人托管会话），并以 5.1 路由若已实施则逐端打开同一 `session_ref`、逐 seq 比对事件文本。身份关联核对是上线门槛而非形式步骤：须在管理员后台会话详情实际核对该行 `createdByUserId` 与门户 Cookie 登录用户为同一账号（证据只记一致性结论与尾号，不记原值），并以管理员路由能读到同一会话反证两服务同库假设；创建人为空、与 Cookie 用户不一致或同库不成立时记 `blocked` 并停工，门户保持空态展示，禁止以租户全量列表、放宽本人过滤或伪造行顶替。配置回显按 5.3 同账号比对额度与模型/能力读数，记变更前后两次读数与桌面同步触发方式。`task.json` 按 C-02 字段填写：`account_ref`/`session_ref`/`task_ref`/`kernel` 同一映射贯穿三端，`event_refs` 按发生顺序填三端各自观察到的事件引用（建议格式 `seq:<n>`，数组内容只填引用不填原文），`artifact_refs` 无产出时为空数组，`terminal_state` 取最终状态（无终态不得填成功类终态）。证据文件正文必须逐字包含机检标记 `ED-078` 与 `terminal_state` 各至少一次；独立验收人须实际打开三端记录与截图核对后方可在 C-01 留 `passed` 结论。

### 5.5 离线单元测试（新增两文件，修改一既有测试）

- 位置：新文件 `enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/routes.test.ts`、`enterprise/apps/web-portal/src/lib/__tests__/ma-transcript-map.test.ts`；修改既有 `enterprise/apps/web-portal/src/components/WorkspaceShell.modes.test.tsx` 增一用例。
- 改之前：门户无托管路由与映射，相关行为零覆盖（管理员路由测试不能替代终端用户本人过滤）。
- 改之后：本节是离线先行部分，实施顺序固定为先红后绿——先写路由测试并确认在无新路由时失败（路由不存在），再实施 5.1/5.2 至全绿；离线全绿只证明产品缺口修复成立，不证明身份关联，仍须过 5.4 现场门。路由测试以既有额度路由测试同款方式 mock Cookie 会话与 `@agenticx/iam-core` 三个只读函数，模拟存储层响应不连真实库，断言四组：本人过滤参数强制取 Cookie 身份且空租户/空用户时不发仓储查询；响应键集合是白名单 DTO 子集（无内部思考、原始工具输入输出、配置与元数据字段）；工具结果行只含截断摘要；事件分页在满页全为不可公开事件时公开行为空但 `nextAfterSeq` 仍推进到原始末行序号、下一页续拉不丢后续记录。映射（DTO 分组）测试为纯函数用例（含跨页工具配对、乱序行按 seq 排序、忽略行不展示）；组件用例断言历史区出现托管任务分段且点击打开只读视图、无发送入口。

### 5.6 失败即停工修订

- 位置：流程约束，无对应代码文件。
- 改之后：断点复现、配置回显或现场核对任一失败时立即停止并保留脱敏输出；缺口落在第 9 节范围外（桌面同步策略、物理合库、门户续聊）时，按本节停工门修订计划并取得授权后再实施，不得在本条范围内顺手改桌面代码或做数据迁移。未修订前，范围外的生产文件一律不得修改。

## 6. FR / NFR / AC

- **FR-1**：WHEN 同一账号已在桌面创建托管会话，THEN 门户列表接口只返回该账号本人创建的托管会话（本人过滤由服务端强制，客户端传入他人用户标识无效），他人会话详情与事件一律按不存在返回。
  - AC-1.1：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/routes.test.ts` 的列表用例 mock `listMaSessions`，断言调用参数含 Cookie 身份的 `tenantId` 与 `userId`、且构造请求携带他人 `userId` 时仍取 Cookie 身份；详情用例断言非本人会话返回 404 状态与 `40401`。
- **FR-2**：WHEN 门户打开同一托管会话的事件接口（`after_seq` 分页），THEN 两端按 seq 升序读到同一事件序列（类型与文本逐条一致），分页拼接无缺口、无重复。
  - AC-2.1：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/routes.test.ts` 的事件用例 mock `listMaSessionEvents`，断言连续两页以 `nextAfterSeq` 续拉后 seq 严格递增且无交叠，并断言非法 `after_seq`/`limit` 返回 40001。
  - AC-2.2：`enterprise/apps/web-portal/src/lib/__tests__/ma-transcript-map.test.ts` 的映射用例喂入乱序 DTO 行数组（结果行与调用行跨两页到达），断言产出行按 seq 排序、按 `toolUseId` 归并为一行且状态翻转为完成、忽略行不展示。
  - AC-2.3：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/routes.test.ts` 的分页用例令 mock 仓储第一页返回满页仅含不可公开类型事件、第二页返回一条用户行，断言第一页响应公开行为空而 `nextAfterSeq` 等于第一页原始末行序号、续拉第二页得到该用户行（无公开事件页不丢后续记录）；另设身份用例：Cookie 租户或用户为空白时断言返回 `40101` 且 mock 仓储零调用。
- **FR-3**：WHEN 电脑网页与手机网页以同一账号打开同一托管会话，THEN 两端显示同一列表条目与同一转录行序列（同一组件、同一接口、同一数据），无移动端专用分支或专用数据。
  - AC-3.1：`enterprise/apps/web-portal/src/components/WorkspaceShell.modes.test.tsx` 新增用例以宽/窄两种视口渲染，断言托管任务分段可见、点击条目后出现只读转录区且不存在会话输入框。
- **FR-4**：WHEN 管理员侧变更该账号的模型分配或能力开关，THEN 门户读数立即更新、桌面在下一次既有同步触发后读数与门户一致（模型标识集合与能力名称集合相等），额度摘要与 bootstrap 令牌预算策略各自在两端可读且归属同一账号。
  - AC-4.1：现场核对记录中留存变更前后两组读数（门户 Cookie 侧与桌面 PAT 侧各一次），由 `onsite-evidence.md` 中的机检命令 `test -s ".rdflow/local/enterprise-delivery/ED-078/$(git rev-parse HEAD)/onsite-evidence.md"` 与标记 grep 判定存在性；读数不一致时按 5.6 停工，不以离线 mock 代替现场结论。
- **FR-5**：WHEN 三端完成同一次托管任务的发起、查看与配置核对，THEN C-02 的 `task.json` 以同一脱敏映射贯穿三端且落终态 `terminal_state`，无终态不得报成功。
  - AC-5.1：以命令 `test -s ".rdflow/local/enterprise-delivery/ED-078/$(git rev-parse HEAD)/task.json" && grep -q '"terminal_state"' ".rdflow/local/enterprise-delivery/ED-078/$(git rev-parse HEAD)/task.json"` 判定对齐记录存在且含终态字段；验收人实际打开核对映射与三端记录一致后方可在 C-01 记 `passed`。
- **NFR-1**：不合库门：本条零表结构变更、零数据迁移、零跨表写入；新增接口全部只读且复用既有仓储，既有普通会话接口字段与语义不变。
  - AC-NFR1.1：以 `git diff --stat <基线> HEAD -- enterprise/packages/db-schema enterprise/packages/iam-core/src/repos` 运行，断言输出为空（schema 与仓储零改动）。
- **NFR-2**：不泄密门：浏览器侧永不接触 PAT 与服务令牌；新路由只用 Cookie 身份，响应体不出现 `createdByUserId` 之外的用户标识，也错误响应不回显内部异常文本。
  - AC-NFR2.1：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/routes.test.ts` 的错误用例令 mock 仓储抛错，断言响应为 50001 且响应文本不含被抛出的原始错误信息。
- **NFR-3**：白名单门：三条路由的响应键集合必须是第 4 节 DTO 白名单的子集；思考类事件、原始工具输入参数、原始工具输出全文、配置与内部元数据字段在任何响应中不得出现；工具结果只允许服务端截断纯文本摘要（≤200 字）。
  - AC-NFR3.1：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/routes.test.ts` 的白名单用例喂入含思考事件、带原始输入与长输出的工具事件，断言响应中不存在 `thinking` 行与原始载荷键名、结果摘要长度 ≤200 且不含原始输入参数文本。

## 7. 测试命令

运行前准备：离线单测需 `enterprise/` 已装依赖（`pnpm install`，工作目录 `enterprise/`）；现场核对另需同账号的桌面企业登录态、门户 Cookie 登录态、可用 MA 运行时与管理员侧可变更的模型/能力测试分配，连接值只放环境变量不写进仓库。

```bash
pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/ma-sessions/__tests__/routes.test.ts src/lib/__tests__/ma-transcript-map.test.ts src/components/WorkspaceShell.modes.test.tsx
pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/chat/sessions/route.test.ts src/lib/chat-history/contract.test.ts
```

真实环境缺失时上述离线命令仍应全绿（全部为模拟仓储的单测），但本条结论上限为 `blocked`，正式判定须叠加 5.4 现场证据。

### 7.1 完成判定

- 判定命令：`EVID=".rdflow/local/enterprise-delivery/ED-078/$(git rev-parse HEAD)/onsite-evidence.md" && test -s "$EVID" && grep -q "ED-078" "$EVID" && grep -q "terminal_state" "$EVID" && test -s ".rdflow/local/enterprise-delivery/ED-078/$(git rev-parse HEAD)/task.json" && cd enterprise && pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/ma-sessions/__tests__/routes.test.ts src/lib/__tests__/ma-transcript-map.test.ts src/components/WorkspaceShell.modes.test.tsx`
- 说明：本命令在仓库根目录执行，先验当前完整提交 SHA 目录下的现场证据与对齐记录（缺失、空占位或旧 SHA 证据均非零退出），再跑离线单测。退出码为 0 且独立验收人已实际核对三端记录后才可按 C-01 记 `passed`；缺任一端现场证据、缺终态或未经核对记 `blocked`，断言不符记 `failed`。单测可单独先行运行，但其通过不构成正式判定。

## 8. 回滚方式

删除本计划新增文件（三条路由、白名单 DTO 映射、转录映射、组件与两份新测试）并回退 `WorkspaceShell.tsx` 与其模式测试的改动即完成回滚；不涉及任何表结构、数据与既有接口变更，无需迁移回滚。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。回滚不触碰桌面端与 MA 运行时。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
enterprise/apps/web-portal/src/app/api/ma-sessions/route.ts
enterprise/apps/web-portal/src/app/api/ma-sessions/[sessionId]/route.ts
enterprise/apps/web-portal/src/app/api/ma-sessions/[sessionId]/events/route.ts
enterprise/apps/web-portal/src/lib/ma-public-dto.ts
enterprise/apps/web-portal/src/lib/ma-transcript-map.ts
enterprise/apps/web-portal/src/components/MaSessionPeek.tsx
enterprise/apps/web-portal/src/components/WorkspaceShell.tsx
enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/routes.test.ts
enterprise/apps/web-portal/src/lib/__tests__/ma-transcript-map.test.ts
enterprise/apps/web-portal/src/components/WorkspaceShell.modes.test.tsx
```

- 不得碰的文件或函数：`desktop/` 全部（仅核对不修改）、`enterprise/packages/db-schema/` 与 `enterprise/packages/iam-core/src/repos/`（只读复用仓储）、管理员后台托管会话路由（只参照不修改）、`enterprise/apps/agent-runtime/`（MA 运行时协议冻结）、门户普通会话路由与 `chat-history` 仓储、`enterprise/apps/web-portal/src/lib/collab-room/ma-runtime-client.ts`（ED-081 才复用其流式能力，本条不改）。
- 重大架构变化待授权：`chat_sessions` 与 `ma_sessions` 物理合库/数据迁移、门户内续聊托管会话、桌面同步策略改造——出现需求时按 5.6 流程停工修订计划并取得授权，不得在本条范围内实施。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
