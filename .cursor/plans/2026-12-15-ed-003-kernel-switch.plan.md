# ed-003-kernel-switch

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `f4e1037b99d2b07b453dd0e0b9b3520f8f723386`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

同一 Studio 会话持同一份 Near provider/model 配置，从设置切换路径把执行内核 Codex → OpenCode → Codex 依次切换，每段切换后以真实用户任务（非 handoff 注入回执）完成并核对归属；注入 turn 本身失败时切换失败关闭、原绑定不变。

## 2. 根因与证据

对应主规划 G-02，波次 W1b（ED-001 之后）；`../wave0/01-review.md` 对 003 的修正优先于 `../wave0/01.md`：从设置切换 Codex 与 OpenCode，复用同一份配置实际执行，不能只验 handoff。本规划的真实层沿用 ED-001 已落地的专用验收入口纪律（显式授权、进程前隔离、部署入口双重核验、允许字段日志），离线层先行，不以离线结果冒充真实切换签收。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 桌面端“设置切换”有两条真实路径：设置里的 harness 默认值只作用于新会话；已有会话经设置偏好对齐或窗格选择器调用会话切换，底层都是 POST `/api/sessions/{id}/harness/switch`，失败时才回退为纯元数据重绑（turn 进行中除外，失败关闭） | `desktop/src/components/HarnessPicker.tsx` 设置下拉与窗格选择器注释；`desktop/src/utils/preferred-harness.ts` `switchSessionHarnessWithFallback`、`ensureSessionFollowsPreferredHarness` | HarnessPicker.tsx 45-48、145-150；preferred-harness.ts 112-152、183-206 |
| 服务端切换路由：turn 进行中返回 409，其余计划/handoff 失败返回 400 且“会话保持当前绑定（fail closed）”，成功返回 `{"ok": True, "session_id": sid, "switch": result}`，`result` 含 `strategy`、`from`、`to`、`turn_status`、`turn_result_text` | `agenticx/studio/server.py` `switch_session_harness` | 7882-7939 |
| `switch_harness` 已实现失败关闭的若干分支：同内核 noop、目标不可用抛 `HandoffError`、无对话时纯重绑、忙碌抛 `HarnessTurnBusyError`，且只有 `execute_handoff` 返回后才回写绑定并追加切换边界行 | `agenticx/studio/harness_wiring.py` `switch_harness` | 1426-1590（忙碌 1450-1454；不可用 1510-1511；无对话 1520-1540；回写绑定 1560-1567；边界 1568-1571） |
| **缺口（核心）：注入 turn 的非异常失败被吞掉。** `adapter.turn(...)` 返回错误态 `TurnResult`（不抛异常）时，引擎不检查 `turn.ok`，直接落盘 handoff 记录并返回成功，上层随即回写新绑定——与“失败时保持原绑定”的契约矛盾；`HandoffResult.ok` 属性已存在但该路径从未使用 | `agenticx/harness/handoff/engine.py` `HandoffError` 文档、`HandoffResult.ok`、`execute_handoff` 注入段（turn 后无 ok 检查，径直赋值 `target_native_thread_id` 并 `append_handoff`） | 61-62、77-79、120、220-237 |
| 同一配置的落点之一：跨内核切换时 `_handoff_spawn_options` 把会话当前模型（`StudioSession.model_name`）折叠进目标 spawn options，前提是目标在 `_HARNESSES_WITH_MODEL_OPTION` 中；`codex` 与 `opencode` 都在该集合内 | `agenticx/studio/harness_wiring.py` `_HARNESSES_WITH_MODEL_OPTION`、`_session_chat_model`、`_handoff_spawn_options` | 60-63、1341-1355、1358-1381 |
| 同一配置的另一落点：逐 turn 的 `apply_chat_model_to_harness_options` 把 `ChatRequest.model` 折叠进两内核的 spawn options；模型字符串是“不透明字符串、由各 CLI 自行解析端点”（BYOS 口径） | `agenticx/studio/harness_wiring.py` `apply_chat_model_to_harness_options`；`desktop/src/utils/harness-model-compat.ts` 文件头兼容规则与 `HARNESSES_WITH_NATIVE_MODEL_OPTION` | harness_wiring.py 505-535；harness-model-compat.ts 1-44 |
| 设置同步口径实证：`maybe_sync_harness_settings` 只分发 claude-code/codex/codebuddy，`opencode` 落到 `return None`；显式 `apply_harness_settings` 对 opencode 抛 `ValueError(... does not support Near settings sync)`。即 opencode 没有 Near 侧原生配置同步器，其“同一份配置”只能经 spawn `-m` 模型选项与内核自有配置生效 | `agenticx/harness/harness_settings_sync.py` `maybe_sync_harness_settings`、`apply_harness_settings` | 16-45、48、147 |
| 切换回原内核的续接来源：快照的 prior threads 来自仍为 active 的 handoff 记录 `source_native_thread_id`；自动策略选 resume 当且仅当目标存在带原生线程的绑定 | `agenticx/studio/harness_wiring.py` `snapshot_from_session` prior threads 段；`agenticx/harness/handoff/policy.py` `decide_strategy` 自动 resume 层 | harness_wiring.py 400-420；policy.py 126-138 |
| 现有离线覆盖（替身层）：`test_switch_back_resume_strategy` 已钉 A→B→A resume 与两条边界；`test_switch_handoff_spawns_with_session_model` 只覆盖 claude-code 一目标；`test_switch_fail_closed_unknown_harness`/`unavailable`/`busy_mid_turn` 已覆盖部分失败关闭；**没有任何用例覆盖注入 turn 返回错误态时的切换结果**，也未覆盖同一会话模型对 codex 与 opencode 两目标的同值折叠 | `tests/test_studio_harness_wiring.py` `RecordingAdapter`、`test_switch_back_resume_strategy`、`test_switch_handoff_spawns_with_session_model`、各 fail-closed 用例 | 30-100、578-604、606-660、981-1010 |
| ED-001 专用入口纪律已在树的 `tests/ed001_real_kernels_acceptance.py` 落地（显式授权、进程前临时 HOME/AGX_HOME、来源与部署入口双重核验、统一预检、允许字段日志）；ED-003 真实层复用同构门槛，授权变量改为 ED-003 前缀，避免与 ED-001 混跑 | `tests/ed001_real_kernels_acceptance.py` 入口门与预检段；`pyproject.toml` pytest 收集口径 | ed001 脚本 310-360（门）、449-500（预检/turn 计数）；pyproject.toml 305-306 |

## 3. In scope / Out of scope

### In scope

- 离线层（可先行，无需授权）：修复注入失败吞没缺口（第 5.1 节，`engine.py` 一处），并在 `tests/test_studio_harness_wiring.py` 新增两例：注入错误态失败关闭、同会话模型对两目标同值折叠。
- 真实层（需授权）：新增专用取证脚本 `tests/ed003_kernel_switch_acceptance.py`（非 `test_` 前缀，不被日常收集）：在同一会话、同一 provider/model 下完成 Codex 任务 A → 设置路径切换到 OpenCode → 任务 B → 切换回 Codex → 任务 C，逐段核对哨兵文件、回读归属、绑定与边界记录。
- 运行既有套件作回归（不改这些文件）：`tests/test_studio_harness_wiring.py`、`tests/test_harness_handoff.py`、`tests/test_harness_exec_adapters.py`、`tests/test_session_harness_binding.py`。

### Out of scope

- 不新增 opencode 的 Near 设置同步器（原生配置格式未经安装二进制核验，属另案）；不同步改桌面端模型兼容规则。
- 不做 ED-004 内核版本升级回归、不做 ED-002 新适配器、不做三端留存（C-02，W1b 后段），不改 ED-001 脚本与门槛。
- 不以内置 `python-agent` 参与任一段任务；不直跑两内核 CLI 作验收；不以 handoff 注入回执、`turn_status` 单字段或柱状记录存在冒充用户任务完成。
- 主规划第 3.2 节非目标全量有效：不自动提交、推送、合并、部署；不改密码与凭据配置。
- 不写 `.rdflow/` 台账与 C-01 `result.json`（结论见第 4 节）；不激活本规划；不复制真实凭据文件。

## 4. 契约引用

实现主规划 **C-01** 的证据侧要求（字段与状态原样照抄，不新增）：记录路径 `.rdflow/local/enterprise-delivery/ED-003/<commit>/result.json`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`，仅独立复跑退出 0、无必测跳过且证据齐全可记 `passed`。退出码映射：离线层不绿或真实层任一门（授权、隔离、边界、来源、统一预检、同一配置环境）未过为 2 → `blocked`；门全过但注入/切换/任务断言失败为 1 → `failed`；双层全过为 0 → 集成方据允许字段日志记 `passed`。

本规划只引用 **C-01**。**C-02 不在本规划**（`task.json` 的跨端任务关联属 W1b 后段联验）；本规划切换响应中的 `strategy`、`from`、`to`、`handoff_id`、`turn_status` 是服务端既有字段（`server.py:7939` 的 `switch` 对象、`wiring` 返回字典第 1578-1590 行），原样读取，不新增线上字段。**C-03 不在本规划**。

## 5. 改动清单

### 5.1 修复注入失败吞没：`agenticx/harness/handoff/engine.py` `HandoffEngine.execute_handoff`

- 位置：第 7 步注入段，`turn = adapter.turn(session_id, request)` 的异常捕获块之后、`handoff.target_native_thread_id = ...` 赋值之前（锚点代码，行号 220-237 区段）。
- 改之前：

```python
        try:
            turn = adapter.turn(session_id, request)
        except SessionNotFoundError as exc:
            raise HandoffError(f"target session vanished: {exc}") from exc
        except Exception as exc:
            raise HandoffError(f"injection turn failed: {exc}") from exc

        handoff.target_native_thread_id = (
```

  适配器返回错误态 `TurnResult` 时无人检查，记录照常落盘、上层照常回写新绑定，与 `HandoffError` 文档“失败时保持原内核”的契约矛盾。
- 改之后（伪代码）：

```python
        if not turn.ok:
            # Non-exception injection failure (error/blocked/timeout/
            # exited): fail closed exactly like a spawn failure --
            # stop the freshly spawned target surface, persist NO
            # handoff record, and let switch_harness keep the previous
            # binding (it binds only after execute_handoff returns).
            try:
                adapter.stop(session_id)
            except Exception:
                pass
            raise HandoffError(
                f"injection turn failed: status={turn.status}"
            )

        handoff.target_native_thread_id = (
```

  为什么只改这里：`switch_harness` 已在 `execute_handoff` 返回后才回写绑定并追加边界行（`harness_wiring.py:1560-1571`），异常路径天然保持原绑定、无边界行、无落盘记录；服务端路由把 `HandoffError` 映射为 400 并声明保持绑定（`server.py:7936-7939`），修复后该声明对错误态注入同样成立。resume 策略同样适用：注入失败即视为切换失败，不回写绑定（已 adopt 的仅是内存表面会话，stop 后无持久副作用）。

### 5.2 离线测试：`tests/test_studio_harness_wiring.py` 新增两例

- 位置：文件末尾切换测试区之后，复用既有 `wiring` 夹具、`RecordingAdapter` 与 `FakeManager`（锚点第 30-100、220-237 行）；不改任何既有用例。
- 用例一 `test_switch_injection_failure_keeps_previous_binding`：定义 `InjectionFailAdapter(RecordingAdapter)`，其 `turn` 记录调用后返回 `TurnResult(status=TURN_STATUS_ERROR, detail={"native_thread_id": ...})`；注册到夹具注册表并走 `hw.switch_harness(manager, "sess-1", "gamma")`（会话预置一段对话、预绑定 alpha 且保存绑定深拷贝）。断言：抛 `HandoffError`；绑定四字段（`harness_id`、`harness_thread_id`、`harness_session_id`、`harness_options`）与切换前全等；`chat_history` 无 `system_notice` 行；`hw.handoff_audit("sess-1") == []`；gamma 的 `_sessions` 为空（stop 已执行）。
- 用例二 `test_switch_same_session_model_folds_to_codex_and_opencode`：注册 `RecordingAdapter("codex")` 与 `RecordingAdapter("opencode")`，会话设 `model_name = "provider/model-x"` 并预置一段对话；依次 `switch_harness(..., "codex")`、`switch_harness(..., "opencode")`。断言：两次 spawn 捕获的 `options["model"]` 均为 `"provider/model-x"`；切换后绑定 `harness_options["model"]` 同值；两段注入文本均含预置对话关键词。构造数据取自同一会话模型值，证明同一份配置同值落入两目标（离线口径）。

### 5.3 真实取证脚本：新增 `tests/ed003_kernel_switch_acceptance.py`

- 位置：新文件，结构与 ED-001 脚本同构（标准库门 → 来源门 → 隔离门 → 边界双重核验 → 双内核统一预检 → 顺序执行），以下只写 ED-003 特有段：
- 授权与配置环境（只读进程环境，命令禁止赋值）：`ED003_REAL_KERNELS`（值为 1）、`ED003_TARGET_SERVICE`（值为 studio）、同一份配置 `ED003_CHAT_PROVIDER` 与 `ED003_CHAT_MODEL`（只校验已设置且非空、输出布尔，不输出值）。缺任一 → 退出码 2（`reason` 分别为 `opt_in_missing` / `boundary_unconfirmed` / `env_missing`）。
- 统一预检：在 ED-001 同构预检（两二进制、版本布尔、凭据环境布尔、目录可用、适配器真身）之外，增加同一配置键齐备检查；任一不过退出码 2、`turns_started=0`，不启动任何任务或切换。
- 执行序列（同一会话、同一配置贯穿，配置值只存在于进程内存）：
  1. `POST /api/sessions/{sid}/harness` 绑定 `codex`（设置路径的新会话绑定口径），并以 `manager.set_session_model(sid, provider=..., model=...)` 写会话模型（锚点 `session_manager.py` 第 1848 行）；设置工作区为该会话临时工作区。
  2. 任务 A：`POST /api/chat`（body 含同一 `provider`/`model`）要求在工作区新建文件 `ed003-a.txt`，内容为当次随机哨兵 A；流错误帧只在内存判定。
  3. 切换一：`POST /api/sessions/{sid}/harness/switch` body `{"harness_id": "opencode"}`；断言 `ok`、`switch.to == "opencode"`、`switch.from == "codex"`、`switch.turn_status == "success"`。非 200 时回读绑定断言仍为 `codex` 后以退出码 1（`reason="switch_failed"`）收尾，且不启动任务 B。
  4. 任务 B：同配置再发任务新建 `ed003-b.txt`（哨兵 B）；断言文件内容、回读 assistant 行 `metadata.harness == "opencode"`、`harness_status == "success"`、当次哨兵出现在回读内容中（注入回执不计入本段结果）。
  5. 切换二：`POST /api/sessions/{sid}/harness/switch` body `{"harness_id": "codex"}`；断言 `ok`、`switch.to == "codex"`、`switch.from == "opencode"`；若任务 A 的回读原生线程已上报，则断言 `switch.strategy == "resume"`（依据见第 2 节 prior threads 与自动策略层），未上报时只记录。
  6. 任务 C：同配置、新哨兵 C、新文件 `ed003-c.txt`；断言同任务 B 口径且 `metadata.harness == "codex"`。最后回读会话消息断言切换边界行恰有两条且 `to_harness` 依次为 opencode、codex。
- 日志允许字段（逐行 JSON，之外的键不输出）：在 ED-001 集合基础上增加 `from_kernel`、`to_kernel`（仅 `codex`/`opencode`/`python-agent`/`other`）、`strategy`（仅 `resume`/`delta`/`full_summary`/`manual_context`/`noop`/`builtin`/`other`）、`switch_ok`、`config_present`（布尔）、`boundaries_seen`（整数）；`reason` 枚举新增 `switch_failed`、`config_missing`。禁止输出：原始帧、CLI stdout/stderr、路径、哨兵值、会话标识、配置值、异常原文。退出码：0 = 离线门与真实双切换双任务全过（真实脚本本身不跑离线套件，离线门见第 7 节命令前段）；1 = 门全过但切换/注入/任务断言失败；2 = 授权、隔离、边界、来源、预检或配置环境未过。

## 6. FR / NFR / AC

- **FR-1**：WHEN 目标内核的注入 turn 返回非成功终态（error/blocked/timeout/exited），THEN `execute_handoff` 抛 `HandoffError` 且不落盘 handoff 记录、不残留目标表面会话，`switch_harness` 保持切换前绑定且不追加边界行。
  - AC-1.1：`tests/test_studio_harness_wiring.py` `test_switch_injection_failure_keeps_previous_binding`：断言点为抛 `HandoffError`、绑定四字段全等、无 `system_notice`、`handoff_audit` 为空、失败适配器 `_sessions` 为空；构造数据为覆写 `turn` 返回 `TURN_STATUS_ERROR` 的 `RecordingAdapter` 子类与预置一段对话的 `FakeManager` 会话。
- **FR-2**：WHEN 同一会话的模型值经跨内核切换分别落到 codex 与 opencode，THEN 两次目标 spawn 的 `options["model"]` 与回写绑定的 `harness_options["model"]` 均为同一值。
  - AC-2.1：`tests/test_studio_harness_wiring.py` `test_switch_same_session_model_folds_to_codex_and_opencode`：断言点为两次 spawn 捕获的 `options["model"] == "provider/model-x"` 且注入文本含预置对话关键词；构造数据为 `model_name` 已设的同一会话依次切换到注册名为 `codex`、`opencode` 的 `RecordingAdapter`。
- **FR-3**：WHEN 专用取证命令在未授权、缺边界/配置环境、隔离或来源不符时运行，THEN 退出码 2、`turns_started=0`，不启动任何任务或切换；判定命令文本不含授权与边界变量赋值。
  - AC-3.1：`tests/ed003_kernel_switch_acceptance.py` 入口断言点为零授权环境运行退出码 2 且输出含 `reason="opt_in_missing"`；仅授权齐备而边界变量缺失时输出 `reason="boundary_unconfirmed"`；构造数据为离线门运行（不含任何真实任务）。
- **FR-4**：WHEN 授权环境齐备且统一预检双过，THEN 同一会话同一配置完成任务 A（codex）→ 切换到 opencode → 任务 B → 切换回 codex → 任务 C，三段任务各自新建哨兵文件并命中，归属字段依次为 codex、opencode、codex，且任务 A 原生线程已上报时第二次切换策略为 `resume`；注入回执不计入任何一段任务结果。
  - AC-4.1：`tests/ed003_kernel_switch_acceptance.py` 任务段断言点为每段哨兵文件内容等于当次随机哨兵、回读行 `metadata.harness` 与 `harness_status` 正确、两条边界行 `to_harness` 顺序正确；构造数据为同一 provider/model 的三段固定模板任务（文件名依次 `ed003-a.txt`/`ed003-b.txt`/`ed003-c.txt`）。
- **FR-5**：WHEN 真实切换在授权环境中失败（注入错误态经 5.1 修复后应以 400 呈现），THEN 脚本回读绑定断言仍为切换前内核，以退出码 1、`reason="switch_failed"` 收尾且不启动切换目标的后续任务。
  - AC-5.1：`tests/ed003_kernel_switch_acceptance.py` 切换段断言点为非 200 响应后绑定回读 `harness_id` 等于切换前值、输出含该 reason 且后续任务未启动（以 `turns_started` 不再增加断言）；构造数据为真实切换失败时的实际响应（无环境时以 AC-1.1 离线用例替代证明该分支逻辑）。
- **FR-6**：WHEN 取证运行，THEN 进程在启动前已处于自建临时 `HOME`/`AGX_HOME`、只导入当前树源码、部署入口双重核验通过，全部输出只含允许字段与枚举值；离线层与真实层结果分开记录，离线绿不计入 C-01 的 `passed`。
  - AC-6.1：`tests/ed003_kernel_switch_acceptance.py` 断言点为输出键集合是允许集合子集、含 `source_from_current_tree=true` 与 `deployment_entry_is_studio=true` 的门行、且无路径/哨兵/异常原文；构造数据为离线门运行与预检失败运行的实际输出。
- **NFR-1**：只改第 9 节范围内的三个文件；修复限于 `execute_handoff` 一处注入后检查，不改策略选择、绑定回写与路由口径。
- **NFR-2**：日常套件零外部调用（新脚本非 `test_` 前缀、仅显式 opt-in 触发）；离线新增两例只用替身适配器，不触网、不读真实凭据。
- **NFR-3**：真实层为唯一可能产生外部模型费用的入口，授权、边界与同一配置变量只能来自命令之外的独立已授权测试环境，明文值不进入仓库与日志。

## 7. 测试命令

先行离线层（无需任何授权或真实环境，任一红即停）：

```bash
python3.12 -m pytest tests/test_studio_harness_wiring.py tests/test_harness_handoff.py -q -p no:cacheprovider
```

真实层（需独立已授权测试环境预置 `ED003_REAL_KERNELS`（值为 1）、`ED003_TARGET_SERVICE`（值为 studio）及同一份配置与两内核凭据环境变量；判定命令本身不赋授权值，临时目录创建失败即退出 2 且不启动 Python，trap 只清本次自建的两个临时目录）：

```bash
python3.12 -m pytest tests/test_studio_harness_wiring.py tests/test_harness_handoff.py -q -p no:cacheprovider && TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" python3.12 tests/ed003_kernel_switch_acceptance.py
```

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/test_studio_harness_wiring.py tests/test_harness_handoff.py -q -p no:cacheprovider && TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" python3.12 tests/ed003_kernel_switch_acceptance.py`
- 通过标准：退出码 0（离线两套件全绿 + 真实层三段任务全过、两切换策略与边界行合规）；离线红直接非零不进入真实层；真实层退出码 2 记 `blocked`（授权/隔离/边界/来源/预检/配置环境），退出码 1 记 `failed`。独立复跑须换新临时根并重新经授权环境预置变量。

## 8. 回滚方式

- 离线层与真实脚本均可整文件回退：删 `tests/ed003_kernel_switch_acceptance.py`、还原 `tests/test_studio_harness_wiring.py` 新增两例、回退 `engine.py` 的单个提交。真实取证只写临时根，删根即清。
- 若回退修复本身：恢复 `execute_handoff` 注入后无检查的旧行为仅限整笔撤销该修复提交，不做部分保留；C-01 旧记录按主规划保留，新记录以新提交 SHA 另行落盘。

## 9. 越界边界（no-scope-creep）

```text
agenticx/harness/handoff/engine.py
tests/test_studio_harness_wiring.py
tests/ed003_kernel_switch_acceptance.py
```

- 不得碰的文件或函数：`agenticx/studio/harness_wiring.py` 的 `switch_harness` 与 `_handoff_spawn_options`、`agenticx/harness/handoff/policy.py` 的 `decide_strategy`、`agenticx/studio/server.py` 切换路由、`desktop/` 全部文件、`tests/ed001_real_kernels_acceptance.py`，以及 `.rdflow/` 下一切台账与 `enterprise/` 全部文件。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。本规划起草阶段只改本文件，不激活、不实施、不调用真实模型、不提交。
