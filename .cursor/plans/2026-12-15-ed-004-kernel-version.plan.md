# ED-004 上游内核版本识别与升级回归

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `91f3a154bc157e4c28771bdd781c19ac55c38e6f`，2026-12-15（退修复核后行号以锚点代码为准）。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

两上游内核（Codex、OpenCode）的真实版本只经显式调用探针识别（默认目录路径零额外进程、失败不影响可用性、刷新即见同路径替换），升级前后以同一组 ED-001/ED-003 真实任务按脱敏记录复验、且仅对声明的升级目标要求版本真实抬升才算升级回归成立；本规划绝不自动升级或安装任何内核。

## 2. 根因与证据

对应主规划 G-02，波次 W2（ED-001 之后）。口径以 `../wave0/01-review.md` 对 004 的修正为准：识别上游内核版本而非 schema 或 AGX 客户端版本，记录升级前后真实版本并用同一组任务回归 ED-001、ED-003。`../wave0/01.md` 第 8 行原文为 replay 口径，已被复核覆盖。退修要点：不在每次目录查询时同步探针（异步路由会串行阻塞且反复启动外部 CLI、永久缓存又看不见同路径升级），识别改为显式调用。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| Studio 目录入口是 async handler，内部同步调用 `descriptors()`；若探针塞进 `descriptors()`，每次目录查询都会在事件循环线程上串行阻塞（最长约 8 秒/内核）并启动外部 CLI 进程，这正是退修否决的接法 | `agenticx/studio/server.py` `list_harnesses`（async）；`agenticx/harness/registry.py` `HarnessRegistry.descriptors`（同步遍历 adapters） | server.py 7758-7759；registry.py 62-79 |
| 汇聚面目录入口同理每次请求重算 `descriptors()`，探针入册将使该路径同样付外部进程成本 | `agenticx/harness/http_app.py` `list_harnesses` | 148-161 |
| 目录模型当前没有版本字段，且本规划决定不改该模型：`HarnessDescriptor` 只有 id/名称/描述/能力/available | `agenticx/harness/types.py` `HarnessDescriptor` | 169-177 |
| Codex 与 OpenCode 同属 `ExecCliHarnessAdapter`，共享 `executable()`（含 `AGX_CODEX_EXECUTABLE`/`AGX_OPENCODE_EXECUTABLE` 覆盖）与 `available()`；探针挂在该基类即只覆盖两目标，其他适配器不受影响且无额外进程 | `agenticx/harness/adapters/_exec_cli.py` `ExecCliHarnessAdapter`；`codex.py`/`opencode.py` 类声明 | _exec_cli.py 86、125-130；codex.py 97；opencode.py 31 |
| 既有 semver 抽取范式在文档工具侧：子进程跑 `--version`（8 秒超时）后正则抽三段版本，该范式带缓存（45 秒）——本规划只借抽取口径，不借其缓存语义（升级识别必须每次显式刷新） | `agenticx/studio/server.py` `_extract_semver`、`_get_command_version`；`agenticx/studio/tools_status_api.py` 缓存 | server.py 2578-2598；tools_status_api.py 24-37 |
| ED-001、ED-003 专用脚本在本基线真实存在（`tests/ed001_real_kernels_acceptance.py`、`tests/ed003_kernel_switch_acceptance.py`），各自已实现授权/隔离/统一预检/真实判定；ED-004 现场层只子进程复跑它们并读退出码，不复制其任务逻辑、不改其门槛 | `tests/ed001_real_kernels_acceptance.py` 入口门与退出码；`tests/ed003_kernel_switch_acceptance.py` 同 | ed001 310-360、490-510；ed003 入口门同构段 |
| 两脚本的预检只取版本布尔且禁止回显原文，升级前后对比目前无记录载体；ED-004 因此需要自己的脱敏 before 记录（候选 SHA、环境别名、任务集、两套件实际退出码、时间、四项版本），after 段只信记录文件而不信手填旧值 | ED-001/ED-003 脚本 `_version_ok` 与允许字段段；主规划 C-01 脱敏口径 | ed001 129-140、98-118 |
| 既存失败用例 `tests/test_harness_handoff.py::test_store_append_and_active` 在基线改动前已红，与本规划无关；本规划不修改该用例与 store | 基线复跑记录（2026-12-15，01-runtime 同基线核对） | — |

## 3. In scope / Out of scope

### In scope

- 离线层（可先行）：在 `ExecCliHarnessAdapter` 上新增显式调用探针 `kernel_version()`（无缓存、失败回落空串）；新增 `tests/test_kernel_version_probe.py` 离线钉住抽取、刷新、未知回落与默认目录零探针（全程假 CLI，禁止命中真实程序）。
- 授权现场层：新增 `tests/ed004_kernel_version_acceptance.py`，before 模式落脱敏记录、after 模式核记录并针对声明升级目标验版本抬升，两段都原样复跑 ED-001、ED-003 两脚本。

### Out of scope

- **不改目录协议与模型**：不改 `agenticx/harness/types.py`、`agenticx/harness/registry.py`、`agenticx/harness/http_app.py`、`agenticx/studio/server.py`（含 `/api/harnesses` 与 `/v1/harnesses` 不新增版本键，`descriptors()` 不探针）。若未来明确要求目录透出版本，须另案规划：服务端冷启门、异步探针执行方式与缓存/刷新语义齐备后才可改 `server.py`，且列为阻断项而非本规划顺手做。
- 不自动升级、安装、回滚、下载两内核（无任何包管理或网络逻辑）；升级动作、来源与目标版本原文缺失，标待核，由现场运维在规划外手工完成并在授权环境中声明。
- 不要求两内核同时变化：只对授权环境声明的升级目标验抬升；非目标版本变化只记录不判定。
- 不做 replay schema 升级、桌面展示、ED-002 新适配器；不改 ED-001/ED-003 脚本。
- 主规划第 3.2 节非目标全量有效；不改密码与凭据配置。

## 4. 契约引用

**C-01**（字段与状态原样照抄）：记录 `.rdflow/local/enterprise-delivery/ED-004/<commit>/result.json`，字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串，`status` 取 `blocked|failed|passed`，仅独立复跑退出 0、无必测跳过且证据齐全可记 `passed`。退出码映射见第 5.3 节。
**ED-004 脱敏记录契约**（before 段产出、after 段消费，文件路径只能由授权环境变量 `ED004_RECORD_PATH` 指定且父目录须预先存在）：JSON 对象字段固定为 `commit`（完整 SHA 字符串）、`env_alias`（非空字符串）、`task_set`（固定为 `ed001+ed003`）、`captured_at`（ISO8601 UTC 字符串）、`versions`（`codex`/`opencode` 两键，值经 semver 全匹配清洗）、`suites`（`ed001`/`ed003` 两键，值为该次实际运行的整数退出码）。禁止写入路径、凭据、配置值、哨兵与任务内容。**C-02、C-03 不在本规划**。

## 5. 改动清单

### 5.1 显式调用探针：`agenticx/harness/adapters/_exec_cli.py` `ExecCliHarnessAdapter`

- 位置：`available()` 之后新增方法；不修改基类与注册表，`descriptors()` 与两条目录出口保持现状（默认目录路径不触发任何 `--version` 子进程）。
- 改之后（伪代码）：

```python
_VERSION_PROBE_TIMEOUT_SECONDS = 8.0
_SEMVER_RE = re.compile(r"(\d+)\.(\d+)\.(\d+)(?:[-+][A-Za-z0-9.-]+)?")

def kernel_version(self) -> str:
    """Explicit on-demand probe: upstream semver or "".

    Deliberately uncached and never called from descriptors()/catalog
    paths: each explicit call re-runs `<exe> --version`, so replacing
    the binary at the same path is seen on the next call. Any failure
    (missing binary, non-zero exit, timeout, no semver) returns "".
    """
    exe = self.executable()
    if shutil.which(exe) is None:
        return ""
    try:
        proc = subprocess.run([exe, "--version"], capture_output=True,
                              text=True, timeout=_VERSION_PROBE_TIMEOUT_SECONDS,
                              check=False)
    except Exception:
        return ""
    match = _SEMVER_RE.search("\n".join([proc.stdout or "", proc.stderr or ""]))
    return match.group(0) if match else ""
```

  为什么无缓存：永久缓存与“识别升级”直接冲突（同路径替换后读数不变）；调用方是显式入口而非目录热路径，阻塞只发生在调用者自己的线程——未来若有异步调用方接入，必须经 `asyncio.to_thread` 之类的显式卸载，本规划不接入任何异步路径。失败不影响 `available()`（两者无耦合，各自独立判定）。

### 5.2 离线测试：新增 `tests/test_kernel_version_probe.py`

- 隔离纪律：全部用例把 `AGX_CODEX_EXECUTABLE` / `AGX_OPENCODE_EXECUTABLE` 指向 tmp_path 内假脚本（chmod +x，版本回显与被探次数写入 tmp_path 侧文件），绝不靠 PATH 命中真实程序；用例里另以一例断言假脚本独特版本（`9.9.9`）被返回、而非本机真实版本，证明未误用真实程序。
- 用例：① `test_codex_version_extracted_from_fake_cli`；② `test_opencode_version_extracted_from_noisy_output`（噪声行 + 版本次行）；③ `test_kernel_version_refresh_after_same_path_replacement`（假脚本先回 `0.167.0`，覆写同一路径改回 `0.168.0`，第二次调用须见新值——无缓存证据）；④ `test_kernel_version_unknown_when_missing_failing_or_timeout`（不存在路径、非零退出、超时常量压至 1 秒的睡眠脚本三情形均回 `""`）；⑤ `test_descriptors_do_not_probe_versions`（新 `HarnessRegistry` 登记 fake 注入的 `CodexAdapter`，调用 `descriptors()` 后断言假脚本的调用记录文件不存在、条目 `available` 依 fake 存在性为 True）；⑥ `test_failed_probe_does_not_change_availability`（同一适配器探针失败时 `available()` 仍与 `shutil.which` 一致、版本为 `""`）。

### 5.3 授权现场脚本：新增 `tests/ed004_kernel_version_acceptance.py`

- 位置：新文件。门序严格分段，前段不过绝不进入后段（每段失败退出码 2、`turns_started=0` 显式输出、零子进程）：
  1. **纯环境段**（仅标准库读环境变量，不导入产品代码、不启动任何子进程，含 git 与版本探针）：外层 ED-004 的 `ED004_REAL_KERNELS`、`ED004_TARGET_SERVICE`、`ED004_CAPTURE_MODE`（`before`/`after`）、`ED004_ENV_ALIAS`、`ED004_RECORD_PATH` 及模式相关参数；子套件 ED-001 的 `ED001_REAL_KERNELS`、`ED001_TARGET_SERVICE` 与 ED-003 的 `ED003_REAL_KERNELS`、`ED003_TARGET_SERVICE`（只校验已预置且值合法，脚本不设置、不改写它们）；`after` 时另须 `ED004_UPGRADE_TARGETS`（逗号列表，元素只能是 `codex`/`opencode`，空或含未知元素 → `target_undeclared`）。任一缺失或非法在这里即 blocked，子套件自身也会在被调时再次拒绝，但本脚本不得把子套件当作第一道门。
  2. **隔离段**：`HOME`/`AGX_HOME` 已设置且为已存在目录、执行体覆盖变量未设置（检查方式必须是文件系统存在性判断，不启动进程）。
  3. **来源与入口段**：当前树来源断言（导入 `agenticx` 后核对 `__file__` 归属，无子进程）与 Studio 双路由在场核验（进程内构造 app 查路由表，无网络、无服务进程）。
  4. **统一预检段**：两内核二进制、版本布尔、凭据环境布尔、目录可用、适配器真身（与 ED-001 同构，版本探针子进程只允许在本段之后启动）。
  5. **执行段**：全部授权齐备后才允许读 HEAD（本地 `git -C <仓库根> rev-parse HEAD`）、取版本探针与跑两子套件；这是全脚本唯一启动子进程的阶段。
- before 段（执行段内）：若 `ED004_RECORD_PATH` 已存在文件 → 退出码 2 `record_exists`，**绝不覆盖**既有记录（防手填/重跑冲掉证据）；仅当两套件本次实际退出码均为 0 才原子写脱敏记录（同目录临时文件 + `os.replace`，契约见第 4 节）；任一套件非零不写记录并透传类别（子套件 2 → 本脚本 2，子套件 1 → 本脚本 1）。
- after 段（执行段内，**只读**记录文件，任何分支不写该文件）：先核记录再跑套件，任一不过退出码 2 `record_mismatch` 且不跑套件：文件可解析、字段齐备且类型正确；`commit` 等于当前树 SHA；`env_alias` 等于环境别名；`task_set` 等于固定任务集；记录内两套件退出码均为 0；`captured_at` 可解析、早于本次运行且距今不超过 7 天（允许 5 分钟时钟偏差，过期按不符处理）。核过后重新探针取两版本、复跑两套件（实际退出码须均为 0，非零按上行透传）；最后只对声明目标断言版本三段数字严格大于记录值（相等或降低 → 退出码 1 `version_not_upgraded`），非目标只记录变化布尔、不作判定。
- 子套件编排与计数诚实性：两子套件以子进程运行，stdout/stderr 全部丢弃（DEVNULL 或等价捕获后不输出），本脚本只读其退出码；**禁止臆造 `turns_started`**——子套件输出被丢弃时其 turn 计数不可知，相关行直接省略该字段；只有门阶段终止行显式写 `turns_started=0`（此时确有零启动证据）。真实任务与计费全发生在子套件内，本脚本只做编排与核对。
- 允许字段：`kernel`、`stage`（`preflight`/`version`/`suites`）、`result`、`reason`（`config_missing`、`record_missing`、`record_exists`、`record_mismatch`、`target_undeclared`、`version_unidentified`、`version_not_upgraded`、`suite_failed`、`suite_blocked`）、`version`（仅三段 semver 清洗值）、`version_changed_codex`、`version_changed_opencode`、`upgraded_codex`、`upgraded_opencode`、`suite001_ok`、`suite003_ok`、`mode`、`source_from_current_tree`、`deployment_entry_is_studio`、`turns_started`（仅门终止行出现且为 0）。

## 6. FR / NFR / AC

- **FR-1**：WHEN 显式调用两目标任一适配器的 `kernel_version()` 且假/真程序 `--version` 输出含 semver，THEN 返回抽取的 semver；WHEN 程序缺失、非零退出、超时或无 semver，THEN 返回 `""` 且不抛异常、`available()` 判定不变。
  - AC-1.1：`tests/test_kernel_version_probe.py` `test_codex_version_extracted_from_fake_cli`、`test_opencode_version_extracted_from_noisy_output`、`test_kernel_version_unknown_when_missing_failing_or_timeout`、`test_failed_probe_does_not_change_availability`：断言点为返回值与回落、且假版本 `9.9.9` 证明未命中真实程序；构造数据为环境变量注入的 tmp 假脚本。
- **FR-2**：WHEN 查询默认目录路径（`descriptors()` 与两条目录出口），THEN 不启动任何版本探针子进程；WHEN 同路径二进制被替换，THEN 下一次显式探针即见新版本（无缓存）。
  - AC-2.1：`tests/test_kernel_version_probe.py` `test_descriptors_do_not_probe_versions` 与 `test_kernel_version_refresh_after_same_path_replacement`：断言点为 `descriptors()` 后假脚本调用记录不存在、覆写假脚本后第二次探针返回新版本；构造数据为同路径覆写的假脚本。
- **FR-3**：WHEN 外层或任一子套件（ED-001/ED-003）的授权、边界、模式或隔离要素缺失，THEN 脚本在纯环境段即退出码 2 且不启动任何子进程（git、探针、两套件均不启动）；只有全部授权齐备后才允许进入读取 HEAD 与探针的执行段。
  - AC-3.1：`tests/test_kernel_version_probe.py` `test_script_missing_subsuite_auth_starts_no_subprocess`：以内存替身替换脚本模块的套件运行钩子并清空 ED-003 授权变量调用其入口，断言退出码 2、`reason="opt_in_missing"` 且钩子调用次数为 0；另以真实进程无授权运行同一脚本复核退出码 2（离线门，不含任何真实任务）。
- **FR-4**：WHEN before 模式全过，THEN 脱敏记录落盘且两套件实际退出码均为 0 记录在内；记录路径已存在时拒绝覆盖（退出码 2 `record_exists`）；任一套件非零时不写记录并透传其类别。
  - AC-4.1：`tests/test_kernel_version_probe.py` `test_before_refuses_existing_record` 与 `test_before_suite_exit_mapping`：断言点为既有记录文件内容不变且拒绝执行、套件退出码矩阵（0/0 写记录、2→2、1→1）与记录字段一致；构造数据为内存套件替身、tmp 记录路径与固定时钟（纯内存编排，不跑真实子套件）。
- **FR-5**：WHEN after 模式运行，THEN 只读核记录（同 SHA、同环境别名、同任务集、记录内两套件均为 0、时间在 7 天窗口内且在先），任一不过退出码 2 不跑套件；核过后复跑两套件须实测均为 0，且仅对声明升级目标断言版本三段数字严格大于记录值（相等/降低均为未抬升），非目标变化不判定；无声明目标在纯环境段即 blocked。
  - AC-5.1：`tests/test_kernel_version_probe.py` `test_after_record_validation_matrix` 与 `test_assess_after_single_target_upgrade`：断言点为过期/未来时间/异 SHA/异别名/异任务集/记录内套件非零分别返回不符原因、仅 codex 为声明目标且 opencode 相等时通过、目标相等或降版时返回 `version_not_upgraded`；构造数据为内存记录字典与固定时钟（纯函数判定，不启动任何进程）。
- **FR-6**：WHEN 任一套件被调退出非 0，THEN 本脚本绝不报告通过：子套件退出 2 时本脚本退出 2（`reason="suite_blocked"`），退出 1 时本脚本退出 1（`reason="suite_failed"`）；子套件输出被丢弃，脚本不得臆造其 `turns_started`，该字段仅在门终止行显式为 0、其余行省略。
  - AC-6.1：`tests/test_kernel_version_probe.py` `test_suite_exit_passthrough_matrix`：以内存替身矩阵（0/0、2/0、1/0、0/1、2/2）调用编排判定函数，断言点为退出码映射、两套件布尔如实且非通过行无 `turns_started` 键、门行该键为 0；构造数据为纯内存替身（不运行真实子套件进程）。
- **NFR-1**：探针仅存在于 `ExecCliHarnessAdapter` 一处；不进 `descriptors()`、不在事件循环线程被调用（本规划无异步调用方）、不缓存、失败不影响可用性。
- **NFR-2**：离线测试只准假脚本（环境变量注入 + 独特版本号可证），禁止命中本机真实 codex/opencode；既存失败的 store 用例不修改。
- **NFR-3**：脚本永不升级/安装/下载；before 记录只含脱敏契约字段，after 的目标声明与别名只读环境不回显其值。

## 7. 测试命令

离线层（可先行，无需授权；选取文件避开既存失败的 store 用例所在文件）：

```bash
python3.12 -m pytest tests/test_kernel_version_probe.py tests/test_harness_exec_adapters.py -q -p no:cacheprovider
```

授权现场层（独立已授权测试环境预置 ED-004 与 ED-001/003 各自变量、两内核凭据及记录路径；命令不赋授权值；before、after 两段各运行一次，模式由环境变量决定）：

```bash
TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" python3.12 tests/ed004_kernel_version_acceptance.py
```

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/test_kernel_version_probe.py tests/test_harness_exec_adapters.py -q -p no:cacheprovider && TMPHOME=$(mktemp -d) || exit 2; TMPAGX=$(mktemp -d) || { rm -rf -- "$TMPHOME"; exit 2; }; trap 'if [ -n "$TMPHOME" ]; then rm -rf -- "$TMPHOME"; fi; if [ -n "$TMPAGX" ]; then rm -rf -- "$TMPAGX"; fi' EXIT; test -d "$TMPHOME" && test -d "$TMPAGX" || exit 2; HOME="$TMPHOME" AGX_HOME="$TMPAGX" python3.12 tests/ed004_kernel_version_acceptance.py`
- 通过标准：离线命令全绿；现场以 before 模式全过并落记录，运维手工升级声明目标后以 after 模式运行本命令再次退出 0（记录核对通过、声明目标版本严格抬升、两套件复跑均退出 0）。任一段退出码 2 记 `blocked`（含缺授权不启动子进程、记录不符、目标未声明），1 记 `failed`（套件失败或目标未抬升）。禁止以手填旧版本、放宽记录核对、要求非目标也变化、或在脚本内补写升级步骤改绿。

## 8. 回滚方式

- 离线层：整笔撤销本规划提交即恢复（探针为新增方法、默认目录路径从未调用，撤销无行为残留）；测试与脚本一并删除。
- 现场层无系统状态可回滚：脚本不改任何系统状态，内核升级的回退由运维按其来源流程处理并以新的 before 记录复验。

## 9. 越界边界（no-scope-creep）

```text
agenticx/harness/adapters/_exec_cli.py
tests/test_kernel_version_probe.py
tests/ed004_kernel_version_acceptance.py
```

- 不得碰的文件或函数：`agenticx/harness/types.py` 的 `HarnessDescriptor`、`agenticx/harness/registry.py` 的 `descriptors`、`agenticx/harness/http_app.py` 的 `list_harnesses`、`agenticx/studio/server.py` 的 `list_harnesses`（且宿主未起后端时严禁以改该文件代替冷启门验证）、`agenticx/studio/tools_status_api.py`、`tests/test_harness_handoff.py`（含既存失败用例）、`tests/ed001_real_kernels_acceptance.py` 与 `tests/ed003_kernel_switch_acceptance.py`，以及 `.rdflow/` 台账、`desktop/` 与 `enterprise/` 全部文件。若后续明确要求目录透出版本，列为阻断项另案规划，本规划不得顺手扩围。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。本规划退修阶段只改本文件，不激活、不实施、不调用真实模型、不启动子任务、不提交。
