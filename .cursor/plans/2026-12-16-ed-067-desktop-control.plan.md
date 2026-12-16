# ED-067 桌面操控（操作电脑上的其他应用）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码树 `03-desktop` 分支 `feat/ed-desktop`，两边提交都是 `620e415d9f6167df5e2c6b0c710f862116fd6f44`，2026-12-16。起草时先在 03-desktop 执行 `git merge --ff-only integration/enterprise-delivery`（`0d71c10d1` 快进到 `620e415d9`，只快进、无合并提交）再只读核对，未改该树任何文件，未触发任何真实键鼠/截屏动作。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

`Planned-with` 按本次 `new-plan --plan-model` 命令填写。实际起草本文件的会话模型是 Muse Ember 1.1。

---

## 1. Goal

用一条不连网的合成测试，把已经存在的桌面操控三件套（`desktop_screenshot` / `desktop_mouse_click` / `desktop_keyboard_type`）在 Python 处理层的现有行为钉死：开关 `computer_use.enabled` 关时工具不挂载、handler 回明确未启用文案；开时截图落盘并回读（路径 + 小图内联 base64），点击/键入在调用前逐次走现有确认门，参数非法在确认前本地拒绝，无人值守时确认门直接拦下。不新增任何 GUI 自动化引擎、不新增应用启动工具，清单保持黄色，目标机真实操控保持 blocked。

```mermaid
flowchart LR
  cfg["config.yaml computer_use.enabled"] --> merge["merge_computer_use_tools_into"]
  merge -->|"true"| tools["Studio 会话工具表 +3"]
  merge -->|"false"| none["工具不可见"]
  tools --> shot["desktop_screenshot"]
  tools --> click["desktop_mouse_click"]
  tools --> kbd["desktop_keyboard_type"]
  shot --> confirm["_confirm（risk=computer_use）"]
  click --> confirm
  kbd --> confirm
  confirm -->|"拒绝"| cancelled["CANCELLED，零执行"]
  confirm -->|"允许"| mac["macOS: screencapture"]
  confirm -->|"允许"| py["pyautogui（点击/键入；他平台截图）"]
  shot --> readback["{path, bytes, image_base64?} 回模型"]
```

## 2. 根因与证据

对应主规划 G-03（桌面端侧，WT03）。主规划第 8 节 W2 队列枚举 WT03 为 024–025、058–060、063–066、068、070，未列 067；本条 ED-067 经用户 3B 批次提前 admitted（sheet seq 67，清单原文「桌面操控：操作电脑上的其他应用」，通用描述、可中标后做），不在 W2 必测关联队列内，本条只补已有操控面的离线回归。

复核文件 `../wave0/03-review.md` 已通读：全文没有点名 ED-067（第 1 行基线、第 5 至 11 行逐项修正均未提本条），因此本条按 `../wave0/03.md` ED-067 行执行，不自创口径。03.md 该行记为 A 已有待验：截图/鼠标/键盘工具已有但默认关闭、需重启生效且敏感操作确认门禁、依赖桥接进程可用性；期望「开关开启后重启应用，让其截图并点击/输入目标应用，确认弹窗与完成回显；关闭时工具不可见」。注意 03.md 的「桥接进程」一词与现行实现不符：现行三件套没有桥进程，handler 直接在本机进程内调 `screencapture`/`pyautogui`（见下表第 5、8 行），本条按代码事实立计划。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| agent 可见的工具只有三件，登记在 `COMPUTER_USE_TOOLS`：`desktop_screenshot`（截主显示器全屏 PNG 到 `~/.agenticx/desktop-use/`，macOS 用 `screencapture`、他处试 `pyautogui`，`include_base64` 默认 true）、`desktop_mouse_click`（屏幕坐标 `x/y` 必填、`clicks` 默认 1、`button` 仅 left/right/middle，描述自述高风险需确认）、`desktop_keyboard_type`（`text` 必填、`interval_sec` 默认 0.02，描述自述需确认、禁用于秘密）。没有应用启动/聚焦、元素树、按键事件、滚动、拖拽工具 | `agenticx/cli/agent_tools.py` 常量 `COMPUTER_USE_TOOLS`、`COMPUTER_USE_TOOL_NAMES` | 3359 至 3433（工具名 3363、3388、3416）；3437 至 3443 |
| 开关默认关：`ComputerUseSettings.enabled` 默认 `False`（同类还有本条不用的 `desktop_backend`/`denied_categories`/`require_first_access_approval` 等遗留字段）。`computer_use_config_enabled()` 每次调用都重新 `ConfigManager.load()` 读盘（load 走全局+项目两份 YAML 合并，有 stat 指纹缓存），读不到配置回落 `False`（fail-closed）。`merge_computer_use_tools_into` 关时原样返回入表，开时按名去重追加三件套；被删/重复的同名工具不重复加 | `agenticx/cli/config_manager.py` 类 `ComputerUseSettings`、函数 `load`；`agenticx/cli/agent_tools.py` 函数 `computer_use_config_enabled`、`merge_computer_use_tools_into` | config_manager.py 117 至 127、377 至 382；agent_tools.py 3446 至 3451、3454 至 3479 |
| 产品会话的挂载点有四处：`studio_tools_for_session` 建表时先合并三件套；Studio 聊天请求路径与 loop 路径每请求都对有效工具表再合并一次（在 policy 过滤之前）；工具注册表接口 `/api/tools/registry` 仅开关开时才列出三件套（分类 `system`）；分身团队无显式 allowlist 时合并三件套，但有 grant/allowlist 交集时只按 `STUDIO_TOOLS` 名单交集返回——三件套不在 `STUDIO_TOOLS` 里，交集路径下子智能体拿不到它们（现状如此，本条不改，见第 3 节待决定） | 同上，函数 `studio_tools_for_session`；`agenticx/studio/server.py` 聊天建表段、loop 建表段、`GET /api/tools/registry`；`agenticx/runtime/team_manager.py` 方法 `_build_toolset` | agent_tools.py 3730 至 3733；server.py 5076、6141、7199 至 7201、7233、7247 至 7259；team_manager.py 596 至 633（合并 624，交集返回 627 至 633） |
| 分发按工具名直调三个 handler（`dispatch_tool_async` → `_dispatch_tool_async_unredacted`），与 near_browser_* 同一条分发链，入参先过 Studio 安全层校验；截图结果在运行时结果预算里标 `blob`，`tool_search` 延迟工具表里列有 `desktop_screenshot` | 同上，函数 `dispatch_tool_async`、`_dispatch_tool_async_unredacted`；`agenticx/runtime/tool_result_budget.py`、`agenticx/runtime/tool_search.py` | agent_tools.py 14027、14119、14320 至 14325；tool_result_budget.py 37；tool_search.py 95 |
| `desktop_screenshot` handler：开关关回 `_desktop_use_blocked_message()` 全文；无会话回 `ERROR: desktop_screenshot requires an active Studio session`；先 `_confirm`（问题「将在本机截取**全屏**并保存到 ~/.agenticx/desktop-use/ ，是否继续？」，context `{"tool": "desktop_screenshot", "risk": "computer_use"}`），拒回 `_cancelled("桌面截屏未执行", gate)`；目标路径由 `_desktop_screenshot_target_path` 生成（只取 basename、强制 `.png` 后缀、再用 `[A-Za-z0-9._-]+\.png` 全匹配兜底，目录固定 `~/.agenticx/desktop-use/` 不随会话项目目录变）；成功回 JSON `{ok, path, bytes, hint}`，文件 ≤950000 字节且 `include_base64` 为真时内联 `image_base64`，超限只回 `note` 不回图；落盘 stat 失败或捕获抛错回 `{ok: false, error}` JSON | 同上，函数 `_tool_desktop_screenshot`、`_desktop_screenshot_target_path`、`_agenticx_desktop_use_dir`、`_desktop_use_blocked_message`，常量 `_MAX_DESKTOP_SCREENSHOT_BYTES_FOR_B64` | 3823 至 3869；3775 至 3787；3761 至 3766；3768 至 3772；3758 |
| `_capture_display_to_png` 的平台分支：`sys.platform == "darwin"` 时子进程 `screencapture -x -t png <out>`（timeout 90），非零退出把 stderr/stdout 首个非空当 `RuntimeError` 抛出；他平台在线程里 `import pyautogui` 用 `pyautogui.screenshot()` 存图，任何失败包成 `RuntimeError("Screenshot failed ({exc!r}). Install pyautogui ... or use macOS ...")`。没有平台守卫把三件套从 Windows/Linux 会话里藏掉——开关开就挂载，缺依赖时以错误 JSON 暴露 | 同上，函数 `_capture_display_to_png`（内层 `_darwin_screencapture`、`_pyautogui_capture`） | 3789 至 3820 |
| `desktop_mouse_click` handler：开关关/无会话先回对应错误；`x/y` 转 int 失败（bool 除外无特殊处理、缺失/字符串数值外类型）在确认前回 `ERROR: desktop_mouse_click requires integer x and y`；`clicks` 转失败回落 1 并夹到 1–5，`button` 非白名单回落 `left`；确认问题「将在屏幕坐标 ({x}, {y}) 用 pyautogui 执行 {clicks} 次 {button} 点击，是否继续？」，context 带 `"x"`/`"y"`，拒回 `_cancelled("桌面点击未执行", gate)`；允许后线程内 `pyautogui.click(x, y, clicks, button)`，成功回 `{ok, x, y, clicks, button}`，失败回 `{ok: false, error, hint}`（提示装 pyautogui 与 macOS 辅助功能权限） | 同上，函数 `_tool_desktop_mouse_click` | 3871 至 3921 |
| `desktop_keyboard_type` handler：开关关/无会话先回对应错误；空文本回 `ERROR: desktop_keyboard_type requires non-empty text`，超 8000 字回 `ERROR: text too long (max 8000 chars)`，二者在确认前本地拒绝；`interval_sec` 转失败回落 0.02 并夹到 0–1；预览取文本前 120 字（长文本 117 字+`...`），确认问题「将通过 pyautogui 输入键盘文本（预览）：{preview!r} — 是否继续？」，context `{"tool": "desktop_keyboard_type", "risk": "computer_use"}`，拒回 `_cancelled("桌面键入未执行", gate)`；允许后线程内 `pyautogui.write(text, interval)`，成功回 `{ok, chars}`，失败回带 hint 的错误 JSON（提示部分字符仅 ASCII） | 同上，函数 `_tool_desktop_keyboard_type` | 3924 至 3970 |
| 确认门本体：三件套每次执行前都调 `_confirm(...)`。`_confirm` 在调 gate 前有两条显式配置豁免——`permissions.allowed_tools` 命中工具名（fnmatch，`tool_allowed_without_confirm`）或路径命中白名单时自动放行并审计（`source=allow_rule`）；无人值守工作区脚本规则对三件套无路径命中、本条不涉及。会话 sticky 允许只对非受保护请求生效（`is_protected_confirm` 为真时跳过）。受保护时把后端唯一出处文案 `protected_reason` 塞进 context（`computer_use` → 「这条操作会读取或控制本机桌面」）。豁免的另一面：`risk_categories` 里类别命中 `NEVER_AUTO_APPROVED_CATEGORIES` 时 allow 规则不生效，但三件套 context 不带 `risk_categories`，故该档不拦截三件套 | 同上，函数 `_confirm`、`tool_allowed_without_confirm`、`_cancelled`；`agenticx/runtime/confirm.py` 常量 `PROTECTED_CONFIRM_RISKS`、`PROTECTED_CONFIRM_REASONS` | agent_tools.py 4430 起（allow 4510 至 4515、sticky 4524 至 4540、protected_reason 4545 至 4547）；130 至 160；4234 至 4244；confirm.py 22 至 24、51 |
| gate 语义：`RiskAwareAutoConfirmGate` 对受保护请求（仅显式 `risk=low` 放行，其余全受保护）无人值守（`unattended=True`）或无 delegate 时立即回 `False` 并记 `decision=blocked_unattended`，永不建 pending future；有 delegate 时转交 delegate 弹真确认。`AsyncConfirmGate` 超时对受保护请求强制 reject（除非走 parked 档）。Studio 的 `_resolve_confirm_gate`：无人值守且 parked 审批开启走 `ParkedApprovalConfirmGate`（登记后等人工在超时内决议），否则 `RiskAwareAutoConfirmGate(unattended=True)`；交互会话全局 auto 时用 RiskAware 包裹 managed gate（受保护仍进 delegate）；普通交互直接用 managed gate。桌面前端镜像：`canReuseConfirmPolicy` 只许 `low`/`non_whitelisted` 复用（`computer_use` 锁「仅本次」、不可 sticky），但 Run Everything（`auto`）下 `shouldAutoApproveConfirm` 直接回 true（含 high），即用户显式全自动档位下前端会自动决议确认卡——这是用户配置的豁免，不是默认行为 | `agenticx/runtime/confirm.py` 类 `RiskAwareAutoConfirmGate`、`AsyncConfirmGate`、`ParkedApprovalConfirmGate`；`agenticx/studio/server.py` 函数 `_resolve_confirm_gate`；`desktop/src/utils/confirm-scope.ts` 函数 `canReuseConfirmPolicy`、`shouldAutoApproveConfirm`；其调用点 `desktop/src/App.tsx` | confirm.py 320 至 377（判定 344 至 360）、210 至 259（超时 237 至 239）、380 至 470；server.py 2302 至 2328；confirm-scope.ts 54 至 59、87 至 96；App.tsx 2216 |
| 设置面：安全设置 Tab 内嵌 `ComputerUsePanel`（单开关，load 失败提示、save 失败回滚开关并透出错误详情）。preload 暴露 `loadComputerUseConfig`/`saveComputerUseConfig`；Electron 主进程 `loadComputerUseEnabled` 只认 bool/字符串 true 形，`load-computer-use-config` 回 `{enabled}`，`save-computer-use-config` 用严格 bool 解析、保留 `computer_use` 其余键再写回同一 config.yaml。中文文案自述「修改后需完全退出并重新打开 Near」（设置页说明语）。注意后端事实与文案不一致：后端逐次读配置、Studio 逐请求重建工具表，探针里同进程翻转开关即时生效（见下表探针行）；文案是否收口不在本条（第 3 节待决定） | `desktop/src/components/settings/security/ComputerUsePanel.tsx`；`desktop/src/components/settings/security/SecurityCenterTab.tsx`；`desktop/electron/preload.ts`；`desktop/electron/main.ts` 函数 `loadComputerUseEnabled`、IPC `load-computer-use-config`/`save-computer-use-config`；`desktop/locales/zh/settings.json` | ComputerUsePanel.tsx 8 至 90；SecurityCenterTab.tsx 17、130；preload.ts 560 至 562；main.ts 1915 至 1925、10973 至 10976、10986 至 11012；zh/settings.json 1287 至 1289 |
| 给模型的提示块：`computer_use.enabled` 为真时系统提示注入「桌面操控」段，点名三件套、写明截图优先调用义务、pyautogui 依赖与 macOS 系统权限、调用前有 confirm 群，并要求用户问能力清单时必须点名三件套；关或读配置失败回空串。与工具表同开关、同读盘口径 | `agenticx/runtime/prompts/meta_agent.py` 函数 `_build_computer_use_capabilities_block` | 229 至 247 |
| 平台与依赖现实：`pyautogui` 不在任何产品依赖清单里（起草时对 `pyproject.toml`、`packaging/`、`desktop/package.json`、`requirements*.txt` 全文检索 `pyautogui` 零命中），三件套在 handler 内调用时才 import，缺失只表现为运行时错误 JSON 的 hint。由此：macOS 截图可零依赖（`screencapture`），但点击/键入在任何平台都要 pyautogui 且 macOS 还需辅助功能权限；Windows/Linux 截图也要 pyautogui。打包版后端是否另行捆绑该依赖无代码证据，本条不宣称 | `agenticx/cli/agent_tools.py` 三处调用点 import；`pyproject.toml` 依赖段（检索零命中） | 3805、3905、3956；pyproject.toml 15（requires-python）、306（python_files） |
| 相邻遗留面不在产品会话里：`DesktopPlatformAdapter`（embodiment 层，pyautogui 截图/点击/键入/滚动，`get_element_tree` 恒空、`find_element` 恒 None、`click(element)` 未实现）与 `ComputerUseResolver`（截图→视觉模型→动作的 fallback 循环）只被各自测试引用，Studio 工具表/分发链没有接线；ED-066 的应用内浏览器面（`near_browser_*`）是浏览器操控、本条不碰。有焦点/语音面（`VoiceFocusMode` 等）与本条无关、明确排除 | `agenticx/embodiment/tools/desktop_adapter.py` 类 `DesktopPlatformAdapter`；`agenticx/tools/resolvers/computer_use_resolver.py` 类 `ComputerUseResolver`；`tests/embodiment/test_desktop_adapter.py`、`tests/tools/test_computer_use_resolver.py` | desktop_adapter.py 31 至 130（元素树 103 至 109）；computer_use_resolver.py 43 至 115 |
| 现有覆盖分层：`tests/` 下全文检索 `desktop_screenshot`/`desktop_mouse_click`/`desktop_keyboard_type`/`COMPUTER_USE_TOOL`/`merge_computer_use` 零命中——handler 层与合并门没有任何测试钉住。已有的只是确认门通用语义：`tests/test_confirm_session_sticky.py` 参数化含 `computer_use`（受保护永不 sticky），桌面 `confirm-scope.test.ts` 覆盖受保护理由镜像与复用锁定、auto 档放行。设置面板 `ComputerUsePanel` 与 Electron IPC 两个 handler 无组件/单测（`desktop/src`、`desktop/tests` 内检索只命中组件本体与 Tab 挂载） | `tests/test_confirm_session_sticky.py`；`desktop/src/utils/confirm-scope.test.ts`；`desktop/src/utils/confirm-remember.test.ts` | test_confirm_session_sticky.py 92；confirm-scope.test.ts 63、71 至 82、104 至 105 |
| 起草时在 03-desktop 的一次性进程里以全假桥实测（进程内替换 `_confirm`、`_capture_display_to_png`、`pyautogui` 模块、`subprocess.run` 与 `sys.platform`，`HOME` 与配置路径指临时目录，未改仓库文件、未执行任何真实截屏/点击/键入）：配置开时 `merge_computer_use_tools_into([])` 恰回三工具名、预置同名时去重、关时回空表，`studio_tools_for_session(None)` 开时含三件套关时不含，meta 提示块开时含三工具名关时空串，同进程改配置即时翻转无缓存假象；三 handler 关时恰回未启用全文且假确认零调用；截图确认拒回 `CANCELLED: 桌面截屏未执行（用户拒绝）` 且捕获零调用、问题与 context 原样（见第 4 节字面量），允时假捕获写 14 字节标记后回 `{ok, path 以 evil.png 结尾（`../../evil.png` 被净化）、bytes 14、hint、image_base64}` 且 b64 解码等于标记字节；点击缺坐标在确认前回 `ERROR: desktop_mouse_click requires integer x and y` 且确认零调用，`clicks=99`/`button="bogus"` 在确认后夹成 5/`left` 并回 `{ok, x, y, clicks: 5, button: "left"}`，pyautogui 置 None 时回 `{ok: false, hint}`；键入空文本/8001 字在确认前回对应 ERROR，截断预览的确认问题与 context 原样，拒回 `CANCELLED: 桌面键入未执行（用户拒绝）`，允且 `interval_sec=5` 时假 `write` 收到间隔 1.0、回 `{ok, chars: 5}`；截图无会话回 `ERROR: desktop_screenshot requires an active Studio session`；`RiskAwareAutoConfirmGate(unattended=True)` 对 `computer_use` context 立即回 False 且 `last_request.decision == "blocked_unattended"`；捕获分支：darwin 假 `subprocess.run` 收到恰 `["screencapture", "-x", "-t", "png", out]`、非零退出抛 stderr 原文的 `RuntimeError`，非 darwin 假 pyautogui 截图落盘，置 None 时 `RuntimeError` 以 `Screenshot failed (` 开头、含 `Install pyautogui` | 同上现有函数，进程内观测 | 见左列函数 |
| 自动化会话面的现状（仅记录）：聊天建表时 automation 分身的屏蔽集只含调度/委派/WorkPanel 桥等工具，不含三件套，即开关开时 automation 会话的工具表里也会出现三件套；执行时由无人值守确认门拦下（parked 档开启时改为等人工决议）。是否应从 automation 工具面直接摘除三件套属策略决定，本条不改（第 3 节待决定） | `agenticx/studio/server.py` automation 建表段 | 5060 至 5076 |

结论：清单动词「操作电脑上的其他应用」在产品里有真实可达入口，但粒度是「对当前前台应用的全屏截图 + 坐标级点击 + 文本键入」，不是应用级启动/聚焦/元素操作——没有启动工具、没有窗口/元素树读回（相邻遗留 adapter 的元素接口也是空实现且未接线），读回只有截图文件/内联图。三件套的开关门、逐次确认门、参数本地校验、无人值守拦截都已在现有机器(minimal wiring)上成立，缺的是离线回归把它们钉住（handler 层现零测试）。本条只钉这三件套的现有行为，生产代码保持不动；「操作目标应用」的应用级语义与真实键鼠落点属目标机取证，不得由本条宣称划线。

## 3. In scope / Out of scope

### In scope

- 在 03-desktop 仓库根新增 `tests/ed067_desktop_control.check.py`。它用临时配置文件驱动真实 `ConfigManager` 开关读盘，用记录型假 `_confirm`、假 `_capture_display_to_png`、假 `pyautogui` 模块与假 `subprocess.run` 调用三个 handler 与捕获分支（见 5.1），全程不执行真实截屏/点击/键入。
- 钉死五组结果：开关开/关时工具合并与提示块跟随（含同进程翻转），关时三 handler 回未启用全文且确认/执行零调用；截图拒绝零捕获、允许回读路径与内联图且文件名被净化、无会话与捕获失败的错误面；点击非法坐标在确认前拒绝、合法参数夹紧后经确认转发假 pyautogui（拒绝时零点击、缺 pyautogui 时错误 JSON 带 hint）；键入校验/拒绝跳过/允许夹紧转发；捕获的 darwin 与非 darwin 分支及缺依赖报错；无人值守确认门对 `computer_use` 的拦截（见第 6 节）。
- 交付记录把离线钉死和清单项分开写：离线命令通过只更新 `offline_pin`；`target_capture` 保持 `blocked`，`sheet` 保持 `yellow`（见第 4 节）。

### Out of scope

- 新的 GUI 自动化引擎、应用启动/聚焦工具（`open`/`xdg-open` 一类经现有 bash 面发出的命令不在本条断言内）、窗口或元素树读取、按键事件/热键、滚动、拖拽、剪贴板注入、多显示器选择。`COMPUTER_USE_TOOLS` 与三个 handler 的现有行为都不改。
- 改开关默认值（默认关 fail-closed 不动）、改「需重启」设置文案、改工具默认挂载策略（automation 会话面、team grant 交集路径）、把 pyautogui 加进产品依赖或打包清单（截面取证前决定）。
- 确认语义变更：`permissions.allowed_tools` 的 allow-rule 豁免、前端 Run Everything 自动决议、parked 审批流均保持现状；本条只钉默认链路（假 `_confirm` 绕过 `_confirm` 本体时，豁免与 sticky 语义由既有 `tests/test_confirm_session_sticky.py` 与 `confirm-scope.test.ts` 覆盖，不在此重复）。
- Electron IPC（`load/save-computer-use-config`）与 `ComputerUsePanel` 组件行为的单测——那是 TS 层既有面，本条只经临时配置文件钉 Python 读盘面，IPC/组件无测现状记入证据表待另立。
- ED-066 应用内浏览器面（`near_browser_*`）、browser-use MCP、遗留 `DesktopPlatformAdapter`/`ComputerUseResolver`、焦点语音面。
- 真实会话、真实目标应用、真实截屏/键鼠、macOS 辅助功能/屏幕录制权限授予、目标机留痕。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

### 待用户决定（不阻塞本条离线切片，做与不做都先问）

- 设置页「修改后需完全退出并重新打开 Near」文案与后端逐次读盘/逐请求建表的事实不一致（同进程翻转即生效）：文案收口、保持保守提示、或改为「下一个回合生效」，请用户定调。
- team grant 交集路径（`_build_toolset` 的 effective 非空分支）下子智能体拿不到三件套：是否按 grant 名单放行 `desktop_*`（需改 `_build_toolset` 并补测），请用户定调；本条只钉无 grant 的 `studio_tools_for_session` 面。
- automation 会话工具面是否直接摘除三件套（现在靠无人值守门禁执行时拦截）：属策略决定，本条不改。
- 「操作其他应用」的应用级入口（启动并聚焦指定应用、读取其元素树）不存在：是否另立计划补启动工具，请用户定调；本条明确不发明。
- 打包版是否捆绑 pyautogui（现任何依赖清单零命中）：目标机取证前决定；本条不改依赖。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。目标机真实操控仍缺，所以不产出 `task.json` 或 `environment.json`。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-067`。`plan` 为 `2026-12-16-ed-067-desktop-control`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「桌面操控：操作电脑上的其他应用」，不是离线命令本身。本条这项保持 `blocked`。完成判定退出码为 0、输出为 11 通过且无跳过、第 9 节以外没有生产改动时，仍不得把 `status` 写成 `passed`。解释器、pytest 或收集失败同样是 `blocked`。断言不符是 `failed`（表示 handler 行为已经变了，先停工回报，不得改断言凑绿）。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`target_capture=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由离线测试划掉，原因有五条：

1. 表内验收要的是运行态留痕：开关开启重启后让智能体截图并点击/输入目标应用、确认弹窗与完成回显。本条用假捕获/假 pyautogui 复现 handler 路由，没有真实目标应用与落点回读。
2. 主规划第 3.2 节禁止以替身冒充实测。
3. `03-review.md` 第 1 行写明该复核是静态核对、原表线索未实际验收；新的合成测试仍是线索。
4. 点击/键入在任何平台都依赖未入产品清单的 pyautogui（macOS 另需辅助功能权限）、截图依赖屏幕录制权限——这些都是目标机事实，离线探针证明不了打包版可用。
5. 清单措辞「操作电脑上的其他应用」的应用级语义（启动/聚焦指定应用）无现成工具 seam（见结论），划掉即等于宣称该能力成立。

本条沿用的既有字符串，不新造同义名：

- 未启用全文：`ERROR: 桌面操控工具未启用。请在 Near 设置中开启「桌面操控」（写入 ~/.agenticx/config.yaml 的 computer_use.enabled）后完全重启 Near。`
- 截图确认问题：`将在本机截取**全屏**并保存到 ~/.agenticx/desktop-use/ ，是否继续？`；context `{"tool": "desktop_screenshot", "risk": "computer_use"}`
- 点击确认问题样例（x=10, y=20, clicks=5, button=left）：`将在屏幕坐标 (10, 20) 用 pyautogui 执行 5 次 left 点击，是否继续？`；context `{"tool": "desktop_mouse_click", "risk": "computer_use", "x": 10, "y": 20}`
- 键入确认问题样例（text=`hello`）：`将通过 pyautogui 输入键盘文本（预览）：'hello' — 是否继续？`；context `{"tool": "desktop_keyboard_type", "risk": "computer_use"}`
- 拒绝回文：`CANCELLED: 桌面截屏未执行（用户拒绝）`、`CANCELLED: 桌面点击未执行（用户拒绝）`、`CANCELLED: 桌面键入未执行（用户拒绝）`
- 参数错误：`ERROR: desktop_mouse_click requires integer x and y`、`ERROR: desktop_keyboard_type requires non-empty text`、`ERROR: text too long (max 8000 chars)`、`ERROR: desktop_screenshot requires an active Studio session`
- 截图成功回文 hint：`若模型支持多模态，可将该 PNG 路径作为图像输入；否则向用户说明文件路径。`
- 点击缺依赖 hint：`需要安装 pyautogui：pip install pyautogui（并在 macOS 上授予辅助功能权限）。`
- 门禁决定：`blocked_unattended`；受保护理由：`这条操作会读取或控制本机桌面`
- 截图标记字节：`ED067PNGMARKER`（14 字节，base64 `RUQwNjdQTkdNQVJLRVI=`）；捕获失败样例错误：`screen recording denied`

## 5. 改动清单

### 5.1 新增离线合成测试（预期零生产改动）

- 位置：只在 03-desktop 仓库根新建 `tests/ed067_desktop_control.check.py`。文件名不是 `test_*.py`，默认套件不会收它（`pyproject.toml` 的 `python_files = ["test_*.py"]`）；显式路径加 `--import-mode=importlib` 才收集。07-integration 不新增这个测试文件。文件头模块说明写明钉死的五面，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件；三件套的开关门、确认路由、参数校验、捕获平台分支没有任何测试文件钉住（`tests/` 下检索零命中）。
- 改之后：写入下面这个文件。期望值全部是独立字面量。隔离方式两层：配置面把 `ConfigManager.GLOBAL_CONFIG_PATH`/`PROJECT_CONFIG_PATH` 指到 `tmp_path` 的临时 YAML 并清 stat 缓存（`_invalidate_yaml_cache(None)`，metaclass 文档明示这是既有正确写法）；执行面把 `_agenticx_desktop_use_dir` 指到 `tmp_path` 子目录、`sys.modules["pyautogui"]` 换假模块、`subprocess.run` 与 `sys.platform` 只在平台分支用例内临时替换（monkeypatch 用后自动还原）。`tests/conftest.py` 的 autouse 还会把 `$HOME` 指到临时目录，双保险。断言不符时停工并回报，禁止为绿改断言或改生产代码。

```python
#!/usr/bin/env python3
"""ED-067 desktop control handlers: switch gate, confirm routing, capture branches.

Pins the existing three tools (desktop_screenshot / desktop_mouse_click /
desktop_keyboard_type) with a recorded fake confirm gate, fake capture and
a fake pyautogui module: switch-off blocks before confirm, denial executes
nothing, bad arguments are refused before confirm, allowed calls forward
exactly one capture/click/write. Real screencapture/pyautogui execution
and target-app effects are target-machine matters: this file never claims
them.

Author: Damon Li
"""

from __future__ import annotations

import base64
import json
import sys
import types
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from agenticx.cli import agent_tools
from agenticx.cli.config_manager import ConfigManager
from agenticx.runtime.confirm import RiskAwareAutoConfirmGate
from agenticx.runtime.prompts.meta_agent import _build_computer_use_capabilities_block

_PNG_MARKER = b"ED067PNGMARKER"
_BLOCKED = (
    "ERROR: 桌面操控工具未启用。请在 Near 设置中开启「桌面操控」"
    "（写入 ~/.agenticx/config.yaml 的 computer_use.enabled）后完全重启 Near。"
)
_SHOT_QUESTION = "将在本机截取**全屏**并保存到 ~/.agenticx/desktop-use/ ，是否继续？"
_SHOT_HINT = "若模型支持多模态，可将该 PNG 路径作为图像输入；否则向用户说明文件路径。"
_CLICK_HINT = "需要安装 pyautogui：pip install pyautogui（并在 macOS 上授予辅助功能权限）。"


class _Session:
    _session_id = "sess-ed067"
    session_id = "sess-ed067"


class _Gate:
    last_denial_note = ""


class _FakeImage:
    def save(self, path: str) -> None:
        Path(path).write_bytes(_PNG_MARKER)


def _install_config(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, *, enabled: bool
) -> None:
    cfg = tmp_path / "config.yaml"
    cfg.write_text(
        "computer_use:\n  enabled: true\n"
        if enabled
        else "computer_use:\n  enabled: false\n",
        encoding="utf-8",
    )
    monkeypatch.setattr(ConfigManager, "GLOBAL_CONFIG_PATH", cfg)
    monkeypatch.setattr(
        ConfigManager, "PROJECT_CONFIG_PATH", tmp_path / "absent-project.yaml"
    )
    ConfigManager._invalidate_yaml_cache(None)


def _install(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    verdict: dict[str, bool],
    *,
    enabled: bool = True,
    patch_capture: bool = True,
) -> tuple[dict[str, list[Any]], list[tuple[str, dict[str, Any]]]]:
    _install_config(monkeypatch, tmp_path, enabled=enabled)
    calls: dict[str, list[Any]] = {"capture": [], "click": [], "write": []}
    confirm_seen: list[tuple[str, dict[str, Any]]] = []

    async def fake_confirm(
        question: str,
        *,
        confirm_gate: Any,
        context: Any = None,
        emit_event: Any = None,
        session: Any = None,
    ) -> bool:
        confirm_seen.append((question, dict(context or {})))
        return verdict["v"]

    monkeypatch.setattr(agent_tools, "_confirm", fake_confirm)

    if patch_capture:

        async def fake_capture(out_path: Path) -> None:
            calls["capture"].append(str(out_path))
            out_path.parent.mkdir(parents=True, exist_ok=True)
            out_path.write_bytes(_PNG_MARKER)

        monkeypatch.setattr(agent_tools, "_capture_display_to_png", fake_capture)
    monkeypatch.setattr(
        agent_tools,
        "_agenticx_desktop_use_dir",
        lambda: tmp_path / "desktop-use",
    )
    fake_gui = types.ModuleType("pyautogui")
    fake_gui.click = lambda **kw: calls["click"].append(kw)  # type: ignore[attr-defined]
    fake_gui.write = (  # type: ignore[attr-defined]
        lambda text, interval=0.02: calls["write"].append((text, interval))
    )
    fake_gui.screenshot = lambda: _FakeImage()  # type: ignore[attr-defined]
    monkeypatch.setitem(sys.modules, "pyautogui", fake_gui)
    return calls, confirm_seen


def _names(tools: list[dict[str, Any]]) -> list[str]:
    return [
        str(t.get("function", {}).get("name", ""))
        for t in tools
        if isinstance(t, dict)
    ]


async def test_merge_gating_dedupes_and_follows_switch_flip(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _install_config(monkeypatch, tmp_path, enabled=True)
    assert _names(
        agent_tools.merge_computer_use_tools_into([])
    ) == ["desktop_screenshot", "desktop_mouse_click", "desktop_keyboard_type"]
    preseeded = [{"type": "function", "function": {"name": "desktop_screenshot"}}]
    assert _names(agent_tools.merge_computer_use_tools_into(preseeded)) == [
        "desktop_screenshot",
        "desktop_mouse_click",
        "desktop_keyboard_type",
    ]
    _install_config(monkeypatch, tmp_path, enabled=False)
    assert agent_tools.merge_computer_use_tools_into([]) == []
    _install_config(monkeypatch, tmp_path, enabled=True)
    assert _names(
        agent_tools.merge_computer_use_tools_into([])
    ) == ["desktop_screenshot", "desktop_mouse_click", "desktop_keyboard_type"]


async def test_capability_block_and_studio_surface_follow_switch(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    _install_config(monkeypatch, tmp_path, enabled=False)
    assert _build_computer_use_capabilities_block() == ""
    assert "desktop_screenshot" not in _names(agent_tools.studio_tools_for_session(None))
    _install_config(monkeypatch, tmp_path, enabled=True)
    block = _build_computer_use_capabilities_block()
    assert "desktop_screenshot" in block
    assert "desktop_mouse_click" in block
    assert "desktop_keyboard_type" in block
    studio_names = _names(agent_tools.studio_tools_for_session(None))
    assert "desktop_screenshot" in studio_names
    assert "desktop_mouse_click" in studio_names
    assert "desktop_keyboard_type" in studio_names


async def test_handlers_return_blocked_message_when_disabled(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict, enabled=False)
    session = _Session()
    assert (
        await agent_tools._tool_desktop_screenshot({}, session, confirm_gate=_Gate())
        == _BLOCKED
    )
    assert (
        await agent_tools._tool_desktop_mouse_click(
            {"x": 1, "y": 2}, session, confirm_gate=_Gate()
        )
        == _BLOCKED
    )
    assert (
        await agent_tools._tool_desktop_keyboard_type(
            {"text": "hi"}, session, confirm_gate=_Gate()
        )
        == _BLOCKED
    )
    assert confirm_seen == []
    assert calls == {"capture": [], "click": [], "write": []}


async def test_screenshot_denied_never_captures(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": False}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict)
    result = await agent_tools._tool_desktop_screenshot(
        {}, _Session(), confirm_gate=_Gate()
    )
    assert result == "CANCELLED: 桌面截屏未执行（用户拒绝）"
    assert calls["capture"] == []
    assert confirm_seen == [
        (_SHOT_QUESTION, {"tool": "desktop_screenshot", "risk": "computer_use"})
    ]


async def test_screenshot_allowed_readback_and_filename_sanitized(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict)
    result = await agent_tools._tool_desktop_screenshot(
        {"filename": "../../evil.png"}, _Session(), confirm_gate=_Gate()
    )
    expected_path = str((tmp_path / "desktop-use" / "evil.png").resolve())
    assert json.loads(result) == {
        "ok": True,
        "path": expected_path,
        "bytes": 14,
        "hint": _SHOT_HINT,
        "image_base64": "RUQwNjdQTkdNQVJLRVI=",
    }
    assert base64.b64decode(json.loads(result)["image_base64"]) == _PNG_MARKER
    assert calls["capture"] == [expected_path]
    assert confirm_seen == [
        (_SHOT_QUESTION, {"tool": "desktop_screenshot", "risk": "computer_use"})
    ]


async def test_screenshot_requires_session_and_surfaces_capture_failure(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict)
    result = await agent_tools._tool_desktop_screenshot(
        {}, None, confirm_gate=_Gate()
    )
    assert result == "ERROR: desktop_screenshot requires an active Studio session"
    assert confirm_seen == []
    assert calls["capture"] == []

    async def failing_capture(out_path: Path) -> None:
        raise RuntimeError("screen recording denied")

    monkeypatch.setattr(agent_tools, "_capture_display_to_png", failing_capture)
    result = await agent_tools._tool_desktop_screenshot(
        {}, _Session(), confirm_gate=_Gate()
    )
    assert json.loads(result) == {"ok": False, "error": "screen recording denied"}


async def test_click_rejects_bad_coords_before_confirm_and_clamps_args(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict)
    result = await agent_tools._tool_desktop_mouse_click(
        {"x": "left"}, _Session(), confirm_gate=_Gate()
    )
    assert result == "ERROR: desktop_mouse_click requires integer x and y"
    assert confirm_seen == []
    assert calls["click"] == []

    result = await agent_tools._tool_desktop_mouse_click(
        {"x": 10, "y": 20, "clicks": 99, "button": "bogus"},
        _Session(),
        confirm_gate=_Gate(),
    )
    assert json.loads(result) == {
        "ok": True,
        "x": 10,
        "y": 20,
        "clicks": 5,
        "button": "left",
    }
    assert calls["click"] == [
        {"x": 10, "y": 20, "clicks": 5, "button": "left"}
    ]
    assert confirm_seen == [
        (
            "将在屏幕坐标 (10, 20) 用 pyautogui 执行 5 次 left 点击，是否继续？",
            {
                "tool": "desktop_mouse_click",
                "risk": "computer_use",
                "x": 10,
                "y": 20,
            },
        )
    ]


async def test_click_denied_never_clicks_and_missing_pyautogui_hints(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": False}
    calls, _confirm_seen = _install(monkeypatch, tmp_path, verdict)
    result = await agent_tools._tool_desktop_mouse_click(
        {"x": 1, "y": 2}, _Session(), confirm_gate=_Gate()
    )
    assert result == "CANCELLED: 桌面点击未执行（用户拒绝）"
    assert calls["click"] == []

    verdict["v"] = True
    monkeypatch.setitem(sys.modules, "pyautogui", None)
    result = await agent_tools._tool_desktop_mouse_click(
        {"x": 1, "y": 2}, _Session(), confirm_gate=_Gate()
    )
    payload = json.loads(result)
    assert payload["ok"] is False
    assert "pyautogui" in payload["error"]
    assert payload["hint"] == _CLICK_HINT


async def test_keyboard_validation_denial_and_allowed_clamp(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    calls, confirm_seen = _install(monkeypatch, tmp_path, verdict)
    session = _Session()
    assert (
        await agent_tools._tool_desktop_keyboard_type(
            {"text": ""}, session, confirm_gate=_Gate()
        )
        == "ERROR: desktop_keyboard_type requires non-empty text"
    )
    assert (
        await agent_tools._tool_desktop_keyboard_type(
            {"text": "x" * 8001}, session, confirm_gate=_Gate()
        )
        == "ERROR: text too long (max 8000 chars)"
    )
    assert confirm_seen == []
    assert calls["write"] == []

    verdict["v"] = False
    result = await agent_tools._tool_desktop_keyboard_type(
        {"text": "hello"}, session, confirm_gate=_Gate()
    )
    assert result == "CANCELLED: 桌面键入未执行（用户拒绝）"
    assert calls["write"] == []
    assert confirm_seen == [
        (
            "将通过 pyautogui 输入键盘文本（预览）：'hello' — 是否继续？",
            {"tool": "desktop_keyboard_type", "risk": "computer_use"},
        )
    ]

    verdict["v"] = True
    result = await agent_tools._tool_desktop_keyboard_type(
        {"text": "hello", "interval_sec": 5}, session, confirm_gate=_Gate()
    )
    assert json.loads(result) == {"ok": True, "chars": 5}
    assert calls["write"] == [("hello", 1.0)]


async def test_capture_display_platform_branches(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    verdict = {"v": True}
    _install(monkeypatch, tmp_path, verdict, patch_capture=False)
    argv_seen: list[list[str]] = []

    def fake_run(argv: list[str], **_kwargs: Any) -> SimpleNamespace:
        argv_seen.append(list(argv))
        Path(argv[-1]).write_bytes(b"ED067DARWIN")
        return SimpleNamespace(returncode=0, stdout="", stderr="")

    monkeypatch.setattr(agent_tools.subprocess, "run", fake_run)
    monkeypatch.setattr(sys, "platform", "darwin")
    darwin_out = tmp_path / "darwin.png"
    await agent_tools._capture_display_to_png(darwin_out)
    assert argv_seen == [["screencapture", "-x", "-t", "png", str(darwin_out)]]
    assert darwin_out.read_bytes() == b"ED067DARWIN"

    def failing_run(argv: list[str], **_kwargs: Any) -> SimpleNamespace:
        return SimpleNamespace(
            returncode=1, stdout="", stderr="screen recording denied"
        )

    monkeypatch.setattr(agent_tools.subprocess, "run", failing_run)
    with pytest.raises(RuntimeError) as excinfo:
        await agent_tools._capture_display_to_png(tmp_path / "denied.png")
    assert str(excinfo.value) == "screen recording denied"

    monkeypatch.setattr(sys, "platform", "win32")
    other_out = tmp_path / "other.png"
    await agent_tools._capture_display_to_png(other_out)
    assert other_out.read_bytes() == _PNG_MARKER

    monkeypatch.setitem(sys.modules, "pyautogui", None)
    with pytest.raises(RuntimeError) as excinfo:
        await agent_tools._capture_display_to_png(tmp_path / "missing.png")
    message = str(excinfo.value)
    assert message.startswith("Screenshot failed (")
    assert (
        "Install pyautogui (`pip install pyautogui`) "
        "or use macOS where screencapture is available." in message
    )


async def test_unattended_gate_blocks_computer_use() -> None:
    gate = RiskAwareAutoConfirmGate(unattended=True)
    approved = await gate.request_confirm(
        "将在屏幕坐标 (1, 2) 用 pyautogui 执行 1 次 left 点击，是否继续？",
        {"tool": "desktop_mouse_click", "risk": "computer_use", "x": 1, "y": 2},
    )
    assert approved is False
    assert gate.last_request is not None
    assert gate.last_request["decision"] == "blocked_unattended"

    seen: list[tuple[str, dict[str, Any]]] = []

    class _AllowDelegate:
        last_request: dict[str, Any] | None = None

        async def request_confirm(
            self, question: str, context: Any = None
        ) -> bool:
            seen.append((question, dict(context or {})))
            self.last_request = {
                "id": str((context or {}).get("request_id") or ""),
                "question": question,
                "context": dict(context or {}),
            }
            return True

    interactive = RiskAwareAutoConfirmGate(delegate=_AllowDelegate())
    approved = await interactive.request_confirm(
        "q", {"tool": "desktop_mouse_click", "risk": "computer_use"}
    )
    assert approved is True
    assert len(seen) == 1
    assert seen[0][1]["tool"] == "desktop_mouse_click"
    assert seen[0][1]["risk"] == "computer_use"
```

### 5.2 生产路径保持原样（零生产改动）

- 位置：不修改 `agenticx/cli/agent_tools.py` 的 `COMPUTER_USE_TOOLS`、`merge_computer_use_tools_into`、三个 `_tool_desktop_*` handler、`_capture_display_to_png`、`_confirm`；不修改 `agenticx/cli/config_manager.py` 的 `ComputerUseSettings` 与加载路径；不修改 `agenticx/studio/server.py` 的三处挂载与 `_resolve_confirm_gate`；不修改 `desktop/` 任何文件。
- 改之前：开关、确认、校验、平台分支全在现有机器上运行（证据表各行），但没有测试文件钉住 handler 层。
- 改之后：仍是这样。本条不加参数、不加工具、不改默认值、不改文案。若实施时断言与现状不符，按第 6 节停工回报，不就地改生产代码凑绿——那意味着行为已漂移，需另行立项。

## 6. FR / NFR / AC

- **FR-1**：WHEN 临时配置 `computer_use.enabled` 为 true，THEN `merge_computer_use_tools_into([])` 恰回工具名序列 `["desktop_screenshot", "desktop_mouse_click", "desktop_keyboard_type"]`；入表预置 `desktop_screenshot` 时不重复；改为 false 后回空表，同一进程再改回 true 后三件套恢复（逐次读盘、无需重启进程）。
  - AC-1.1：`tests/ed067_desktop_control.check.py::test_merge_gating_dedupes_and_follows_switch_flip` 用三段临时配置字面量断言上述四次结果全文。
- **FR-2**：WHEN 开关为 false，THEN `_build_computer_use_capabilities_block()` 回空串且 `studio_tools_for_session(None)` 的工具名不含 `desktop_screenshot`；WHEN 开关为 true，THEN 提示块含三件套名且 Studio 工具表含三件套名。
  - AC-2.1：`test_capability_block_and_studio_surface_follow_switch` 在同一临时配置上先 false 后 true，逐项断言空串/含名与工具名包含关系。
- **FR-3**：WHEN 开关为 false，THEN 三个 handler 对合法入参都回未启用全文（第 4 节 `_BLOCKED`），假确认零调用，假捕获/假 pyautogui 的 click/write 记录都为空。
  - AC-3.1：`test_handlers_return_blocked_message_when_disabled` 断言三条回文全文、`confirm_seen == []`、`calls` 三表皆空。
- **FR-4**：WHEN 开关为 true 且假确认拒绝，THEN 截图回 `CANCELLED: 桌面截屏未执行（用户拒绝）`、假捕获零调用、确认问题与 context 与第 4 节字面量全等；WHEN 假确认允许且假捕获写标记字节，THEN 回文 JSON 等于 `{ok: true, path: <desktop-use>/evil.png 的解析绝对路径, bytes: 14, hint: 第 4 节 hint, image_base64: "RUQwNjdQTkdNQVJLRVI="}`，b64 解码等于标记字节，入参 `../../evil.png` 被净化到 `desktop-use/` 之内。
  - AC-4.1：`test_screenshot_denied_never_captures` 断言拒绝回文、空捕获表、确认记录全文。AC-4.2：`test_screenshot_allowed_readback_and_filename_sanitized` 断言允许回文 JSON 全等（含解析后路径）、b64 往返、捕获记录恰一条净化路径、确认记录全文。
- **FR-5**：WHEN 会话为 None，THEN 截图在确认前回 `ERROR: desktop_screenshot requires an active Studio session` 且确认零调用；WHEN 假捕获抛 `RuntimeError("screen recording denied")`，THEN handler 回 JSON `{"ok": false, "error": "screen recording denied"}`。
  - AC-5.1：`test_screenshot_requires_session_and_surfaces_capture_failure` 断言错误回文全文、确认/捕获零记录，以及失败 JSON 全等。
- **FR-6**：WHEN 点击坐标不是整数（`{"x": "left"}`），THEN 在确认前回 `ERROR: desktop_mouse_click requires integer x and y` 且确认与假点击零调用；WHEN 坐标合法但 `clicks=99`、`button="bogus"` 且假确认允许，THEN 确认问题/context 按夹紧后的 5 次 left 构造，假 `pyautogui.click` 收到 `{"x": 10, "y": 20, "clicks": 5, "button": "left"}`，回文 JSON 等于 `{ok: true, x: 10, y: 20, clicks: 5, button: "left"}`。
  - AC-6.1：`test_click_rejects_bad_coords_before_confirm_and_clamps_args` 断言拒绝回文与两处零记录、夹紧后的调用 kwargs 与回文 JSON、确认记录全文。
- **FR-7**：WHEN 点击假确认拒绝，THEN 回 `CANCELLED: 桌面点击未执行（用户拒绝）` 且假点击零调用；WHEN 假确认允许但 `sys.modules["pyautogui"]` 为 None，THEN 回文 JSON 的 `ok` 为 false、`error` 含 `pyautogui`、`hint` 等于第 4 节点击 hint 全文。
  - AC-7.1：`test_click_denied_never_clicks_and_missing_pyautogui_hints` 断言拒绝回文与零点击、缺依赖时三项字段断言。
- **FR-8**：WHEN 键入文本为空或 8001 字，THEN 在确认前分别回空文本与超长两条 ERROR 全文且确认/假 write 零调用；WHEN 文本 `hello` 且假确认拒绝，THEN 回 `CANCELLED: 桌面键入未执行（用户拒绝）`、假 write 零调用、确认问题/context 与第 4 节字面量全等；WHEN 允许且 `interval_sec=5`，THEN 假 write 收到 `("hello", 1.0)`（夹紧）、回文 JSON 等于 `{"ok": true, "chars": 5}`。
  - AC-8.1：`test_keyboard_validation_denial_and_allowed_clamp` 逐段断言上述回文、零记录、确认记录与夹紧调用。
- **FR-9**：WHEN `sys.platform` 为 darwin 且假 `subprocess.run` 回成功，THEN 捕获层收到恰 `["screencapture", "-x", "-t", "png", <out>]` 一次且文件字节为假 run 写入值；WHEN 假 run 回退出码 1 且 stderr 为 `screen recording denied`，THEN 抛 `RuntimeError` 且消息恰为该 stderr；WHEN 平台非 darwin 且假 pyautogui 可用，THEN 文件字节为假截图标记；WHEN 非 darwin 且 pyautogui 为 None，THEN `RuntimeError` 消息以 `Screenshot failed (` 开头并含 `Install pyautogui` 安装指引尾句。
  - AC-9.1：`test_capture_display_platform_branches` 用平台与假模块的四段临时替换断言 argv 全等、两类文件字节、两类异常消息（成功段全等、失败段按前缀+尾句）。
- **FR-10**：WHEN `RiskAwareAutoConfirmGate(unattended=True)` 收到 `risk=computer_use` 的确认请求，THEN 立即回 False 且 `last_request["decision"] == "blocked_unattended"`；WHEN 同 gate 带允许型 delegate，THEN 受保护请求转交 delegate 且 context 中的 `tool`/`risk` 原样到达。
  - AC-10.1：`test_unattended_gate_blocks_computer_use` 断言无人值守阻断与决定字段，并断言 delegate 收到恰一条且 tool/risk 相等（delegate 侧 context 由 gate 注入 `request_id`，只断 tool/risk 子集）。
- **NFR-1**：全程离线合成、零真实 GUI 副作用。不跳过、不预期失败、不触发真实 `screencapture` 子进程（darwin 分支的 `subprocess.run` 被假函数替换后才调捕获层）、不让真实 pyautogui 执行点击/键入（全部经假模块）、不连网。
  - AC-NFR1.1：在 03-desktop 根目录执行 `rg -n "pytest.skip|xfail|socket" tests/ed067_desktop_control.check.py`，退出码为 1。完成判定命令输出含 `11 passed` 且不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节那一个新文件，并且该文件只加在 03-desktop。生产模块、既有确认门测试、ED-066 浏览器测试保持不动。
  - AC-NFR2.1：在 03-desktop 执行 `git diff --name-only` 与 `git status --short`，产品改动只有 `tests/ed067_desktop_control.check.py`，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 03-desktop 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及 pytest（起草探针即用 `python3.12` 在该树根目录以 `PYTHONPATH=.` 跑通）。不需要网络、模型凭据、Docker、目标机、pyautogui 本体（假模块注入）、macOS 屏幕录制/辅助功能授权。不要在 07-integration 里创建这个测试文件。

```bash
python3.12 -m pytest tests/ed067_desktop_control.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest.skip|xfail|socket" tests/ed067_desktop_control.check.py
```

第一条期望退出码 0，输出含 `11 passed`，不含 `skipped`。第二条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed067_desktop_control.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 03-desktop 仓库根目录执行。退出码为 0、输出为 11 通过且无跳过，表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「桌面操控：操作电脑上的其他应用」可以划掉。收集到的用例不是 11 个，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按 5.1 节停工，不改生产代码也不改断言。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 03-desktop 的 `tests/ed067_desktop_control.check.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 03-desktop，路径相对该仓库根：

```text
tests/ed067_desktop_control.check.py
```

- 不得碰的文件或函数：`agenticx/cli/agent_tools.py` 的 `COMPUTER_USE_TOOLS`、`computer_use_config_enabled`、`merge_computer_use_tools_into`、`studio_tools_for_session`、`_tool_desktop_screenshot`、`_tool_desktop_mouse_click`、`_tool_desktop_keyboard_type`、`_capture_display_to_png`、`_desktop_screenshot_target_path`、`_confirm`、`tool_allowed_without_confirm`、`dispatch_tool_async`；`agenticx/cli/config_manager.py` 的 `ComputerUseSettings`、`ConfigManager.load`；`agenticx/studio/server.py` 的三处 `merge_computer_use_tools_into` 调用与 `_resolve_confirm_gate`；`agenticx/runtime/team_manager.py` 的 `_build_toolset`；`agenticx/runtime/confirm.py` 全部；`agenticx/runtime/prompts/meta_agent.py` 的 `_build_computer_use_capabilities_block`；`agenticx/embodiment/tools/desktop_adapter.py`；`agenticx/tools/resolvers/computer_use_resolver.py`；`desktop/` 全部（`ComputerUsePanel.tsx`、`electron/main.ts`、`electron/preload.ts`、`src/utils/confirm-scope.ts`）；`tests/test_confirm_session_sticky.py`；`tests/ed066_browser_control.check.py`；`pyproject.toml`；`packaging/` 全部。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
