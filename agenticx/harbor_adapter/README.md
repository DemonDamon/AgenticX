# AgenticX Harbor Adapter

Harbor Installed agent：在任务容器内安装 AgenticX，经 Studio serve（`agx serve`）的会话在任务工作目录里跑一轮任务指令，并等终态。用于 Harbor 官方 example 任务与后续 Bench 任务包（S01–S40）的统一跑批。

## 单任务跑法

前置：装 Harbor CLI 并保证 Docker 可用；模型凭据放 env 文件（`AGENTICX_API_KEY` 必填，网关/自定义端点再加 `AGENTICX_BASE_URL`）。模型名用 `provider/model` 格式，provider 必须是 AgenticX 已知厂商名（如 `bailian`、`deepseek`、`minimax`、`openai`）。

```bash
# /tmp/agx-bench-env.env 示例（600 权限，勿入仓）
# AGENTICX_API_KEY=sk-...
# AGENTICX_BASE_URL=https://<openai-compatible-endpoint>/v1   # 官方直连厂商可省略

PYTHONPATH=/path/to/AgenticX harbor run \
  -p <task-dir> \
  -a agenticx.harbor_adapter:AgenticXAgent \
  -m bailian/qwen3.7-plus \
  --env-file /tmp/agx-bench-env.env \
  --agent-setup-timeout-multiplier 6
```

- `<task-dir>` 是 Harbor 任务目录（含 `instruction.md`、`task.toml`、`environment/`、`tests/`）。
- `--agent-setup-timeout-multiplier 6`：首次冷装（apt 引导 python3/pip + pip 安装 agenticx[document,data]）约 2–4 分钟，短任务默认 setup 超时不够。
- 可选 agent 参数：`--agent-kwarg version=0.7.2`（AgenticX 版本，缺省 `0.7.2`，来自 PyPI）。

官方 example 冒烟（2026-12-18 实测 reward=1）：

```bash
PYTHONPATH=/path/to/AgenticX harbor run \
  -p /tmp/harbor-fw/examples/tasks/hello-workdir \
  -a agenticx.harbor_adapter:AgenticXAgent \
  -m bailian/qwen3.7-plus \
  --env-file /tmp/agx-bench-env.env \
  --agent-setup-timeout-multiplier 6
```

## 批量跑题（任务包到位后）

```bash
TASK_ROOT=<S01-S40 任务包根目录>   # 其下一级子目录即各题任务目录
for d in "$TASK_ROOT"/*/; do
  PYTHONPATH=/path/to/AgenticX harbor run \
    -p "$d" \
    -a agenticx.harbor_adapter:AgenticXAgent \
    -m bailian/qwen3.7-plus \
    --env-file /tmp/agx-bench-env.env \
    --agent-setup-timeout-multiplier 6 \
    --agent-timeout-multiplier 3
done
```

每题结果看 `jobs/<时间戳>/<task>__*/result.json` 的 `verifier_result.rewards.reward`。

## 行为说明

- 容器内固定 `AGX_HOME=/opt/agenticx-home`，`configure()` 渲染 provider 配置（`run_mode: auto` + `permissions.mode: auto`；空 base_url/API key 不写键），不改宿主机任何配置。
- runner 起 `agx serve` 子进程，建会话时带 `avatar_id=bench` + `workspace_dir=<任务目录>`（避开 meta 会话工作区对齐），再把任务目录绑为活动 taskspace；聊天走 SSE 到 `done`/`error` 终态。
- 无头确认门由 runner 代答：SSE `confirm_required` 事件到达即 `POST /api/confirm` 批准（受保护操作在 auto 模式仍会弹确认，不批准会 120s 超时拒绝）。此批准只发生在一次性任务容器内。
- 密钥只经 env 注入，不回显、不落盘到仓库；runner 日志只打 `[auto-approve] <request_id>`。
