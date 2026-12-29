# SP-03: Near 内置浏览器 PRV 聚焦圈注脚本与步骤录制状态机

Planned-with: Gemini 4 Neon
Suggested-Impl-Model: Grok 4.7
Plan-Kind: sub
Parent-Plan: 2026-12-29-near-live-prv-master
Trace: 1

**起草时核对过的仓库状态：** `main@e685d02ab`，2026-12-29。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在 `desktop/src/components/work-panel/` 下新增无侵入的浏览器 PRV 聚焦圈注注入脚本（`browser-prv-overlay.ts`）与 PRV/验收步骤录制状态机（`browser-prv-recorder.ts`），支持一键高亮/清除目标控件、连续 `Esc×2` 或人工接管即时抢占，并导出与后端 `C-03` 完全一致的 `PrvManifest` / `PrvStep` 数据结构。

## 2. 根因与证据

对应主规划 `G-04`（`research/near-live-prv/brief.md`）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 现有 Guest 脚本给可见交互控件打上 `el.dataset.nearAgentIdx = String(index)` 标记，但无高亮圈注能力 | `desktop/src/components/work-panel/browser-agent-actions.ts` (`BROWSER_AGENT_INDEX_JS`) | 30-67 |
| 现有浏览器控制器与人工接管注册表提供 `BrowserAgentController` 与 `isBrowserHumanTakeover` | `desktop/src/components/work-panel/browser-agent-registry.ts` (`BrowserAgentController`, `isBrowserHumanTakeover`) | 3-11, 97-99 |
| 现有测试范式使用 Vitest + jsdom 验证 Guest 脚本执行与注册表状态 | `desktop/src/components/work-panel/browser-agent-actions.test.ts` | 1-40 |

## 3. In scope / Out of scope

### In scope

- 新增 `desktop/src/components/work-panel/browser-prv-overlay.ts`（`PRV_OVERLAY_ATTR`、`PrvBBox`、`PrvHighlightOptions`、`PrvHighlightResult`、`browserPrvHighlightJs`、`browserPrvClearHighlightJs`、`parsePrvHighlightResult`）
- 新增 `desktop/src/components/work-panel/browser-prv-recorder.ts`（`PrvRunKind`、`PrvRunStatus`、`PrvVerifyStatus`、`PrvRecorderState`、`PrvStep`、`PrvManifest`、`PrvRecordedPayload`、`BrowserPrvRecorderDeps`、`BrowserPrvRecorder`、`createBrowserPrvRecorder`）
- 新增 Vitest 测试 `desktop/src/components/work-panel/browser-prv-overlay.test.ts` 与 `desktop/src/components/work-panel/browser-prv-recorder.test.ts`

### Out of scope

- 不修改 `desktop/src/components/work-panel/WorkPanel.tsx`、`desktop/src/components/work-panel/browser-agent-actions.ts`、`desktop/src/components/work-panel/browser-agent-registry.ts`、`desktop/src/components/ChatPane.tsx`、`desktop/locales/**`、`desktop/electron/main.ts`（UI 接线留在 Wave 2 `S-05`）。
- 不新增任何 npm 依赖。
- 不修改 `agenticx/**` 或 `enterprise/**`。

## 4. 契约引用

完整实现主规划 `C-04` 并与 `C-03` 字段 100% 对齐：

- `PRV_OVERLAY_ATTR = "data-near-prv-overlay"`
- `PrvBBox = { x: number; y: number; width: number; height: number }`
- `PrvHighlightOptions = { index?: number; bbox?: PrvBBox; stepIndex: number; label: string; color?: string; durationMs?: number }`
- `browserPrvHighlightJs(options)`：
  - 优先查找 `[data-near-agent-idx="<index>"]` 计算 `getBoundingClientRect()`；若未提供 `index` 或未找到但提供了 `bbox` 则使用 `bbox`；都缺失则返回 `{ ok: false, error: "target_not_found" }`；
  - 每次调用先清理已有 `[data-near-prv-overlay="1"]`，再在 `document.documentElement` 追加 `position: fixed; pointer-events: none; z-index: 2147483646` 聚焦环 + 步骤胶囊标签，绝不修改目标业务元素自身属性；
  - 返回 JSON 字符串 `{ ok: true, bbox: { x, y, width, height } }`。
- `browserPrvClearHighlightJs()`：移除全部 `[data-near-prv-overlay="1"]` 节点，返回 JSON `{ ok: true, removed: number }`。
- `PrvRecorderState = "idle" | "recording" | "paused_takeover" | "stopped"`
- `PrvStep` 与 `PrvManifest` 字段名与 `C-03` 逐字一致：
  - `PrvStep`: `step_index`, `timestamp_ms`, `action`, `target_label`, `selector_hint`, `bbox`, `narration`, `caption`, `frame_relpath`, `verify_status`, `generation_id`, `duration_ms`
  - `PrvManifest`: `schema_version` (`"1.0"`), `run_id`, `session_id`, `kind` (`"prv" | "acceptance"`), `title`, `baseline_run_id`, `created_at_ms`, `completed_at_ms`, `status` (`"recording" | "stopped" | "composed" | "degraded"`), `step_count`, `video_relpath`, `replay_html_relpath`
- 抢占规则：
  - `isHumanTakeover(sessionId)` 返回 `true` 或状态为 `"paused_takeover"` 时，`recordStep()` 必须立即拒绝并返回 `{ ok: false, error: "human_preempted" }`，不得执行高亮或抓帧；
  - `handleKeyDown("Escape", nowMs)` 在 1000ms 内连续触发两次时，自动切换至 `"paused_takeover"` 并调用 `clearHighlight()`；单次 `"Escape"` 或间隔超过 1000ms 不触发抢占。

### 关键决策与不变量

- TypeScript 编码规范：所有 import 置于模块顶部（禁止 inline import）；对状态机联合类型 `PrvRecorderState` 的分支处理使用 exhaustive `switch` + `never` 检查。
- 不变量 1：`browserPrvHighlightJs` 重复执行 N 次，页面中 `[data-near-prv-overlay="1"]` 节点总数恒为 1；调用 `browserPrvClearHighlightJs` 后恒为 0。
- 不变量 2：`BrowserPrvRecorder.stop()` 后再调用 `recordStep()` 返回 `{ ok: false, error: "not_recording" }`，`manifest.step_count` 恒等于 `steps.length`。

## 5. 改动清单

### T-1 新增 `desktop/src/components/work-panel/browser-prv-overlay.ts` 及对应单测

- 位置：新建 `browser-prv-overlay.ts` 导出 `PRV_OVERLAY_ATTR`、相关类型、`browserPrvHighlightJs`、`browserPrvClearHighlightJs`、`parsePrvHighlightResult`；配 `browser-prv-overlay.test.ts` 在 jsdom 中真实执行 Guest 脚本验证。
- 改之前：无此文件。
- 改之后：用 `JSON.stringify` 安全序列化所有参数到 Guest IIFE 脚本，构建 `pointer-events: none` 高亮环与步骤徽章，提供纯函数结果解析器。

### T-2 新增 `desktop/src/components/work-panel/browser-prv-recorder.ts` 及对应单测

- 位置：新建 `browser-prv-recorder.ts` 导出 `C-03` 对齐类型、`BrowserPrvRecorderDeps`、`BrowserPrvRecorder`、`createBrowserPrvRecorder`；配 `browser-prv-recorder.test.ts` 验证完整状态机与契约。
- 改之前：无此文件。
- 改之后：实现完整状态机（`idle` → `recording` ↔ `paused_takeover` → `stopped`），在 `recordStep` 中先检查接管/抢占，再执行高亮获取 `bbox`、执行帧抓拍并生成 `frames/step_NNNN.png` 相对路径、递增 `step_index`、保存 `PrvStep`；支持 `handleKeyDown` 双击 `Escape` 抢占与 `resume()` 恢复录制；`exportPayload()` / `stop()` 返回完整 `{ manifest, steps, frames }`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 对标记了 `data-near-agent-idx` 的元素或显式 `bbox` 执行 `browserPrvHighlightJs`，THEN 页面渲染唯一 `pointer-events: none` 高亮叠加层并返回真实 `bbox`，且 `browserPrvClearHighlightJs` 一键清空且不修改业务元素。
  - AC-1.1 [normal, bbox_fallback, clear_and_idempotent]：在 jsdom 中验证索引定位、bbox 兜底、重复调用不堆积以及一键清除。
- **FR-2**：WHEN 启动 PRV 或验收录制并连续记录步骤，THEN 按序产出符合 `C-03` 字段契约的 `PrvManifest` 与 `PrvStep` 列表，每步携带 `bbox`、`frame_relpath`、旁白与字幕。
  - AC-2.1 [normal, acceptance_baseline]：验证 `prv` 与带 `baseline_run_id` 的 `acceptance` 录制全流程及导出字段完整。
- **FR-3**：WHEN 发生人工接管或 1000ms 内连续按下两次 `Escape`，THEN 录制器立即切为 `paused_takeover` 并清除高亮，后续 `recordStep()` 返回 `human_preempted`，显式 `resume()` 后可恢复录制。
  - AC-3.1 [double_esc, human_takeover, stopped_guard]：验证双击 `Escape` 抢占、单次/超时不误触、外部接管阻断与停止后拒写。
- **NFR-1**：`desktop` 目录 `npx tsc --noEmit` 零报错，Vitest 用例全部在 3 秒内通过。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | normal | Q-1 | T-1 | `desktop/src/components/work-panel/browser-prv-overlay.test.ts::highlights element by data-near-agent-idx without mutating target` | 执行 Guest 脚本返回 `ok: true` 及精确 `bbox`，叠加层含 `data-near-prv-overlay="1"` 且 `pointerEvents === "none"`，目标元素 style/class 不变 |
| AC-1.1 | bbox_fallback | Q-1 | T-1 | `desktop/src/components/work-panel/browser-prv-overlay.test.ts::falls back to explicit bbox and returns error when missing` | 无 DOM 匹配时用 `bbox` 渲染成功；均无时返回 `{ ok: false, error: "target_not_found" }` |
| AC-1.1 | clear_and_idempotent | Q-1 | T-1 | `desktop/src/components/work-panel/browser-prv-overlay.test.ts::replaces previous overlay and clears cleanly` | 连续高亮 3 次仅存在 1 个叠加层；调用清除脚本返回 `removed: 1` 且 DOM 归零 |
| AC-2.1 | normal | Q-1 | T-2 | `desktop/src/components/work-panel/browser-prv-recorder.test.ts::records prv steps and exports C-03 manifest payload` | 启动 `prv` 录制 2 步后停止，断言 `schema_version === "1.0"`、`step_count === 2`、`frames/step_0001.png`、`bbox`、`narration`、`caption` 完整匹配 |
| AC-2.1 | acceptance_baseline | Q-1 | T-2 | `desktop/src/components/work-panel/browser-prv-recorder.test.ts::records acceptance run linked to baseline_run_id` | 启动 `acceptance` 录制传入 `baselineRunId`，断言 `kind === "acceptance"` 且 `baseline_run_id` 准确写入 |
| AC-3.1 | double_esc | Q-3 | T-2 | `desktop/src/components/work-panel/browser-prv-recorder.test.ts::preempts on double Escape within 1000ms and ignores slow presses` | 间隔 1500ms 两次 Esc 不抢占；间隔 400ms 两次 Esc 切至 `paused_takeover`、调用 `clearHighlight` 且后续 `recordStep` 返回 `human_preempted`；`resume()` 后恢复 |
| AC-3.1 | human_takeover | Q-3 | T-2 | `desktop/src/components/work-panel/browser-prv-recorder.test.ts::blocks recording when external human takeover is active` | `isHumanTakeover` 返回 `true` 时 `recordStep` 直接返回 `human_preempted` 且不调用 `highlight`/`captureFrame` |
| AC-3.1 | stopped_guard | Q-1 | T-2 | `desktop/src/components/work-panel/browser-prv-recorder.test.ts::rejects step recording before start or after stop` | `idle` 与 `stopped` 状态下 `recordStep` 返回 `{ ok: false, error: "not_recording" }` |

## 7. 测试命令

```bash
cd desktop && npx vitest run src/components/work-panel/browser-prv-overlay.test.ts src/components/work-panel/browser-prv-recorder.test.ts && npx tsc --noEmit
```

### 7.1 完成判定

- 判定命令：`cd desktop && npx vitest run src/components/work-panel/browser-prv-overlay.test.ts src/components/work-panel/browser-prv-recorder.test.ts && npx tsc --noEmit`

## 8. 回滚方式

删除新增的 `desktop/src/components/work-panel/browser-prv-*.ts` 与 `browser-prv-*.test.ts`（或回退对应提交）。

## 9. 越界边界（no-scope-creep）

```text
desktop/src/components/work-panel/browser-prv-*.ts
```

- 不得碰的文件或函数：`desktop/src/components/work-panel/WorkPanel.tsx`、`desktop/src/components/work-panel/browser-agent-actions.ts`、`desktop/src/components/work-panel/browser-agent-registry.ts`、`desktop/src/components/ChatPane.tsx`、`desktop/locales/**`、`desktop/electron/**`、`agenticx/**`。
- 清单以外的改动一律先问用户。
