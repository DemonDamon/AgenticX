# ED-002 DeepSeek Harness 内核适配器

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划基线分支 `integration/enterprise-delivery`，提交 `922059ad72313befee50ee471089099cff7957f2`；源码考证于 01-runtime 工作树（`feat/ed-runtime` 已快进到同一提交），2026-12-15。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

在既有 harness 内核注册表里新增一个真实的 DeepSeek harness 适配器并完成注册：会话绑定到 `deepseek` 后，每一回合经该适配器以子进程方式驱动本机 DeepSeek harness CLI 执行并回收规范化结果；离线切片先以 fake 可执行文件钉死适配器契约，真实 CLI 的一轮实证单独记为受阻的现场项，不以合成证据冒充真实兼容。

## 2. 根因与证据

对应主规划 G-02（产品执行待实证），本条在 W2 的 WT01 队列。用户决定（2026-12-15，已记录）：ED-002 指新增真实 DeepSeek harness 适配器并注册进内核注册表，不接受仅 provider、仅提示词模式两种替代口径；复核口径与此一致——待确认的只是上游项目、版本、调用契约与可用环境，不改变「必须新增适配器」这一结论。静态考证结论：注册表当前只有四个外部适配器，DeepSeek 只有 LLM provider 而无 harness 适配器；适配器契约（抽象基类 + exec-CLI 子类引擎）已经成型，新适配器按最小模板子类化即可，Studio 绑定/切换面是注册表驱动的通用路径，无需为 DeepSeek 写专用分支；桌面端规范 id 已预留 `deepseek`，后端 id 必须与之对齐。起草时本机无 `dsh`/`deepseek` 可执行文件（`which dsh deepseek` 均未找到），真实 CLI 协议形状无从在离线切片内核验，故真实回合证据单列 FR-6，整项上限 blocked 直到现场取证完成。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 注册表只注册四个外部适配器，无 DeepSeek：懒导入 ClaudeCode/CodeBuddy/Codex/OpenCode 后逐个 `register`，新适配器照此加一行导入一注册即可；重复注册非同一实例且未传 `replace` 会抛 `ValueError`，故不得重复注册 | `agenticx/harness/registry.py` 的 `default_registry`、`HarnessRegistry.register` | 134 至 154、28 至 38 |
| 适配器契约是抽象基类六面：`capabilities/spawn/turn/stop/available/describe/list_sessions` 为抽象方法，`iter_stream_chunks/permission/write_pty/resize_pty/adopt_thread` 为能力门控默认实现（未实现即抛 `CapabilityNotSupported`）；规范化回合状态集固定为 `success/running/blocked/error/exited/timeout/unknown_session` | `agenticx/harness/adapter.py` 的 `HarnessAdapter`；`agenticx/harness/types.py` 的 `HarnessCapabilities`、`TurnRequest`、`TurnResult`、`TURN_STATUS_*` | 37 至 162、61 至 90、96 至 107、118 至 133、140 至 154 |
| 进程-per-turn CLI 引擎已成型，子类只实现五个钩子：默认可执行名、环境变量名、spawn 选项校验、回合 argv、NDJSON 事件折叠；引擎负责 spawn 记账、在途回合保护、超时、退出码到状态的映射与原生线程 id 回填，子类不重造这些逻辑 | `agenticx/harness/adapters/_exec_cli.py` 的 `ExecCliHarnessAdapter` 及 `_default_executable/_env_var/_validate_options/_build_args/_consume_event/executable/available/spawn/turn/adopt_thread/describe` | 89 至 126、128 至 133、174 至 191、211 至 389、399 至 430 |
| 最小模板是 OpenCode 适配器：声明 `permission/pty/streaming=False, turn_snapshots/resume=True`，未知 spawn 选项抛 `ValueError`，事件折叠文本（上限 4000 字）、工具、tokens/cost 与错误；代码适配器另示范经 `adapter_spawn_options` 剔除内部戳键后再校验、续跑时把原生 id 带回 argv | `agenticx/harness/adapters/opencode.py` 的 `OpenCodeAdapter`；`agenticx/harness/adapters/codex.py` 的 `CodexAdapter._validate_options/_build_args`；`agenticx/harness/spawn_options.py` 的 `adapter_spawn_options`、`INTERNAL_HARNESS_OPTION_KEYS` | 31 至 152、97 至 200、22 至 38 |
| DeepSeek 现状只有 LLM provider，不是 harness：`DeepSeekProvider` 是 LiteLLM OpenAI 兼容客户端，提示词面仅把「DeepSeek Harness 做法」引为缓存设计参照；两处都不是适配器，本条不改它们 | `agenticx/llms/deepseek_provider.py` 的 `DeepSeekProvider`；`agenticx/runtime/prompts/session_context.py` 提示词缓存段 | 38 至 61、17 |
| 桌面端规范 id 已钉死为 `deepseek`：别名表把 `deepseek-harness` 归一为 `deepseek`，展示名回落 `DeepSeek`；后端 `harness_id` 若另取名字将与徽章/选择器错位，故本条注册 id 固定 `deepseek` | `desktop/src/utils/harness-display.ts` 的 `KnownHarnessId`、`ALIASES`、`FALLBACK_LABELS`（本条只引用，不改桌面） | 18、35 至 36、52 |
| Studio 面是注册表驱动的通用路径：内置 id 集之外一律算外部 harness，绑定校验未知 id 抛错，切换对未知/不可用目标 fail-closed 留在原绑定；模型折入由 `_HARNESSES_WITH_MODEL_OPTION` 门控（`apply_chat_model_to_harness_options`），新适配器接受 `model` 选项时把 `deepseek` 加入该集即获得与另外四个相同的折入行为 | `agenticx/studio/harness_wiring.py` 的 `_BUILTIN_HARNESS_IDS`、`_HARNESSES_WITH_MODEL_OPTION`、`harness_registry`、`is_external_harness`、`apply_chat_model_to_harness_options`、`switch_harness` | 55、60 至 63、149 至 156、189 至 190、505 至 530、1426 |
| 离线验证范式已成型：fake CLI 是写在临时目录的可执行脚本（回放记录的协议流、把 argv 写日志文件、按场景环境变量变行为），经适配器环境变量缝注入；能力一致性测试遍历 `default_registry().adapters()` 断言声明与实现零不符，新适配器注册后自动纳入 | `tests/test_harness_exec_adapters.py` 的 `_write_fake_cli`、`fake_opencode`、`test_registry_includes_codex_and_opencode`；`tests/test_harness_capability_consistency.py` 的 `test_builtin_adapters_have_no_capability_mismatch`、`test_spawned_session_probe_matches_declared_capabilities` | 136 至 169、182 至 187、62 至 67、83 至 103 |
| 上游身份有本地旁证但协议无本地证据：README 登记 DeepSeek Harness 为上游项目，实验笔记称其可执行文件为 `dsh`；仓库内无该 CLI 的 argv/事件形状记录，本机亦未安装 | `README.md` 参照表 DeepSeek Harness 行；`harness-lab/blog-draft-tbench.md` 实验设计段 | 615、21 |

结论：本条只做四件事——按 OpenCode 最小模板新增 `DeepSeekAdapter`（exec-CLI 子类、合成协议 v0）、在 `default_registry` 注册、把 `deepseek` 加入模型折入集、补 fake 可执行文件离线测试与绑定识别测试。真实 `dsh` 的 argv 与事件形状在现场取得后只允许校准本适配器的钩子实现（默认可执行名、argv、事件折叠、能力声明），引擎与 Studio 通用面不动。

## 3. In scope / Out of scope

### In scope

- 新增 DeepSeek harness 适配器（exec-CLI 子类，离线合成协议 v0）：`harness_id="deepseek"`、环境变量缝、spawn 选项校验、回合 argv、NDJSON 事件折叠、原生线程 id 续跑（见 5.1）。
- 注册进 `default_registry` 并纳入既有能力一致性遍历（见 5.2）。
- Studio 模型折入集加入 `deepseek`（见 5.3），其余 Studio 面靠通用路径自动生效。
- 离线测试：fake 可执行文件回合语义、续跑、选项与可用性缝、注册与绑定识别（见 5.4）。
- 真实 CLI 现场协议：版本与一轮回合取证、按实测形状校准钩子、环境记录（见 5.5，证据不足时记 blocked）。

### Out of scope

- `DeepSeekProvider`（LLM provider）与提示词缓存模式的任何改动——用户决定已明确两者不构成 ED-002，引用其边界即可。
- 桌面端同步：`desktop/src/utils/harness-model-compat.ts` 的 `HARNESSES_WITH_NATIVE_MODEL_OPTION` 镜像集与选择器展示属 WT03 面，本条后端先行加入折入集，桌面镜像的同步债在 5.3 登记为后续项，不在本条文件范围。
- 声明 `streaming/pty/permission/idempotency=True` 等引擎未实现的面（Codex 的 streaming 需 app-server 泵，其余同理）；能力以实际实现为准。
- 安装/分发真实 CLI、打包配置、网络与凭据管理（离线切片全程不联网、不需凭据；现场凭据只经运维侧提供不写进仓库）。
- 新增第三方依赖（引擎已依赖的 `ujson`、标准库足够）；改动 `ExecCliHarnessAdapter` 引擎本身（子类钩子不够用时先停下报告，不顺手改引擎）。

## 4. 契约引用

实现 C-01（交付记录）与 C-03（目标环境），字段原样照抄；本条的接口冻结面是 harness 契约本身：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-002/<commit>/result.json`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 分段写明离线适配器、注册与绑定、真实 CLI 三项结论；真实 CLI 分项未验时整条上限 `blocked`。
- C-03：仅真实 CLI 现场取证时写旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录；`version` 记适配器 `kernel_version()` 对真实可执行文件探得的上游 semver（探不到为空串并在 `reason` 说明），`runtime_ref` 记上游项目引用（`deepseek-ai/deepseek-harness`），`capabilities` 记现场实测后适配器声明的能力旗标名数组。缺实际执行环境记 `blocked`，不得存凭据或原始业务数据。若现场经产品桌面发起再同时按 C-02 留 `task.json`（`kernel` 填 `deepseek`，终态不得伪报），否则不写 C-02 文件。
- Harness 冻结接口（与既有四适配器同一套，不新造字段名）：注册 id `harness_id="deepseek"`、展示名 `display_name="DeepSeek"`；可执行文件缝为环境变量 `AGX_DEEPSEEK_EXECUTABLE`，未设时回落 `_default_executable()` 的默认值 `dsh`；子类钩子名与签名以 `_exec_cli.py` 的 `_default_executable/_env_var/_validate_options/_build_args/_consume_event` 为准；`TurnResult.status` 只用 `types.py` 的七个状态值；`capabilities()` 返回 `HarnessCapabilities` 且声明项必须有真实实现（`capability_mismatches` 为空）。合成协议 v0 的 argv 与事件形状定义在 5.1，仅是离线契约，现场校准后同一文件内更新并重跑第 7 节命令，不得把合成形状写成上游事实对外宣称。
- 现状与验收分账口径：现状只记录代码事实——四适配器已注册、DeepSeek 只有 provider、契约与引擎已成型、桌面规范 id 已预留、本机无真实 CLI。验收要求另行判定——离线成立须以 fake 可执行文件的回合证据为准（spawn/turn/续跑/错误映射齐全），真实成立须以真实 CLI 一轮回合的事件与结果证据为准；注册成功、绑定成功、provider 可调用均不构成真实兼容证明。任何分项的通过结论必须出现其判定证据本身。

## 5. 改动清单

### 5.1 新增适配器 `agenticx/harness/adapters/deepseek.py`（新文件，子类化既有引擎）

- 位置：新文件 `DeepSeekAdapter(ExecCliHarnessAdapter)`，整体骨架照 `agenticx/harness/adapters/opencode.py` 的 `OpenCodeAdapter`（31 至 152），只换五钩子实现与合成事件折叠；文件头注明合成协议 v0 的来源口径（离线契约，真实形状待现场校准），作者署名行照同目录文件惯例。
- 改之后：类属性与钩子按下列意图落地——

```python
class DeepSeekAdapter(ExecCliHarnessAdapter):
    harness_id = "deepseek"
    display_name = "DeepSeek"
    description = "DeepSeek Harness CLI (BYOS; process-per-turn NDJSON events, resume thread)"

    def capabilities(self) -> HarnessCapabilities:
        return HarnessCapabilities(
            permission=False, pty=False, streaming=False,
            turn_snapshots=True, idempotency=False,
            resume=True, handoff_injection=False,
        )

    def _default_executable(self) -> str:
        return "dsh"

    def _env_var(self) -> str:
        return "AGX_DEEPSEEK_EXECUTABLE"

    def _validate_options(self, options: Dict[str, Any]) -> None:
        allowed = {"model"}
        unknown = sorted(set(adapter_spawn_options(options)) - allowed)
        if unknown:
            raise ValueError(f"unknown spawn options for deepseek: {unknown}")
        model = options.get("model")
        if model is not None and not isinstance(model, str):
            raise ValueError("model must be a string")

    def _build_args(self, session: ExecCliSession, text: str) -> List[str]:
        args = ["run", text, "--format", "json", "--dir", session.cwd]
        model = session.options.get("model")
        if model:
            args += ["--model", str(model)]
        if session.native_thread_id:
            args += ["--resume", session.native_thread_id]
        return args

    def _consume_event(self, event, session, acc) -> None:
        # 合成协议 v0 事件折叠，逐型照 OpenCodeAdapter._consume_event 的处理法：
        # session_started -> acc["native_thread_id"] = event["session_id"]
        # text            -> acc["result_text"] += event["text"]（截断至 4000 字）
        # tool_use        -> detail["observed_tools"] 去重追加 event["tool"]，
        #                    detail["tool_events"] 追加 {"tool","status","title"}；
        #                    status 为 error 时把 event["output"] 拼进 acc["error"]
        # step_finish     -> detail["tokens"]/["cost"]/["finish_reason"] 按事件字段写入
        # error           -> acc["error"] = str(event["message"])[:500]
        ...
```

- 为什么这样定能力旗标：`streaming=False` 因为本子类不实现 `iter_stream_chunks` 也不提供 `drain_midturn_stream_items`，声明了会被 `capability_mismatches` 判不符；`resume=True` 因为引擎的原生 id 回填（`turn` 内把 `acc` 的 `native_thread_id` 写入 session）与 `adopt_thread` 已实现，且 `_build_args` 在续跑回合真实带回该 id，有 5.4 的 argv 日志断言兜底；`turn_snapshots=True` 因为折叠真实写入 tokens/observed_tools。现场校准若发现真实 CLI 无续跑参数或无结构化事件，须同步把对应旗标改回 `False` 并更新测试预期，不许留假声明。
- 为什么用 `adapter_spawn_options` 过滤：Studio 把 `model_provider` 内部戳键写在 `harness_options` 里，`CodexAdapter` 已因直连校验吃过这个亏（见 `spawn_options.py` 文件头），新适配器从第一行就走同一过滤，未知键报错信息须含键名便于定位。

### 5.2 注册进 `default_registry`（`agenticx/harness/registry.py`，134 至 154）

- 位置：`default_registry` 函数体。
- 改之后：在 OpenCode 懒导入行之后加 `from agenticx.harness.adapters.deepseek import DeepSeekAdapter`，在 `registry.register(OpenCodeAdapter())` 之后加 `registry.register(DeepSeekAdapter())`。只加这两行，不动锁、单例与注册顺序语义；注册名唯一，重复注册由 `register` 的 `ValueError` 兜底。
- 效果：`default_registry().list_ids()` 含 `deepseek`，`descriptors()` 出现该 id 的描述符（`available` 由 `shutil.which` 对可执行文件判定，缺失时为 `False` 而非报错），既有能力一致性测试自动遍历到新适配器。

### 5.3 Studio 模型折入集加入 `deepseek`（`agenticx/studio/harness_wiring.py`，60 至 63）

- 位置：`_HARNESSES_WITH_MODEL_OPTION` 定义。
- 改之后：集合字面量 `"claude-code", "codex", "opencode", "codebuddy"` 后追加 `"deepseek"`。依据：新适配器的 `_validate_options` 已接受字符串 `model`，故 `apply_chat_model_to_harness_options`（505 至 530，门控在 526）的折入对它自动生效，不需要任何 DeepSeek 专用分支。桌面镜像 `HARNESSES_WITH_NATIVE_MODEL_OPTION`（`desktop/src/utils/harness-model-compat.ts`，注释要求与后端同步）属越界面，本条只登记不同步的后果：桌面对 `deepseek` 暂按无原生模型选项灰显模型，属 WT03 后续同步项，不阻塞后端离线切片，实施时在结果记录 `reason` 中写明该债。
- 不动 `_BUILTIN_HARNESS_IDS`（55）、`switch_harness`（1426）与绑定校验：`deepseek` 不在内置集，天然走外部路径；未知/不可用 fail-closed 由通用逻辑覆盖，见既有测试。

### 5.4 离线测试（`tests/test_harness_exec_adapters.py` 与 `tests/test_session_harness_binding.py`）

- 位置：`tests/test_harness_exec_adapters.py` 的 fake 区与 OpenCode 用例区；`tests/test_session_harness_binding.py` 的绑定语义区。
- 改之后：照 `_FAKE_OPENCODE` 与 `fake_opencode` 夹具（136 至 159）新增 `_FAKE_DEEPSEEK` 脚本与 `fake_deepseek` 夹具：脚本写入 `tmp_path` 并置可执行位，经 `monkeypatch.setenv("AGX_DEEPSEEK_EXECUTABLE", exe)` 注入，把每次 argv 以 JSON 行追加到 `FAKE_CLI_LOG` 文件，场景由环境变量 `FAKE_SCENARIO` 选（`happy/tools/tool_error/fail/slow`，语义与 fake-opencode 对齐）。happy 场景依次输出合成事件：`session_started`（`session_id` 取环境变量 `FAKE_SESSION_ID`，默认 `ds_fake001`）、合成文本事件、`step_finish`（含 tokens 与 cost）；`tools` 场景插入一条 `tool_use`（tool=`write`、status=`completed`、title=`hello.txt`）；`tool_error` 输出 status=`error` 的工具事件后正常退出；`fail` 输出一行纯文本噪音后以退出码 1 退出；`slow` 睡眠 60 秒供超时用例。若干用例镜像 OpenCode 对应用例并改 DeepSeek 命名与期望字面量（期望独立于实现自产，不复用被测常量）：`test_registry_includes_deepseek`、`test_deepseek_spawn_describe`、`test_deepseek_spawn_rejects_unknown_options`、`test_deepseek_spawn_rejects_missing_cwd`、`test_deepseek_turn_success`、`test_deepseek_turn_tool_events`、`test_deepseek_turn_tool_error_maps_to_error`、`test_deepseek_turn_exit_nonzero_maps_to_error`、`test_deepseek_resume_passes_session_flag`、`test_deepseek_turn_timeout`、`test_deepseek_inflight_conflict`、`test_deepseek_stop_unknown_session`、`test_deepseek_available_flag`、`test_deepseek_spawn_options_forwarded`、`test_deepseek_capabilities_declared`。断言点细节：成功用例断言 `status=="success"`、`result_text` 等于 fake 输出的合成文本字面量、`detail["native_thread_id"]=="ds_fake001"`；续跑用例读 argv 日志断言第二回合 argv 含 `--resume` 紧跟 `ds_fake001`；选项转发用例断言 `--model` 紧跟传入的合成模型名；可用性用例把环境变量指向不存在路径断言 `available()` 为 `False`、指向 fake 断言为 `True`；另在能力区加一条内部戳键用例：`spawn` 传入 `{"model_provider": "synthetic-provider"}` 不抛错（被 `adapter_spawn_options` 剔除）。绑定区新增 `test_bind_deepseek_harness`：同 `test_bind_unbind_and_read`（64 至 90）夹具，断言 `set_session_harness("hb-test", harness_id="deepseek")` 返回真值且 `get_session_harness` 读回 `harness_id=="deepseek"`，而 `test_bind_unknown_harness_raises`（92 至 97）对虚构 id 仍抛 `ValueError`（既有用例回归，不改）。
- 为什么 fake 脚本必须真启子进程：引擎的 `turn` 是真 `subprocess.Popen` 加读线程，内存假对象测不到 argv、退出码与超时三条真实路径；沿用既有范式是纪律而非新造。

### 5.5 真实 CLI 现场协议（证据目录，不新增仓库文件；校准只许动 5.1 的钩子实现）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-002/<当前完整提交SHA>/`（含 C-03 的 `environment.json`、脱敏的真实 `--version`/`--help` 输出、`kernel_version()` 探针结果与一回合 `TurnResult` 摘要），校准改动落在 `agenticx/harness/adapters/deepseek.py` 与 5.4 的 fake 期望上。
- 改之后：现场步骤——确认上游可执行名与版本（`dsh --version` 探针或上游文档，记录 semver）→ 在临时工作目录用真实 CLI 跑一回合，记录 argv 与逐行事件形状 → 把 `_default_executable/_build_args/_consume_event/capabilities` 校准到实测形状（长度以能跑通为准，不预设）→ 同步改 `_FAKE_DEEPSEEK` 与期望字面量 → 重跑第 7 节命令全绿 → 按 C-03 写 `environment.json` 并在 C-01 的 `reason` 分段更新真实分项结论。任一步拿不到真实环境即停在 blocked 并写明缺口（可执行名未确认/无可用凭据/事件形状不识别），禁止用 5.4 合成绿冒充此项完成。证据正文须逐字包含机检标记 `ED-002` 与 `deepseek-harness` 各至少一次。

## 6. FR / NFR / AC

- **FR-1**：WHEN 进程取 `default_registry()`，THEN 注册表含 `deepseek` 且其能力声明与实现一致（描述符 id、`display_name` 为 `DeepSeek`，`capability_mismatches` 为空）。
  - AC-1.1：`tests/test_harness_exec_adapters.py::test_registry_includes_deepseek` 断言 `"deepseek"` 在 `list_ids()` 内，且既有 `tests/test_harness_capability_consistency.py::test_builtin_adapters_have_no_capability_mismatch` 对新适配器同样零不符；命令见第 7 节（在 `01-runtime` 根以 `python3.12 -m pytest` 复跑）。
- **FR-2**：WHEN 以 fake 可执行文件驱动一回合，THEN spawn/turn 语义与其它 exec 适配器一致：成功回合回收文本与原生 id，工具事件进 `observed_tools`，工具错误与非零退出映射为 `error` 状态，超时映射为 `timeout`，在途重复派发抛 `TurnInProgressError`，未知会话 `stop` 返回假值。
  - AC-2.1：`tests/test_harness_exec_adapters.py` 的 `test_deepseek_turn_success`、`test_deepseek_turn_tool_events`、`test_deepseek_turn_tool_error_maps_to_error`、`test_deepseek_turn_exit_nonzero_maps_to_error`、`test_deepseek_turn_timeout`、`test_deepseek_inflight_conflict`、`test_deepseek_stop_unknown_session` 逐条断言（期望为字面量，fake 脚本在 `tmp_path` 经 `AGX_DEEPSEEK_EXECUTABLE` 注入）。
- **FR-3**：WHEN 第一回合事件给出原生 session id，THEN 第二回合 argv 带回该 id 续跑且 `describe` 的 `native_thread_id` 保持该值；`adopt_thread` 空 id 按引擎契约抛 `ValueError`。
  - AC-3.1：`tests/test_harness_exec_adapters.py::test_deepseek_resume_passes_session_flag` 读 fake 的 argv 日志断言含 `--resume` 与 `ds_fake001`，`test_deepseek_spawn_describe` 断言首回合后 `native_thread_id` 为该字面量（机制由引擎 `turn`/`adopt_thread` 提供，本条只证明子类折叠喂对账面）。
- **FR-4**：WHEN spawn 传入未知选项、缺失目录或内部戳键，THEN 未知键与坏目录抛 `ValueError` 指出键名/目录，`model_provider` 戳键被剔除不报错；WHEN 可执行文件不可达，THEN `available()` 为假值（绑定/切换面据此 fail-closed），指向 fake 时为真值。
  - AC-4.1：`tests/test_harness_exec_adapters.py` 的 `test_deepseek_spawn_rejects_unknown_options`、`test_deepseek_spawn_rejects_missing_cwd`、`test_deepseek_spawn_options_forwarded`（断言 argv 含 `--model` 与合成模型名）、`test_deepseek_available_flag` 与模型戳键用例（`spawn` 传 `model_provider` 不抛）均为可执行断言。
- **FR-5**：WHEN 会话层绑定 `harness_id="deepseek"`，THEN 绑定成功并可读回；虚构 id 仍被拒；切换到不可用目标仍 fail-closed 留在原绑定（通用路径回归）。
  - AC-5.1：`tests/test_session_harness_binding.py::test_bind_deepseek_harness` 断言绑定与读回，`test_bind_unknown_harness_raises` 仍抛 `ValueError`（既有用例），且 `tests/test_studio_harness_wiring.py` 的 `test_switch_fail_closed_unknown_harness`、`test_switch_fail_closed_unavailable_harness` 保持绿（命令见第 7 节，整文件回归）。
- **FR-6**：WHEN 现场有真实上游 CLI 与可用凭据，THEN 真实一回合经本适配器回收非空结果文本，`kernel_version()` 探得 semver 或如实记空，argv/事件校准与实测一致（当前 blocked：起草时本机无 `dsh`/`deepseek`，一回合实证待现场）。
  - AC-6.1：证据目录 `.rdflow/local/enterprise-delivery/ED-002/<sha>/` 下 C-03 的 `environment.json` 字段齐备且正文含机检标记 `ED-002` 与 `deepseek-harness`；校准后命令 `python3.12 -m pytest tests/test_harness_exec_adapters.py tests/test_harness_capability_consistency.py -q` 仍退出码 0。未取证前本项记 `blocked`，C-01 整条上限 `blocked`。
- **NFR-1**：不冒充面：合成协议绿、注册成功、绑定成功、provider 可调用均不得记为真实兼容；能力旗标不得声明未实现项（`streaming/pty/permission` 在本子类恒为假，除非现场校准真实现了对应面）。
  - AC-NFR1.1：验收逐分项核对证据层级（合成/注册绑定/真实），且 `tests/test_harness_capability_consistency.py::test_builtin_adapters_have_no_capability_mismatch` 对 `deepseek` 产出空不符列表；越级表述的证据记该分项 `blocked`。
- **NFR-2**：不造面门：零新依赖、不改引擎与 provider、不碰桌面与打包面、离线全程不联网不需凭据；缺失可执行文件时失败形态只能是 `available` 为假与切换 fail-closed，不许抛裸异常穿透描述符路径（描述符构建已对 `available()` 异常兜底为假）。
  - AC-NFR2.1：以 `git diff --name-only` 核对变更文件集与第 9 节逐字一致且无依赖清单变更；命令 `python3.12 -m pytest tests/test_harness_exec_adapters.py -q` 在断网与未设真实凭据环境退出码 0。

## 7. 测试命令

运行前准备：工作目录为 01-runtime 工作树根（`feat/ed-runtime`），解释器用 `python3.12`（起草时核实其 `pytest` 为 8.4.2；系统 `python3` 3.9 的 pytest 因缺覆盖插件不可用，勿用）。四份测试文件全程离线：fake 可执行文件由测试写入 `tmp_path` 临时目录并经环境变量缝注入，不连网络、不启服务、不需任何真实 CLI 或凭据；Studio 整文件回归一并执行，用以证明通用绑定/切换面未被新注册扰动。

```bash
python3.12 -m pytest tests/test_harness_exec_adapters.py tests/test_harness_capability_consistency.py tests/test_session_harness_binding.py tests/test_studio_harness_wiring.py -q
```

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/test_harness_exec_adapters.py tests/test_harness_capability_consistency.py tests/test_session_harness_binding.py tests/test_studio_harness_wiring.py -q`
- 说明：本命令在 01-runtime 根目录执行。退出码为 0 只证明离线切片（注册、适配器回合语义、续跑、选项与可用性、绑定识别与 Studio 回归，FR-1 至 FR-5）成立；因 FR-6 真实 CLI 分项仍 blocked，整条结论上限 `blocked` 并分段记账，直至 5.5 现场取证与校准完成后才可按 C-01 记 `passed`。

## 8. 回滚方式

回退本条实施提交即可：删注册行、删适配器新文件、删新增测试段，恢复 `_HARNESSES_WITH_MODEL_OPTION` 字面量。无数据库 schema、无持久化格式变更；已绑定到 `deepseek` 的会话在回滚后成为注册表未知 id，绑定读回仍为原值，但切换/起回合按通用 fail-closed 呈现未知 harness，用户经既有切换到内置路径解绑即可，不需要数据迁移。现场证据与 C-01/C-03 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
agenticx/harness/adapters/deepseek.py
agenticx/harness/registry.py
agenticx/studio/harness_wiring.py
tests/test_harness_exec_adapters.py
tests/test_session_harness_binding.py
```

- 不得碰的文件或函数：全部既有适配器与 `_exec_cli.py` 引擎（只子类化与调用，钩子不够用先停下报告）、`agenticx/llms/deepseek_provider.py` 与提示词面（provider/提示词不是 ED-002）、桌面全部文件（含 `harness-model-compat.ts` 镜像集，只登记同步债）、`agenticx/studio/server.py` 与会话持久化格式、依赖与打包清单（`pyproject.toml`、desktop 打包配置）、`tests/test_studio_harness_wiring.py`（只回归不改）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
