# ed-057-desktop-build

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `cb6470cbeb5b18e0a12b88bb4426c420a6430a28`，2026-12-15，下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。起草时实测：本工作树 `desktop/node_modules` 与根目录 `.venv` 均不存在；系统 `python3` 为 3.9.6（低于 `pyproject.toml:15` 的 `requires-python = ">=3.10"`），`PATH` 上存在一份解释器版本满足要求的全局 `agx` 安装，本规划明令禁止把这份全局安装当作被测后端。阶段拆分后的预期：宿主机上 `--stage host`（构建与单测）在依赖装好后可独立为 0；真实启动阶段（直起后端与真实主窗）只能在一次性图形虚拟机里跑，宿主机跑 `--stage all` 或任一真实启动阶段必须返回 2（blocked）。

---

## 1. Goal

在宿主机只做构建与单测、真实启动只在一次性图形虚拟机里做的前提下，可重复地证明当前工作树代码的 Near 桌面端能构建、测试（含脚本自身单测）全过、真实主窗口的实际业务界面就绪且其拉起的本地后端能响应，缺环境一律非零退出、不影响宿主机进程与数据。

## 2. 根因与证据

对应总规划 `2026-12-15-enterprise-delivery-master` 的 G-03（第 1.2 节「三端同任务关联待实证」）：ED-057 只负责其中桌面端这一侧的前置实证——当前工作树版本 Near 本身构建、测试、起窗、起后端全部成立，才有后续同任务跨端联验的对象。`../wave0/03-review.md` 第 5 行已修正 ED-057 验收口径：`desktop/package.json` 的 `build`、`test`、`start` 是三个独立步骤，构建和测试之后必须真的启动应用并确认主窗口与后端可用。退修约束（2026-12-15 复核）：`desktop/electron/main.ts:3250` 在 `startStudioServe` 开头无条件调用 `terminateOrphanAgxServe()`，该函数在 3443 行以 `pkill -TERM -f "agx serve"` 全局清理进程，这不是靠环境变量或预检能绕开的，宿主机上 Electron 只要一启动就会杀掉宿主机上同名后端进程并与宿主机数据目录共面，因此真实启动必须关进独立一次性图形虚拟机，宿主机只保留构建与单测。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 构建、测试、启动是三个独立命令，`start` 只是 `electron .` | `desktop/package.json` 的 `scripts.build` / `scripts.test` / `scripts.start` | 15、12、16 |
| 开发服务器端口由 `AGX_DEV_PORT` 决定，默认 5713 且 `strictPort: true`，端口被占用时 Vite 直接失败 | `desktop/vite.config.mts` 的 `server.port` / `strictPort` | 10、11 |
| 全局杀进程：`startStudioServe` 首行调用 `terminateOrphanAgxServe()`，后者以 `pkill -TERM -f "agx serve"` 无差别结束匹配进程，无法靠改 `HOME` 或预检隔离，只能靠虚拟机边界隔离 | `desktop/electron/main.ts` 的 `startStudioServe`、`terminateOrphanAgxServe` | 3249、3250、3443 |
| Electron 有单实例锁；应用名设为 `Near`，代码中未见 `setPath("userData")` 覆盖，故默认用户数据目录随应用名与 `HOME` 决定，验证脚本必须显式传 `--user-data-dir` 到本次运行目录，不能只靠 `HOME` 推断 | `desktop/electron/main.ts` 的 `app.requestSingleInstanceLock()`、`app.setName("Near")` | 14789、14804 |
| 窗口加载地址优先取 `VITE_DEV_SERVER_URL`，未设时才用 `AGX_DEV_PORT` 拼本机地址；脚本必须给 Vite 与 Electron 传同一个端口并显式设该变量指向本次本地 Vite，禁止继承环境里指向别处的现成值 | `desktop/electron/main.ts` 的 `devPort`、`devUrl` | 7659、7660、7661 |
| 主窗口 `show: false`、标题 `Near`，后端就绪后才揭开显示；加载失败时主进程注入两种错误页文本 | `desktop/electron/main.ts` 的 `createWindow`、`ready-to-show`、错误页字符串「无法加载 Near 界面」「无法连接到开发服务器」 | 7727、7729、7815、7831、7850、7861 |
| 业务界面真正的就绪标志在渲染层：配置未加载时只渲染空占位，后端地址就绪后才渲染 `.agx-app` 与 `.agx-main-shell`，崩溃时 `RootErrorBoundary` 整体接管且没有 `.agx-app` | `desktop/src/App.tsx` 的根节点 `agx-app`、`!configLoaded` 空占位分支、`apiBase` 业务分支、`agx-main-shell`；`desktop/src/main.tsx` 的 `RootErrorBoundary`、`createRoot` | 2748、2754、2762、2778；10、89 |
| 聊天输入区占位节点存在的业务结构标记 | `desktop/src/components/ChatPane.tsx` 的 `agx-pane-composer-placeholder` | 16458 |
| 非打包开发形态下，Electron 把仓库相邻 `.venv` 的 `bin` 目录排在增强 `PATH` 最前，其次才是用户虚拟环境和系统路径 | `desktop/electron/main.ts` 的 `buildAugmentedPath`、`repoAdjacentVenvBinDirs` | 3087、3094 |
| 后端二进制在增强 `PATH` 上从前到后找第一个可执行的 `agx`，找不到才回退裸名 `agx` | `desktop/electron/main.ts` 的 `findAgxBinaryOnPath`、`spawnAgx` | 3205、3168 |
| Python 解释器与源码根的定位逻辑：从当前工作目录向上找含 `name = "agenticx"` 的 `pyproject.toml` | `desktop/electron/main.ts` 的 `findAgenticxSourceRoot` | 2911 |
| 数据根解析：环境变量 `AGX_HOME`/`AGENTICX_HOME` 在最前，Electron 与 Python 两侧一致 | `desktop/electron/agx-home.ts` 的 `readEnvAgxHome`、`resolveAgxHomeDir`；`agenticx/utils/agx_home.py` 的 `_env_agx_home`、`resolve_agx_home` | 47、93；54、109 |
| 两处写端口目录必须对齐：Python 侧 `agx serve` 把 `serve.port` / `serve.token` 写到 `Path.home() / ".agenticx"`（`agenticx/cli/main.py:908`），Electron 侧经 `configPath` 写到数据根即 `getAgxHomeDir()`（`desktop/electron/main.ts:533`）；只有把 `AGX_HOME`、`AGENTICX_HOME` 都设为该阶段临时 `HOME` 下的 `.agenticx` 子目录，两处才是同一目录，另设一个分离的 `agx-home` 目录会让直起与主窗两阶段各读到不同的端口文件并互相冒名 | `agenticx/cli/main.py` 的 `serve`；`agenticx/studio/server.py`；`desktop/electron/main.ts` 的 `configPath` | 908、910；9701；533 |
| 健康检查免鉴权；会话、头像、会话列表接口需带 `x-agx-desktop-token` 头，令牌由本次启动的后端在运行目录内现生成 | `agenticx/studio/server.py` 的 `_AUTH_EXEMPT_PATHS`、`health`、`get_or_create_session`、`list_avatars`、`list_sessions` | 2151、5988、3048、7400、7494 |
| 后端就绪轮询 `GET /api/session`，冷启动预算 120 秒、单次探测超时 2 秒 | `desktop/electron/main.ts` 的 `waitServeReady`；`desktop/electron/local-backend-startup.ts` 的常量 | 3325、3339；13、22 |
| 已有隔离与启动策略单测可直接复跑 | `desktop/tests/agx-home.test.ts`、`desktop/tests/local-backend-startup.test.ts`、`tests/utils/test_agx_home.py::test_env_agx_home_wins`、`tests/test_desktop_startup_stopgap.py` | 全文 |
| Python 版本下限 3.10，桌面类型定义按 Node 22 | `pyproject.toml` 的 `requires-python`；`desktop/package.json` 的 `@types/node` | 15；74 |

## 3. In scope / Out of scope

### In scope

- 新增独立验证脚本 `scripts/verify-ed057-desktop.py`（纯标准库，Python ≥3.9 可运行）：宿主机阶段（环境预检、当前工作树代码解析、构建、桌面测试、脚本自身单测）、虚拟机门禁、虚拟机内阶段（直起后端探活、真实主窗业务界面探活）、只回收本次自建进程与本次运行目录的清理、证据 JSON 输出。
- 新增脚本单测 `tests/test_ed057_desktop_harness.py`：只测预检判定、空闲端口挑选、每阶段家目录与统一数据根构造、主窗端口与用户数据参数构造、虚拟机门禁、当前工作树后端解析（含隔离先于导入的对照）、本阶段唯一令牌/端口查找与本次资源回收清单；不启动 Electron、不启后端、不访问网络、不读写任何用户目录。
- 在当前工作树执行 `npm run build` 与 `npm test`；在一次性图形虚拟机内用本次运行目录真实启动测试后端与 Electron 主窗口，并按第 6 节逐条判定。

### Out of scope

- 不改任何生产代码：`desktop/electron/**`、`desktop/src/**`、`agenticx/**`、`desktop/package.json` 一律不动，尤其不修改 `desktop/electron/main.ts:3250` 与 3443 行的全局进程清理逻辑——本规划用虚拟机边界承接现行行为，不在代码里绕开它；验证失败只记 `failed` 并停止，不在本规划内顺手修复。
- 不扩到安装与更新：不跑 `build:mac` / `build:win` / `build:linux`，不做安装包、覆盖升级、卸载、自动更新检查（ED-058、ED-059、ED-060 范围）。
- 不发送真实聊天消息、不调用任何外部模型服务、不配置、不读取、不记录任何真实凭据（模型密钥、宿主机令牌、用户配置一律不进虚拟机、不入日志、不入证据）；虚拟机内只用本次启动现生成的测试令牌探活且不输出其内容。
- 不恢复、不回退任何旧代码；基线就是起草时的提交 `cb6470cbe…` 与当前工作树文件内容。构建命令正常更新工作树内既有构建产物的行为保持不变，脚本不删除任何运行前已存在的文件。
- 不改台账、不激活本规划；总规划第 3.2 节「不自动提交、推送、合并、部署」同样生效。

## 4. 契约引用

实现总规划第 5 节的 C-01 与 C-03（字段原样照抄，不新增线上字段或接口）。旁文件由独立验收人（总规划 W1a 验收门指定的 `GPT-6.3 Astra`，且不得是本工作项实施者）按下面步骤亲手落盘，引擎不会自动生成这些文件，脚本也不写 `.rdflow/`：

落盘步骤（验收人复核 ED-057 时逐条执行）：

1. 亲自运行完成判定命令 `python3 scripts/verify-ed057-desktop.py --stage all`（真实启动阶段在虚拟机内运行，宿主机阶段在本机工作树运行，两段标准输出合并留存），把完整标准输出原样存入 `.rdflow/local/enterprise-delivery/ED-057/<完整提交 SHA>/stdout.log`（`<完整提交 SHA>` 由验收人执行 `git rev-parse HEAD` 取值后拼出目录名）；存入前全文检索一遍，确认不含任何令牌原文、密钥或真实用户路径的家庭目录名以外的信息，脚本本身从不输出令牌内容。
2. 按 C-01 字段手写同目录 `result.json`：`id` 固定 `ED-057`；`commit` 为完整提交 SHA；`plan` 为本规划文件名 `2026-12-15-ed-057-desktop-build.plan.md`；`impl` 与 `verifier` 分别填实际实施模型与本次验收人名称；`command` 固定 `python3 scripts/verify-ed057-desktop.py --stage all`；`stdout_file` 固定 `stdout.log`；`status` 取 `blocked|failed|passed`，与命令退出码及第 6 节判定逐项对齐（缺虚拟机或缺环境为 `blocked`，断言不符为 `failed`，独立复跑退出码 0 且必测阶段无跳过才可 `passed`）；`reason` 写退出码与失败阶段的一句话原因，全部通过时写 `all stages passed`。
3. 按 C-03 字段手写同目录 `environment.json`：`runtime_ref` 取被测后端 `agx --version` 首行；`version` 为完整提交 SHA；`platform` 取虚拟机内 `uname -sm`（Windows guest 取系统版本字符串）的结果；`capabilities` 为字符串数组，只列本次实际执行到的阶段名（在 `build`、`script-tests`、`desktop-tests`、`backend-http`、`electron-window` 中逐项勾选实际跑到的，缺虚拟机时后两项不得出现）；`sample_ref` 指向同目录 `stdout.log`。
4. 重测时保留旧的 `result.json` 与 `environment.json` 不覆盖本轮新记录之外的历史目录，按总规划 C-01「重测保留旧记录」处理，即新一轮在同一提交目录内以带轮次后缀的日志名另存并更新两个 JSON 到最新一轮结论，旧日志文件不删。

- 接口与状态名照抄现有后端：`GET /api/health` 返回 `{"status": "ok"}`；`GET /api/session`、`GET /api/avatars`、`GET /api/sessions` 需请求头 `x-agx-desktop-token`；主窗口标题为 `Near`。本规划不新增任何接口、事件名或错误码。

## 5. 改动清单

两个新文件，均为新增，不修改任何现有文件。

### 5.1 `scripts/verify-ed057-desktop.py`

- 位置：新文件。顶部写明用途与作者行，导入只用标准库（`argparse`、`json`、`os`、`pathlib`、`shutil`、`signal`、`socket`、`subprocess`、`sys`、`tempfile`、`time`、`urllib.request`）。
- 改之前：无此文件。
- 改之后：按阶段实现，任一步失败立即停并以第 6 节规定的退出码结束。阶段划分固定为：`host`（宿主机安全：预检、构建、全部单测）、`backend`（仅虚拟机：直起后端探活）、`window`（仅虚拟机：真实主窗探活）、`all`（先 host 再 backend 再 window）。

  1. `preflight()`（host 与虚拟机内共用，只查当前工作树自身）：检查当前目录是仓库根并读 `git rev-parse HEAD`；检查 Node 主版本 ≥22（调试协议客户端用 Node 全局 `WebSocket`，且 `desktop/package.json:74` 按 `@types/node ^22`）；检查 `desktop/node_modules/.bin/vitest`、`vite`、`electron`、`tsc` 四个可执行文件存在（Windows guest 依次为 `.bin` 下的同名 `.cmd` 入口，存在性检查按平台取对应名字）。用 `resolve_worktree_backend()` 解析被测后端，一律按虚拟环境布局直取、不读 shebang：POSIX 取 `<仓库根>/.venv/bin/python` 与 `<仓库根>/.venv/bin/agx`，Windows 取 `<仓库根>/.venv/Scripts/python.exe` 与 `<仓库根>/.venv/Scripts/agx.exe`（Windows 的 exe 启动器不读 shebang，解释器只能按此布局定位）；两条路径都必须存在且可执行。随后用该 venv 解释器在**隔离先于导入**的顺序下做归属断言：子进程工作目录设为本次总运行目录下新建的 `preflight-home/` 中立目录（不在仓库根、也不属于任何被测阶段），不设在仓库根；命令固定为 `<venv python> -I -c "import sys, agenticx; print(sys.version.split()[0]); print(agenticx.__file__)"` 并带按第 2 步同样规则为该中立目录构造的环境（`HOME`、`AGX_HOME`、`AGENTICX_HOME` 先行就位），且子进程环境中先删除 `PYTHONPATH` 与 `PYTHONHOME` 两键再启动。`-I` 为 3.10 起即支持的隔离模式（3.11 才新增的安全路径选项在 3.10 上直接报错，且它并不排除 `PYTHONPATH`，故不采用），开启后解释器同时忽略全部 `PYTHON*` 环境变量、不把当前目录与脚本目录计入模块搜索路径，避免在仓库根运行使解释器优先拾取根目录源码、或被错误 `PYTHONPATH` 指向假包而掩盖 venv 实际指向别的检出或全局安装；逐行解析命令的两行输出，第一行版本字符串断言 ≥3.10，第二行 `agenticx.__file__` 断言位于当前工作树内，任一行缺失或不符按失败（解析不到按前述退出码 2）处理。验证脚本本身从头到尾不导入 `agenticx`（只用标准库），脚本单测对被测包的任何断言同样走上述子进程方式。解析不到工作树内后端时直接以退出码 2 结束并打印「先在当前工作树建 `.venv` 并以可编辑方式安装本仓代码」的准备说明，绝不回退到 `PATH` 上的全局安装。宿主机阶段不扫描任何进程、不要求关停任何已运行服务，因为宿主机阶段不启动 Electron 与后端。
  2. `make_stage_env(stage)`：每个真实启动阶段各建一份独立临时家目录——在系统临时目录下以 `mkdtemp(prefix="agx-ed057-")` 建本次总运行目录，内含 `backend/home/` 与 `window/home/` 两个互不共用、同名子目录也不共享的阶段家目录，直起阶段目录与主窗阶段目录物理分离，主窗阶段的任何读取都不得经过直起阶段的目录。当前阶段的隔离环境固定统一为：`HOME=<该阶段>/home`、`AGX_HOME=<该阶段>/home/.agenticx`、`AGENTICX_HOME=<该阶段>/home/.agenticx`，即数据根、端口发现目录（该阶段的 `serve.port` / `serve.token` 就写在此处）与 Python 侧 `Path.home() / ".agenticx"`（`agenticx/cli/main.py:908`）三者同指一处；Windows guest 额外加 `USERPROFILE=<该阶段>/home`、`APPDATA=<该阶段>/home/AppData/Roaming`、`LOCALAPPDATA=<该阶段>/home/AppData/Local`。PATH 固定把当前工作树 `.venv/bin`（Windows 为 `.venv/Scripts`）排在最前，其后再排当前进程的 `PATH`，使第 1 步解析结果与后端子进程实际命中的 `agx` 一致。Electron 用户数据由第 8 步显式 `--user-data-dir` 固定到主窗阶段目录内，不靠应用名默认值推断。
  3. `run_build()`（host）：在 `desktop/` 下执行 `npm run build`，超时 600 秒；退出码非 0 即失败。成功后断言 `desktop/dist/index.html`、`desktop/dist-electron/main.js`、`desktop/dist-electron/preload.js`、`desktop/dist-electron/splash.html` 存在且非空。本步只运行构建命令本身，不删除、不清理任何既有文件。
  4. `run_script_tests()`（host）：用第 1 步解析出的当前工作树解释器执行 `python -m pytest tests/test_ed057_desktop_harness.py tests/utils/test_agx_home.py -q`，超时 600 秒，退出码非 0 即失败。此步就是完成判定命令内含的「脚本自身测试」。
  5. `run_desktop_tests()`（host）：在 `desktop/` 下执行 `npm test`（原文 `vitest run src tests`，`package.json:12`），超时 1200 秒；退出码非 0 即失败，并按固定正则断言汇总行含 `passed` 且无失败测试文件。另独立执行 `npx vitest run tests/agx-home.test.ts tests/local-backend-startup.test.ts` 复核隔离与启动策略单测。
  6. `require_vm()`（backend、window、all 进入任何真实启动前调用，必须位于一切启动命令之前）:同时满足三项才放行——环境变量 `ED057_ISOLATED_VM=1`；环境变量 `ED057_VM_SENTINEL` 给出的哨兵文件存在且其内容等于环境变量 `ED057_VM_RUN_ID`（哨兵与运行编号由虚拟机供给方在克隆一次性虚拟机时写入，脚本只读不写）；图形会话存在（macOS 看 `WindowServer` 进程，Linux 看 `DISPLAY` 或 `WAYLAND_DISPLAY` 非空，Windows 看 `SESSIONNAME` 含 `Console`）。任一项不满足，立即以退出码 2 结束并打印缺失项，不启动任何后端或窗口进程。门禁函数的判定做成纯函数式（输入为环境字典、哨兵路径、图形标志），便于第 5.2 节单测注入假值。
  7. `probe_backend_direct()`（仅虚拟机内）：先过 `require_vm()`，用 `make_stage_env("backend")` 建直起阶段独立家目录并断言其下 `.agenticx/serve.port` 与 `.agenticx/serve.token` 尚不存在（存在即说明目录被复用，按失败处理，不带着旧文件继续）；再用空闲端口函数取端口，以该阶段隔离环境启动第 1 步解析出的工作树内 `agx` 可执行文件（POSIX `<仓库根>/.venv/bin/agx`、Windows `<仓库根>/.venv/Scripts/agx.exe`）`serve --host 127.0.0.1 --port <空闲端口>`，工作目录为当前仓库根、进程单独建组。在 60 秒内每 0.5 秒轮询 `GET /api/health` 直到 200 且 JSON 为 `{"status": "ok"}`；随后用 `x-agx-desktop-token` 头调 `GET /api/session`、`GET /api/avatars`、`GET /api/sessions`，三者都必须 200，响应只检查顶层关键字段存在，不打印响应全文。测试令牌只从本阶段统一数据根的唯一位置 `<backend 家目录>/.agenticx/serve.token` 读取（不存在或为空按失败处理，不再有第二处回退查找），端口只从同一目录的 `serve.port` 读取并与本次启动端口比对一致；令牌只在内存中传给探活请求，不打印、不写日志、不进证据。探活结束（无论成败）立即按第 10 步只回收本阶段进程组并断言本次端口已释放，证据中记录直起阶段端口号，此后该端口号不进入主窗阶段任何判定。
  8. `probe_window()`（仅虚拟机内）：先过 `require_vm()`；必须在第 7 步进程组已回收且其端口释放断言完成后才允许进入本步，主窗阶段不得在直起后端仍存活时启动。用 `make_stage_env("window")` 新建主窗阶段独立家目录，与直起目录无任何共享，并断言其下 `.agenticx/serve.port` 与 `.agenticx/serve.token` 尚不存在。取 Vite 端口与调试端口两个互不相同的空闲端口，并显式锁定三个值：Vite 进程环境 `AGX_DEV_PORT=<vite 端口>`，Electron 进程环境 `AGX_DEV_PORT=<同一 vite 端口>` 且 `VITE_DEV_SERVER_URL=http://localhost:<同一 vite 端口>`（该变量优先于端口拼地址的逻辑在 `main.ts:7660-7661`，显式传值避免继承到指向别处的现成值；`VITE_DEV_SERVER_URL` 只允许出现在这一次 Electron 启动环境中，不写入任何共享配置）。以该环境启动工作树内的 Vite（`desktop/node_modules/.bin/vite --port <vite 端口> --strictPort`，工作目录 `desktop/`），60 秒内轮询 `GET http://localhost:<vite 端口>/` 直到 200 且页面含 `<title>Near</title>` 与 `id="root"`。再以主窗阶段隔离环境启动工作树内 Electron，命令固定为 `<工作树>/desktop/node_modules/.bin/electron . --remote-debugging-port=<调试端口> --user-data-dir=<主窗家目录>/user-data`，工作目录为工作树内 `desktop/`，进程单独建组；`--user-data-dir` 把单实例锁与本地存储固定到本次主窗目录，不依赖 `HOME` 推断。该进程会走现行生产入口的完整启动链（含第 2 节证据标注的全局进程清理，虚拟机边界承接之，且因第 7 步已收尾，不会再有本脚本直起进程被它误杀的归属问题），脚本不修改该入口。120 秒内轮询调试口 `GET /json/list`，选出 `type == "page"`、标题为 `Near`、URL 以 `http://localhost:<同一 vite 端口>` 开头的目标（单独的启动画面窗口不满足 URL 条件，自然排除）；调试口 10 秒内连不上直接判失败，不降级。
  9. 业务界面就绪判定（隶属 `probe_window`）：对选中目标用 `node --input-type=module -e` 固定脚本经全局 `WebSocket` 执行 `Runtime.evaluate`，取一句话求值结果：标题、就绪状态、`.agx-app` 根节点是否存在、主壳 `.agx-main-shell` 是否存在、是否存在业务标记节点（`.agx-sidebar-shell` 或 `.agx-pane-composer-placeholder` 或 `[contenteditable="true"]` 输入区三者任一）、`document.visibilityState`、以及页面正文是否含错误页文本「无法加载 Near 界面」或「无法连接到开发服务器」。就绪条件全部满足才算通过：标题等于 `Near`、`readyState` 等于 `complete`、`.agx-app` 与 `.agx-main-shell` 同时存在、业务标记存在、可见状态为 `visible`、两种错误页文本都不在正文中；并且连续两次间隔 1 秒的求值结果都满足（避开启动中间态）。任一条件不满足且 120 秒预算耗尽按失败处理——尤其根节点非空但没有业务标记、或正文出现错误页文本的情形，一律判失败。随后只从主窗阶段统一数据根的唯一位置 `<window 家目录>/.agenticx/serve.port` 与同目录 `serve.token` 读取端口与令牌并重复第 7 步四个接口探活（读文件前再次断言这两文件在 Electron 启动后才出现、且端口值与直起阶段记录的端口无关，主窗证据只认主窗目录内文件），全 200 才算本阶段通过。
  10. `cleanup()`：分阶段、只回收本阶段已记录的进程组——第 7 步探活结束（含失败退出前）只对直起进程组发 `SIGTERM`、等 10 秒、再发 `SIGKILL` 并断言其端口释放后才返回；第 8、9 步结束时同法只回收 Vite 与 Electron 两个进程组并断言三端口释放；全程不按进程名或命令行模式匹配任何进程。全部阶段结束后删除本次总运行目录，删除前断言其路径位于系统临时目录下、以 `agx-ed057-` 为前缀、且不是当前工作树与任何仓库外既有目录，断言不通过则不删并置退出码 1。虚拟机本身由供给方在运行后销毁克隆，脚本不负责、也不得触碰虚拟机之外的任何机器。
  11. `main()`：参数 `--stage` 取 `host|backend|window|all`（缺省 `all`）；输出脱敏日志行（每步含起止时间、命令、退出码、关键断言结果，绝不含令牌内容），最后打一行 JSON 证据，字段与第 4 节 C-01/C-03 清单对齐（验证人/实施者无法由脚本得知时填 `待用户指定`，由验收人落盘时补实）。退出码约定：全部要求阶段通过 0；断言不符或子进程超时 1；依赖缺失、工作树后端无法解析、虚拟机门禁不通过、端口无空闲可用 2。`all` 在宿主机内因为门禁不通过返回 2，证据中 `capabilities` 不含 `backend-http` 与 `electron-window`。

- 为什么这样拆：`npm run dev` 的组合启动（`concurrently` 加等待脚本）进程树由多个后代构成难回收，脚本改为直管 Vite 与 Electron 两棵进程树；更关键的是生产入口的全局清理只能靠机器边界隔离，所以真实启动整体搬进一次性虚拟机，宿主机只完成构建与单测，两段证据汇合后才构成完整结论。

### 5.2 `tests/test_ed057_desktop_harness.py`

- 位置：新文件，用 `importlib.util.spec_from_file_location` 载入 `scripts/verify-ed057-desktop.py`。
- 改之前：无此文件。
- 改之后：七个测试函数，只用 `tmp_path` 与 `monkeypatch`，不启动 Electron、不启后端、不联网、不读写任何用户目录：
  - `test_preflight_missing_node_modules_is_blocked`：在临时仓库结构里故意不建 `desktop/node_modules/.bin/vitest`，断言预检返回退出码 2 且原因含 `npm ci`。
  - `test_worktree_agx_resolution_never_falls_back_to_global`：临时工作树里不建虚拟环境后端、同时在假的全局目录放一个可执行的 `agx` 并把它排进 `PATH`，断言解析结果为无可用后端且预检退出码 2，不会选中全局目录里的那份；再按平台布局建出虚拟环境 `python` 与 `agx` 入口文件后断言解析到工作树内对应路径（Windows 布局取 `Scripts` 下的 exe 名，解析函数按布局直取、不读 shebang）；归属断言子进程固定在中立临时目录以 `-I` 运行并输出版本行与 `__file__` 两行（命令原文同第 5.1 节第 1 步），测试中另造一份根目录源码可导入的假包结构和一个假包目录，断言在仓库根运行会命中假包、而解析函数的中立目录方式命中的是虚拟环境指向的工作树路径；再给子进程注入指向假包目录的错误 `PYTHONPATH`，断言 `-I` 模式下输出的版本行仍满足 ≥3.10 且 `__file__` 仍指向工作树内路径、假包路径不出现；二者任一不符则归属断言失败——以此锁死「隔离先于导入」且覆盖错误 `PYTHONPATH` 场景。
  - `test_pick_free_port_returns_bindable_port`：调用空闲端口函数后断言立刻能 `bind` 成功且端口在 1024–65535 内。
  - `test_isolated_env_overrides_home_and_agx_home`：分别对 `backend` 与 `window` 两阶段调用阶段环境构造，断言每阶段 `HOME` 指向该阶段家目录、`AGX_HOME` 与 `AGENTICX_HOME` 都等于该家目录下的 `.agenticx` 子目录（与端口发现位置同指一处）、且两阶段家目录互不相同；再断言主窗启动参数构造函数输出的 `AGX_DEV_PORT` 与 `VITE_DEV_SERVER_URL` 中的端口一致、且包含指向主窗阶段 `user-data` 目录的 `--user-data-dir` 参数。
  - `test_vm_gate_blocks_without_sentinel_and_launches_nothing`：注入无哨兵环境调用门禁纯函数，断言返回退出码 2、原因点名缺失项；注入哨兵文件且内容与运行编号一致、图形标志为真时断言放行。
  - `test_token_lookup_uses_only_stage_data_root`：在临时结构中给 `backend` 与 `window` 两阶段各建家目录并只在各自 `.agenticx/` 下放测试自造的假 `serve.token` 与假 `serve.port`，断言任一阶段查找只命中自己阶段目录内的文件、另一阶段文件存在也不被读取；调用方误传另一阶段家目录时断言端口记录不一致而报错；本阶段文件缺失时断言抛错且报错只点名本阶段唯一路径，不存在第二处回退查找。
  - `test_cleanup_plan_only_targets_spawned_pids`：向回收清单逻辑喂入本脚本记录的两个假进程组编号与一个假端口表，断言待回收对象恰好是这两项；再喂入一个位于临时目录之外、或存在于工作树内的目录路径作为待删对象，断言删除前置检查拒绝执行并报错。

## 6. FR / NFR / AC

- **FR-1**：宿主机预检只认当前工作树代码且隔离先于导入。WHEN 缺少 `desktop/node_modules` 任一工具、Node 主版本小于 22、按平台布局直取的工作树虚拟环境后端不存在或其解释器版本小于 3.10、或在中立目录以 `-I` 隔离模式导入时输出的版本行小于 3.10 或 `__file__` 不位于当前工作树内（含环境中存在指向假包的错误 `PYTHONPATH` 时仍被 `-I` 排除的情形），THEN 打出缺失项以退出码 2 结束，不执行构建、不回退到 `PATH` 全局安装、不在仓库根做导入断言（避免根目录源码掩盖虚拟环境实际指向）、不扫描也不要求处理宿主机上任何已运行服务。
  - AC-1.1：`tests/test_ed057_desktop_harness.py::test_preflight_missing_node_modules_is_blocked` 必须通过，断言退出码 2 且原因含 `npm ci`。
  - AC-1.2：`tests/test_ed057_desktop_harness.py::test_worktree_agx_resolution_never_falls_back_to_global` 必须通过，断言无工作树后端时不选中全局假后端、建出工作树后端时选中工作树内路径；且同一测试内仓库根导入命中假包、中立目录 `-I` 导入命中工作树包的对照成立，注入指向假包目录的错误 `PYTHONPATH` 后 `-I` 输出的版本行仍 ≥3.10、`__file__` 仍在工作树内且不含假包路径。
- **FR-2**：每阶段独立临时家目录、统一数据根、回收只动本次资源。WHEN 任一真实启动阶段运行，THEN 该阶段的 `HOME`、`AGX_HOME`、`AGENTICX_HOME` 三者统一指向该阶段家目录与其下仅有的 `.agenticx` 子目录（Windows 另加 `USERPROFILE`、`APPDATA`、`LOCALAPPDATA`），直起与主窗两阶段家目录互不共用，主窗阶段只读自己目录内的 `serve.port` / `serve.token`；窗口阶段 Vite 与 Electron 显式共用同一 `AGX_DEV_PORT` 且仅 Electron 额外带指向该本地 Vite 的 `VITE_DEV_SERVER_URL`，并显式带指向主窗目录的 `--user-data-dir`；不读取、不写入、不记录任何真实凭据，测试令牌只在内存中传递；每阶段结束只终止本脚本为该阶段记录的进程组，直起阶段回收完成前不启动主窗。
  - AC-2.1：`tests/test_ed057_desktop_harness.py::test_isolated_env_overrides_home_and_agx_home` 必须通过，断言两阶段家目录互不相同、每阶段三变量同指其下 `.agenticx`、主窗参数中端口变量与地址变量端口一致且含 `--user-data-dir`。
  - AC-2.2：`tests/test_ed057_desktop_harness.py::test_cleanup_plan_only_targets_spawned_pids` 必须通过，断言回收清单只含本脚本记录的进程组且删目录前置检查拒绝目录外路径。
  - AC-2.3：`tests/test_ed057_desktop_harness.py::test_token_lookup_uses_only_stage_data_root` 必须通过，并与 `tests/utils/test_agx_home.py::test_env_agx_home_wins` 一起复跑通过。
- **FR-3**：宿主机独立完成构建。WHEN 在 `desktop/` 下执行 `npm run build`（不启动任何应用或后端进程），THEN 退出码为 0 且 `dist/index.html`、`dist-electron/main.js`、`dist-electron/preload.js`、`desktop/dist-electron/splash.html` 四个文件存在且非空；构建不删除任何既有文件，只按 `npm run build` 原有语义更新产物。
  - AC-3.1：`scripts/verify-ed057-desktop.py` 的 `run_build` 阶段在宿主机单独执行 `--stage host` 时退出码 0，标准输出构建段含 `vite build` 完成行与四产物存在断言记录行。
- **FR-4**：宿主机独立完成包括脚本自身在内的全部单测。WHEN 执行脚本自身测试、Python 数据根测试和桌面测试，THEN 全部退出码为 0；完成判定命令 `--stage all` 的内部顺序中这一组测试排在真实启动阶段之前。
  - AC-4.1：`tests/test_ed057_desktop_harness.py` 七个测试函数由 `python -m pytest tests/test_ed057_desktop_harness.py tests/utils/test_agx_home.py -q` 运行全过（用的解释器是当前工作树 `.venv` 的解释器）。
  - AC-4.2：`desktop/tests/agx-home.test.ts`、`desktop/tests/local-backend-startup.test.ts` 由 `npx vitest run tests/agx-home.test.ts tests/local-backend-startup.test.ts` 复跑退出码 0；`npm test` 退出码 0 且汇总行含 `passed`、无失败测试文件。
- **FR-5**：虚拟机门禁先行才允许真实启动。WHEN 在宿主机或未按约定供给哨兵的机器上进入 `backend`、`window` 或 `all` 阶段，THEN 门禁在一切启动命令之前返回退出码 2，不启动任何后端与窗口进程，该次 `all` 的证据 `capabilities` 不含 `backend-http` 与 `electron-window`；宿主机的 `--stage host` 不受门禁影响仍可为 0。
  - AC-5.1：`tests/test_ed057_desktop_harness.py::test_vm_gate_blocks_without_sentinel_and_launches_nothing` 必须通过。
  - AC-5.2：在非虚拟机宿主机执行 `python3 scripts/verify-ed057-desktop.py --stage window`，断言退出码 2 且标准输出在门禁失败后没有任何 `agx serve` 或 `electron` 启动记录行。
- **FR-6**：虚拟机内先直起后端并回收、再起真实主窗且业务界面就绪。WHEN 在一次性图形虚拟机中以当前工作树虚拟环境的 `agx` 与工作树 `node_modules` 的 Electron 启动，THEN 直起阶段后端的 `/api/health` 为 `{"status": "ok"}` 且带测试令牌的 `/api/session`、`/api/avatars`、`/api/sessions` 全 200、令牌只从直起家目录 `.agenticx/serve.token` 读取；该阶段进程回收且端口释放后才启主窗，主窗在其独立家目录的全新 `.agenticx` 内产生自己的端口与令牌文件，页面命中标题 `Near` 且 URL 指向本次显式端口的业务目标，连续两次求值都满足第 5.1 节第 9 步全部就绪条件（特别是 `.agx-app` 与 `.agx-main-shell` 在场、业务标记在场、两种错误页文本不在场），且其拉起的后端四接口全 200。
  - AC-6.1：`scripts/verify-ed057-desktop.py` 的 `probe_backend_direct` 阶段在虚拟机内退出码 0，四接口探活记录行均为 200，输出含直起阶段端口已释放记录，证据 `capabilities` 含 `backend-http`。
  - AC-6.2：`scripts/verify-ed057-desktop.py` 的 `probe_window` 阶段开始前输出断言主窗家目录的 `.agenticx/serve.port` 不存在、且直起进程组已回收；输出含目标标题与以 `http://localhost:<同一端口>` 开头的 URL、两次业务就绪求值记录（每次断言 `.agx-app` 与 `.agx-main-shell` 存在、业务标记存在、两种错误页文本缺席）；随后只由主窗家目录 `.agenticx/serve.port` 读出的端口四接口全 200 且该端口的来源路径在输出中明确为本阶段目录，证据 `capabilities` 含 `electron-window`。
- **FR-7**：证据由独立验收人按第 4 节步骤落盘且全过程无凭据。WHEN 验收人完成复核，THEN 同目录的 `stdout.log`、`result.json`、`environment.json` 三文件齐全、字段与总规划 C-01/C-03 逐字一致、状态与命令退出码对齐；日志全文不含测试令牌原文（令牌内容从不进入日志），验收人已亲自复跑命令而非转用实施者日志。
  - AC-7.1：验收人按第 4 节步骤 1–3 亲自落盘后，`result.json` 的 `status` 与他亲自运行 `python3 scripts/verify-ed057-desktop.py --stage all` 的退出码对应关系为 0↔`passed`、1↔`failed`、2↔`blocked`，且 `environment.json` 的 `capabilities` 与他那次运行实际执行到的阶段一致。
- **NFR-1**：所有子进程都有硬超时且按阶段只回收本阶段资源。构建 600 秒、脚本单测 600 秒、桌面测试 1200 秒、直起后端就绪 60 秒、Vite 就绪 60 秒、窗口与业务界面就绪 120 秒，轮询间隔统一 0.5 秒；每阶段清理只对该阶段记录的进程组先 `SIGTERM` 后 `SIGKILL` 并断言该阶段端口无监听，直起阶段未完成回收不得进入主窗阶段。
  - AC-NFR1.1：`scripts/verify-ed057-desktop.py` 的 `cleanup` 输出含三个端口的释放断言记录，任一失败时退出码为 1；全程没有按进程名批量匹配的清理命令出现在脚本来源中（验收人检索脚本源码确认不存在 `pkill`、`killall`、`taskkill` 调用）。
- **NFR-2**：不改生产代码、不扩范围、不删除任何既有文件。任一 FR 失败只记 `failed` 或 `blocked` 并停止，不得在本规划范围外修改代码「修绿」；脚本不删除任何运行前已存在的文件，构建只按命令原有语义更新产物。
  - AC-NFR2.1：实施结束时 `git status --porcelain` 中除本规划名下两个新文件与台账目录外没有已跟踪文件的变更；脚本源码中不存在以运行目录之外的路径为目标的删除调用（由 AC-NFR1.1 的检索加 `test_cleanup_plan_only_targets_spawned_pids` 的前置拒绝断言共同覆盖）。

## 7. 测试命令

运行前准备（均为环境搭建，不计入测试结论；任一步失败记 `blocked`）：在 `desktop/` 下执行 `npm ci` 装齐工作树依赖；在仓库根用一个版本不低于 3.10 的解释器创建工作树虚拟环境并安装本仓代码（建好后其余一切步骤只用该虚拟环境的解释器与后端入口，不再用系统解释器），使 POSIX 下的 `<仓库根>/.venv/bin/agx` 或 Windows guest 下的 `<仓库根>/.venv/Scripts/agx.exe` 可用。宿主机阶段在当前工作树直接运行；真实启动阶段先在一次性图形虚拟机里准备同一提交的工作树副本与同样的两项环境搭建，再由虚拟机供给方写入哨兵文件并设置 `ED057_ISOLATED_VM=1` 与 `ED057_VM_RUN_ID` 后运行。以下命令从仓库根目录执行：

```bash
python3 -m pytest tests/test_ed057_desktop_harness.py tests/utils/test_agx_home.py -q
cd desktop && npx vitest run tests/agx-home.test.ts tests/local-backend-startup.test.ts
cd desktop && npm run build
cd desktop && npm test
python3 scripts/verify-ed057-desktop.py --stage host
python3 scripts/verify-ed057-desktop.py --stage all
```

前四条为分段排障命令；第五条是宿主机完整命令（预检、构建、脚本自身单测、桌面测试，给出 0 的前提是宿主机依赖齐全，与虚拟机无关）；第六条是总完成判定命令，内部依次执行宿主机阶段、`require_vm` 门禁、虚拟机内后端探活与主窗探活，宿主机直接运行第六条时预期门禁返回 2，这不代表前五条失败，而是代表真实启动阶段尚未在虚拟机内执行。

### 7.1 完成判定

- 判定命令：`python3 scripts/verify-ed057-desktop.py --stage all`
- 判定标准：退出码为 0 才算本规划完成，且这一次运行必须发生在通过门禁的一次性图形虚拟机内、并包含脚本自身单测在内的全部阶段；退出码 2 表示环境或虚拟机未就绪（记 `blocked`，补齐环境搭建或进入虚拟机后复跑）；退出码 1 表示断言不符（记 `failed`，停止实施并回报）。宿主机上单独的 `--stage host` 退出码 0 只证明构建与单测阶段通过，不能单独作为本规划完成的依据。

## 8. 回滚方式

本规划不修改任何生产代码，回滚只需删除两个新增文件：`scripts/verify-ed057-desktop.py` 与 `tests/test_ed057_desktop_harness.py`。构建与测试命令按其原有语义在工作树内更新的构建产物不属于本次回滚对象，本规划不删除它们，也不删除任何运行前已存在的文件。虚拟机为一次性克隆，验证结束后由供给方销毁该克隆即可，本规划不保留虚拟机内任何状态。没有配置开关需要关，没有数据迁移需要逆向执行。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
scripts/verify-ed057-desktop.py
tests/test_ed057_desktop_harness.py
```

- 不得碰的文件或函数：`desktop/electron/**`、`desktop/src/**`、`desktop/package.json`、`desktop/index.html`、`desktop/vite.config.mts`、`agenticx/**`、`packaging/**`、根目录 `pyproject.toml`，全部只读；尤其不得修改 `desktop/electron/main.ts:3250` 的调用与 3443 行起的 `terminateOrphanAgxServe`、`startStudioServe` 与 `createWindow`，也不得修改 `agenticx/cli/main.py` 的 `serve` 写端口逻辑——本规划只验证现行行为，用虚拟机边界承接它的全局进程清理，不在代码里改这一行为。
- 不得在宿主机上启动本规划的后端或窗口阶段；脚本自身的 `cleanup` 不得新增任何按进程名批量匹配的清理调用，只能回收本脚本记录过的进程组与本次运行目录。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
