# Harbor Bench 适配器（Installed agent + ACP runner）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，HEAD `1e3c48acc`，2026-12-18。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

AgenticX 获得一个 Harbor **Installed 型 agent**（`-a agenticx.harbor_adapter:AgenticXAgent`），能在 Harbor 任务容器内经 Studio serve（`agx serve`）一轮执行任务指令并等终态，从而 40 题 Bench 与 Harbor 官方 example 任务共用同一条可复现跑批链路。（2026-12-18 修订：原 ACP 路径经 hello-workdir 实证为旧执行器无工具注册、模型假成功，改走 Studio serve 产品运行时；见 §2 新增证据行。)

## 2. 根因与证据

对应主规划 `2026-12-15-enterprise-delivery-master`；服务对象是飞书《投标前自测执行清单》序号 14（独立计分项）的复现链路。既有 RL 桥用的是「本地模型服务 + harbor 的 agenticx_agent.py」旧约定，该模块从未入仓、环境已丢（全仓 glob `**/agenticx_agent.py` 无结果，`harbor` CLI 本机不存在）。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 旧约定：Harbor 侧 agenticx agent 读 `AGENTICX_*` 三元组（model/api_key/base_url） | `agenticx/rl/harbor_reward.py` `make_agent_env` 注释与实现 | 17-27 |
| 旧约定：trial config 里 agent name 为 `agenticx`，model 需 provider/model 格式 | `agenticx/rl/harbor_reward.py` `make_trial_config` | 46 |
| ACP 协议面：NDJSON；`initialize` → `session/new{cwd}` → `session/prompt{sessionId,prompt:[{type:text,text}]}` 同步返回 `{stopReason}`，中途可发 `session/update` | `agenticx/protocols/acp.py` `AcpAgentHandler.handle` | 63-164 |
| ACP 执行器忽略 `cwd` 参数（`run_prompt` 未用 cwd） | `agenticx/protocols/acp.py` `make_executor_prompt_runner` | 210-219 |
| `agx acp` 命令：`--provider/-p`、`--model/-m`；配置回落 `~/.agenticx/config.yaml` 的 `default_provider/active_model` | `agenticx/cli/main.py` `acp()`；`agenticx/protocols/acp.py` `build_handler_from_config` | main.py 869-887；acp.py 224-246 |
| 数据根可由 `AGX_HOME` 覆盖（容器内隔离配置的手段） | `agenticx/utils/agx_home.py` | 5, 55 |
| config.yaml 顶层 `default_provider/active_provider/active_model` + `providers.<name>={api_key,base_url,enabled,model,models}`（2026-12-18 读本机 `~/.agenticx/config.yaml` 键名核对） | — | — |
| Harbor Installed agent 契约：`install()` / `configure()` / `run(instruction, environment, context)`；模型鉴权走 Harbor auth resolution（`MODEL_CONNECTION` 声明环境变量候选与目标名） | harbor 仓 `src/harbor/agents/installed/base.py`（abstract `install`）；`docs-mintlify/agents/custom-agents.mdx` | base.py 1162, 1173 |
| PyPI `agenticx==0.7.2` wheel 含 `protocols/acp.py` 且带 `document`/`data` extras（2026-12-18 下载核对）；ACP 已在 tag `v0.7.2`（2026-12-17）内 | — | — |
| 官方端到端靶子：instruction 仅 `Run pwd and write its output to workdir.txt`，verifier 查 `/custom-workdir/workdir.txt` | `/tmp/harbor-fw/examples/tasks/hello-workdir/`（instruction.md / task.toml / tests/test.sh） | — |
| ACP 路径实证否决（2026-12-18）：`build_handler_from_config` 建的 `AgentExecutor` 未传 tools，注册表为空，模型无工具可调，回 `Paused for human approval` 假成功，hello-workdir reward=0 | `agenticx/protocols/acp.py` `build_handler_from_config`（`AgentExecutor(llm_provider=llm)`）；`agenticx/core/agent_executor.py` `__init__` 工具注册（仅 `tools` 参数非空时注册）、`_run_inner` 审批暂停返回 | acp.py 249-257；agent_executor.py 225-228, 338-352 |
| Studio serve 契约：建会话支持 `workspace_dir/provider/model` 覆盖；聊天为 SSE（`data: {"type":"done"\|"error"}` 终态） | `agenticx/studio/server.py` `create_session`、`chat` | 7596-7658, 3931-3960 |
| 权限自动模式键：顶层 `run_mode: auto` + `permissions.mode: auto`（本机实配置核对）；容器冷装 `[document,data]` 后 studio 可导入（uvicorn/fastapi 齐） | 本机 `~/.agenticx/config.yaml` 键名（值不入仓）；2026-12-18 debug 容器核对 | — |

## 3. In scope / Out of scope

### In scope

- 新增包 `agenticx/harbor_adapter/`：
  - `_common.py`（纯函数，无 harbor 依赖）：模型名解析（provider/model 拆分）、pip 安装命令构造、`config.yaml` 文本渲染（provider entry 键名与上表一致）、容器内路径常量（`AGX_HOME=/opt/agenticx-home`、runner 路径）。
  - `runner.py`（纯标准库，在容器内运行）：拉起 `agx acp` 子进程，NDJSON 走完 initialize → session/new → session/prompt，消费到 prompt 的响应后退出；ACP error 或进程异常退出 非 0。
  - `agent.py`：`AgenticXAgent(BaseInstalledAgent)`，实验类。
  - `__init__.py`：导出 `AgenticXAgent`。
  - `README.md`：跑批命令与参数说明（官方 example + 40 题任务包到位后的批量命令形态）。
- 新增测试 `tests/test_harbor_adapter.py`（runner 假 ACP 协议测试 + `_common` 纯函数测试 + agent 类测试 `importorskip("harbor")`）。
- 本机端到端验证：Harbor 官方 `hello-workdir` example 跑通且 reward=1（命令见 §7.1，属验收证据，不入仓产物）。

### Out of scope

- 40 题批量跑批驱动器（任务包 S01–S40 到位后另立子规划；本计划只保证单任务链路）。
- 改 `agenticx/protocols/acp.py` 执行器支持 `cwd` 参数（runner 用进程级 `chdir` + `session/new{cwd}` 兜底；若 e2e 证明文件工具不跟随进程 cwd，单独立项，不在本计划顺手改）。
- 容器内装本地源码：pin PyPI `agenticx==0.7.2`（wheel 已核含 ACP）；版本可经 agent kwarg `version` 覆盖。
- `agenticx/rl/*` 训练向旧桥的任何改动。

## 4. 契约引用

- Harbor auth resolution：`MODEL_CONNECTION`（dataclass `AgentModelConnection`，字段以 harbor 源码为准）声明 api_key 环境候选 `[AGENTICX_API_KEY, OPENAI_API_KEY]`、base_url 候选 `[AGENTICX_BASE_URL, OPENAI_BASE_URL]`，目标名同名 `AGENTICX_API_KEY` / `AGENTICX_BASE_URL`；与 `agenticx/rl/harbor_reward.py:17-27` 的旧三元组约定兼容。
- 模型名格式：`provider/model`（provider 为 agenticx provider 名，如 `deepseek`；无前缀时 provider=`openai`）。镜像 `make_trial_config`（harbor_reward.py:46）的既有要求。
- ACP 线协议：`agenticx/protocols/acp.py:63-164` 原样（`jsonrpc:"2.0"`，NDJSON 一行一条）。
- config.yaml provider entry 键名（2026-12-18 本机实配置核对）：`{api_key, base_url, enabled, model, models}`；顶层 `default_provider` / `active_provider` / `active_model`。

## 5. 改动清单

### 5.1 新增 `agenticx/harbor_adapter/_common.py`

- 位置：新文件。锚点：下述纯函数。
- 改之前：无此文件。
- 改之后：
  - `parse_model_name(model: str) -> tuple[str, str]`：`"deepseek/deepseek-v4-flash"` → `("deepseek", "deepseek-v4-flash")`；无 `/` → `("openai", model)`；空串抛 `ValueError`。
  - `install_command(version: str) -> str`：`python3 -m pip install --break-system-packages "agenticx[document,data]==<version>"`（ubuntu:24.04 的 PEP 668 externally-managed 需要该旗标）。
  - `render_config_yaml(provider, model, api_key, base_url) -> str`：顶层三键 + `run_mode: auto` + `permissions: {mode: auto}`（无头自动放行）+ `providers.<provider>` entry（key 名按 §4）；`base_url` 为空时不写该键（走官方默认端点）；`api_key` 为空时不写该键。
  - 常量：`AGX_CONTAINER_HOME = "/opt/agenticx-home"`、`RUNNER_PATH = "/installed-agent/runner.py"`、`DEFAULT_VERSION = "0.7.2"`。

### 5.2 新增 `agenticx/harbor_adapter/runner.py`（2026-12-18 修订为 Studio serve 路径）

- 位置：新文件，`main()` 入口。容器内以普通 python3 运行（纯标准库 urllib，只驱动 `agx serve` 子进程与本机 HTTP）。
- 改之前：无此文件（ACP 版已实证否决，见 §2）。
- 改之后：
  - 环境：`AGX_HOME` 由调用方（agent.run 的 exec env）设为 `/opt/agenticx-home`；可选 `AGENTICX_PROVIDER` / `AGENTICX_MODEL` 作为建会话时的 provider/model 覆盖（缺省走 config.yaml）；`AGENTICX_SERVE_TOKEN` 缺省时 runner 自生成随机 token 并同时注入 serve 子进程 env 与请求头。
  - 流程：取空闲端口 → `subprocess.Popen(["agx","serve","--host","127.0.0.1","--port",str(port)], cwd=workdir, env={AGX_HOME, AGX_DESKTOP_TOKEN})` → 轮询 `GET /api/sessions`（头 `x-agx-desktop-token`）至 200（上限 120s）→ `POST /api/sessions {workspace_dir: workdir, provider?, model?}` 取 `session_id` → `POST /api/chat {session_id, user_input: instruction}` 逐行解析 SSE `data:` JSON：文本增量打到 stdout（harbor 日志可见性）；`type=="done"` → exit 0；`type=="error"` 或流中断无 done → stderr 写明后 exit 1。
  - instruction 来源：读 `AGENTICX_INSTRUCTION_FILE` 环境指向的文件（agent.run 负责先把 instruction 落到该文件），缺省读 stdin 全文。
  - 密钥红线：不打印 env、不打印 config 内容、不打印 token。

### 5.3 新增 `agenticx/harbor_adapter/agent.py`

- 位置：新文件。锚点：`class AgenticXAgent(BaseInstalledAgent)`，`from harbor.agents.installed.base import BaseInstalledAgent`（import 路径以 harbor 源码为准，实施时核对）。
- 改之前：无此文件（旧 `agenticx_agent.py` 已丢）。
- 改之后：
  - `name()` 返回 `"agenticx"`；`MODEL_CONNECTION` 按 §4 声明。
  - 构造器接收 harbor 标准 `model_name` 与 kwargs：`version`（缺省 `DEFAULT_VERSION`）。
  - `install(environment)`：`exec_as_root(install_command(version))`。
  - `configure(environment)`：`upload_file(_common.py 同目录的 runner.py → RUNNER_PATH)`；把 `render_config_yaml(...)` 的结果写到 `<AGX_CONTAINER_HOME>/config.yaml`（exec heredoc 或先 upload 临时文件再 mv，二选一，实施时取 harbor 环境 API 可行者）；provider/model/api_key/base_url 取自构造器与环境变量（`AGENTICX_API_KEY`/`AGENTICX_BASE_URL` 由 Harbor auth resolution 注入容器环境，进程内读取）。
  - `run(instruction, environment, context)`：把 instruction 写 `/installed-agent/instruction.txt`，再 `environment.exec(command="python3 /installed-agent/runner.py --workdir <workdir>", cwd=<workdir>, env={AGX_HOME, AGENTICX_INSTRUCTION_FILE, AGENTICX_PROVIDER, AGENTICX_MODEL}, timeout_sec=...)`。workdir 取 context 的环境工作目录（字段名实施时核对 AgentContext；缺省回落 exec 的 cwd）。以 root 用户执行（Bench 任务工作区默认 root 属主，verifier 以 root 读取产物——与官方 installed agents 写工作区的既有行为一致）。

### 5.4 新增 `agenticx/harbor_adapter/__init__.py` 与 `README.md`

- `__init__.py`：`from .agent import AgenticXAgent` 后 `__all__`。
- `README.md`：单任务命令（官方 example 原样可复制）、40 题批量命令形态（任务包到位后的 `for` 循环示意：以跑批脚本第一个参数为任务包根目录，本计划不写死其路径）、参数表（`-m` 格式、`--agent-env`、`--env-file`、setup 超时放大原因=首次 pip 冷装）。

### 5.5 新增 `tests/test_harbor_adapter.py`

- 位置：新文件。
- 改之前：无此文件。
- 改之后：
  - `test_parse_model_name` / `test_install_command` / `test_render_config_yaml`：针对 `_common` 纯函数；config 断言顶层三键与 entry 键名集合、base_url/api_key 缺省不写键。
  - `test_runner_drives_fake_serve`：在 tmp 目录造假 `agx` 可执行脚本（python 脚本：解析 `serve --port` 后用 stdlib http.server 实现 `GET /api/sessions`、`POST /api/sessions`、`POST /api/chat` SSE，并把收到的请求记录到文件），`monkeypatch` PATH 与 env 后以子进程跑 runner，断言：workspace_dir 与 user_input 正确、exit 0。
  - `test_runner_fails_on_serve_error`：假 serve 的 chat 发 `error` 事件，断言 runner exit ≠ 0 且 stderr 含原因。
  - `test_agent_class`：`pytest.importorskip("harbor")` 后导入 `AgenticXAgent`，断言 `name() == "agenticx"`、`MODEL_CONNECTION` 含 `AGENTICX_API_KEY` 目标名。

## 6. FR / NFR / AC

- **FR-1**：WHEN Harbor 以 `-a agenticx.harbor_adapter:AgenticXAgent -m provider/model` 加载，THEN agent 名为 `agenticx` 且模型连接经 `AGENTICX_*` 环境注入（兼容旧三元组约定）。
  - AC-1.1：`tests/test_harbor_adapter.py::test_agent_class`（importorskip harbor）断言 name 与 MODEL_CONNECTION。
- **FR-2**：WHEN 任务容器冷启动，THEN `install()` 装好 `agenticx[document,data]==<version>`（含办公与数据栈），`agx` CLI 可执行。
  - AC-2.1：「§7.1 判定命令」端到端通过（容器内 pip 冷装后 agent 实际运行，一次通过即证明）。
- **FR-3**：WHEN `configure()` 执行，THEN 容器内 `/opt/agenticx-home/config.yaml` 含顶层 `default_provider/active_provider/active_model` 与目标 provider entry（api_key/base_url 按注入值；缺省键不写），runner.py 已上传至 `/installed-agent/runner.py`。
  - AC-3.1：`test_render_config_yaml` 断言渲染键名集合；AC-3.2：§7.1 端到端通过（serve 子进程靠该配置正确选了 provider/model，否则 chat 必失败）。
- **FR-4**：WHEN `run()` 收到任务 instruction，THEN 以 root 在任务 workdir 内经 Studio serve 会话（`workspace_dir=workdir`）一轮执行到底（SSE `done` 或 `error` 终态），workdir 内产物由 agent 工具真实写入；容器 config 含 `run_mode: auto` + `permissions.mode: auto` 保证无头不卡审批。
  - AC-4.1：`tests/test_harbor_adapter.py::test_runner_drives_fake_serve` / `test_runner_fails_on_serve_error`（假 `agx serve` HTTP 替身断言建会话 workspace_dir 与 chat 载荷）；AC-4.2：§7.1 reward=1（`/custom-workdir/workdir.txt` 内容由 verifier 判定，证明工具跟随 workspace_dir）。
- **FR-5**：runner 协议行为：错误终态一律非 0 退出且 stderr 留证据（不吞错、不假成功）。
  - AC-5.1：`tests/test_harbor_adapter.py::test_runner_fails_on_serve_error`。
- **FR-6**：`agenticx/harbor_adapter/README.md` 给出可复制的单任务与批量跑题命令。
  - AC-6.1：`agenticx/harbor_adapter/README.md` 中的单任务命令与「§7.1 判定命令」实际跑通命令一致（实施时以实跑命令回填修正）。
- **NFR-1**：密钥只经环境注入容器，不入仓、不进日志；runner 不回显 env/config。

## 7. 测试命令

前置：`python3.12 -m pip install --user --break-system-packages harbor`（importorskip 的 harbor 依赖）；端到端还需 `uv tool install harbor` 提供 `harbor` CLI（或在 harbor 仓内 `uv run harbor`），以及自备 env 文件提供模型凭据（`AGENTICX_API_KEY` 必填、自定义端点加 `AGENTICX_BASE_URL`；不要把值写进任何入仓文件）。`harness-lab/.env` 已不存在，不再引用。

```bash
python3.12 -m pytest tests/test_harbor_adapter.py -v
```

### 7.1 完成判定

- 判定命令：`PYTHONPATH=/Users/damon/myWork/AgenticX harbor run -p /tmp/harbor-fw/examples/tasks/hello-workdir -a agenticx.harbor_adapter:AgenticXAgent -m bailian/qwen3.7-plus --env-file /tmp/agx-bench-env.env --agent-setup-timeout-multiplier 6` 后读最新 trial 的 `result.json`，断言 `verifier_result.rewards.reward == 1`。（2026-12-18 实测形态：含 `AGENTICX_BASE_URL` 的 env 文件 + bailian/qwen3.7-plus，reward=1.0、无异常；本机 deepseek key 已失效（401 实证）故示例模型改 bailian，任意有效 provider/model 均可。）

## 8. 回滚方式

删除 `agenticx/harbor_adapter/` 与 `tests/test_harbor_adapter.py` 即可；无运行时配置、无既有文件改动，回滚范围就是本计划的提交本身。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
agenticx/harbor_adapter/*.py
agenticx/harbor_adapter/README.md
tests/test_harbor_adapter.py
```

- 不得碰的文件或函数：`agenticx/protocols/acp.py`（执行器 cwd 改造是独立立项）、`agenticx/rl/*`、`pyproject.toml`（有他人在途改动；本计划不新增任何依赖组）、`harness-lab/*`（仅借用其 .env 作端到端凭据，不修改）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
