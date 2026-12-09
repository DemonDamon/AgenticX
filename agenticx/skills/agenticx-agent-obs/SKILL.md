---
name: agenticx-agent-obs
slug: agenticx-agent-obs
displayName: AgenticX 运行观测
version: "1.1.0"
summary: 把 Near 桌面或自建 Python、TypeScript、Go 客户端的运行记录上报到企业观测中心，并用本机 replay 账本诊断失败步骤、耗时和 token。不读取管理台数据库，也没有 LangChain 官方探针。
license: Apache-2.0
homepage: https://www.agxbuilder.com/
description: 配置 Near 桌面或自建 Python、TypeScript、Go 客户端，把运行记录上报到企业观测中心，或根据本机 replay 账本诊断失败步骤、耗时 P50/P90 与 token 用量。Use when the user wants AgenticX trace upload, enterprise observability setup, or a local diagnosis of failed runs, latency, and token use. 本技能不查询管理台数据库，也没有 LangChain 官方探针。
metadata:
  author: Damon Li
  version: "1.1.0"
---

# AgenticX 运行观测（`agenticx-agent-obs`）

把 Near 桌面或自建客户端的运行记录送到企业观测中心，或根据本机 replay 账本解释失败步骤、耗时和 token。观测中心在管理台「运行观测」（`/ops/logs`），页内是「总览 / 调用链 / 会话」。调用链里的步骤种类只有 `run`、`model`、`tool`、`subagent`。

本技能做不到的事：

- 诊断脚本不读取观测中心的数据库，也不能代替管理台的总览。
- 没有 LangChain / LangGraph 官方探针。这两种运行时要在回调里调用下面的 HTTP 上报。
- 网关不会自动生成 `tool` / `subagent` / `run` 步骤。它只在请求头齐全时写一条 `model` 步骤，并另行记用量。

字段、示例和排错表都在 [references/ingest-guide.md](references/ingest-guide.md)。不要凭本页摘要编请求体。

## 1. 接通 Near 桌面

用户要让本机 Near 的会话出现在观测中心时：

1. 看 AgenticX 数据根下的 `config.yaml`。默认是 `~/.agenticx/config.yaml`；若设置了 `AGX_HOME` / `AGENTICX_HOME`，或 `~/.agenticx/data_root.json` 的 `data_dir`，以那个目录为准。
2. 上报要同时满足：`enterprise.enabled` 为布尔 `true`，`enterprise.base_url` 非空，`enterprise.token` 为 `agx-pat-` 开头的 PAT，且 `enterprise.trace_upload` 不是显式 `false`。缺省 `trace_upload` 表示开启。PAT 只在 Near 的企业连接里登录后写入，不要向用户索取或写进对话。
3. `enterprise.base_url` 填门户根地址，不要带 `/api`。桌面 POST 的路径固定是 `{base_url}/api/desktop/agent-traces`。
4. 正文摘录（`metadata.user_text` / `reply` / `thought`，各最多 500 字）只有两处都允许才会留下：本机 `enterprise.agent_action_policy.trace_content: true`，以及租户策略 `traceContent: true`。任一处关闭，观测里仍有耗时、状态和 token，但没有这三段原文。工具参数和工具输出从不上传。
5. 用本技能目录里的脚本做配置检查。连通性探测会向该接口 POST `{}`，不上传真实 span：

```bash
python3 <本技能目录>/scripts/diagnose_traces.py --check-endpoint
```

探测结果里 HTTP 400 且说明「接受了这个 PAT」表示门户可达。401 表示要重新登录。连不上时先看 `base_url`，本机地址不要走系统代理。

Near 自己在 run 结束后组 span。网络失败、401、429 和 5xx 会把批次留在 `<数据根>/enterprise_trace/outbox.jsonl`；其它 4xx 会丢弃该批次。同一租户下相同 `trace_id + step_no` 再传不会覆盖旧行。

## 2. 自建客户端上报

用户要在自己的 Python、TypeScript 或 Go 进程里上报时，先读 `references/ingest-guide.md`，按其中的校验规则组 body。只使用指南里的三种客户端示例。LangChain / LangGraph 走同一份 Python 示例，在回调结束时调用，不要安装一个不存在的观测 SDK。

两条路径不要混用：

- **桌面 ingest**：`POST {门户根}/api/desktop/agent-traces`，`Authorization: Bearer agx-pat-...`。`trace_id` 必须匹配 `^near:[A-Za-z0-9._:-]{1,120}$`。`cost_usd` 必须是非负整数，没有整数美元金额就填 `0`。一批 1 到 200 条 span。
- **网关补全**：请求打到网关的 `/v1/chat/completions`（开发默认 `:8088`，以部署为准）。鉴权仍是调用网关本来用的 `Authorization`。另外带上 `X-AgenticX-Trace-Id`（非空）和 `X-AgenticX-Trace-Step`（正整数），网关才会写一条 `step_kind=model` 的观测。可选 `X-AgenticX-Trace-Stage`、`X-AgenticX-Session-Id`、`X-AgenticX-Deployment-Id`、`X-Agenticx-Agent-Id`。不要写 `X-Trace-Id` 这类旧名字，网关不认。用量和费用由网关按这次补全记账；提示词预览默认关闭，除非网关进程打开了 `GATEWAY_TRACE_IO_CAPTURE`。

## 3. 诊断本机失败、慢调用和 token

用户问「上一次为什么失败」「哪个工具慢」「这段时间 token 用了多少」时，运行本技能目录里的 `scripts/diagnose_traces.py`。它只读本机 `<数据根>/sessions/<session_id>/runs/<run_id>/` 下的事件账本和旁边的 `run.json`。

```bash
python3 <本技能目录>/scripts/diagnose_traces.py --mode summary
python3 <本技能目录>/scripts/diagnose_traces.py --mode errors
python3 <本技能目录>/scripts/diagnose_traces.py --trace-id <run_id 或 near:session:run>
```

- `--mode summary`：最近 `--hours`（默认 24）内的 run 数、失败数、耗时 P50/P90、token 合计、按 `tool` / `model` / `subagent` / `run` 计的错误次数、模型排行、最慢工具。没有 `usage` 或 `usage_metadata` 时 token 为 0，输出里的 `usage_note` 会说明这一点。
- `--mode errors`：窗口内带失败观察的 run，以及步骤号、名称和截断后的错误文本。
- `--trace-id`：匹配 `trace_id`、`run_id` 或 `session_id` 的子串，打印本地重建的步骤树。`tool` 挂在当时的 `model` 下，`model` 和 `subagent` 挂在 `run` 下。树里的 `step_no` 是本地编号，不一定等于库里已写入的编号。预览只来自 `text_preview`、`reasoning_preview` 和用户消息，不含工具参数或工具输出。

数据根不是默认目录时加 `--home`。先看 JSON 里的 `enterprise_config.issues` 和 `outbox.pending_lines`，再决定是改配置、重新登录，还是去管理台对 `trace_id`。

改完脚本后执行 `python3 <本技能目录>/scripts/diagnose_traces.py --self-test`，通过才会打印 `self-test ok`。
