# SP-06c: macOS 原生桌面捕获与事件注入驱动及安全启用门

Planned-with: Gemini 4 Neon
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-29-near-live-prv-master
Trace: 1

**起草时核对过的仓库状态：** `main@6aace1648`，2026-12-29。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

将 `MacOSAxDriver` 从能力探针升级为真实可用的 macOS 桌面驱动：通过 Python 标准库 `ctypes` 调用 CoreGraphics 完成屏幕捕获与鼠标/键盘/滚轮事件注入（`screencapture` 仅作捕获兜底），并以 `AGX_LIVE_CUA_NATIVE=1` 作为强制启用门，确保自动化测试默认零真实输入注入。

## 2. 根因与证据

对应主规划 `G-06`（`research/near-live-prv/brief.md`）。`SP-06a` 已落地 Helper 守护进程、逐应用信任与跨平台驱动抽象（`e10c912b6`），但原生驱动仍为探针。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 原生驱动基类明确未实现捕获与执行，当前仅做平台探针 | `agenticx/tools/live_cua/drivers.py` (`_NativePlatformDriver.capture_frame`, `_NativePlatformDriver.execute_action`) | 276-291 |
| `MacOSAxDriver` 目前仅继承探针基类，无独立实现 | `agenticx/tools/live_cua/drivers.py` (`MacOSAxDriver`) | 295-300 |
| Helper 执行流水线已在驱动调用前完成鉴权、抢占、信任、代际与风险门禁 | `agenticx/tools/live_cua/helper_server.py` (`CuaHelperServer._execute_action`) | 460-577 |
| 本机为 macOS 15.6.1，且 `screencapture`、`osascript`、`swiftc` 可用，CoreGraphics 关键符号可由 `ctypes` 加载 | 本机环境核对（2026-12-29） | N/A |

## 3. In scope / Out of scope

### In scope

- 修改 `agenticx/tools/live_cua/drivers.py` 中的 `MacOSAxDriver`：新增可注入后端协议/默认 CoreGraphics 后端、启用门、屏幕捕获、`click` / `type` / `press` / `scroll` / `drag` / `highlight` 事件映射与执行计数。
- 新增 `tests/test_live_cua_macos_driver.py`：使用伪后端验证事件序列、启用门拦截、参数归一化与捕获采样；默认不向真实桌面注入任何输入。

### Out of scope

- 不修改 `agenticx/tools/live_cua/helper_server.py`、`helper_client.py`、`helper_protocol.py`、`protocol.py`、`verifier.py`、`frame_gate.py`、`stream_parser.py`、`context_budget.py` 的行为。
- 不把 Windows UIA / Linux AT-SPI 探针冒充真实驱动；二者保持失败关闭，仅更新能力语义说明（如需在计划中提及）。
- 不修改 `desktop/**`、`agenticx/studio/**`、`agenticx/cli/**`、`enterprise/**`。
- 不新增第三方 Python 依赖；真实后端仅用标准库 `ctypes`、`subprocess`、`tempfile` 与系统 CoreGraphics / `screencapture`。

## 4. 契约引用

实现主规划 `C-06` 的 macOS 驱动侧，并复用 `C-01`/`C-02` 数据结构：

- 启用门：环境变量 `AGX_LIVE_CUA_NATIVE=1`。未设置或不为 `1` 时，`capture_frame()` 与 `execute_action()` 均抛出 `PermissionError("native execution disabled; set AGX_LIVE_CUA_NATIVE=1")`，且不得调用任何后端输入方法。
- 能力探针：`capabilities()` 在 `sys.platform == "darwin"` 且 CoreGraphics 可加载时返回 `available=True`；未启用时 `missing_permissions` 必须包含 `"screen_recording"` 与 `"accessibility"`，已启用时二者可为空（系统授权仍由 macOS 决定）。
- 捕获：优先 CoreGraphics 窗口列表图像并采样为 `16x16` 灰度缩略图（`DriverFrame.width == 16`、`height == 16`、`len(gray_thumb) == 256`、值域 `0..255`）；CoreGraphics 返回空图像时回落 `/usr/sbin/screencapture -x -t png` 并用标准库 PNG 解码采样，临时文件用后删除。
- 执行结果：成功时返回 `{"executed": True, "action": str, "driver_name": "MacOSAxDriver", "frame": DriverFrame.to_dict(), "execution_count": int}`，与 `DryRunMemoryDriver.execute_action` 形状一致。
- 后端注入点：`MacOSAxDriver(backend=None)`；测试可注入伪后端记录 `warp_mouse`、`mouse_event`、`key_event`、`scroll_event` 调用，生产默认构建 CoreGraphics 后端。

### 关键决策与不变量

- Python 编码规范铁律：文件头保留 `Author: Damon Li`，全英文注释与 docstring，无 emoji，无相对导入。
- 安全不变量：启用门未打开时，后端输入方法调用次数必须为 0；未知 `action` 必须抛出 `ValueError` 且不得调用后端。
- 坐标不变量：`click` 缺少显式 `x`/`y` 时必须从合法 `bbox` 中心推导，`bbox` 非法（负宽高）抛出 `ValueError`。

## 5. 改动清单

### T-1 在 `drivers.py` 中实现 `MacOSAxDriver` 真实捕获与事件注入

- 位置：`agenticx/tools/live_cua/drivers.py` 的 `_NativePlatformDriver` 与 `MacOSAxDriver`（当前约 226-300 行）。
- 改之前：`capture_frame()` 与 `execute_action()` 在可用平台也直接抛出 “not implemented”。
- 改之后：为 `MacOSAxDriver` 增加后端注入、启用门、CoreGraphics/截图兜底捕获、`click`/`type`/`press`/`scroll`/`drag`/`highlight` 映射、帧计数与执行计数；Windows/Linux 探针保持失败关闭。

### T-2 新增 `tests/test_live_cua_macos_driver.py` 覆盖启用门、事件映射与捕获采样

- 位置：新建 `tests/test_live_cua_macos_driver.py`。
- 改之前：无 macOS 驱动专项测试。
- 改之后：使用伪后端与 monkeypatch 环境变量验证未启用拦截、六类动作事件序列、`bbox` 中心推导、未知动作拒绝及捕获灰度采样；不调用真实桌面输入。

## 6. FR / NFR / AC

- **FR-1**：WHEN 未设置 `AGX_LIVE_CUA_NATIVE=1` 并调用 `MacOSAxDriver.capture_frame()` 或 `execute_action()`，THEN 抛出 `PermissionError` 且后端输入/捕获计数为 0。
  - AC-1.1 [native_disabled]：验证未启用时捕获与点击均被拦截且伪后端零调用。
- **FR-2**：WHEN 已启用且以 `action=click`、`bbox` 或 `x`/`y` 执行点击，THEN 后端收到移动、按下、抬起序列并返回 `executed=True`。
  - AC-2.1 [click_by_bbox]：验证 `bbox` 中心推导结果正确且事件序列为移动→按下→抬起。
- **FR-3**：WHEN 已启用并执行 `type`、`press`、`scroll`、`drag`，THEN 分别产生文本键事件、按键（含修饰键解析）、滚轮事件与拖拽移动序列；未知动作抛出 `ValueError`。
  - AC-3.1 [type_press_scroll_drag, unknown_action]：验证四类动作的伪后端事件序列与未知动作拒绝。
- **FR-4**：WHEN 已启用并调用 `capture_frame()`，THEN 返回 `16x16`、`256` 个 `0..255` 灰度样本的 `DriverFrame`；`capabilities()` 在 darwin 上报告实现可用且启用状态与缺失权限字段一致。
  - AC-4.1 [capture_sampling, capabilities]：验证伪后端捕获采样结果与能力探针字段。
- **NFR-1**：全部测试使用伪后端，不向宿主桌面注入真实输入；新增代码零第三方依赖。

### 覆盖矩阵

| AC | 场景 | 来源 | 任务 | 验证位置 | 断言 |
| --- | --- | --- | --- | --- | --- |
| AC-1.1 | native_disabled | Q-3 | T-1 | `tests/test_live_cua_macos_driver.py::test_macos_driver_requires_native_opt_in` | 未设 `AGX_LIVE_CUA_NATIVE=1` 时断言捕获与点击均抛 `PermissionError` 且伪后端调用数为 0 |
| AC-2.1 | click_by_bbox | Q-1 | T-1 | `tests/test_live_cua_macos_driver.py::test_macos_driver_click_uses_bbox_center` | 传入 `bbox={"x": 100, "y": 50, "width": 40, "height": 20}` 并启用时断言移动到中心点 `(120, 60)` 且事件序列为移动、按下、抬起 |
| AC-3.1 | type_press_scroll_drag | Q-1 | T-1 | `tests/test_live_cua_macos_driver.py::test_macos_driver_maps_type_press_scroll_and_drag` | 断言 `type` 产生文本键事件、`press="cmd+c"` 含 command 修饰键、`scroll` 产生滚轮事件、`drag` 产生移动/按下/拖动/抬起序列 |
| AC-3.1 | unknown_action | Q-1 | T-1 | `tests/test_live_cua_macos_driver.py::test_macos_driver_rejects_unknown_action` | 传入 `action="teleport"` 断言抛出 `ValueError` 且伪后端零调用 |
| AC-4.1 | capture_sampling | Q-1 | T-2 | `tests/test_live_cua_macos_driver.py::test_macos_driver_capture_samples_grayscale_thumbnail` | 伪后端返回已知 RGBA 采样源时断言结果为 `16x16`、`len(gray_thumb)==256` 且样本值域在 `0..255` |
| AC-4.1 | capabilities | Q-1 | T-1 | `tests/test_live_cua_macos_driver.py::test_macos_driver_capabilities_reflect_opt_in_state` | 未启用时断言 `missing_permissions` 含 `screen_recording` 与 `accessibility`；启用后断言二者不再缺失 |

## 7. 测试命令

```bash
/opt/miniconda3/bin/python3.13 -m pytest -o addopts="" tests/test_live_cua_macos_driver.py tests/test_live_cua_helper.py tests/test_live_cua_protocol.py tests/test_live_cua_stream.py -v
```

### 7.1 完成判定

- 判定命令：`/opt/miniconda3/bin/python3.13 -m pytest -o addopts="" tests/test_live_cua_macos_driver.py tests/test_live_cua_helper.py tests/test_live_cua_protocol.py tests/test_live_cua_stream.py -q`

## 8. 回滚方式

删除 `tests/test_live_cua_macos_driver.py` 并回退 `drivers.py` 中 `MacOSAxDriver` 的对应提交即可恢复探针行为。

## 9. 越界边界（no-scope-creep）

```text
agenticx/tools/live_cua/drivers.py
tests/test_live_cua_macos_driver.py
```

- 不得碰的文件或函数：`agenticx/tools/live_cua/helper_server.py`、`helper_client.py`、`helper_protocol.py`、`protocol.py`、`verifier.py`、`frame_gate.py`、`stream_parser.py`、`context_budget.py`、`desktop/**`、`agenticx/studio/**`、`enterprise/**`。
- 清单以外的改动一律先问用户。
