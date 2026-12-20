# Progressive Task Execution Collapse and Command Output Card

Planned-with: gemini
Suggested-Impl-Model: gemini
Plan-Kind: single

**起草时核对过的仓库状态：** 分支 `feat/progressive-task-collapse`，基线提交 `c22b76f40`，2026-12-20。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

将 Near Desktop（IM 风格）的单智能体回合过程区升级为三层渐进折叠时间线：回合完成瞬间统一收起为极简「任务耗时 X / 已完成」单行标题（包含过程段内交错的叙述与思考），逐层展开呈现「思考 / 过渡叙述 / 同类工具分组 → 组内连接线命令列表 → 支持复制与默认折叠长输出的命令卡片」，并配备统一几何风格的定制单色 SVG 图标集。

## 2. 根因与证据

对应需求简报：`research/progressive-task-collapse/brief.md`（用户已于 2026-12-20 确认采用方案 A，保留首尾实质正文、仅折叠过程段内交错内容）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 只要过程段内出现非纯思考的 assistant 中间叙述，`keepProcessVisible` 即为 `true`，导致整段过程完全不折叠 | `desktop/src/components/ChatPane.tsx`：`const keepProcessVisible =` | 10040-10047 |
| `ReactWorkCollapse` 折叠态标题仍展示逐项动作长文案，而非简洁的「任务耗时 / 已完成」 | `desktop/src/components/messages/ReactWorkCollapse.tsx`：`const headline =`、`if (collapsed)` | 91-158 |
| 展开后 `processHeadRows.flatMap` 直接拍平所有工具调用，缺少按连续同类操作分组及组内垂直连接线 | `desktop/src/components/ChatPane.tsx`：`{processHeadRows.flatMap((r, i) =>` | 10272-10315 |
| `ToolCallCard` 的 `variant="timeline"` 命令展开框使用 `max-h-72 overflow-y-auto`，缺少命令复制、展开/收起按钮与长输出默认折叠遮罩 | `desktop/src/components/messages/ToolCallCard.tsx`：`variant === "timeline"`、`{expanded && (hasDetail || action)` | 658-719 |
| 过程区图标直接使用默认通用线性图标，且 `ToolCallCard` 的 `timeline` 行使用小圆点占位 | `desktop/src/components/messages/ReactWorkCollapse.tsx` (`PrimaryKindIcon`)、`ToolCallCard.tsx` (`timelineDotClass`) | 40-55、649-656 |

## 3. In scope / Out of scope

### In scope

- 新增 `desktop/src/components/messages/ProcessIcons.tsx`（定制几何单色 SVG 图标集）
- 新增 `desktop/src/components/messages/process-timeline-groups.ts`（连续同类工具分组、交错时间线节点切分、耗时回退计算、输出折叠阈值判断、分组与步骤状态标题格式化）
- 新增 `desktop/src/components/messages/CommandOutputCard.tsx`（命令显示、右上角悬停/聚焦复制与展开按钮、长输出默认折叠 + CSS `mask-image` 底部渐隐 + 整宽展开栏）
- 新增 `desktop/src/components/messages/ProcessToolGroupRow.tsx`（第 2 层同类工具分组折叠行 + 组内极细垂直实线连接）
- 修改 `desktop/src/components/messages/react-process-summary.ts`（导出 `classifyToolAction` 复用，不改变既有导出签名）
- 修改 `desktop/src/components/messages/ReactWorkCollapse.tsx`（顶层折叠标题改为「任务耗时 X / 已完成」、使用定制图标、展开态采用清爽单线时间线样式）
- 修改 `desktop/src/components/messages/ToolCallCard.tsx`（升级 `variant="timeline"`：定制图标 + 状态标题 + `CommandOutputCard`）
- 修改 `desktop/src/components/messages/ReasoningBlock.tsx`（升级 `compact` 分支图标与展开行一致性）
- 修改 `desktop/src/components/ChatPane.tsx`（仅调整 `keepProcessVisible`、耗时计算及 `ReactWorkCollapse` 内节点渲染）
- 修改 `desktop/locales/zh/chat.json` 与 `desktop/locales/en/chat.json`（新增所需 i18n 文案）
- 新增/更新对应 Vitest 测试文件

### Out of scope

- 不改动 `agenticx/` 后端、`enterprise/`、`examples/` 子模块
- 不改动 `ChatPane.tsx` 中 `beforeProcessHeadRows` 与 `afterProcessHeadRows` / `tailRow` 的外置规则（严格保留首尾实质正文）
- 不改动 `react-work-fold.ts` 既有边界回归逻辑
- 不改动群聊 `GroupExpertActivityCard`、`terminal`/`clean` 聊天风格、`StickyTaskBar`、`show_widget`、`ClarificationCard`、`InlineConfirmCard` 内部实现
- 不改动用户消息操作栏及 `desktop/DESIGN.md` 已锁定布局
- 不新增任何 npm 依赖

## 4. 接口与数据约定

- **时间线节点模型**（`process-timeline-groups.ts`）：
  ```ts
  export type ProcessTimelineNode =
    | { kind: "reasoning"; key: string; text: string; seconds?: number }
    | { kind: "narration"; key: string; message: Message }
    | { kind: "tool_batch"; key: string; category: ProcessPrimaryKind; messages: Message[] };
  ```
- **分组规则**：遍历过程段 `processHeadRows`；遇 `tool_group` 时先过滤 `isVisibleToolStep`，再按连续相同的 `classifyToolAction(toolName)` 切分为 `tool_batch`（例如 `[bash, bash, read, bash]` → 3 个 `tool_batch`：`command(2)`、`read(1)`、`command(1)`）；遇 `assistant` 消息时先提取非空 `reasoning` 节点，再提取非空 `assistantVisibleBodyForUi(content)` 作为 `narration` 节点。
- **耗时计算规则**（`resolveTurnDurationSec(workMessages, tools, reasoningSeconds)`）：
  1. 若 `processReasoningSeconds + sum(toolElapsedSec) > 0`，取其整数秒；
  2. 否则若 `workMessages` 中有效正整数 `timestamp` 至少有 2 个且 `max - min >= 1000`，取 `Math.floor((max - min) / 1000)`；
  3. 否则返回 `0`，顶层折叠态显示「已完成」（`reactWork.completed`）。
- **长输出折叠阈值**（`shouldAutoCollapseOutput(text, maxLines = 6, maxChars = 320)`）：
  - 当文本换行行数 `> maxLines` 或长度 `> maxChars` 时返回 `true`，`CommandOutputCard` 默认收起至 `max-h-[144px]` 并应用底部渐隐遮罩与整宽展开/收起按钮条。
- **i18n 键**（`chat.json` 中英同步）：
  - `reactWork.elapsed`: `"任务耗时 {{duration}}"` / `"Task took {{duration}}"`
  - `reactWork.completed`: `"已完成"` / `"Completed"`
  - `reactWork.working`: `"正在处理…"` / `"Working…"`
  - `tool.copyCommand`: `"复制命令"` / `"Copy command"`
  - `tool.copied`: `"已复制"` / `"Copied"`
  - `tool.expandOutput`: `"展开输出"` / `"Expand output"`
  - `tool.collapseOutput`: `"收起输出"` / `"Collapse output"`
  - `tool.commandDone`: `"命令已执行"` / `"Command ran"`
  - `tool.commandRunning`: `"命令执行中"` / `"Running command"`
  - `tool.commandFailedShort`: `"命令执行失败"` / `"Command failed"`
  - `tool.commandCancelled`: `"命令已取消"` / `"Command cancelled"`
  - `tool.readDone`: `"已读取"` / `"Read"`
  - `tool.editDone`: `"已修改"` / `"Edited"`
  - `tool.writeDone`: `"已写入"` / `"Wrote"`
  - `tool.searchDone`: `"已搜索"` / `"Searched"`
  - `tool.webDone`: `"已访问"` / `"Visited"`

## 5. 改动清单

### 5.1 `desktop/src/components/messages/react-process-summary.ts`

- 位置：`function classifyTool(name: string): ActionBucket`（约第 31 行）
- 改之前：`classifyTool` 为模块内部函数。
- 改之后：导出为 `export function classifyToolAction(name: string): ProcessPrimaryKind` 并保留内部引用，供 `process-timeline-groups.ts` 复用，避免分类规则分叉。

### 5.2 `desktop/src/components/messages/ProcessIcons.tsx`（新文件）

- 模块骨架：导出 `TaskTimerIcon`、`TaskDoneIcon`、`ThinkingOrbitIcon`、`CommandMarkIcon`、`ReadFileIcon`、`EditFileIcon`、`SearchRadarIcon`、`WebOrbitIcon`、`ToolNodeIcon`、`CopyGlyphIcon`、`ExpandToggleIcon`、`CollapseToggleIcon`、`ProcessChevronIcon`、`ProcessCategoryIcon`。
- 统一 `currentColor`、`strokeWidth={1.65}`、`strokeLinecap="round"`、`strokeLinejoin="round"`、16–18px 几何比例，兼容 `dark`/`dim`/`light`。

### 5.3 `desktop/src/components/messages/process-timeline-groups.ts`（新文件）

- 模块骨架：导出 `ProcessTimelineNode`、`buildProcessTimelineNodes`、`formatToolBatchLabel`、`formatStepStatusTitle`、`resolveTurnDurationSec`、`shouldAutoCollapseOutput`、`resolveToolBatchStatus`。

### 5.4 `desktop/src/components/messages/CommandOutputCard.tsx`（新文件）

- 模块骨架：导出 `CommandOutputCard({ command, outputText, hasOutput, highlightTerms, forceExpand, children })`。
- 功能：
  - 外层 `group/cmd` 圆角边框卡片（`rounded-xl border border-border bg-surface-card`）；
  - 右上角悬停/聚焦操作栏：复制按钮（`HoverTip tone="dark" tooltipAlign="end"`，点击复制 `command || outputText` 并切换成功态图标）+ 展开/收起按钮（仅在 `collapsible` 时显示）；
  - `$ <command>` 命令行（`text-amber-500/90` 符号提示）；
  - 输出区长内容默认 `max-h-[144px] overflow-hidden` + `mask-image: linear-gradient(to bottom, black 55%, transparent 100%)`；
  - 底部整宽展开/收起按钮条（`aria-expanded={expanded}`）。

### 5.5 `desktop/src/components/messages/ProcessToolGroupRow.tsx`（新文件）

- 模块骨架：导出 `ProcessToolGroupRow({ category, messages, highlightTerms, renderExtras, onSkillManageApply })`。
- 功能：
  - 默认折叠（除非有 `running`/`pending`、`inlineConfirm` 或匹配 `highlightTerms`）；
  - 标题行：定制类别图标 + `formatToolBatchLabel` + 状态提示 + `ProcessChevronIcon`；
  - 展开态：左侧 `w-px bg-border` 垂直实线连接各 `ToolCallCard`（`variant="timeline"`）。

### 5.6 `desktop/src/components/messages/ReactWorkCollapse.tsx`

- 位置：`export function ReactWorkCollapse`（约第 63 行）
- 改之前：折叠态展示 `summary`（长串动作汇总），展开态渲染带 `left-[21px]` 竖线的卡片框。
- 改之后：
  - 折叠态统一为极简行：定制 `TaskTimerIcon`（`durationSeconds > 0`）或 `TaskDoneIcon`（无耗时）或 `CircleAlert`（含失败）+「任务耗时 {duration}」/「已完成」+ 失败/取消角标 + `ProcessChevronIcon`；
  - 进行中态显示 `DotMatrixLoader` + `activeLabel`（折叠时）或 `headline`（展开时）+ 实时耗时；
  - 展开态改为清爽无重框的分割线时间线布局，子内容之间自然留白（`space-y-2.5`），避免嵌套多层边框。

### 5.7 `desktop/src/components/messages/ToolCallCard.tsx`

- 位置：`variant === "timeline"` 分支（约第 658–719 行）
- 改之后：使用 `ProcessCategoryIcon` 代替圆点、使用 `formatStepStatusTitle` 显示清晰步骤状态、展开体复用 `CommandOutputCard`（保留所有特殊内容渲染：流式输出、技能补丁预览、后台授权卡、链接确认、搜索高亮）。

### 5.8 `desktop/src/components/messages/ReasoningBlock.tsx`

- 位置：`if (compact)` 分支（约第 139–196 行）
- 改之后：使用 `ThinkingOrbitIcon` 与 `ProcessChevronIcon` 对齐第 1 层时间线节奏。

### 5.9 `desktop/src/components/ChatPane.tsx`

- 位置：`const keepProcessVisible =`（约第 10040 行）、`const processDurationSeconds =`（约第 10091 行）、`{processHeadRows.flatMap(`（约第 10272 行）
- 改之前：`processHeadRows` 内出现任意非纯思考 `assistant` 消息即禁用折叠，且将所有工具拍平。
- 改之后：
  - `keepProcessVisible` 仅在 `processTools.length === 0` 或存在 `inlineConfirm` 时为 `true`；
  - `processDurationSeconds` 调用 `resolveTurnDurationSec(workMessages, processTools, processReasoningSeconds)`；
  - `ReactWorkCollapse` 内部遍历 `buildProcessTimelineNodes(processHeadRows, ...)` 渲染 `ReasoningBlock(compact)`、无框轻排 `narration`（复用 `ReactMarkdown` + `MarkdownContext`）和 `ProcessToolGroupRow`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 单智能体回合包含工具调用且中途穿插叙述文本或思考段、且回合已完成（`active=false`）时，THEN 过程区默认收起为单行标题：有可靠耗时显示「任务耗时 {duration}」，无可靠耗时显示「已完成」；仅存在 `inlineConfirm` 时保持可见；首尾实质正文（`beforeProcessHeadRows` / `afterProcessHeadRows` / `tailRow`）不折入。
  - AC-1.1：`desktop/src/components/messages/ReactWorkCollapse.test.tsx::shows elapsed task summary when completed and falls back to completed label without duration`，断言 `durationSeconds=238` 显示「任务耗时 3m 58s」、`durationSeconds=0` 显示「已完成」，且展开后才呈现子节点；断言含 `failedCount=1` 时保留失败计数提示。
  - AC-1.2：`desktop/src/components/messages/process-timeline-groups.test.ts::resolves turn duration from tool sums and falls back to message timestamps`，断言工具/思考耗时优先，其次用首尾消息时间戳差计算，不足 1 秒返回 0。

- **FR-2**：WHEN 用户展开第 1 层任务摘要时，THEN 过程段按原顺序呈现思考节点、无边框过渡叙述节点以及按连续同类动作切分的工具分组节点（如「已执行 3 条命令」「已读取 2 个文件」），且所有节点默认各自折叠。
  - AC-2.1：`desktop/src/components/messages/process-timeline-groups.test.ts::splits consecutive tool calls by category and preserves interleaved narration and reasoning`，构造 `[reasoning, narration, bash, bash, bash, narration, file_read, file_read]`，断言输出节点序列为 `reasoning` → `narration` → `tool_batch(command, 3)` → `narration` → `tool_batch(read, 2)`。
  - AC-2.2：`desktop/src/components/messages/ReactWorkCollapse.test.tsx::reveals grouped batches and expands timeline steps progressively`，断言展开第 1 层后出现「已执行 2 条命令」但具体命令名与输出均隐藏；点击分组后呈现带连接线的命令标题但输出隐藏；点击具体命令后呈现 `$ <command>` 与输出卡片。

- **FR-3**：WHEN 用户展开单条命令卡片且输出超过 6 行或 320 字符时，THEN 输出默认折叠并显示底部展开栏；悬停/聚焦卡片右上角提供「复制命令」与「展开输出 / 收起输出」按钮；命中历史搜索高亮（`forceExpand=true`）时自动展开完整输出。
  - AC-3.1：`desktop/src/components/messages/CommandOutputCard.test.tsx::collapses long output by default, copies command, and toggles full output`，断言长输出初始 `aria-expanded="false"`，点击复制按钮调用 `navigator.clipboard.writeText("git status")` 并切换为已复制状态，点击底部展开条后 `aria-expanded="true"` 显示最后一行，再点击收起。
  - AC-3.2：`desktop/src/components/messages/CommandOutputCard.test.tsx::auto-expands when forceExpand is true and hides fold chrome for short output`，断言短输出不渲染底部折叠条，`forceExpand=true` 时长输出直接展开。

- **FR-4**：WHEN 过程区处于 `dark`、`dim`、`light` 任意主题时，THEN 所有定制图标均使用 `currentColor` 语义色、无硬编码品牌十六进制色值，且所有新增文件名、注释与文案均不含任何第三方产品名。
  - AC-4.1：在 `desktop/` 下执行针对新增文件与 `ReactWorkCollapse`/`ToolCallCard`/`ProcessIcons` 的 grep 核查与 Vitest 渲染断言（确保 SVG 使用 `currentColor`、`stroke`、`aria-hidden` 且不引入硬编码颜色）。

- **NFR-1**：不新增 npm 依赖，不改动后端接口，既有 `react-work-fold.test.ts`、`react-process-summary.test.ts`、`tool-call-card-process.test.tsx`、`bash-exec-card.test.tsx` 保持全部通过，`npm run build` 零错误。

## 7. 测试命令

```bash
cd desktop && npx vitest run \
  src/components/messages/process-timeline-groups.test.ts \
  src/components/messages/CommandOutputCard.test.tsx \
  src/components/messages/ReactWorkCollapse.test.tsx \
  src/components/messages/react-process-summary.test.ts \
  src/components/messages/react-work-fold.test.ts \
  src/components/messages/tool-call-card-process.test.tsx \
  src/components/messages/bash-exec-card.test.tsx && npm run build
```

### 7.1 完成判定

- 判定命令：`cd desktop && npx vitest run src/components/messages/process-timeline-groups.test.ts src/components/messages/CommandOutputCard.test.tsx src/components/messages/ReactWorkCollapse.test.tsx src/components/messages/react-process-summary.test.ts src/components/messages/react-work-fold.test.ts src/components/messages/tool-call-card-process.test.tsx src/components/messages/bash-exec-card.test.tsx && npm run build`

## 8. 回滚方式

按提交范围 `git revert <commit>` 回退本分支上的功能提交即可；无持久化数据迁移或配置 schema 变更。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/components/messages/ProcessIcons.tsx
desktop/src/components/messages/process-timeline-groups.ts
desktop/src/components/messages/process-timeline-groups.test.ts
desktop/src/components/messages/CommandOutputCard.tsx
desktop/src/components/messages/CommandOutputCard.test.tsx
desktop/src/components/messages/ProcessToolGroupRow.tsx
desktop/src/components/messages/react-process-summary.ts
desktop/src/components/messages/ReactWorkCollapse.tsx
desktop/src/components/messages/ReactWorkCollapse.test.tsx
desktop/src/components/messages/ToolCallCard.tsx
desktop/src/components/messages/ReasoningBlock.tsx
desktop/src/components/ChatPane.tsx
desktop/locales/zh/chat.json
desktop/locales/en/chat.json
```

- 不得碰的文件或函数：`agenticx/**`、`enterprise/**`、`examples/**`、`desktop/src/components/messages/react-work-fold.ts`、`desktop/src/components/messages/ImBubble.tsx`（用户消息操作栏与气泡布局）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
