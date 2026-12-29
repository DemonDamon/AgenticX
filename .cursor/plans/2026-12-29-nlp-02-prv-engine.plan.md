# SP-02: PRV 产品需求视频与同源验收实录合成及对比引擎

Planned-with: Gemini 4 Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-29-near-live-prv-master
Trace: 1

**起草时核对过的仓库状态：** `main@e685d02ab`，2026-12-29。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在 `agenticx/tools/prv/` 下落地 PRV（产品需求视频）与同源端到端验收实录的完整引擎：支持结构化步骤与截图帧落盘、通过本机 `ffmpeg` 合成带聚焦标注与步骤字幕的 MP4（缺失 `ffmpeg` 时优雅降级为离线交互式 `replay.html`），并支持将一条 `prv` 基准与一条 `acceptance` 实录按步骤对齐生成 `compare_report.json` 和并排对比页 `compare.html`。

## 2. 根因与证据

对应主规划 `G-03`（`research/near-live-prv/brief.md`）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 仓库内尚无 `agenticx/tools/prv/` 包与视频合成对比能力 | `agenticx/tools/` 目录结构核对 | N/A |
| 现有浏览器工具已能保存单帧 PNG 截图到 `~/.agenticx/desktop-use/` | `agenticx/cli/agent_tools.py` (`_agenticx_desktop_use_dir`) | 3768-3773 |
| 本机已具备 `/opt/homebrew/bin/ffmpeg`（8.0）支持真实 MP4 合成验证 | 本机环境核对 (`which ffmpeg`) | N/A |

## 3. In scope / Out of scope

### In scope

- 新增 `agenticx/tools/prv/__init__.py`
- 新增 `agenticx/tools/prv/models.py`（`BBox`、`PrvStep`、`PrvManifest`、`ComposeResult`、`StepCompareItem`、`CompareReport` 及严格 JSON 序列化/校验）
- 新增 `agenticx/tools/prv/store.py`（`PrvRunStore`：创建/加载/列出运行目录、追加 `steps.jsonl`、写入截图帧、防止路径穿越）
- 新增 `agenticx/tools/prv/composer.py`（`PrvComposer`：始终生成自包含离线 `replay.html`，`ffmpeg` 可用时叠加聚焦高亮框并合成 H.264/yuv420p `output.mp4`，缺失 `ffmpeg` 时返回结构化降级状态）
- 新增 `agenticx/tools/prv/comparator.py`（`PrvAcceptanceComparator`：按步骤对齐 `prv` 与 `acceptance`，计算文本/状态与图像字节/像素差异，落盘 `compare_report.json` 与自包含并排对比页 `compare.html`）
- 新增单元测试与真实合成测试 `tests/test_prv_engine.py`

### Out of scope

- 不修改 `agenticx/studio/server.py`、`agenticx/cli/agent_tools.py`（REST Router 与工具注册留在 Wave 2 `S-04`）。
- 不修改 `desktop/**` 或 `enterprise/**`。
- 不调用任何外部云端 TTS 或文生视频 API；离线合成仅用本机标准库 + 已有 `Pillow`（如可用，缺省亦可用纯标准库 PNG 读写或 `ffmpeg drawbox` 兜底）+ 本机 `ffmpeg`。

## 4. 契约引用

完整实现主规划 `C-03`：

- 目录布局：`<root>/<session_id>/<run_id>/`（默认 `Path.home() / ".agenticx" / "prv"`），包含：
  - `manifest.json`
  - `steps.jsonl`
  - `frames/step_0001.png` ...
  - `output.mp4`（`ffmpeg` 可用时）
  - `replay.html`（始终生成）
  - `compare_report.json`、`compare.html`（对比时生成）
- 冻结 JSON 字段：
  - `BBox`: `x`, `y`, `width`, `height`（整数，`width >= 0, height >= 0`）
  - `PrvStep`: `step_index`, `timestamp_ms`, `action`, `target_label`, `selector_hint`, `bbox`, `narration`, `caption`, `frame_relpath`, `verify_status`, `generation_id`, `duration_ms`
  - `PrvManifest`: `schema_version` (`"1.0"`), `run_id`, `session_id`, `kind` (`"prv" | "acceptance"`), `title`, `baseline_run_id`, `created_at_ms`, `completed_at_ms`, `status` (`"recording" | "stopped" | "composed" | "degraded"`), `step_count`, `video_relpath`, `replay_html_relpath`
- `PrvComposer.compose(run_dir: Path, *, prefer_ffmpeg: bool = True, ffmpeg_bin: Optional[str] = None) -> ComposeResult`：
  - 无 `ffmpeg`（或 `prefer_ffmpeg=False`）时：`ok=True, degraded=True, degrade_reason="ffmpeg_not_found"`（或 `"ffmpeg_disabled"`），`video_path=None`，`replay_html_path` 指向有效 HTML，`manifest.status = "degraded"`。
  - 有 `ffmpeg` 且存在有效 PNG 帧时：生成非空 `output.mp4`（`video_path` 非空，`degraded=False`），`manifest.status = "composed"`。
  - 0 步骤时返回 `ok=False, error="no_steps"`，不生成损坏视频。
- `PrvAcceptanceComparator.compare(prv_dir: Path, acceptance_dir: Path, output_dir: Optional[Path] = None, visual_diff_threshold: float = 0.15) -> CompareReport`：
  - 每步状态：`"matched" | "drifted" | "failed" | "missing" | "extra"`；
  - `pass_rate = matched_count / max(1, baseline_step_count)`；
  - `overall_status = "passed"` 当且仅当 `baseline_step_count > 0` 且 `matched_count == baseline_step_count` 且无 `failed`/`drifted`/`missing`；
  - 输出 `compare_report.json` 与 `compare.html`。

### 关键决策与不变量

- Python 编码规范铁律：每个模块文件头含 `Author: Damon Li` docstring，全英文注释与 docstring，严禁相对导入，严禁代码内 emoji。
- 安全不变量：`session_id` 与 `run_id` 必须经过严格安全字符校验（禁止 `..`、`/`、`\`），确保所有落盘路径严格位于 `root` 之下。
- HTML 安全不变量：`replay.html` 与 `compare.html` 中所有用户输入字段（`title`, `target_label`, `narration`, `caption`）必须做 `html.escape()` 转义，杜绝 XSS。
- 图像差异计算不变量：若环境装有 `PIL.Image` 则按缩放后 RGB 平均绝对差归一化至 `[0.0, 1.0]`；若无 `PIL` 则退回确定性 PNG 解码或字节对比，保证无额外强依赖。

## 5. 改动清单

### T-1 新增 `agenticx/tools/prv/models.py` 与 `agenticx/tools/prv/store.py`

- 位置：新建 `models.py` 定义 `BBox`、`PrvStep`、`PrvManifest`、`ComposeResult`、`StepCompareItem`、`CompareReport` 及 `to_dict()` / `from_dict()`；新建 `store.py` 定义 `PrvRunStore`。
- 改之前：无此文件。
- 改之后：严格按 `C-03` 字段名与枚举值实现序列化、反序列化、运行目录创建、`steps.jsonl` 与 PNG 帧落盘及路径穿越防御，并配 `tests/test_prv_engine.py` 对应 TDD 用例。

### T-2 新增 `agenticx/tools/prv/composer.py`

- 位置：新建文件，定义 `PrvComposer`。
- 改之前：无此文件。
- 改之后：生成自包含离线 `replay.html`（支持单步切换、聚焦高亮 `bbox` 叠加、旁白与字幕展示）；当 `ffmpeg` 可用时，使用 `ffmpeg` concat demuxer + `drawbox`（高亮聚焦框）合成标准 `libx264` + `yuv420p` MP4，并在 `manifest.json` 中更新 `status`、`video_relpath`、`replay_html_relpath`；当 `ffmpeg` 不可用时，写入 `status="degraded"` 并返回清晰 `degrade_reason`；配 `tests/test_prv_engine.py` 真实合成与降级用例。

### T-3 新增 `agenticx/tools/prv/comparator.py`、`agenticx/tools/prv/__init__.py` 与对比/安全用例

- 位置：新建 `comparator.py` 定义 `PrvAcceptanceComparator`；新建 `__init__.py` 统一导出公共 API；在 `tests/test_prv_engine.py` 补全对比与 XSS 转义测试（用纯标准库 `zlib`+`struct` 构造测试 PNG 帧）。
- 改之前：无此文件。
- 改之后：加载 `prv` 与 `acceptance` 两个运行目录的步骤，按 `step_index` 逐一比对 `action`、`target_label`、`verify_status` 与视觉差异率，生成 `CompareReport`，落盘 `compare_report.json` 与自包含并排对照页 `compare.html`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 创建 PRV 或验收运行并追加带截图帧的步骤，THEN `manifest.json`、`steps.jsonl` 与 `frames/step_NNNN.png` 正确落盘，非法 `session_id`/`run_id` 抛出 `ValueError`。
  - AC-1.1 [normal, security]：验证运行创建、多步追加与读取还原，以及含 `../` 的路径穿越被拒绝。
- **FR-2**：WHEN 对包含有效 PNG 帧的 PRV 目录执行 `PrvComposer.compose()` 且本机存在 `ffmpeg`，THEN 生成非空 `output.mp4` 和自包含 `replay.html` 且 `manifest.status == "composed"`。
  - AC-2.1 [normal, empty_error]：验证真实 `ffmpeg` 合成产出有效 MP4（文件头含 `ftyp`）与 `replay.html`，以及 0 步骤返回 `ok=False, error="no_steps"`。
- **FR-3**：WHEN `ffmpeg` 不存在或显式禁用，THEN `PrvComposer.compose()` 不报错崩溃，返回 `degraded=True, degrade_reason="ffmpeg_not_found"` 并仍生成完整 `replay.html` 且更新 `manifest.status == "degraded"`。
  - AC-3.1 [degraded]：传入不存在的 `ffmpeg_bin` 断言结构化降级与 HTML 正常产出。
- **FR-4**：WHEN 对比一条 `prv` 基准与一条 `acceptance` 实录，THEN 正确判定 `matched` / `drifted` / `failed` / `missing`、`pass_rate` 与 `overall_status`，并落盘 `compare_report.json` 与 HTML 转义安全的并排对比页 `compare.html`。
  - AC-4.1 [matched, drifted_failed_missing, xss_escape]：验证全通过、混合异常及含 `<script>` 标题/旁白时的 HTML 转义安全。
- **NFR-1**：单测全部在 `tmp_path` 中运行，不污染 `~/.agenticx/prv/`，总耗时低于 10 秒。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | normal | Q-1 | T-1 | `tests/test_prv_engine.py::test_store_create_append_and_load_roundtrip` | 创建 `prv` 运行追加 2 步含 PNG 帧，断言 `manifest.step_count == 2`、帧文件存在且字段完整还原 |
| AC-1.1 | security | Q-3 | T-1 | `tests/test_prv_engine.py::test_store_rejects_path_traversal` | 传入 `../escape` 作为 `session_id` 或 `run_id` 断言抛出 `ValueError` |
| AC-2.1 | normal | Q-1 | T-2 | `tests/test_prv_engine.py::test_composer_builds_real_mp4_and_replay_html` | 构造 2 帧有效 PNG 执行合成，断言 `output.mp4` 存在且大小 > 1KB 含 `ftyp`、`replay.html` 含步骤字幕、`manifest.status == "composed"` |
| AC-2.1 | empty_error | Q-1 | T-2 | `tests/test_prv_engine.py::test_composer_rejects_empty_run` | 0 步骤运行执行合成断言 `ok is False` 且 `error == "no_steps"` |
| AC-3.1 | degraded | Q-1 | T-2 | `tests/test_prv_engine.py::test_composer_degrades_gracefully_without_ffmpeg` | 指定不存在的 `ffmpeg_bin` 断言 `ok is True`、`degraded is True`、`degrade_reason == "ffmpeg_not_found"`、`replay.html` 存在、`manifest.status == "degraded"` |
| AC-4.1 | matched | Q-1 | T-3 | `tests/test_prv_engine.py::test_comparator_all_matched_passes` | 基准与验收两步一致且同帧，断言 `overall_status == "passed"`、`pass_rate == 1.0`、`compare_report.json` 与 `compare.html` 落盘 |
| AC-4.1 | drifted_failed_missing | Q-1 | T-3 | `tests/test_prv_engine.py::test_comparator_detects_drift_failure_and_missing` | 构造 3 步基准 vs 2 步验收（第 1 步画面/标签漂移、第 2 步 `mismatch`、第 3 步缺失），断言各步状态精确匹配且 `overall_status == "failed"` |
| AC-4.1 | xss_escape | Q-3 | T-3 | `tests/test_prv_engine.py::test_html_outputs_escape_script_tags` | 标题与旁白含 `<script>alert(1)</script>`，断言 `replay.html` 与 `compare.html` 中不包含未转义 `<script>` |

## 7. 测试命令

```bash
/opt/miniconda3/bin/python3.13 -m pytest -o addopts="" tests/test_prv_engine.py -v
```

### 7.1 完成判定

- 判定命令：`/opt/miniconda3/bin/python3.13 -m pytest -o addopts="" tests/test_prv_engine.py -q`

## 8. 回滚方式

删除新增的 `agenticx/tools/prv/` 与 `tests/test_prv_engine.py`（或回退对应提交）。

## 9. 越界边界（no-scope-creep）

```text
agenticx/tools/prv/*.py
tests/test_prv_*.py
```

- 不得碰的文件或函数：`agenticx/studio/server.py`、`agenticx/cli/agent_tools.py`、`agenticx/tools/live_cua/**`、`desktop/**`、`enterprise/**`。
- 清单以外的改动一律先问用户。
