# Near 实时桌面感知、PRV 与同源录屏验收闭环主规划

Planned-with: Gemini 4 Neon
Suggested-Impl-Model: 本文件是主规划，不直接实施
Plan-Kind: master

**文档类型：** 主规划。只定判断、差距、冻结契约、分层职责、子规划清单、波次和验收门。
**不是：** 实施清单。子规划按第 9 节的要求单独成文，先放 `pending/`，校验通过后再移到规划根目录实施。

**依据：** `research/near-live-prv/brief.md`；内部实时桌面操控深度调研（2026-12-16 至 2026-12-25，revision 58）；本仓 `main@e685d02ab` 源码核对。

---

## 1. 判断：做不做

### 1.1 已经有的（不得重做）

| 能力 | 已落地位置（路径 + 符号） | 依据 |
| --- | --- | --- |
| Near 语音焦点模式悬浮窗与实时双向语音通道 | `desktop/src/components/VoiceFocusMode.tsx` (`VoiceFocusMode`)、`desktop/src/voice/realtime/doubao-realtime.ts` | 本仓源码核对 (`main@e685d02ab`) |
| Near 内置浏览器代理控制器、人工接管状态与 IPC 桥 | `desktop/src/components/work-panel/browser-agent-registry.ts` (`registerBrowserAgentController` / `setBrowserHumanTakeover` / `ensureBrowserAgentIpc`)、`desktop/electron/browser-bridge.ts` | `desktop/src/components/work-panel/browser-agent-actions.test.ts` (11 passed) |
| Near 内置浏览器 DOM 元素索引与动作注入脚本 | `desktop/src/components/work-panel/browser-agent-actions.ts` (`BROWSER_AGENT_INDEX_JS` / `browserAgentClickJs` / `browserAgentTypeJs`)、`desktop/src/components/work-panel/WorkPanel.tsx` (`capturePage`) | 本仓源码核对 (`main@e685d02ab`) |
| Near 内置浏览器运行态与接管提示浮条 | `desktop/src/components/work-panel/BrowserAgentOverlay.tsx` (`BrowserAgentOverlay`) | 本仓源码核对 (`main@e685d02ab`) |
| 内置浏览器 URL 安全护栏与会话 Profile 绑定 | `agenticx/tools/near_browser/url_guard.py`、`agenticx/tools/near_browser/profile.py` | `tests/test_near_browser_url_guard.py` (39 passed) |
| 回合制基础桌面操控工具与通用视觉兜底器 | `agenticx/cli/agent_tools.py` (`COMPUTER_USE_TOOLS`)、`agenticx/tools/resolvers/computer_use_resolver.py` (`ComputerUseResolver`) | 本仓源码核对 (`main@e685d02ab`) |

### 1.2 仍然缺的

| 编号 | 差距 | 证据（路径、符号、行号或复现方式） | 用户能感知的后果 |
| --- | --- | --- | --- |
| G-01 | 缺少统一时延计时、画面代际栅栏、动作后回看校验与高危安全门禁 | `agenticx/cli/agent_tools.py:3366-3450` 仅提供回合制单次截屏与点击；`agenticx/tools/resolvers/computer_use_resolver.py:67-105` 执行动作后无校验也无过期画面拦截 | 动作打在过时画面上导致误点、失败重复重试、无法拆解慢在哪个环节 |
| G-02 | 缺少变化门控推帧、行级流式命令解析、无模型本地旁路与滚动上下文预算 | `agenticx/cli/agent_tools.py:3830-3965` 每次主动调用整屏 PNG 截屏且无帧去重与历史磁盘分页 | 长会话 token 线性膨胀，简单滚屏/快捷键也要付一次完整模型往返 |
| G-03 | 缺少 PRV（产品需求视频）与同源端到端验收实录的落盘模型、合成器及步骤级对比器 | 仓库内尚无 `agenticx/tools/prv/` 目录与 PRV/验收视频合成对比能力 | 需求仍停留在静态文字文档，代码完成后无法自动输出可与需求画面并排核对的验收实录 |
| G-04 | Near 内置浏览器缺少无侵入的聚焦圈注高亮脚本与 PRV/验收步骤录制状态机 | `desktop/src/components/work-panel/browser-agent-actions.ts:30-185` 仅有索引/点击/输入脚本，无视觉高亮圈注与步骤录制器 | 浏览器自动演示时观众看不清操作焦点，且无法一键记录带旁白与截图的 PRV 清单 |
| G-05 | 缺少面向 PRV 的 Studio REST API 路由、Meta-Agent 工具与 Near WorkPanel 录制/并排对比界面 | `agenticx/studio/server.py` 与 `desktop/src/components/work-panel/WorkPanel.tsx` 尚未暴露 PRV 入口与 Focus Mode 联动 | 核心引擎无法直接从 Near 界面一键录制、合成和回看对比 |
| G-06 | 缺少权限隔离的独立本地 CUA Helper 进程与跨应用透明穿透屏幕圈注 Overlay | `desktop/electron/main.ts` 目前由单一主进程承载全部权限，无系统级点击穿透圈注层 | 扩展至非浏览器原生桌面软件时权限粒度粗、跨平台驱动耦合重 |

### 1.3 结论

**做，分三波演进。**
- **Wave 1（当前波次，3 份并行无冲突子规划）**：先并行落地纯内核协议底座（`SP-01`）、PRV 合成与验收对比引擎（`SP-02`）、Near 内置浏览器聚焦圈注与录制状态机（`SP-03`）。全部为独立新增模块，零跨工作项文件冲突，可立即运行自动化测试并产出真实的 MP4 与并排对比 HTML 产物。
- **Wave 2**：在 Wave 1 冻结并合入后，通过独立 FastAPI Router 与 Meta-Agent 工具暴露 API（`SP-04`），在 Near WorkPanel 中接入 PRV 录制条、并排回放面板并与 Focus Mode 实时语音联动（`SP-05`）。
- **Wave 3**：抽离权限隔离的本地 CUA Helper 进程、Electron 透明点击穿透全屏 Overlay 及跨平台原生驱动层（`SP-06`），从内置浏览器扩展至全桌面应用。

## 2. 参照：借什么、不借什么

| 参照来源（调研证据编号） | 借鉴 | 不借鉴 |
| --- | --- | --- |
| 实时流式桌面操控工程调研（2026-12-16~25，revision 58 · 第 3/8/10/12 节） | 变化门控推帧（2–4 fps、长边 1280、灰度缩略图 MAD 阈值 + 2s 心跳）；行级命令流 + 防重放守卫；无模型即时指令/快捷键旁路；动作后低强度回看校验；滚动上下文窗口 + 磁盘按时段召回；统一帧级时钟与画面代际栅栏；权限按信任边界拆进程 | 30fps H.264/WebRTC 全桌面云端视频流（成本与端侧复杂度过高）；将社区预览版开源仓库整仓作为生产底座；将原始桌面音视频流上传公有云 |

## 3. 北极星与非目标

### 3.1 一句话

> 在 Near 桌面端内实现完全私有化的「口述需求 → 真实界面高亮演示生成 PRV → 同源引擎按验收单自动跑通测试并录屏 → 需求 PRV 与验收实录并排核对」闭环，并沉淀实时桌面操控底座。

### 3.2 非目标（全计划有效，不得顺手做）

- 不在 Wave 1 引入 30fps H.264/WebRTC 实时视频流或端到端全模态音频直推改造。
- 不使用文生视频模型凭空生成软件界面；所有 PRV 必须基于真实界面操作帧与代码化标注合成。
- 不将原始桌面画面或录音默认上传至任何外部公有云服务；产物一律默认落盘在本机 `~/.agenticx/prv/`。
- Wave 1 不修改 `agenticx/studio/server.py`、`agenticx/cli/agent_tools.py`、`desktop/src/components/ChatPane.tsx`、`desktop/locales/*/chat.json`、`desktop/electron/main.ts` 等共享入口文件。
- 不在 `pyproject.toml` 或 `desktop/package.json` 引入重型重量级新依赖（Python 侧仅使用标准库与仓库已有依赖 + 系统 `ffmpeg`；前端侧零新增 npm 依赖）。

## 4. 分层职责

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| 实时操控协议层 (`agenticx/tools/live_cua/`) | 统一 6 段时钟、代际栅栏、动作后回看校验、风险门禁、变化门控推帧、行级流式动作解析、本地旁路、滚动上下文与磁盘召回 | 操作系统原生键鼠注入（Wave 3）、HTTP/SSE 路由（Wave 2）、UI 渲染 |
| PRV 与验收引擎层 (`agenticx/tools/prv/`) | PRV/验收运行清单模型、本机目录持久化、聚焦标注与字幕 MP4 合成（含无 ffmpeg 时的 HTML 交互回放兜底）、PRV 与验收实录步骤级对比与并排报告 | 浏览器 DOM 控制、Electron 窗口管理 |
| Near 浏览器录制层 (`desktop/src/components/work-panel/browser-prv-*.ts`) | 浏览器 Guest 无侵入聚焦圈注注入与一键清除、挂接 `BrowserAgentController` 的步骤录制状态机、人工接管/Esc×2 抢占、导出符合 `C-03` 的 manifest | 视频编码（交给后端 `C-03`）、WorkPanel UI 接线（Wave 2） |
| Studio API 与 UI 接线层（Wave 2） | 独立 FastAPI Router、Meta-Agent PRV 工具、WorkPanel PRV 工具条与回放对比视图、Focus Mode 语音联动 | 底层帧算法与视频合成细节 |
| 本地 CUA Helper 与全屏 Overlay（Wave 3） | 独立权限隔离进程、macOS/Windows/Linux 原生无障碍与注入驱动、全屏点击穿透圈注层 | 业务策略与评测报告生成 |

## 5. 冻结契约

子规划只能实现这些契约，不能改写。字段名、文件名、事件名、状态名、错误码都以本节为准。确实要改，先改这里，并在第 10 节记下原因。

### C-01 统一时钟、代际栅栏、动作后校验与安全门禁 (`agenticx/tools/live_cua/`)

- **6 段时延结构 `ActionTiming`**（单位毫秒，非负整数）：
  - `capture_ms`, `encode_ms`, `first_token_ms`, `gate_ms`, `inject_ms`, `verify_ms`, `total_ms`（只读计算属性或汇总字段）。
  - `ClockAnchor`: `frame_id: str`, `captured_at_ms: int`, `generation_id: int`。
- **代际栅栏 `GenerationFence`**：
  - 初始 `generation_id = 0`；每次画面切换/显著更新调用 `advance()` 递增并返回新 `generation_id`。
  - `validate(expected_generation: int) -> tuple[bool, str]`：相等返回 `(True, "ok")`，不等返回 `(False, "stale_generation")`。
- **动作后回看校验 `PostActionVerifier` / `PostActionVerifyResult`**：
  - `VerifyStatus = Literal["confirmed", "mismatch", "retry_suggested", "no_change"]`。
  - `PostActionVerifyResult`: `status: VerifyStatus`, `reason: str`, `confidence: float` (`0.0`~`1.0`), `suggested_recovery: Optional[str]`, `latency_ms: int`, `generation_id: int`。
  - 支持确定性像素/DOM 差异初判 + 可注入的可选视觉核验回调（测试无需真联网调模型）。
  - 连续同一目标同一动作失败校验达阈值（默认 `max_same_failure = 2`）时，`suggested_recovery` 必须给出替代策略（如 `"use_shortcut_or_reindex"`），禁止无限重复同一失效坐标。
- **风险与抢占门禁 `ActionRiskGate`**：
  - 风险分级：`RiskDecision = Literal["allow", "confirm", "deny"]`。
  - 规则层强制 `deny`：密码输入框键入（`is_password=True`）、危险 shell/ANSI 控制序列注入、系统安全弹窗输入。
  - 规则层强制 `confirm`：目标文本或动作命中不可逆关键词（`delete`、`remove`、`删除`、`pay`、`支付`、`send`、`发送`、`submit`、`提交`、`publish`、`发布`）。
  - 抢占状态：`preempted: bool`（由 `trigger_preempt(reason: str)` 触发，如 `"double_esc"` 或 `"human_mouse"`），处于抢占态时一切自动动作一律返回 `decision="deny", code="human_preempted"`，直到显式 `clear_preempt()`。
- 归属差距：`G-01`
- 回滚开关：环境变量 `AGX_LIVE_CUA_VERIFY=0` 可关闭动作后校验；模块独立，支持按提交整目录回退。

### C-02 变化门控推帧、行级流式命令解析、本地旁路与滚动上下文 (`agenticx/tools/live_cua/`)

- **变化门控 `ChangeGate`**：
  - 配置：`mad_threshold: float = 1.5`（灰度缩略图平均绝对差阈值，范围 `0..255`），`heartbeat_ms: int = 2000`，`ring_capacity: int = 8`。
  - `evaluate(frame_id: str, gray_thumb: Sequence[int], timestamp_ms: int, payload_ref: str = "") -> ChangeGateDecision`：
    - 返回 `accepted: bool`, `reason: Literal["first_frame", "changed", "heartbeat", "dropped_static"]`, `mad: float`, `generation_id: int`。
    - 接受时写入容量为 `ring_capacity` 的环形缓冲并推进关联的 `GenerationFence`。
- **行级命令流解析器 `LineActionStreamParser` + `StreamGuard`**：
  - 支持行协议：`<verb> <json_args>` 或纯文本简写，合法 `verb` 枚举：`click`, `type`, `press`, `scroll`, `drag`, `highlight`, `narrate`, `wait`, `done`。
  - `feed(chunk: str, seq: Optional[int] = None) -> list[ParsedAction]`：支持跨 chunk 拆行；完整一行（`\n` 结尾）立即产出 `ParsedAction`；未完成片段留在缓冲区；`flush()` 收尾。
  - `StreamGuard`：检测重复 chunk（相同 `seq` 或相同非空 chunk 在重复窗口内重发）或乱序 `seq < last_seq`，触发后置 `tripped = True` 并拒绝后续输出（抛出或返回空并记 `guard_error = "duplicate_or_out_of_order_chunk"`），防止同一动作执行两遍。
  - **本地无模型旁路 `try_local_bypass(utterance: str, app_kind: str = "generic") -> Optional[ParsedAction]`**：
    - 命中即时低智短指令（如 `scroll down` / `向下滚动` / `scroll up` / `向上滚动` / `refresh` / `刷新` / `undo` / `撤销` / `next tab` / `下一个标签页` / `find <q>`）直接返回 `ParsedAction(bypass=True, ...)`；
    - 命中多步任务连接词（`and`, `then`, `into`, `然后`, `并且`, `再`）时必须返回 `None` 交回规划模型，避免误截复杂任务。
- **滚动上下文预算与磁盘召回 `RollingContextBudget`**：
  - 配置：`max_image_frames: int = 16`，`storage_path: Path`（JSONL 落盘）。
  - 所有事件（`kind: Literal["frame", "speech", "action", "verify", "silent_tick"]`）均支持追加；`silent_tick` 默认被过滤不进入活跃上下文（统计 `filtered_silent_ticks`）；
  - 活跃上下文中带 `image_ref` 的条目数超过 `max_image_frames` 时，按最旧优先剔除 `image_ref`（保留带 `timestamp_ms` 的摘要文本），同时全量原始事件保留在磁盘日志中；
  - `recall_history(start_ms: int, end_ms: int, kinds: Optional[set[str]] = None) -> list[ContextEvent]` 从磁盘按闭区间时间段精准召回。
- 归属差距：`G-02`
- 回滚开关：无外部副作用，按提交回退。

### C-03 PRV 与同源验收实录模型、合成器与对比器 (`agenticx/tools/prv/`)

- **目录与文件布局**：`<root>/<session_id>/<run_id>/`（默认 `root = Path.home() / ".agenticx" / "prv"`，测试可通过参数注入 `tmp_path`）：
  - `manifest.json`：完整运行元数据；
  - `steps.jsonl`：按序追加的步骤日志（每行一个 JSON）；
  - `frames/step_0001.png` ...：步骤截图帧；
  - `output.mp4`（`ffmpeg` 可用时生成）与 `replay.html`（始终生成的零依赖离线交互式回放页）；
  - `compare_report.json` 与 `compare.html`（验收对比产物）。
- **核心数据结构（JSON 字段名严格冻结，供前后端共用）**：
  - `BBox`: `{"x": int, "y": int, "width": int, "height": int}`
  - `PrvStep`:
    ```json
    {
      "step_index": 1,
      "timestamp_ms": 1735450000000,
      "action": "click",
      "target_label": "提交审批",
      "selector_hint": "idx:4",
      "bbox": {"x": 320, "y": 240, "width": 120, "height": 40},
      "narration": "点击提交审批按钮发起单据流转",
      "caption": "步骤 1：点击「提交审批」",
      "frame_relpath": "frames/step_0001.png",
      "verify_status": "confirmed",
      "generation_id": 1,
      "duration_ms": 2000
    }
    ```
  - `PrvManifest`:
    ```json
    {
      "schema_version": "1.0",
      "run_id": "prv_20261229_001",
      "session_id": "sess_demo",
      "kind": "prv",
      "title": "审批单提交流程 PRV",
      "baseline_run_id": null,
      "created_at_ms": 1735450000000,
      "completed_at_ms": 1735450012000,
      "status": "composed",
      "step_count": 3,
      "video_relpath": "output.mp4",
      "replay_html_relpath": "replay.html"
    }
    ```
  - `kind` 枚举：`"prv" | "acceptance"`；`status` 枚举：`"recording" | "stopped" | "composed" | "degraded"`。
- **合成器 `PrvComposer.compose(run_dir: Path, *, prefer_ffmpeg: bool = True) -> ComposeResult`**：
  - 读取 `manifest.json` + `steps.jsonl`，始终生成自包含离线 `replay.html`（内置步骤时间轴、聚焦高亮框叠加、旁白与字幕切换）；
  - 当 `prefer_ffmpeg=True` 且 `shutil.which("ffmpeg")` 可用且存在有效 PNG 帧时，调用 `ffmpeg` 将带标注帧（用 PIL 或纯标准库/ffmpeg `drawbox` 高亮 `bbox` 聚焦环）合成标准 H.264/yuv420p `output.mp4`；
  - 若 `ffmpeg` 不可用，返回 `ok=True, degraded=True, degrade_reason="ffmpeg_not_found", video_path=None, replay_html_path=...` 并写回 `status="degraded"`，严禁抛未捕获异常或静默假装成功。
- **对比器 `PrvAcceptanceComparator.compare(prv_dir: Path, acceptance_dir: Path, output_dir: Optional[Path] = None) -> CompareReport`**：
  - 将 `prv` 基准步骤与 `acceptance` 实录步骤按 `step_index` 对齐，计算每步状态：
    - `"matched"`：`action` 与 `target_label` 一致且 `verify_status == "confirmed"` 且（如两帧均存在）像素差异率 `<= visual_diff_threshold`（默认 `0.15`）；
    - `"failed"`：验收步骤 `verify_status in ("mismatch", "retry_suggested")` 或动作失败；
    - `"drifted"`：动作/目标标签偏移或视觉差异超过阈值；
    - `"missing"`：基准有该步而验收实录缺失（或反之记 `"extra"`）；
  - 计算 `pass_rate = matched_count / max(1, baseline_step_count)` 与总判定 `overall_status: Literal["passed", "failed"]`（全部基准步骤 `matched` 为 `"passed"`）；
  - 落盘 `compare_report.json` 与自包含并排对照页 `compare.html`（左侧 PRV 帧+旁白，右侧验收实录帧+状态徽章）。
- 归属差距：`G-03`
- 回滚开关：环境变量 `AGX_PRV_ENABLED=0` 可在 Wave 2 工具注册层关闭；Wave 1 独立包可按提交回退。

### C-04 Near 内置浏览器聚焦圈注与步骤录制状态机 (`desktop/src/components/work-panel/browser-prv-*.ts`)

- **聚焦圈注脚本 (`browser-prv-overlay.ts`)**：
  - `PRV_OVERLAY_ATTR = "data-near-prv-overlay"`；
  - `browserPrvHighlightJs(options: PrvHighlightOptions): string`：
    - `PrvHighlightOptions`: `{ index?: number; bbox?: PrvBBox; stepIndex: number; label: string; color?: string; durationMs?: number }`；
    - 定位顺序：优先 `[data-near-agent-idx="<index>"]` 计算 `getBoundingClientRect()`，否则回落显式 `bbox`；
    - 在 `document.documentElement` 挂一个 `position: fixed; pointer-events: none; z-index: 2147483646` 的容器（带 `data-near-prv-overlay="1"`），绘制高对比度圆角聚焦环 + 编号胶囊标签（不修改被测元素自身 style/class/DOM）；
    - 返回 JSON `{ ok: true, bbox: { x, y, width, height } }` 或 `{ ok: false, error: "target_not_found" }`。
  - `browserPrvClearHighlightJs(): string`：移除所有 `[data-near-prv-overlay="1"]` 节点，返回 `{ ok: true, removed: number }`。
- **浏览器步骤录制状态机 (`browser-prv-recorder.ts`)**：
  - `PrvRecorderState = "idle" | "recording" | "paused_takeover" | "stopped"`；
  - 严格对齐 `C-03` 的 `PrvManifest`、`PrvStep`、`PrvBBox` TypeScript 类型定义；
  - `createBrowserPrvRecorder(deps)`：
    - `start({ runId, sessionId, kind, title, baselineRunId? })`：初始化清单进入 `"recording"`；
    - `recordStep({ action, index?, targetLabel, narration?, caption?, durationMs?, verifyStatus?, generationId? })`：
      - 若当前处于人工接管或 `paused_takeover`，立即拒绝返回 `{ ok: false, error: "human_preempted" }`；
      - 否则先调用 `highlight` 获取真实 `bbox`、调用 `captureFrame` 抓帧、追加 `PrvStep` 并递增 `step_index`；
    - `handleKeyDown(key: string, nowMs: number)`：1000ms 内连续两次 `"Escape"` 立即触发抢占（切为 `"paused_takeover"` 并清除高亮层）；
    - `stop()`：清除高亮层、写 `completed_at_ms`、切为 `"stopped"` 并返回完整 `{ manifest, steps }`（字段名与 `C-03` 100% 一致）。
- 归属差距：`G-04`
- 回滚开关：Wave 1 为纯独立模块，未改动现有 `WorkPanel.tsx` 运行路径；按提交回退。

### C-05 Studio PRV REST API 与 Meta-Agent 工具（Wave 2 冻结接口预告）

- 路由文件：`agenticx/studio/prv_routes.py` (`create_prv_router`)，挂载于 `/api/prv/runs`（`POST /api/prv/runs`、`GET /api/prv/runs`、`GET /api/prv/runs/{run_id}`、`POST /api/prv/runs/{run_id}/steps`、`POST /api/prv/runs/{run_id}/compose`、`POST /api/prv/compare`），鉴权复用 `x-agx-desktop-token`。
- 工具名：`prv_start_recording`、`prv_record_step`、`prv_compose_video`、`prv_compare_acceptance`。
- 归属差距：`G-05`；回滚开关：`AGX_PRV_ENABLED=0`。

### C-06 Near WorkPanel UI、Focus Mode 联动与独立 CUA Helper / 全屏 Overlay（Wave 2–3）

- Wave 2（已落地）：WorkPanel 工具栏 PRV 录制/并排对比轻量入口（复用 `ds/` 原语与 `DESIGN.md` token），Focus Mode 语音转写通过 `focus-prv-bridge` 注入 `PrvControlBar`。
- Wave 3 独立本地 CUA Helper 协议（Python `agenticx/tools/live_cua/` 与 Electron `desktop/electron/cua-helper-bridge.ts` 共用）：
  - 发现文件（默认 `~/.agenticx/`，可由 `AGX_CUA_HELPER_DIR` 覆盖）：`cua_helper.endpoint`（JSON：`{transport: "unix"|"tcp", socket_path?, host?, port?, pid}`）与 `cua_helper.token`（`0o600` 一次性随机 hex token）。
  - 行级 NDJSON 请求：`{"id": str, "token": str, "method": "ping"|"capabilities"|"execute_action"|"preempt"|"clear_preempt"|"trust_app"|"revoke_app"|"list_trusted_apps", "params": dict}\n`。
  - 行级 NDJSON 响应：`{"id": str, "ok": bool, "result"?: dict, "error"?: str, "detail"?: str, "degraded"?: bool}\n`。
  - 统一错误码：`auth_failed`、`app_consent_required`、`app_denied`、`stale_generation`、`human_preempted`、`risk_denied`、`risk_confirm_required`、`helper_unavailable`、`unknown_method`。
  - 逐应用信任门禁 `AppTrustPolicy`：默认拒绝凭据类应用（`keychain access`, `1password`, `bitwarden`, `keepassxc` → `app_denied`），未信任应用返回 `app_consent_required`，仅显式信任列表内的应用放行。
  - 跨平台驱动抽象 `CuaPlatformDriver`：`MacOSAxDriver`、`WindowsUiaDriver`、`LinuxAtSpiDriver`、`DryRunMemoryDriver`，统一暴露 `capabilities()`（含 `available` 与 `missing_permissions`）且在无权限/无图形环境安全降级。
  - Electron 全屏透明点击穿透圈注 Overlay（`desktop/electron/cua-overlay.ts`）：无边框、置顶、不可聚焦、`setIgnoreMouseEvents(true, { forward: true })`、懒创建、HTML 严格转义、`preempt` 时即时清屏。
  - Electron IPC 通道：`cua-helper:status`、`cua-helper:action`、`cua-helper:preempt`、`cua-helper:trust-app`、`cua-overlay:show`、`cua-overlay:clear`。
- 归属差距：`G-05`, `G-06`；回滚开关：`AGX_CUA_HELPER_ENABLED=0`（无 Helper 运行时自动降级返回 `helper_unavailable`）。

## 6. 关键数据流

```mermaid
flowchart LR
  User["FDE / AI Builder 口述或指令"] --> Bypass{"本地旁路<br/>C-02"}
  Bypass -- 命中高频动作 --> Exec["执行器 / Near Browser"]
  Bypass -- 需规划 --> Stream["行级命令流 + StreamGuard<br/>C-02"]
  Stream --> Gate["风险门禁 + 代际栅栏<br/>C-01"]
  Gate --> Exec
  Exec --> Highlight["浏览器聚焦圈注 + 抓帧<br/>C-04"]
  Highlight --> FrameGate["变化门控推帧 + 滚动上下文<br/>C-02"]
  FrameGate --> Verify["动作后回看校验 System 2<br/>C-01"]
  Verify --> Recorder["PRV / 验收步骤落盘<br/>C-03"]
  Recorder --> Composer["MP4 合成 + 离线 HTML 回放<br/>C-03"]
  Composer --> Compare["PRV vs 验收实录并排对比<br/>C-03"]
```

## 7. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 本机或目标环境缺失 `ffmpeg` 导致 PRV 合成报错 | `PrvComposer` 始终生成零依赖自包含 `replay.html`，缺 `ffmpeg` 时返回结构化 `degraded=True, degrade_reason="ffmpeg_not_found"`，绝不静默失败 |
| 浏览器圈注脚本污染业务页面 DOM 或阻挡用户点击 | Overlay 节点统一 `pointer-events: none` + `data-near-prv-overlay="1"` 独立挂在根层，不改写业务元素属性，并提供幂等一键清除 |
| 连续动作打在过期画面或误触发不可逆操作 | `GenerationFence` 硬拦截过期 `generation_id`；`ActionRiskGate` 强制拦截密码框/高危串并暂停不可逆动作；`Esc×2` / 人工接管立即抢占 |
| 与仓库内其他进行中的 `.rdflow` 工作项产生文件冲突 | Wave 1 三个子规划 100% 落在新目录/新文件，不触碰 `server.py`、`ChatPane.tsx`、`locales/*/chat.json`、`WorkPanel.tsx` |
| Python 默认系统 `python3` 为 3.9 导致类型联合语法报错 | 所有测试与判定命令显式使用项目虚拟环境 `/opt/miniconda3/bin/python3.13 -m pytest -o addopts=""` |

## 8. 子规划清单

规划模型和实施模型由用户指定。

| 子规划 | 文件名（先放 `pending/`） | 内容 | 差距 | 波次 | 依赖 | 规划模型（用户指定） | 实施模型（用户指定） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S-01 | `2026-12-29-nlp-01-live-cua-core.plan.md` | 实时桌面操控核心协议（`C-01` + `C-02`：6 段时钟、代际栅栏、动作后校验、安全门禁、变化门控推帧、行级命令流、本地旁路、滚动上下文与磁盘召回） | G-01, G-02 | W1 | 无 | Gemini 4 Neon | Grok 4.7 |
| S-02 | `2026-12-29-nlp-02-prv-engine.plan.md` | PRV 产品需求视频与同源验收实录引擎（`C-03`：Schema 与落盘、ffmpeg MP4 + HTML 回放合成器、PRV vs 验收实录步骤级对比器） | G-03 | W1 | 无 | Gemini 4 Neon | Muse Ember 1.1 |
| S-03 | `2026-12-29-nlp-03-near-browser-prv.plan.md` | Near 内置浏览器聚焦圈注脚本与 PRV/验收步骤录制状态机（`C-04`：Guest 圈注与清除、录制状态机、`Esc×2`/接管抢占、manifest 导出） | G-04 | W1 | 无 | Gemini 4 Neon | Grok 4.7 |
| S-04 | `2026-12-29-nlp-04-studio-prv-api-tools.plan.md` | Studio 独立 PRV Router 与 Meta-Agent 工具接入（`C-05`，待 W1 合入后起草） | G-05 | W2 | S-01, S-02 | Gemini 4 Neon | Grok 4.7 / Muse Ember 1.1 |
| S-05 | `2026-12-29-nlp-05-near-prv-ui-focus-bridge.plan.md` | Near WorkPanel PRV 录制/并排对比 UI 与 Focus Mode 语音联动（`C-06`，待 W1 合入后起草） | G-05 | W2 | S-02, S-03, S-04 | Gemini 4 Neon | Grok 4.7 / Muse Ember 1.1 |
| S-06a | `2026-12-29-nlp-06a-cua-helper-daemon.plan.md` | 独立权限隔离本地 CUA Helper 守护进程、跨平台驱动抽象与逐应用信任门禁（`C-06` Python 侧） | G-06 | W3 | S-01 | Gemini 4 Neon | Muse Ember 1.1 |
| S-06b | `2026-12-29-nlp-06b-desktop-overlay-helper-bridge.plan.md` | Electron 全屏透明点击穿透圈注 Overlay 与主进程 CUA Helper 桥接（`C-06` Electron 侧） | G-06 | W3 | S-05 | Gemini 4 Neon | Grok 4.7 |

**合入顺序：** Wave 1 的 `S-01`、`S-02`、`S-03` 改动文件完全互不相交，可并行实施、按任意顺序合入。

**起草节奏：** 本次仅起草 Wave 1 的 `S-01`、`S-02`、`S-03`。Wave 1 验证并合入后，再基于实际落地的模块接口起草 Wave 2 的 `S-04`、`S-05`。

### 验收门

| 波次 | 进入下一波的条件 | 验证人（用户指定） |
| --- | --- | --- |
| W1 | `S-01`、`S-02`、`S-03` 全部判定命令退出码为 0：`/opt/miniconda3/bin/python3.13 -m pytest -o addopts="" tests/test_live_cua_protocol.py tests/test_live_cua_stream.py tests/test_prv_engine.py -q` 且 `(cd desktop && npx vitest run src/components/work-panel/browser-prv-overlay.test.ts src/components/work-panel/browser-prv-recorder.test.ts && npx tsc --noEmit)` 通过，且 `S-02` 实测产出非空 `output.mp4`、`replay.html`、`compare.html` | script |
| W2 | `S-04`、`S-05` 单测与 `desktop` build 通过，且 `agx serve` 冷启动冒烟 `/api/session`、`/api/avatars`、`/api/sessions`、`/api/prv/runs` 均返回 HTTP 200 | script |
| W3 | `S-06` 独立 Helper 握手鉴权、全屏穿透 Overlay 与逐应用授权测试通过，且不影响无 Helper 环境降级运行 | script |

## 9. 子规划必须包含的内容

1. 标题，随后四行：`Planned-with`、`Suggested-Impl-Model`、`Plan-Kind: sub`、`Parent-Plan: 2026-12-29-near-live-prv-master`。
2. Goal：一句话。
3. 根因与证据：对应的 G-编号，实际读过的文件路径、符号、行号。
4. In scope / Out of scope：Out of scope 至少包含第 3.2 节里相关的条目。
5. 契约引用：实现哪些 C-编号，字段原样照抄。
6. 改动清单：文件路径、函数或类名、锚点代码、改之前和改之后。
7. FR / NFR / AC：每条 FR 至少一条 `AC-<FR 号>.<序号>`，写明测试文件、测试函数、断言点。
8. 测试命令：能直接复制运行。
9. 完成判定：一条命令，退出码为 0 就算这份子规划做完了。验证人运行的就是这一条。
10. 回滚方式。
11. 越界边界：不得碰的文件或函数。

一个子规划最多跨两个技术栈。跨三个就拆开。

## 10. 变更记录

| 日期 | 变更 | 原因 |
| --- | --- | --- |
| 2026-12-29 | 初稿 | 依据 `research/near-live-prv/brief.md` 与内部实时桌面操控深度调研建立三波主规划并冻结 `C-01`~`C-06` 契约 |
| 2026-12-29 | 冻结 `C-06` 跨进程 NDJSON 契约并按技术栈将 W3 拆为 `S-06a`（Python）与 `S-06b`（Electron） | 遵循单份子规划不超过两个技术栈原则，使 W3 可并行实施并明确 UDS/TCP 发现与降级契约 |
