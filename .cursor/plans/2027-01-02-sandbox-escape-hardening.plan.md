# 沙箱逃逸收口四项（GHSA-whvh / 8p9j / v83v / cxx9 残余）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1

## 根因（`63ed81862` 实测/代码确认）

1. whvh — `agenticx/runtime/command_sandbox.py` 的 `_GIT_ONLY_SCRIPT` 负字符集不含 LF/CR，`git --help\ncat <key>`（无被禁元字符）通过 `_argv_is_git_invocation()`，在 WORKSPACE_WRITE 下拿到 `~/.ssh` 只读挂载。
2. 8p9j — READ_ONLY 档在 L286-289 无条件把 `connector_write_roots` 并入 `allowed_roots`，且 `_native_connector_sandbox_grants()` 还会 `mkdir(0700)` 自动建 `~/.config/gh`；实测 `gh --version` 在只读档下生成可写规则。触发识别在 `_identify_native_connector_segment()` 有 basename 回退（工作区里名为 `gh` 的脚本同样中招）。
3. v83v — `agenticx/sandbox/base.py:428-474 _select_backend()`: `sandbox.mode=docker/remote/k8s/docker+k8s/microsandbox` 不可用时只打 WARNING 回退 `SubprocessSandbox`（宿主机 `os.environ` 全量继承），调用方无感知。README 只承诺了 `auto` 可回退。
4. cxx9 残余 — `a1f839425` 已给 Docker 后端四操作加 `shlex.quote`（不在 v0.7.2 内），但 `agenticx/tools/sandbox_tools.py:231` 的 `mkdir -p '{path}'` 仍未转义，是当前唯一存活的注入点。

## FR

- FR-1（whvh）: `_argv_is_git_invocation()` 对 `sh -c` 脚本显式拒绝含 `\n` 或 `\r` 的字符串；同时 `_GIT_ONLY_SCRIPT` 两处字符集补 `\r\n`。双保险，语义是"含换行一律不是纯 git 单命令"。
- FR-2（8p9j）: `_native_connector_sandbox_grants()` 增加参数 `allow_writes: bool = True`；调用点按 `resolved_permissions != READ_ONLY` 传入。`allow_writes=False` 时：不 `mkdir` 建目录、不把任何目录加入 `write_roots`（含 darwin 的 Keychains / var/folders 写根），仍可返回读根。basename 回退保持不变（只读档下它至多带来读根）。
- FR-3（v83v）: `_select_backend()` 重构为窄 try（只包 `ConfigManager.load()`，失败按 auto）；解析出的显式非 local 模式（docker / remote / k8s / docker+k8s / microsandbox）后端不可用时抛 `SandboxBackendError(message, backend=...)` fail closed；`local` 与 `auto`/未知值保持原有自动链并以 subprocess 兜底。
- FR-4（cxx9 残余）: `sandbox_tools.py` 的 `mkdir` 回退分支改 `f"mkdir -p {shlex.quote(path)}"`（文件顶部缺 `import shlex` 则补）。

## AC

- AC-1: `_argv_is_git_invocation(["bash","-c","git --help\ncat /x/.ssh/id"])` 为 False；`git status`、带 `cd .. && ` 前缀的纯 git 脚本仍为 True。
- AC-2: READ_ONLY 计划下 `["gh","--version"]` 不再创建 `~/.config/gh`、argv 无 gh 写规则；WORKSPACE_WRITE 下行为与改前一致（既有连接器测试覆盖）。
- AC-3: mode=docker 且 docker 不可用 → `SandboxBackendError`；mode=remote 不可达 → `SandboxBackendError`；mode=microsandbox 不可用 → `SandboxBackendError`；mode=auto 全不可用 → `subprocess`；mode=local → `subprocess`。
- AC-4: `tests/test_sandbox_file_path_injection.py` 追加 mkdir 用例（fake sandbox 无 `mkdir` 属性时注入路径只以单 token 出现）；既有四操作用例继续通过。
- AC-5: 更新 `tests/test_sandbox_integration.py` 中断言旧回退行为的两条用例（`mode_docker_falls_back_subprocess`、`mode_remote_fallback_docker`）为期望 `SandboxBackendError`。

## In scope

`command_sandbox.py`、`sandbox/base.py`、`tools/sandbox_tools.py` 与其测试。

## Out of scope

子进程沙箱的环境变量继承本身（fail-closed 后不再被显式模式静默选中）、连接器 basename 识别策略、Desktop 链路（走 `command_sandbox.py` 不走 `Sandbox.create()`）。
