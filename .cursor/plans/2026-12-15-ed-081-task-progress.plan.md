# ed-081-task-progress

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

普通托管任务执行期间，电脑网页与手机网页能实时看到工具步骤与状态的推进，断线重连后按事件序号补齐且不重复、不缺口（计划事件子项在真实计划协议缺失时保持 blocked，不以工具或思考事件冒充）。

## 2. 根因与证据

对应主规划 G-03（子规划清单 ED-081「任务进度」）；网页线复核 `../wave0/04-review.md`（优先于同目录 `04.md` 原判断）末行定调：081 核对普通任务执行中的计划和工具事件，不依赖 074（074 的关页/后台完成通知不在本条）。串行顺序（主规划 W1b）：ED-079 → ED-078（门户托管会话只读视图）→ **ED-081（本条：实时进度）**；本条依赖 ED-078 的三条只读路由与 `MaSessionPeek` 已合入基线，没有该视图就没有进度挂载点。静态考证结论：MA 运行时已有普通任务事件流（工具调用与结果、状态、消息文本，另含内部思考事件），桌面端已实时渲染；但基线协议中不存在专用「计划」事件类型——思考文本是内部推理内容、工具行是执行动作，二者都不是计划，任何以其冒充计划推进的展示都禁止。由此本条整体保持 `blocked` 直到计划事件协议经待授权决策落地（见第 3 节）；可先行实现的是不含计划宣称的实时执行进度（流代理、白名单 DTO、工具与状态行渲染），其离线部分可先开发先测试，但不改变整条计划的 blocked 上限。门户侧缺的三段不变：浏览器可用的实时订阅入口、事件转录适配、执行中渲染。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| MA wire 事件类型含可公开进度与内部细节两类：工具调用/结果、`agent.message`、`session.status_*` 可经白名单派生展示；`agent.thinking`（内部思考）与 `span.model_request_*`（内部跨度）存在但不得向普通用户展示，桌面适配器中的思考渲染仅限桌面面 | `desktop/src/utils/ma-event-adapter.ts` 的事件 switch 与 `patchToolResult`；`desktop/src/utils/ma-types.ts` 的 wire 事件定义 | 168 至 263、225；全文 |
| 基线运行时协议无专用计划事件：桌面适配器的 switch 无 plan 分支，MA 运行时应用入口亦不产生计划类事件；结构化计划事件只有深度调研路径的 `research_plan`（门户专有细节，不适用普通任务） | `desktop/src/utils/ma-event-adapter.ts`（全文件检索 plan 无命中）；`enterprise/features/chat/src/store.ts` 的 `research_plan` 处理段 | 531、620、696 |
| 门户普通聊天流的块结构不含计划/工具进度字段（只有文本增量、网络搜索来源与深度调研事件），普通任务进度不能借聊天补全流获得，必须走 MA 事件流 | `enterprise/packages/sdk-ts/src/types.ts` 的 `ChatChunk` | 53 |
| 门户已有服务端 MA 流式客户端：按 `after_seq` 订阅运行时 SSE 并逐条产出 wire 事件，服务令牌只在服务端使用；运行时未启用时配置解析返回空 | `enterprise/apps/web-portal/src/lib/collab-room/ma-runtime-client.ts` 的 `resolveMaRuntimeConfig`、`streamMaEvents`、`parseSseStream` | 64、281、305 |
| 事件落库侧支持增量拉取：`listMaSessionEvents` 按 `afterSeq` 增量返回并给下一游标，断线补齐无需新接口 | `enterprise/packages/iam-core/src/repos/ma-sessions-read.ts` 的 `listMaSessionEvents`；ED-078 的门户事件路由 | 312 |
| 桌面实时链是可参照的完成形态：流式订阅带 `Last-Event-ID` 续传、退避序列与空闲超时，事件适配后实时入转录 | `desktop/electron/ma-session-client.ts` 的 `MaStreamRegistry.pump` 与退避常量；`desktop/src/hooks/useManagedSession.ts` 的事件批处理 | 7、170；37 |
| ED-078 落地后门户已有只读转录视图组件，本条在其上加实时模式，不新建第二套会话界面 | ED-078 第 5.2 节的 `MaSessionPeek.tsx` 与映射纯函数（本基线该文件尚不存在，实施以 ED-078 合入后的实际路径与符号为准） | ED-078 5.2 |

结论：可先行的最小实现是「服务端代理流（恒过白名单 DTO）+ 轻量适配 + 既有视图加实时模式」三步，交付的只是工具与状态的执行进度，不是计划进度。浏览器只连门户同源流路由，服务令牌不下发；原始 wire 事件永不直达浏览器——流路由按 ED-078 定义的共用白名单 DTO 逐帧映射（内部思考、原始工具输入输出、配置与内部元数据一律不进帧，未知与不可公开事件只以仅含序号的忽略控制帧推进游标）；适配器只移植桌面适配器中文本/工具配对/状态语义（思考、审批交互、用量与跨度细节不移植）。在 MA 运行时新增专用计划事件并贯通三端属重大架构变化，标待授权（第 3 节）；授权落地前本条整体保持 `blocked`（见 5.6），不得把三步的离线完成当作整条完成。

## 3. In scope / Out of scope

### In scope

- 门户流代理路由 `GET /api/ma-sessions/:sessionId/events/stream`：Cookie 身份（租户与用户须非空）与本人会话校验后，在服务端以既有 MA 运行时客户端订阅事件流，经 ED-078 白名单 DTO 映射后转发为同源 SSE；原始事件流不直达浏览器（见 5.1）。
- feature-chat 侧轻量适配纯函数（新增文件）：只消费白名单 DTO 行，按序号单调应用文本、工具配对与状态三类行（见 5.2）。
- 既有门户托管会话视图加实时模式：先以 ED-078 事件路由拉齐历史，再接流实时追加；流断开时以序号增量轮询补齐至终态（见 5.3）。
- 路由与适配器的离线单元测试（两文件，见 5.4），以及真实普通任务执行中观察的现场证据（C-02，同 5.5）。

### Out of scope

- MA 运行时协议变更：不新增专用计划事件类型、不改运行时事件形状（重大架构变化，待授权另立，牵涉 `enterprise/apps/agent-runtime/` 与桌面适配器）。
- 门户普通聊天（非托管任务）的工具进度：普通聊天块结构扩展工具字段属网关协议变更（待授权），本条不改聊天补全路由与 `ChatChunk`。
- 计划进度宣称：基线无真实计划事件，思考文本与工具行都不冒充计划；「计划推进」子项在计划事件协议经授权落地前保持 `blocked`，本条任何完成判定不得以其顶替（见 5.6）。
- 内部思考展示：`agent.thinking` 不进白名单 DTO、不渲染、无替代展示位；原始工具输入参数与输出全文同样不进 DTO（只允许服务端截断摘要）。
- 审批交互：执行中需要确认的工具不提供允许/拒绝操作，只显示等待状态并注明回桌面处理；不移植桌面的审批解析逻辑。
- 关页与后台推送、完成通知（归 ED-074）；断线重连以页内自动补齐为限，不做跨关页送达保证。
- 桌面端代码改动（桌面仅作对照基准）；深度调研计划事件的任何改动。
- 主规划第 3.2 节非目标：不改无关默认值、不以替身冒充实测（现场任务必须真实执行多步工具调用）、不预建原生应用；手机网页与电脑网页共用同一门户组件，不做独立移动形态。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），字段原样照抄：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-081`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。无服务接口、无开关，退回前一已验版本（本条没有新开关；流代理受既有 `MA_RUNTIME_ENABLED` 环境门控制，见 5.1）。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。本条的 `event_refs` 填执行中实时观察到的事件序号引用（建议格式 `seq:<n>`，按到达顺序），终态与 ED-078 同一任务的终态一致，不另立第二套终态语义；本条新增的流路由为缺口修复面（新端点），既有事件字段与状态名零改动。
- 本条 `passed` 还须满足：证据位于当前完整提交 SHA 目录（`.rdflow/local/enterprise-delivery/ED-081/<SHA>/`）、含 5.5 机检标记、独立验收人实际核对执行中（非仅结束后）画面记录；离线单测全绿不等于 `passed`，缺真实执行任务现场证据时上限 `blocked`。另有一条硬上限：真实计划事件协议未经待授权决策落地前，本条整体保持 `blocked`，即使流代理、DTO 与工具/状态实时渲染全部离线转绿也不得记 `passed`（见 5.6）。
- 流帧与历史共用同一 DTO：本条流路由逐帧输出 ED-078 第 4 节定义的白名单 DTO 行（同一服务端映射文件 `lib/ma-public-dto.ts`，由 ED-078 拥有、本条只读引用）；对不可公开事件输出仅含 `seq` 与 `kind: "ignored"` 的控制帧供客户端推进游标，不附任何载荷。两面一致性由离线用例钉死（见 AC-NFR4.1）。

复用的既有取值（原样）：流路由错误码沿用门户口径 `40101` 未登录、`40401` 不存在或非本人、`50001` 服务端错误（含运行时未启用），时以 500 状态返回同形状错误体；增量参数沿用 ED-078 事件路由的 `after_seq`/`limit` 解析口径；MA wire 事件类型名与状态名以桌面适配器既有 switch 为准，不新造类型名。

## 5. 改动清单

### 5.0 串行位置

ED-079 → ED-078（门户托管会话只读视图，本条前置）→ **ED-081（本条）**。本条实施启动条件：ED-078 的三条只读路由、`ma-transcript-map` 与 `MaSessionPeek` 已合入当前基线；未合入前只允许按本计划起草，不得据他树未提交代码实施。

### 5.1 门户流代理路由（新增）

- 位置：`enterprise/apps/web-portal/src/app/api/ma-sessions/[sessionId]/events/stream/route.ts`（新增）。
- 改之前：门户无托管会话实时入口；浏览器无法直连 MA 运行时（服务令牌不得下发），ED-078 的事件路由只能整表拉取。
- 改之后：路由执行顺序固定为四步，前一步失败即按对应错误码返回、绝不订阅上游：

```ts
export async function GET(request: Request, { params }) {
  const session = await getSessionFromCookies();
  if (!session) return chatHistoryUnauthorized();
  const { sessionId } = await params;
  if (!ULID_RE.test(sessionId)) return chatHistoryNotFound();
  const detail = await getMaSession(session.tenantId, sessionId);
  if (!detail || detail.createdByUserId !== session.userId) return chatHistoryNotFound();
  const config = resolveMaRuntimeConfig();
  if (!config) return serverError50001("托管运行时未启用"); // 既有环境门，不新造开关语义
  const afterSeq = parseAfterSeq(new URL(request.url).searchParams); // 非法返回 40001
  const stream = new ReadableStream({
    async start(controller) {
      try {
        for await (const wire of streamMaEvents(config, sessionId,
          { afterSeq, signal: request.signal }, fetch)) {
          const row = toPublicMaEventRow(wire); // ED-078 共用映射；不可公开事件返回 ignored 控制行
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(row)}\n\n`));
        }
        controller.close();
      } catch (error) {
        if (!request.signal.aborted) controller.error(error);
      }
    },
  });
  return new Response(stream, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}
```

要点：`streamMaEvents` 与 `resolveMaRuntimeConfig` 直接复用 `ma-runtime-client.ts` 既有导出（本条只读引用不改该文件），逐帧映射复用 ED-078 的服务端白名单映射 `toPublicMaEventRow`（同一文件、同一规则）；身份非空校验（租户与用户去空白后非空，为空返回 `40101` 且不查询、不订阅）与本人校验必须在订阅上游之前完成，非本人会话连上游地址都不触达；请求中止信号透传上游 AbortSignal，浏览器关页即取消订阅。映射规则定死：`user.message`/`agent.message` 映射为仅含 `seq`、`kind`、`createdAt`、`text` 的行；工具调用映射为工具行（`toolUseId` 关联标识、`toolName`、状态运行中，无输入参数字段）；工具结果映射为同标识工具行（完成/错误状态与 ≤200 字纯文本摘要，无输出全文）；`session.status_*` 映射为状态行；其余全部类型（含内部思考、跨度、用量、审批与未知类型）映射为仅含 `seq` 与 `kind: "ignored"` 的控制帧——忽略的是展示、不是序号，游标照常推进。为什么这样改：ED-078 的仓储增量拉取适合补齐、不适合实时推送；MA 运行时已有生产流式产出，门户只做「服务端订阅后按白名单 DTO 转发」即可让浏览器在无令牌下看到同一可公开事件序列，且流与历史两面天然一致（同一映射函数，见 AC-NFR4.1）。

### 5.2 轻量事件适配纯函数（新增）

- 位置：新文件 `enterprise/features/chat/src/ma-transcript.ts`，由门户组件以包内子路径导入（不改 feature-chat index 导出面）。
- 改之前：门户侧没有 wire 事件适配；桌面适配器（638 行）含审批、用量与跨度逻辑，整搬会把桌面语义和桌面专有字段带进门户。
- 改之后：适配器只消费白名单 DTO 行（ED-078 定义、5.1 转发），不再接触原始 wire 事件；只移植文本/工具配对/状态三类语义，函数签名与桌面同名概念对齐但独立实现。内部思考在服务端已被过滤（映射为忽略控制帧），浏览器侧根本不会收到思考文本；未知或忽略行只推进序号、不产生展示行：

```ts
export type MaLiveRow =
  | { kind: "user"; seq: number; text: string }
  | { kind: "assistant"; seq: number; text: string }
  | { kind: "tool"; seq: number; toolUseId: string; name: string; status: "running" | "done" | "error" | "cancelled"; resultSummary?: string }
  | { kind: "status"; seq: number; text: string };

export function createMaLiveTranscript() {
  return { rows: [] as MaLiveRow[], lastSeq: 0, openTools: new Map<string, MaLiveRow>() };
}
export function applyMaPublicRow(state, row) {
  if (typeof row.seq !== "number" || row.seq <= state.lastSeq) return state; // 序号单调，重复/乱序旧帧幂等忽略
  state.lastSeq = row.seq; // ignored 控制行也推进到此为止，不产生展示行
  switch (row.kind) {
    case "user": state.rows.push({ kind: "user", seq: row.seq, text: row.text ?? "" }); break;
    case "assistant": state.rows.push({ kind: "assistant", seq: row.seq, text: row.text ?? "" }); break;
    case "tool": {
      if (row.toolStatus === "done" || row.toolStatus === "error") {
        const open = state.openTools.get(row.toolUseId);
        if (open) { open.status = row.toolStatus; open.resultSummary = row.resultSummary; }
        else state.rows.push({ kind: "tool", seq: row.seq, toolUseId: row.toolUseId, name: row.toolName ?? "", status: row.toolStatus, resultSummary: row.resultSummary });
      } else {
        const line = { kind: "tool", seq: row.seq, toolUseId: row.toolUseId, name: row.toolName ?? "", status: "running" };
        state.openTools.set(row.toolUseId, line); state.rows.push(line);
      }
      break;
    }
    case "status": state.rows.push({ kind: "status", seq: row.seq, text: row.text ?? "" }); break;
    default: break; // ignored 与未知 kind：仅游标推进，见上
  }
  return state;
}
```

### 5.3 既有视图加实时模式（修改门户组件）

- 位置：`enterprise/apps/web-portal/src/components/MaSessionPeek.tsx`（ED-078 新增，本条修改）。
- 改之前：ED-078 的视图只做整表拉取后静态渲染，执行中的任务在门户只能等结束后刷新。
- 改之后：打开会话时流程固定为「先拉齐、再接流、断流补齐」：先以 ED-078 事件路由分页拉全量并逐条喂适配器（5.2），再连接 5.1 流路由以适配器持续追加；流出错或关闭且会话未终态（状态行未见 `session.status_idle` 与 `session.status_terminated`）时每 2 秒以适配器 `lastSeq` 调事件路由增量补拉，补齐后若仍未终态继续尝试接流，见终态即停。渲染口径定死：工具行按到达顺序展示名称与状态（运行中→完成/错误），文本行保持到达顺序，不做跨行重排与计划清单合成；等待审批类事件只显示状态行并注明「请回桌面处理」，界面不出现允许/拒绝按钮。电脑与手机网页用同一组件同一数据流，不加视口分支。

### 5.4 离线单元测试（新增两文件）

- 位置：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/stream-route.test.ts`、`enterprise/features/chat/src/ma-transcript.test.ts`（均新增）。
- 改之前：流路由与门户侧事件适配零覆盖。
- 改之后：流路由测试 mock Cookie 会话、`@agenticx/iam-core` 的 `getMaSession` 与门户 `ma-runtime-client` 的 `streamMaEvents`（生成器逐条产出预置 wire 事件），断言帧顺序、每帧为白名单 DTO 行（无原始载荷键名与思考行、不可公开事件只产出仅含序号的忽略控制帧）、本人校验先行（非本人时上游生成器未被调用）、身份空白返回 40101 且仓储零调用、运行时未启用返回 50001、非法 `after_seq` 返回 40001、请求信号原样透传给上游；适配测试喂入含工具配对、重复低序号帧与忽略控制帧的 DTO 序列，断言行序、状态翻转、重复帧幂等忽略与忽略帧只推进游标不抛错。两个文件均为普通 `.test.ts` 后缀、走日常测试入口，不需要专用配置。

### 5.5 真实执行中现场核对（人工证据）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-081/<当前完整提交SHA>/`（含 `task.json`、`onsite-evidence.md` 与执行中截图），不新增仓库文件。
- 改之前：普通任务的计划/工具进度只在桌面端可见，门户执行中画面无任何记录。
- 改之后：以 ED-078 已验证的同一账号与托管会话为起点，桌面或同账号发起一个包含多次工具调用的普通任务，三端观察点定死：电脑网页与手机网页在任务**执行中**（最终助手消息出现之前）打开同一会话，记录工具行从运行中到完成的推进、消息文本与状态行的到达顺序（思考内容不展示、不作核对项），截图必须拍在终态之前并登记拍摄时刻；随后在执行中断开门户页面网络再恢复，确认补齐后行序列与桌面端最终序列按 seq 一致、无重复行。`task.json` 按 C-02 填写同一映射，`event_refs` 填执行中观察到的 `seq:<n>` 引用并按到达顺序排列，`artifact_refs` 无产出为空数组，`terminal_state` 与 ED-078 同任务的终态一致。证据文件正文必须逐字包含机检标记 `ED-081`、`工具` 与 `terminal_state` 各至少一次；独立验收人须实际核对截图时刻早于终态时刻与序号一致性，未经核对或无执行中截图时上限 `blocked`。

### 5.6 失败即停工修订

- 位置：流程约束，无对应代码文件。
- 改之前：无。
- 改之后：流路由或适配测试、现场核对任一失败时立即停止并保留脱敏输出；若失败点落在 MA 运行时事件协议本身（缺失本计划假设的事件类型或序号语义），按下列待授权项处理，不得在运行时或桌面适配器上顺手改协议。未修订计划并获授权前，第 9 节范围外的文件一律不得修改。本条结论上限在此预先定死：基线无真实计划事件且计划协议未经待授权决策落地前，整条保持 `blocked`——可先行的流代理、DTO 映射与工具/状态实时渲染全部离线转绿也只构成先行部分的完成证据，不解除该上限；验收记录须把计划子项单列为 blocked 并写明所待授权的协议决策。

重大架构变化待授权清单（本条不实施，触发任一项即停工另行授权）：① 在 MA 运行时新增专用计划事件（如 `agent.plan_updated`）并贯通运行时、桌面适配器与门户适配器；② 扩展门户普通聊天块结构以承载工具进度；③ 把实时进度做成关页推送（归 ED-074 基建）。

## 6. FR / NFR / AC

- **FR-1**：WHEN 浏览器以本人 Cookie 请求托管会话事件流且运行时已启用，THEN 门户先校验会话归属再订阅上游并逐帧转发 wire 事件；未登录、非本人或运行时未启用时在订阅前即返回对应错误且不触达上游。
  - AC-1.1：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/stream-route.test.ts` 的路由用例 mock 会话与 `streamMaEvents` 生成器，断言响应帧顺序与生成器产出一致；另以非本人会话用例断言返回 40401 且生成器未被调用；以运行时配置为空用例断言返回 50001；非法 `after_seq` 断言返回 40001。
- **FR-2**：WHEN 执行中的事件依次到达工具调用与对应结果，THEN 适配器先产生运行中工具行、结果到达后同行翻转为完成或错误，并按序号顺序保持行序。
  - AC-2.1：`enterprise/features/chat/src/ma-transcript.test.ts` 的配对用例喂入 `agent.tool_use` 后 `agent.tool_result` 序列，断言同一工具行状态由 `running` 翻转且结果摘要回填到同一行。
- **FR-3**：WHEN 任务尚在执行中（终态之前），THEN 视图已能看到消息文本与状态行的持续到达，而非等终态后整批出现；内部思考与审批类事件不产生展示行，审批等待只显示状态行不提供操作入口。
  - AC-3.1：`enterprise/features/chat/src/ma-transcript.test.ts` 的文本用例依次喂入助手文本行、状态行与一条 `ignored` 控制行，断言在喂入终态状态行之前行列表已包含对应文本行与状态行、忽略行不产生展示行且其 `seq` 仍推进 `lastSeq`。
- **FR-4**：WHEN 流中断后页面改走增量补拉或重连，THEN 适配器按序号单调应用、重复帧与旧序号帧不产生重复行，补齐后行序列与桌面端最终序列按 seq 一致。
  - AC-4.1：`enterprise/features/chat/src/ma-transcript.test.ts` 的补齐用例先喂序号 1..3 再喂含重复 2 与新 4 的批次，断言最终行序对应序号 1,2,3,4 无重复、`lastSeq` 为 4。
- **FR-5**：WHEN 同一托管任务在电脑网页与手机网页同时打开执行中视图，THEN 两端看到同一事件序列驱动的同一行序（同一组件、同一流路由），无设备专用分支。
  - AC-5.1：现场记录以 `onsite-evidence.md` 中的机检命令 `test -s ".rdflow/local/enterprise-delivery/ED-081/$(git rev-parse HEAD)/onsite-evidence.md" && grep -q "ED-081" ".rdflow/local/enterprise-delivery/ED-081/$(git rev-parse HEAD)/onsite-evidence.md"` 判定证据存在性，并须含执行中截图（时刻早于终态）供验收人核对；离线单测不替代此项。
- **FR-6**：WHEN 真实普通任务跑至终态，THEN C-02 记录的 `event_refs` 按执行中到达顺序登记且 `terminal_state` 落终态，与 ED-078 同任务终态一致。
  - AC-6.1：以命令 `test -s ".rdflow/local/enterprise-delivery/ED-081/$(git rev-parse HEAD)/task.json" && grep -q '"terminal_state"' ".rdflow/local/enterprise-delivery/ED-081/$(git rev-parse HEAD)/task.json"` 判定对齐记录存在且含终态字段；验收人核对序号引用与两端画面后方可在 C-01 记 `passed`（计划子项另受 FR-7 上限约束）。
- **FR-7**：WHEN 基线协议中不存在真实计划事件且计划协议待授权决策尚未落地，THEN 本条不产生任何计划行、不以思考或工具事件冒充计划推进，整条结论保持 `blocked`。
  - AC-7.1：`enterprise/features/chat/src/ma-transcript.test.ts` 的计划用例喂入工具调用与文本行序列，断言产出行中不出现 `kind` 为计划类的行、且适配器无计划相关导出；结论侧由验收记录按 5.6 把计划子项记为 `blocked` 并写明待授权决策，本条不得仅凭离线绿记 `passed`。
- **NFR-1**：不泄密门：服务令牌只存在于门户服务端配置，浏览器响应帧与错误体不含令牌；上游订阅失败时错误按既有 50001 口径脱敏返回。
  - AC-NFR1.1：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/stream-route.test.ts` 的泄漏用例配置含标记令牌的运行时配置，断言响应文本不含该标记且生成器收到的配置含该令牌（即令牌只在服务端消费）。
- **NFR-2**：容错门：未知类型、缺序号与结果先行的事件帧被忽略或安全处理，不得中断整条流或产生孤儿行。
  - AC-NFR2.1：`enterprise/features/chat/src/ma-transcript.test.ts` 的容错用例喂入未知类型帧、缺 `seq` 帧与先行结果帧，断言不抛错且行列表只含可识别事件对应行。
- **NFR-3**：中止门：浏览器请求中止时上游订阅信号被原样透传，生成器在中止后停止产出，门户不残留订阅。
  - AC-NFR3.1：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/stream-route.test.ts` 的中止用例断言传给 `streamMaEvents` 的 `signal` 与请求 `signal` 为同一对象（或中止后生成器收到 AbortError 而非继续产帧）。
- **NFR-4**：两面一致门：同一原始事件序列经历史路由（ED-078）与流路由（本条）输出的 DTO 行必须逐条一致（同一服务端映射函数），分页与流式在忽略事件上游标推进口径一致，无公开行页不丢后续记录。
  - AC-NFR4.1：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/stream-route.test.ts` 的一致性用例以同一 mock 事件序列分别调用历史事件路由与流路由（流生成器产出同一序列），断言两面公开行数组逐条全等、忽略控制帧的序号集合与历史面被跳过序号集合全等；另以满页全不可公开事件的历史分页为对照断言流面忽略帧连续推进后仍能收到后续公开行。
- **NFR-5**：身份非空门：租户或用户为空白时两面路由均不查仓储、不订阅上游，返回 `40101`。
  - AC-NFR5.1：`enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/stream-route.test.ts` 的身份用例以租户/用户为空白的会话桩请求流路由，断言返回 `40101` 且 mock 仓储与上游生成器零调用。

## 7. 测试命令

运行前准备：离线单测需 `enterprise/` 已装依赖（`pnpm install`，工作目录 `enterprise/`）；现场核对另需 ED-078 已合入、MA 运行时启用（门户环境变量 `MA_RUNTIME_ENABLED=1` 及服务令牌文件就位，值只放环境变量不写进仓库）与一个能真实执行多步工具调用的普通托管任务。

```bash
pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/ma-sessions/__tests__/stream-route.test.ts
pnpm --filter @agenticx/feature-chat exec vitest run src/ma-transcript.test.ts
pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/ma-sessions/__tests__/routes.test.ts
```

真实环境缺失时离线单测仍应全绿（流生成器与仓储均为模拟），但本条结论上限 `blocked`；正式判定须叠加 5.5 执行中证据。

### 7.1 完成判定

- 判定命令：`EVID=".rdflow/local/enterprise-delivery/ED-081/$(git rev-parse HEAD)/onsite-evidence.md" && test -s "$EVID" && grep -q "ED-081" "$EVID" && grep -q "terminal_state" "$EVID" && test -s ".rdflow/local/enterprise-delivery/ED-081/$(git rev-parse HEAD)/task.json" && cd enterprise && pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/ma-sessions/__tests__/stream-route.test.ts && pnpm --filter @agenticx/feature-chat exec vitest run src/ma-transcript.test.ts`
- 说明：本命令在仓库根目录执行，先验当前完整提交 SHA 目录下的执行中证据与对齐记录（缺失或旧 SHA 证据均非零退出），再跑离线单测。退出码为 0 且独立验收人已实际核对执行中截图（时刻早于终态）与序号一致性后才可按 C-01 记 `passed`；缺真实执行任务、缺执行中截图或未经核对记 `blocked`，断言不符记 `failed`。单测可单独先行运行，但其通过不构成正式判定；且计划事件子项未获授权前整条上限为 `blocked`（5.6），本命令退出码为 0 也只证明先行部分成立。

## 8. 回滚方式

删除本计划新增文件（流路由、适配纯函数与两份新测试）并回退 `MaSessionPeek.tsx` 的实时模式改动即完成回滚，视图退回 ED-078 的静态整表拉取形态；ED-078 的三条只读路由与普通会话链路不受影响，无需任何数据与迁移回滚。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
enterprise/apps/web-portal/src/app/api/ma-sessions/[sessionId]/events/stream/route.ts
enterprise/apps/web-portal/src/app/api/ma-sessions/__tests__/stream-route.test.ts
enterprise/apps/web-portal/src/components/MaSessionPeek.tsx
enterprise/features/chat/src/ma-transcript.ts
enterprise/features/chat/src/ma-transcript.test.ts
```

- 不得碰的文件或函数：`desktop/` 全部（适配器仅参照）、`enterprise/apps/agent-runtime/`（运行时协议冻结）、`enterprise/apps/web-portal/src/lib/collab-room/ma-runtime-client.ts`（既有流客户端只读复用）、门户聊天补全路由与 `ChatChunk` 结构、`enterprise/apps/web-portal/src/lib/chat-history/` 与普通会话历史接口、ED-078 已合入的三条只读路由文件（本条只新增 stream 子路由，不改既有两条）、`enterprise/apps/web-portal/src/lib/ma-public-dto.ts`（ED-078 定义的共用白名单映射，本条只读引用不修改）、深度调研事件相关代码。
- 重大架构变化待授权：MA 运行时新增专用计划事件、聊天块结构扩工具字段、关页推送——见 5.6 清单，触发即停工修订计划并取得授权。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
