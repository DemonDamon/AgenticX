# @agenticx/feature-chat 模块总结

> 结论生成时间：2026-06-08（首次创建，覆盖当前代码 v0.1.0）

> 说明：本文档描述**对话工作区 feature 包**（`@agenticx/feature-chat`），是 `apps/web-portal` 的核心 chat 能力来源。从 AgenticX-Website 剥离而来。

## 模块概述

`@agenticx/feature-chat` 是 AgenticX Enterprise 员工前台（web-portal）的**对话工作区核心 feature 包**。它把"对话工作区"封装成一个可复用的 React 包：包含 Zustand 状态机（多会话、流式增量、版本/重试历史、token 累计、服务端历史同步、草稿会话懒提交）+ 主壳组件 `ChatWorkspace` + 一组原子/分子级 UI（MessageList、InputArea、ModelSelector、ReasoningBlock、ToolCallCard）+ 一个对接 portal `/api/chat/sessions` 的 HTTP 历史客户端。**对外只通过 `@agenticx/sdk-ts` 的 `ChatClient` 接口与底层 LLM 通道解耦**（mock / HTTP 均可注入），portal 的 `MachiChatView` 把这个包装成"Machi" 品牌化界面再上路由。

## 目录结构

```
features/chat/
├── package.json                              # @agenticx/feature-chat
├── tsconfig.json
└── src/
    ├── index.ts                              # barrel：types / history-client / store / ChatWorkspace / 全部 UI
    ├── types.ts                              # ChatWorkspaceProps, ChatWorkspaceSlots, RulePackMeta
    ├── store.ts                              # ⭐ 核心 Zustand store（1300+ 行，全包最大）
    ├── store.history.test.ts                 # store 与历史同步的测试
    ├── ChatWorkspace.tsx                     # 主壳：三栏（sidebar / main / tools-rules）
    ├── history-client.ts                     # createPortalChatHistoryClient → /api/chat/sessions
    ├── assistant-content.ts                  # parseAssistantContent：把 assistant 文本拆成 text/reasoning/tool-call 段
    ├── assistant-content.test.ts
    ├── components/
    │   ├── atoms/
    │   │   ├── ReasoningBlock.tsx            # 思维链折叠块
    │   │   └── ToolCallCard.tsx              # 工具调用卡片
    │   └── molecules/
    │       ├── MessageList.tsx               # 消息列表（react-markdown + remark-gfm + 复制/链接/重试按钮）
    │       ├── InputArea.tsx                 # 输入框（含 send/cancel 按钮 + 左右工具栏插槽）
    │       └── ModelSelector.tsx             # 模型下拉
    └── markdown/                             # Markdown 渲染辅助
        ├── assistant-markdown-components.tsx # 自定义 react-markdown 组件覆盖
        ├── chat-prism-setup.ts               # PrismJS 高亮初始化
        ├── chat-prism-themes.css             # 高亮主题样式
        ├── FencedCodeBlock.tsx               # 围栏代码块（含语言徽章 + 复制）
        ├── highlight-chat-code.ts            # 代码高亮封装
        └── highlight-chat-code.test.ts
```

## 核心组件

### `store.ts` —— Zustand chat store（包内灵魂）

**StoreState 关键字段**：
- `sessions: ChatSession[]`、`activeSessionId`、`messages: ChatMessage[]`
- `status: "idle" | "sending" | "streaming" | "error"`、`activeRequestId`
- `activeModel`、`errorMessage`
- `sessionTokens` + `sessionTokensBySessionId` —— 全局 + per-session token 累计（输入/输出/合计 + 最近一次值）
- `responseVersionsByUserMessageId` —— **多版本/重试视图状态**：每个 user message 下可有多个 assistant 版本（编辑重发=新 queryVersion，重新生成=同 queryVersion 内 retryAttempt+1）
- `hydrated`、`historyLoading`、`historyError`、`sessionMessagesLoading`
- `draftSessionId` —— **草稿会话懒提交**：用户发送首条消息前不落盘（对齐 Machi Desktop lazy create）

**StoreActions 关键方法**：

| Action | 用途 |
|---|---|
| `hydrateSessions()` | 启动加载：拉服务端会话列表 + 首会话历史消息；in-flight 互斥；401 自动跳 `/auth?returnTo=` |
| `bootstrap()` | 未联网/未鉴权 dev 初始化（不打服务端）|
| `createSession()` | 用 `beginDraftSessionPatch` 起一个**本地草稿** session（不立刻 POST）|
| `switchSession()` | 切换并按需懒加载该会话历史；用 `sessionMessageLoadSeq` 防并发竞争 |
| `renameSession()` / `deleteSession()` | 服务端持久化 + 本地状态同步；删完空会回 draft |
| `switchModel()` | 切模型；非草稿会同步 PATCH 服务端 |
| `sendMessage(client, input)` | **核心**：草稿→正式 session 提升 + 自动标题 + 推送 user/assistant 消息 + 调 `client.sendMessage` + `for await client.stream(requestId)` 增量更新 + 错误 fallback `toComplianceMessage` |
| `editUserMessageAndResend()` | 编辑历史 user message → 截断后续 + 起 `queryVersionIndex+1` 新版本 |
| `regenerateAssistantResponse()` | 同 user 下 `retryAttempt+1` 重生 |
| `showPrevious/NextResponseVersion()` | 在 query 版本间切换（不同 query 间）|
| `showPrevious/NextRetryVersion()` | 在 retry 版本间切换（同 query 内）|
| `cancel(client)` | 调 `client.cancel(activeRequestId)` |
| `continueResponse(client, assistantMessageId)` | 对带 `interruption` 的**最新**普通 assistant 续写（内部 `regenerateAssistantResponse(..., { continue: true })`） |
| `attachReportContinuation(sessionId, runId)` | 深度调研报告断点续写：POST `/api/chat/deep-research/continue` 并挂回会话流 |
| `loadMoreSessions()` | 游标分页拉取更多会话（`historyNextCursor` / `HISTORY_PAGE_SIZE`） |
| `deleteMessage(messageId)` | 本地删一条 |

**关键模式**：
- **草稿懒提交**（`isDraftSessionId` / `beginDraftSessionPatch` / `discardDraftSessionPatch`）—— UI 立刻可用，首条消息发送时才 POST 创建 session
- **load 竞争防护** —— `sessionMessageLoadSeq` 序号比对
- **401 自动跳转** —— `historyAuthRedirectScheduled` 标志 + `window.location.assign("/auth?returnTo=...")`
- **错误信封映射** —— `toComplianceMessage(code, message)` from `@agenticx/core-api` 把 gateway 错误码（含 `9xxxx` policy 错）翻译成中文用户态消息
- **token 累计** —— `addChunkToSessionTokens` 流式 chunk 边来边累加（全局 + per-session）
- **首条消息自动标题** —— `sessionTitleNeedsAutoFill` + `buildAutoTitleFromFirstUserMessage`（从 `@agenticx/core-api` 共享，跨语言契约对齐主仓 Python）

### `ChatWorkspace.tsx` —— 主壳组件

**Props**（`ChatWorkspaceProps`）：
- `brand: BrandConfig`（from `@agenticx/config`）—— 注入 brand 文案 / 颜色
- `features: FeatureFlags` —— 含 `chat.web_search`、`gateway.policy_engine` 等开关
- `rulePacks?: RulePackMeta[]` —— 显示在右侧"Tools & Rules"栏
- `client: ChatClient` —— 由消费者注入（MockChatClient / HttpChatClient）
- `slots?: { header, sidebar, footer }` —— 槽位插入

**三栏布局**：
- **左栏 sidebar**：会话列表卡片（点击/Enter 切换；高亮当前；显示标题 + 消息数）
- **主栏 main**：header（品牌 + ModelSelector） + MessageList + InputArea 输入区 + errorMessage
- **右栏 aside**：Tools & Rules（显示 policy_engine 开关 + 加载的 rule pack 列表）

**brand 注入**：`buildBrandThemeVars(brand.brand)` → CSS 变量挂到根容器 `style`，让所有子组件统一品牌色

### `history-client.ts` —— Portal 历史客户端

`createPortalChatHistoryClient()` 返回 `PortalChatHistoryClient`，封装对 portal `/api/chat/sessions` 的 REST 调用：

| 方法 | 端点 |
|---|---|
| `listSessions` | GET `/api/chat/sessions` |
| `listSessionsPage({ limit, cursor })` | GET `/api/chat/sessions?limit=&cursor=` → `{ sessions, nextCursor }`（默认 `HISTORY_PAGE_SIZE=40`） |
| `getSession(sid)` | GET `/api/chat/sessions/{sid}` |
| `createSession` | POST `/api/chat/sessions` |
| `getMessages(sid)` | GET `/api/chat/sessions/{sid}/messages` |
| `appendMessages(sid, msgs)` | POST `/api/chat/sessions/{sid}/messages` |
| `replaceMessages(sid, msgs)` | PUT 全量替换（编辑重发/重生用）|
| `renameSession(sid, title)` | PATCH 改标题 |
| `patchSession(sid, patch)` | PATCH 改 `title` / `activeModel` |
| `deleteSession(sid)` | DELETE |

**错误**：`ChatHistoryHttpError`（带 `.status` 字段，让 store 识别 401 做跳转）

### UI 原子/分子组件

| 组件 | 职责 |
|---|---|
| `MessageList` | 渲染 `ChatMessage[]`，调 `parseAssistantContent` 把 assistant 文本切成 text / reasoning / tool-call 段；用 `react-markdown` + `remark-gfm` + 自定义 `ASSISTANT_MD_COMPONENTS` + Prism 代码高亮渲染；含复制 / 链接 / 重试按钮 |
| `InputArea` | textarea + Send/Cancel 按钮；`leftToolbar` / `rightToolbar` 插槽；`appearance: "default" \| "portal"` 两套外观 |
| `ModelSelector` | 模型下拉 |
| `ReasoningBlock` | 思维链折叠块（DeepSeek-R1 / o1 风格 reasoning 段）|
| `ToolCallCard` | 工具调用卡片（展示 tool name + arguments + result）|
| `FencedCodeBlock` | 围栏代码块：语言徽章 + 复制按钮 |

### `assistant-content.ts` —— 内容分段解析

把 assistant 单条消息文本按特定标记切成 `{text, reasoning, toolCalls}` 数组段，供 `MessageList` 渲染时区分展示

## 公共导出（`src/index.ts`）

```ts
export * from "./types";                       // ChatWorkspaceProps, ChatWorkspaceSlots, RulePackMeta
export * from "./history-client";              // createPortalChatHistoryClient, ChatHistoryHttpError, PortalChatHistoryClient
export { sessionTitleNeedsAutoFill,
         buildAutoTitleFromFirstUserMessage } from "@agenticx/core-api";  // 透传
export * from "./store";                       // useChatStore, ChatStore, SessionTokenUsage, AssistantResponseVersion, ChatStatus...
export * from "./ChatWorkspace";               // ChatWorkspace
export * from "./components/molecules/MessageList";
export * from "./components/molecules/InputArea";
export * from "./components/molecules/ModelSelector";
export * from "./components/atoms/ReasoningBlock";
export * from "./components/atoms/ToolCallCard";
```

## 测试

| 文件 | 覆盖 |
|---|---|
| `assistant-content.test.ts` | 分段解析（text / reasoning / tool-call） |
| `store.history.test.ts` | store 与服务端历史同步流程 |
| `markdown/highlight-chat-code.test.ts` | Prism 代码高亮 |

运行：`pnpm --filter @agenticx/feature-chat test`（vitest run）

## 依赖

| 依赖 | 用途 |
|---|---|
| `@agenticx/core-api` | 类型（`ChatMessage` / `ChatSession`） + 共享辅助（`toComplianceMessage` / 自动标题） |
| `@agenticx/sdk-ts` | `ChatClient` 接口（注入式，解耦底层通道） |
| `@agenticx/ui` | Card / Button / Tooltip / `buildBrandThemeVars` 等 |
| `@agenticx/config` | `BrandConfig` / `FeatureFlags` 类型 |
| `zustand ^5` | store 状态机 |
| `ulid` | 消息 / session / 草稿 ID |
| `react ^19` | UI |
| `react-markdown ^10` + `remark-gfm ^4` | Markdown 渲染 |
| `prismjs ^1` | 代码高亮 |
| `@tanstack/react-virtual` | （声明依赖但当前 MessageList 未直接使用，可能预留虚拟滚动）|

## 与 Enterprise 其他模块的关系

| 关联 | 形态 | 说明 |
|---|---|---|
| `apps/web-portal` | **主消费者** | 在 `WorkspaceClient.tsx` 中实例化 `ChatWorkspace`；`MachiChatView` 直接复用 `MessageList` + `InputArea` + `ModelSelector` + `useChatStore` |
| `apps/web-portal/api/chat/sessions/**` | **HTTP 后端** | `history-client.ts` 调用的全部端点；落 PG 通过 `web-portal/src/lib/chat-history.ts` |
| `apps/gateway` | **间接** | `ChatClient`（注入）实际是 `HttpChatClient` → 调网关 `/v1/chat/completions` |
| `packages/sdk-ts` | **运行时依赖** | `ChatClient` 接口契约 + `MockChatClient` / `HttpChatClient` 实现 |
| `packages/core-api` | **类型契约** | 消息/会话类型 + 错误码翻译 + session-title 启发式 |
| `packages/ui` | **UI 基础** | 全套 shadcn 组件 + brand 主题变量 |
| `packages/config` | **类型契约** | `BrandConfig` / `FeatureFlags` |


## 增量（8ebec3b5 → 30e57496）

`store.ts` 大幅扩展（+1300 行量级），配套单测覆盖：

- **Web Search**：引用渲染 `web-search-citation.ts`、favicon、store.web-search。
- **Deep Research**：hydrate / reconnect / plan-chat composer / clarify-resume / interaction pref；`store.deep-research.test.ts`。
- **多会话 / 模型切换 / 中断 / trace-id**：`store.switch-model`、`store.interrupt`、`store.trace-id`、`store.multi-session`。
- **历史**：持久化队列与粘性错误（`store.history-persistence-queue` / `history-error-sticky`）。
- **附件**：`attachment-link`、`compress-image`、`composer-attachment` 类型。
- Markdown：`assistant-markdown-components.tsx` 大改（引用/代码/链接）。

Portal 的 deep-research / web-search **编排实现**在 `apps/web-portal/src/lib/*`，本包负责工作区状态与 UI。

## 增量（30e57496 → 22d051f5）

**普通对话「继续生成」与中断边界**

- `ChatMessage.interruption`（`reason` + `contentLength`）经 `history-outbox` 的 `HistoryAppendPayload` 持久化；流式结束若 `finish_reason` 为 length 类或传输失败，store 写入 `STREAM_LENGTH_ERROR` / `STREAM_TRANSPORT_ERROR` / `STREAM_INTERRUPTED_ERROR` 等用户态文案并标记 interruption。
- `utils/response-checkpoint.ts` + `utils/stream-text-buffer.ts`：流式中途按间隔 checkpoint 到历史（快照带 `disconnected` interruption），渲染侧节流 SSE 增量；`filterMessagesForCompletion` / `prepareAssistantContinuation` 续写时剥离 reasoning，不把 transport 提示当模型上下文。
- `utils/turn-continuation.ts` 的 `findContinuableResponse` 只认当前会话**最后一条**可续 assistant；`InputArea` 新增 `onContinue`（非 streaming 时显示继续按钮）；`continueResponse` 委托 `regenerateAssistantResponse(..., { continue: true })`。
- `assistant-content.ts`：`parseAssistantContent(message, streaming)` + 空正文时 `STREAM_EMPTY_RESPONSE_ERROR`；`ReasoningBlock` 用 memo 化 Markdown 减轻流式重绘。

**深度调研报告续写**

- 事件 `report_resume_available`：`DeepResearchContinueCard` + `DeepResearchWorkbench.onContinueReport`；`phase: done` 且存在 resume 事件时 workbench `status` 记为 `failed`（非 completed）。
- `attachReportContinuation` 调 portal `POST /api/chat/deep-research/continue`；`isReportContinuationAvailable` / timeline label 同步章节进度文案。

**历史与会话列表**

- `hydrateSessions` 拆分 `historyListLoaded`（元数据先到、消息 restore 可滞后）；`loadMoreSessions` + `history-client.listSessionsPage` / `getSession`。
- `deep-research-hydrate.ts`：`hydratedResearchMessageId` 稳定 ID、`normalizeLegacyHydratedMessageIds` 迁移旧 `dr-*` 前缀；除 latest 外最多再 hydrate 3 个历史 run（`fetchLatestDeepResearchForHydrate` 支持 `runId`）。
- `deep-research-reconnect.ts`：`createDeepResearchReplayGate` 按已保存 events 计数跳过 SSE 重放。

**反馈与其它**

- 新增 `feedback-client.ts`（`createPortalChatFeedbackClient` → GET/PUT/DELETE `/api/chat/feedback`）；`MessageList` 支持 `feedbackByMessageId` 回显 like/dislike。
- `sendMessage` 输入可带 `skillId`，`lastSkillIdBySessionId` 按会话记忆；`SendMessageOptions` 支持 `targetSessionId` / `onAccepted`，草稿首条发送有 `draftSubmissionInFlight` 互斥。
- `model-vision.ts`：MiMo ASR/TTS/v2.5-pro 与扩展智谱 GLM 纯文本 SKU；slug 规则与 provider 解耦（对齐主仓 vision 判据）。
- 单测：`store.continue-checkpoint.test.ts`、`store.finish-reason.test.ts`、`feedback-client.test.ts`、`DeepResearchContinueCard.test.tsx`、`response-checkpoint` / `stream-text-buffer` / `turn-continuation` 等。

## 增量（cebdabd5 → cd5471bb）

**可用视口与折叠屏区域适配**

- `utils/usable-viewport.ts` 新增 `ViewportRect` / `resolveUsableViewport` / `intersectViewportRects`：把 layout viewport、`VisualViewport` 与实验性 viewport segments 求交，优先选择当前编辑控件或上一帧所在的可读区域；忽略 pinch zoom、旋转期间零尺寸快照和键盘遮挡后的狭小残片。`usableViewportStyle` 通过 `--chat-viewport-*` CSS 变量把同一几何边界传给全屏预览，`placeMenuAboveTrigger` 则把底部弹层限制在当前可用区域内。
- `hooks/useUsableViewport.ts` 的 `observeUsableViewport` / `useUsableViewport` 监听窗口、VisualViewport、屏幕方向、device posture、焦点与输入法组合事件，合并事件风暴并在 120/350ms 复测键盘/旋转动画；只更新几何变量和 compact 状态，不主动聚焦或滚动，因此保留消息滚动位置、输入焦点与 composition 选区。可用宽度低于 `COMPACT_WORKSPACE_WIDTH`（1024px）时进入紧凑态。
- `src/index.ts` 公开导出 `EmptyChatPane`、`useUsableViewport` 及 `usable-viewport` 工具，供 portal 壳层复用。

**预览面板与短视口布局**

- `hooks/usePreviewPanelLayout.ts` 的 `usePreviewPanelLayout` 以面板父容器实测宽度（含侧栏/折叠区域变化）决定 docked 或 overlay；小于 `DOCKED_PREVIEW_MIN_WIDTH`（900px）时切为覆盖式预览。`usePreviewDialog` 为 overlay/fullscreen 提供顶层 dialog 判定、焦点圈闭、非输入法态 Escape、关闭后无滚动焦点恢复，多预览并存时只处理视觉最上层面板。
- `AttachmentContentPanel` 与 `DeepResearchFilesPanel` 共用上述布局和 `usableViewportStyle`：窄容器改为可访问的 modal overlay，宽容器保留右侧 dock，全屏也不跨越折叠缝或软键盘后的可见边界；关闭按钮保持可达。调研文件面板仅在 docked 态显示拖拽分隔条，父容器变化时重算/约束宽度，并在 `pointercancel`、转 overlay、关闭或卸载时清理拖拽监听和恢复原 body cursor/user-select。
- `EmptyChatPane` + `empty-chat-pane.css` 用 size container query 处理高度不超过 560px 的空对话：隐藏 hero、压缩间距并把 composer 下沉，优先保证软键盘/短视口下输入区可用。

**兼容性与验证**

- `store.ts` 将计划更新阶段的 `status: "awaiting_clarify"` 固定为字面量类型；`deep-research-artifact-tree.ts` 收窄目录 children 的文件节点联合类型；`zip-store.ts` 明确 `concat` 返回 `Uint8Array<ArrayBuffer>`。三处均为 TypeScript 类型兼容收口，不改变对应运行时流程。
- `package.json` 升级 `lucide-react`，并补充 React DOM 运行时/类型测试依赖。新增 `viewport-test-utils.tsx`、`useUsableViewport.test.ts`、`fold-segment-layout.test.ts`、`AttachmentContentPanel.mobile.test.tsx`、`DeepResearchFilesPanel.layout.test.tsx`，覆盖键盘/旋转/折叠分段、焦点与滚动保持、窄容器 overlay、全屏边界及拖拽清理。
- `test-browser/` 提供无鉴权、无模型服务的 `ViewportFixture` 浏览器回归夹具，直接组合生产视口 hook、附件预览、调研文件面板和空态 composer，用于真实浏览器下验证长消息滚动、窄屏/短屏及预览开关。
