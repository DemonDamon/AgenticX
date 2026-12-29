# SP-05: Near WorkPanel PRV 录制与并排对比 UI 及 Focus Mode 语音联动

Planned-with: Gemini 4 Neon
Suggested-Impl-Model: Grok 4.7
Plan-Kind: sub
Parent-Plan: 2026-12-29-near-live-prv-master
Trace: 1

**起草时核对过的仓库状态：** `main@379217589`，2026-12-29。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在 Near 桌面端落地 PRV HTTP 客户端（`browser-prv-client.ts`）、Focus Mode 语音旁白桥（`focus-prv-bridge.ts`）、WorkPanel 内置浏览器 PRV/验收录制条（`PrvControlBar.tsx`）和并排对比弹层（`PrvCompareDrawer.tsx`），并以最小侵入挂载至 `WorkPanel.tsx` 与 `VoiceFocusMode.tsx`，实现口述旁白自动写入 PRV 步骤、一键合成 MP4 与需求/验收并排核对。

## 2. 根因与证据

对应主规划 `G-05`（`research/near-live-prv/brief.md`）。Wave 1 已在 `desktop/src/components/work-panel/browser-prv-overlay.ts` 和 `browser-prv-recorder.ts`（`379217589`）落地浏览器圈注与录制状态机，但尚无 HTTP 客户端、UI 控件和 Focus Mode 语音桥接。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| WorkPanel 内置浏览器浮层紧贴 `<BrowserAgentOverlay sessionId={sessionId} />` 挂载 | `desktop/src/components/work-panel/WorkPanel.tsx` (`<BrowserAgentOverlay sessionId={sessionId} />`) | 4628-4632 |
| `BrowserAgentOverlay.tsx` 展示了 Near 浏览器浮条的设计 token 样式（`bg-surface-card-strong`, `border-border`, `--ui-btn-primary-bg`） | `desktop/src/components/work-panel/BrowserAgentOverlay.tsx` (`BrowserAgentOverlay`) | 42-72 |
| Focus Mode 在 `executeDoubaoMetaBridge` 及 `enqueueVoiceTurn` 处理实时用户语音文本 | `desktop/src/components/VoiceFocusMode.tsx` (`executeDoubaoMetaBridge`, `enqueueVoiceTurn`) | 345-405 |

## 3. In scope / Out of scope

### In scope

- 新增 `desktop/src/components/work-panel/browser-prv-client.ts`（对接 `C-05` `/api/prv/*` REST 契约的强类型客户端）
- 新增 `desktop/src/components/work-panel/focus-prv-bridge.ts`（Focus Mode 语音旁白发布/订阅桥，解耦 `VoiceFocusMode` 与 `PrvControlBar`）
- 新增 `desktop/src/components/work-panel/PrvCompareDrawer.tsx`（需求 PRV vs 验收实录并排步骤对比弹层，支持通过率、每步 `matched/drifted/failed/missing` 徽章与离线报告路径/链接展示）
- 新增 `desktop/src/components/work-panel/PrvControlBar.tsx`（WorkPanel 浏览器区紧凑 PRV/验收控制条，默认折叠为单枚轻量按钮不干扰普通浏览；展开后支持开始 PRV / 开始验收 / 记录步骤（自动带入最新 Focus Mode 语音旁白）/ 停止并合成 / 打开并排对比，监听 `Escape×2` 抢占）
- 最小侵入修改 `desktop/src/components/work-panel/WorkPanel.tsx`（在 `<BrowserAgentOverlay sessionId={sessionId} />` 旁挂载 `<PrvControlBar ... />`）
- 最小侵入修改 `desktop/src/components/VoiceFocusMode.tsx`（当收到用户语音转写文本并进入 `enqueueVoiceTurn`（`role === "user"`）或 `executeDoubaoMetaBridge` 时，调用 `publishFocusNarration(sid, text)`）
- 新增测试 `desktop/src/components/work-panel/browser-prv-ui.test.tsx`

### Out of scope

- 不修改 `agenticx/**` 或 `enterprise/**`。
- 不修改 `desktop/src/components/ChatPane.tsx`、`desktop/locales/**`、`desktop/electron/**`。
- 不新增任何 npm 依赖；UI 文案使用清晰中文并遵循 `desktop/DESIGN.md` 中性/语义色 token（禁止硬编码 cyan 主按钮）。

## 4. 契约引用

对齐主规划 `C-03`、`C-04`、`C-05` 与 `C-06`：

- `browser-prv-client.ts` 请求头统一携带 `"x-agx-desktop-token": apiToken` 与 `"Content-Type": "application/json"`：
  - `createPrvRun(cfg, { session_id, kind, title, run_id?, baseline_run_id? })` → `POST /api/prv/runs`
  - `listPrvRuns(cfg, sessionId?)` → `GET /api/prv/runs`
  - `appendPrvStep(cfg, runId, payload)` → `POST /api/prv/runs/{runId}/steps`
  - `stopPrvRun(cfg, runId, sessionId?)` → `POST /api/prv/runs/{runId}/stop`
  - `composePrvRun(cfg, runId, { session_id?, prefer_ffmpeg? })` → `POST /api/prv/runs/{runId}/compose`
  - `comparePrvRuns(cfg, { prv_run_id, acceptance_run_id, session_id? })` → `POST /api/prv/compare`
  - `prvArtifactUrl(apiBase, runId, kind)` → `${base}/api/prv/runs/${encodeURIComponent(runId)}/artifact/${kind}`
- `focus-prv-bridge.ts`：
  - `publishFocusNarration(sessionId: string, text: string, nowMs?: number): void`
  - `subscribeFocusNarration(sessionId: string, listener: (entry: FocusNarrationEntry) => void): () => void`
  - `getLatestFocusNarration(sessionId: string): FocusNarrationEntry | null`
  - `_resetFocusPrvBridgeForTests(): void`
- `PrvControlBar.tsx`：
  - 默认收起态只展示一个不遮挡内容的轻量「PRV」入口胶囊（受 `disabled` / 空 `sessionId` 保护，不影响既有浏览体验）；
  - 使用 `createBrowserPrvRecorder` + `browserPrvHighlightJs` / `browserPrvClearHighlightJs` + `browser-prv-client` + `subscribeFocusNarration`；
  - 对联合类型 `PrvRecorderState` 和对比状态 `CompareStepStatus` 的渲染分支做 exhaustive `switch` + `never` 检查。

### 关键决策与不变量

- TypeScript 编码规范：全部 import 置于文件顶部（禁止 inline import）；联合类型 `switch` 必含 `never` 穷尽分支。
- 视觉与回滚规范：主操作按钮统一使用 `bg-[var(--ui-btn-primary-bg)] text-[var(--ui-btn-primary-fg,#fff)]`，面板背景用 `bg-surface-card-strong border-border text-text-strong`；取消按钮紧靠确认/主操作左侧。
- 无破坏性不变量：当用户未点开 PRV 控制条时，不发起任何网络请求，不注入任何浏览器 Guest 脚本。

## 5. 改动清单

### T-1 新增 `browser-prv-client.ts` 与 `focus-prv-bridge.ts`

- 位置：新建 `desktop/src/components/work-panel/browser-prv-client.ts` 与 `desktop/src/components/work-panel/focus-prv-bridge.ts`；在 `desktop/src/components/VoiceFocusMode.tsx` 锚点 `executeDoubaoMetaBridge`（约 394 行）与 `enqueueVoiceTurn`（约 348 行）中发布用户语音旁白。
- 改之前：前端无 `/api/prv/*` 客户端，Focus Mode 语音转写无法通知浏览器录制器。
- 改之后：提供完整强类型 PRV 客户端与按 `sessionId` 隔离的语音旁白 pub/sub 桥，并在 `browser-prv-ui.test.tsx` 中用 mock `fetch` 验证全部请求路径、鉴权头与跨会话隔离。

### T-2 新增 `PrvControlBar.tsx`、`PrvCompareDrawer.tsx` 并挂载到 `WorkPanel.tsx`

- 位置：新建 `desktop/src/components/work-panel/PrvCompareDrawer.tsx` 与 `desktop/src/components/work-panel/PrvControlBar.tsx`；修改 `desktop/src/components/work-panel/WorkPanel.tsx` 锚点（约 4630 行）：
  ```tsx
  <BrowserAgentOverlay sessionId={sessionId} />
  ```
- 改之前：WorkPanel 浏览器区无 PRV/验收录制入口和并排对比视图。
- 改之后：在 `<BrowserAgentOverlay sessionId={sessionId} />` 旁挂载 `<PrvControlBar ... />`（传入 `sessionId`、`apiBase`、`apiToken`、执行 Guest 脚本与 `capturePage` 回调），内部支持展开录制条、自动带入 Focus Mode 旁白、停止合成 MP4/HTML 与弹出 `PrvCompareDrawer` 查看并排验收结果；在 `browser-prv-ui.test.tsx` 中用 React Testing Library 验证完整交互流程。

## 6. FR / NFR / AC

- **FR-1**：WHEN 调用 `browser-prv-client.ts` 各接口方法，THEN 向 `/api/prv/*` 发送带 `x-agx-desktop-token` 头的正确 HTTP 请求并解析响应；HTTP 非 2xx 时抛出带状态码与详情的错误。
  - AC-1.1 [normal, error]：验证创建/追加步骤/停止/合成/对比请求参数与错误抛出。
- **FR-2**：WHEN Focus Mode 发布某会话的用户语音文本，THEN `focus-prv-bridge` 仅向同 `sessionId` 订阅者推送最新旁白并缓存，跨会话不串台。
  - AC-2.1 [normal, session_isolation]：验证同会话实时接收、最近值读取及跨会话隔离。
- **FR-3**：WHEN 用户在 `PrvControlBar` 中展开控制条、开始 PRV 录制、借助 Focus Mode 旁白记录步骤、停止并合成，以及执行验收对比打开 `PrvCompareDrawer`，THEN 状态流畅切换、正确调用客户端接口并在并排抽屉中准确展示通过率与每步状态徽章。
  - AC-3.1 [record_and_compose, compare_drawer, idle_no_network]：验证默认收起零请求、录制到合成完整链路及并排对比抽屉渲染。
- **NFR-1**：新增的所有 `.ts`/`.tsx` 文件独立严格类型检查通过，Vitest 用例在 5 秒内全绿。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | normal | Q-1 | T-1 | `desktop/src/components/work-panel/browser-prv-ui.test.tsx::prv client sends authenticated requests across lifecycle endpoints` | mock `fetch` 断言 `POST /api/prv/runs`、`POST /api/prv/runs/{id}/steps`、`POST /api/prv/runs/{id}/compose`、`POST /api/prv/compare` 均携带 `x-agx-desktop-token` 与正确 body |
| AC-1.1 | error | Q-1 | T-1 | `desktop/src/components/work-panel/browser-prv-ui.test.tsx::prv client throws descriptive error on non-ok http response` | mock HTTP 400 返回 `{detail:"no_steps"}`，断言 reject 错误包含 `400` 与 `no_steps` |
| AC-2.1 | normal | Q-1 | T-1 | `desktop/src/components/work-panel/browser-prv-ui.test.tsx::focus prv bridge delivers voice narration to matching session subscribers` | 发布语音旁白后订阅者收到文本且 `getLatestFocusNarration` 返回该条 |
| AC-2.1 | session_isolation | Q-3 | T-1 | `desktop/src/components/work-panel/browser-prv-ui.test.tsx::focus prv bridge isolates narrations across sessions` | 向 `sess_a` 发布旁白时 `sess_b` 订阅者收到次数为 0 |
| AC-3.1 | idle_no_network | Q-1 | T-2 | `desktop/src/components/work-panel/browser-prv-ui.test.tsx::PrvControlBar stays collapsed with zero network calls when idle` | 初始渲染仅见折叠入口按钮，`fetch` 调用次数为 0 |
| AC-3.1 | record_and_compose | Q-1,Q-2 | T-2 | `desktop/src/components/work-panel/browser-prv-ui.test.tsx::PrvControlBar records step with Focus Mode narration and composes PRV` | 点击展开→开始 PRV→发布 Focus 语音旁白→记录步骤→停止并合成，断言步骤带上语音旁白并展示已合成状态 |
| AC-3.1 | compare_drawer | Q-1 | T-2 | `desktop/src/components/work-panel/browser-prv-ui.test.tsx::PrvCompareDrawer renders side-by-side step statuses and pass rate` | 渲染包含 `matched` 与 `drifted` 步骤的对比报告，断言展示通过率百分比、每步标签与状态徽章 |

## 7. 测试命令

```bash
cd desktop && npx vitest run src/components/work-panel/browser-prv-overlay.test.ts src/components/work-panel/browser-prv-recorder.test.ts src/components/work-panel/browser-prv-ui.test.tsx
```

### 7.1 完成判定

- 判定命令：`cd desktop && npx vitest run src/components/work-panel/browser-prv-overlay.test.ts src/components/work-panel/browser-prv-recorder.test.ts src/components/work-panel/browser-prv-ui.test.tsx`

## 8. 回滚方式

回退本子规划对应提交即可移除 WorkPanel 挂载与 Focus Mode 旁白发布调用，不影响 Wave 1 基础模块。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/components/work-panel/browser-prv-client.ts
desktop/src/components/work-panel/focus-prv-bridge.ts
desktop/src/components/work-panel/PrvCompareDrawer.tsx
desktop/src/components/work-panel/PrvControlBar.tsx
desktop/src/components/work-panel/browser-prv-ui.test.tsx
desktop/src/components/work-panel/WorkPanel.tsx
desktop/src/components/VoiceFocusMode.tsx
```

- 不得碰的文件或函数：`desktop/src/components/ChatPane.tsx`、`desktop/locales/**`、`desktop/electron/**`、`agenticx/**`、`enterprise/**`。
- 清单以外的改动一律先问用户。
