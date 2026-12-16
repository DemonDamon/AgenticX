# ED-030 A2A 两端钉死与 ACP 最小 agent 端点

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery` 与实施树 `01-runtime` 分支 `feat/ed-runtime` 同为 `a4d9ca614`（起草时在 01-runtime 先执行 `git merge --ff-only integration/enterprise-delivery` 快进成功，仅带入 ED-016 plan 文件），2026-12-16。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

A2A 用离线假传输把已有两端往返钉死（发现名片、建任务、轮询到终态、未知技能失败、未知任务 404），不改生产代码；ACP 新增一个 transport 无关的最小 agent handler 加 NDJSON stdio 循环和 `agx acp` 入口，支持 `initialize`、`session/new`、`session/prompt`、`session/cancel`，prompt 经可注入 runner 复用现有 `AgentExecutor.run`，回一条 `session/update` 文本通知加 `stopReason=end_turn`。清单原文「A2A、ACP 协议支持」保持黄色，外部 ACP 客户端互通保持 blocked。

## 2. 根因与证据

对应主规划第 8 节队列口径：ED-030 在主规划末行属「中标后不进入当前开发队列」一组，本条系用户第 3B 批提前 admitted 后起草，不改变队列本身。复核文件 `../wave0/05-review.md` 已通读：其第 7 行只写「030 中标后处理」，没有给 030 定降级或替代验收口径，因此本条按 `../wave0/05.md` ED-030 原行验收面（两端互发任务验状态流转；ACP 另立项后补验）收口到离线范围，不把外部互通算已验。

`../wave0/05.md` ED-030 原行：`agenticx/protocols/models.py:35 AgentCard`；A2A 已完整实现客户端、服务端、`/.well-known/agent.json`、技能即工具（`tests/test_m8_protocols.py`）；ACP 全仓检索无实现与测试。起草时在 HEAD 复核，结论是前半句要收窄、后半句属实：

```mermaid
flowchart LR
  aclient["A2AClient<br/>agent-a"] -->|"GET /.well-known/agent.json"| aserver["A2AWebServiceWrapper<br/>server-b"]
  aclient -->|"POST /tasks"| aserver
  aclient -->|"GET /tasks/id 轮询"| aserver
  aserver -->|"tool.arun"| executor["AgentExecutor.tool_registry"]
  editor["ACP 客户端<br/>编辑器子进程宿主"] -->|"NDJSON stdin"| stdio["run_acp_stdio"]
  stdio --> handler["AcpAgentHandler.handle"]
  handler -->|"session/prompt"| runner["prompt runner"]
  runner -->|"executor.run"| executor
  handler -->|"session/update 通知 + response"| stdio
  cli["agx acp"] --> stdio
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `AgentCard` 含 `agent_id/name/description/endpoint/skills/version`，技能由 `Skill(name/description/parameters_schema)` 描述 | `agenticx/protocols/models.py` 类 `AgentCard`、`Skill` | 16 至 52 |
| 任务状态字面量只有 `pending/in_progress/completed/failed`；`complete/fail` 直接落终态 | 同上，类 `CollaborationTask` | 54 至 91 |
| 服务端路由全集只有四条：`GET /.well-known/agent.json`、`POST /tasks`（202）、`GET /tasks/{task_id}`、`GET /health`。无鉴权、无流式订阅、无 push、无 cancel 路由 | `agenticx/protocols/server.py` 类 `A2AWebServiceWrapper` 方法 `_register_routes` | 73 至 138 |
| 名片的 skills 从 `agent_executor.tool_registry.tools` 动态生成（仅 `BaseTool` 实例） | 同上，方法 `_generate_agent_card` | 140 至 168 |
| 后台执行：先标 `in_progress`；技能不在工具表则 `fail("Skill '{name}' not found in agent tools")`；否则 `tool.arun(**parameters)`，成功 `complete(result)`，异常 `fail(str(e))` | 同上，方法 `_execute_task` | 170 至 219 |
| 客户端：`from_endpoint` 拼 `{endpoint}/.well-known/agent.json` 发现名片；`create_task` 先按名片 skills 校验，缺失抛 `A2ATaskError("Skill '{name}' not found in target agent")`；`get_task` 拉状态；`wait_for_completion` 轮询至 completed/failed/超时。客户端构造即建 `httpx.AsyncClient`（信任环境代理） | `agenticx/protocols/client.py` 类 `A2AClient` | 39 至 333；校验 150 至 151 |
| 技能即工具：`A2ASkillTool._arun` 走 `client.create_task` 加 `wait_for_completion`，结果转字符串返回 | `agenticx/protocols/tools.py` 类 `A2ASkillTool` | 20 至 249；_arun 139 至 190 |
| 存储只有内存实现 `InMemoryTaskStore`（深拷贝存取）；无持久后端 | `agenticx/protocols/storage.py` 类 `InMemoryTaskStore` | 18 至 151 |
| `tests/test_m8_protocols.py` 实际只有三类：数据模型、内存存储、技能工具属性。没有任何 client-server HTTP 往返用例 | `tests/test_m8_protocols.py` 类 `TestDataModels`/`TestInMemoryTaskStore`/`TestA2ASkillTool` | 67、145、259 至 320 |
| 该测试文件的 `MockLLM` 从未被实例化，且缺 `model` 字段与 `stream/astream` 抽象方法（对照 `agenticx/llms/base.py` 27、42、56、80 的抽象方法），照抄它构造会直接失败。本条测试自写正确 stub，不改该文件 | `tests/test_m8_protocols.py` 类 `MockLLM`；起草探针实测 `TypeError: Can't instantiate abstract class`，补齐后又实测 pydantic 缺 `model` | test 文件 32 至 50 |
| 起草时运行现有测试：`9 passed, 2 errors`。2 个 error 在 `TestA2ASkillTool` fixture：本机环境 socks 代理使 `httpx.AsyncClient` 构造抛 `ImportError: socksio not installed`。这是既有测试对环境代理不免疫，不在本条修复范围（见第 3 节 Out of scope），但本条新测试必须先清代理环境变量再构造 client | `tests/test_m8_protocols.py` fixture `mock_client`（290 至 305）；起草时命令输出 | 290 至 305 |
| A2A 服务端没有挂进 Studio：`A2AWebServiceWrapper` 在 `agenticx/` 内只有协议包导出与顶层再导出，唯一实际接线示例是 demo。它是库级两端，不是 `agx serve` 的生产端点。本条只钉库级往返，不新增 Studio 挂载 | `agenticx/protocols/__init__.py:20`、`agenticx/__init__.py:113`、`examples/m9_a2a_demo.py:109`；起草时全仓检索无 Studio 挂载点 | 见左列 |
| 起草探针（一次性进程，stub 工具 `echo_skill`，loopback uvicorn）：`HEALTH 200`；名片 `agent_id=server-b, skills=['echo_skill']`；未知任务 HTTP 404；client 发现成功；建任务回 `pending`；轮询终态 `completed` 且 result 为 `echo:hello-ed030`；store 内同为 completed。直连 HTTP 发未知技能：POST 202 pending，最终 `failed` 且 error 为 `Skill 'no_such_skill' not found in agent tools`。client 侧未知技能抛 `A2ATaskError: Skill 'nope' not found in target agent` | 进程内调用 `A2AWebServiceWrapper` 加 `A2AClient.from_endpoint`，未改仓库文件 | server.py 88、119、194；client.py 150 |
| 起草探针二（`httpx.ASGITransport(app=wrapper.app)` 假传输，无 socket）：名片 200、建任务 pending、轮询 `completed` 且 result 为 `echo:asgi-hello`。证明第 5.1 节测试可 hermetic 落地，后台任务在 ASGI 假传输下照样执行完 | 同上，进程内观测 | 见左列函数 |
| ACP 零实现：全仓检索 `agent-client-protocol`、`session/new`、`session/prompt`、`session/update`、`Agent Client Protocol` 在 `agenticx/`、`tests/` 均无命中；`import agenticx.protocols.acp` 报 `ModuleNotFoundError`。仅有的相关文本是内部代号 `acp-*` 企业平台 plan（`.cursor/plans/2026-10-14-acp-*.plan.md`）与 WB 桥接 plan 里对外部 ACP 的未验证设想（`.cursor/plans/2026-09-03-wb-bridge-local-session.plan.md` 第 59 至 65 行 E-4：对外部 CLI 发 `initialize` 96 秒无输出判挂起），均不是本仓实现 | 起草时检索与导入探针 | 见左列 |
| ACP 生产接线可复用现有解析链：`effective_session_llm_names` 与 `config_default_llm_names` 从 `~/.agenticx/config.yaml` 取默认 provider/model；`ProviderResolver.resolve(provider, model)` 按配置建 provider 实例。缺配置时返回空串，由入口快速失败，不新造配置键 | `agenticx/llms/provider_resolver.py` 函数 `effective_session_llm_names`、`config_default_llm_names`，类 `ProviderResolver` 方法 `resolve` | 49 至 90、95 至 140、255 至 300 |
| 执行面可复用：`AgentExecutor.run(agent, task, session_key)` 同步返回含 `success/result/error` 的 dict；`Agent.fast_construct(name, role, goal, organization_id)` 可直接造 agent | `agenticx/core/agent_executor.py` 方法 `run`；`agenticx/core/agent.py` 类方法 `fast_construct`；任务模型 `agenticx/core/task.py` 类 `Task` | run 246 至 310、返回 410 至 419；fast_construct 99 至 127；task.py 6 至 18 |
| 挂载先例：CLI 命令用 `@app.command()` 加函数内懒导入（`studio`/`serve` 同型）；JSON-RPC over stdio 在仓内已有客户端先例（Codex app-server NDJSON、`lsp_manager`），但无服务端 stdio 先例。本条 stdio 循环做成注入式 async 读写适配，约 40 行，不引入新子系统 | `agenticx/cli/main.py` 的 `studio`（856 至 866）、`serve`（869 起）；`agenticx/harness/adapters/_codex_app_server.py` 文件头 2 至 16；`agenticx/tools/lsp_manager.py:4,186` | 见左列 |
| 不走 Studio `SessionManager`：它绑定 `~/.agenticx` 磁盘会话、taskspace 与恢复逻辑（`agenticx/studio/session_manager.py:696` 起），ACP 入口是编辑器拉起的子进程，用它会把家目录状态拖进协议进程。A2A 服务端已是「直接对 executor 工具执行」的先例（server.py 200 至 204），ACP 同型直接对 `AgentExecutor.run`，handler 只保存内存会话表 | `agenticx/studio/session_manager.py` 类 `SessionManager`；server.py 200 至 204 | 见左列 |

结论：A2A 两端往返在 HEAD 成立（loopback 与 ASGI 假传输双探针均 completed），缺的只是一条 hermetic 回归钉子，本条测试层收口；ACP 确实零实现，但最小端点不需要新传输子系统——handler 做成纯 in-process 分发，stdio 只是一层注入式读写适配，执行面复用 `AgentExecutor.run`、配置面复用 `ProviderResolver`，故不触发「停在设计记录」口径，按实现切片起草。清单项仍缺外部 ACP 客户端互通证据，本条不能划掉它。

## 3. In scope / Out of scope

### In scope

- 在 01-runtime 仓库根新增 `tests/ed030_agent_protocols.check.py`：A2A 四例（假传输发现、两端往返、未知技能服务端失败、未知任务 404 加 client 侧未知技能抛错）加 ACP 十例（initialize、session/new 加 prompt 往返、未知 session、未知方法、无文本 prompt、runner 失败、cancel 通知无回包、stdio 假流、配置接线 helper）。总数 14 例，细节见第 5、6 节。
- 新增 `agenticx/protocols/acp.py`：`AcpAgentHandler`、`run_acp_stdio`、`serve_stdio_for_process`、`make_executor_prompt_runner`、`build_handler_from_config` 五个公开面（第 5.2 节给出完整意图代码）。
- `agenticx/protocols/__init__.py` 只加 ACP 导出行与 `__all__` 条目，不动既有 A2A 导出。
- `agenticx/cli/main.py` 只在 `studio` 命令之后加一个顶层 `@app.command("acp")`，懒导入后委托 `build_handler_from_config` 加 `serve_stdio_for_process`（第 5.3 节）。
- 交付记录把离线钉死与清单项分开写：离线命令通过只更新 `offline_pin`；`sheet` 保持 `yellow`，外部 ACP 互通保持 `blocked`（见第 4 节）。

### Out of scope

- A2A 补功能：流式订阅（SSE 或 `tasks/sendSubscribe` 同型物）、push callback、cancel 接口、鉴权方案、持久任务存储、Studio 挂载、demo 更新。A2A 生产代码（`models/server/client/tools/storage`）本条零改动。
- ACP 超出最小面：`session/load`、`session/list`、resume、modes/models 协商、`mcpServers` 透传、client fs/terminal 能力（handler 从不向 client 发 request）、token 级流式（回复整段一条 chunk）、prompt 中途真取消（顺序 stdio 循环下 cancel 通知只能排队到当前 prompt 之后）、同 session 并发 prompt、`/api` HTTP JSON-RPC 端点、顶层 `agenticx/__init__` 再导出。
- 外部 ACP 客户端真实互通（真实编辑器或真实 ACP client 拉起 `agx acp`）、真实模型一轮、目标机留痕。测试全用 stub runner 与假 executor，不发模型调用。
- 修 `tests/test_m8_protocols.py` 的坏 `MockLLM` 与代理不免疫 fixture；修 `docs/guides/multi-agent.md` 里不存在的 `agenticx.protocols.a2a` 引用。本条只在证据节登记，不动。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务记录对象，也没有目标环境样本。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-030`。`plan` 为 `2026-12-16-ed-030-agent-protocols`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「A2A、ACP 协议支持」，不是离线命令本身。本条保持 `blocked`：外部 ACP 客户端互通未验、真实模型一轮未验。完成判定退出码为 0、输出为 14 通过且无跳过时，仍不得把 `status` 写成 `passed`。解释器、pytest 或收集失败同样是 `blocked`。断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`external_acp_interop=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

本条沿用的既有字符串与冻结字面量，不新造同义名：

- A2A 成功结果标记：`echo:hello-ed030`（工具入参 `{"input": "hello-ed030"}` 决定，见第 5.1 节）
- A2A 未知技能服务端错误全文：`Skill 'no_such_skill' not found in agent tools`
- A2A 未知技能 client 侧错误全文：`Skill 'nope' not found in target agent`
- A2A 状态与路由：`pending`、`in_progress`、`completed`、`failed`；`/.well-known/agent.json`、`/tasks`、`/tasks/{task_id}`、`/health`
- A2A 两端标识：issuer `agent-a`，服务端 `server-b`（名片 `name` 为 `Server B`），工具名 `echo_skill`
- ACP 协议字段：`jsonrpc`（恒 `"2.0"`）、`id`、`method`、`params`、`result`、`error.code/message`；方法名 `initialize`、`session/new`、`session/prompt`、`session/cancel`、`session/update`；更新种类 `agent_message_chunk`；内容块 `{"type": "text", "text": ...}`；终态 `stopReason`（本条恒 `"end_turn"`）
- ACP 错误码与消息：`-32700 parse error`、`-32600 invalid request`、`-32601 method not found: {method}`、`-32602 unknown session: {sessionId}`、`-32602 missing cwd`、`-32602 prompt has no text content`、`-32603 {runner 异常原文}`
- ACP 会话 id 格式：`acp-{uuid4().hex}`（不透明字符串，测试只断言非空与可回传，不钉具体值）
- ACP agent 信息：`agentInfo.name` 为 `AgenticX`，`title` 为 `AgenticX ACP Agent`，`version` 为 `1.0.0`；`protocolVersion` 恒为整数 `1`

## 5. 改动清单

### 5.1 新增 hermetic 测试（A2A 部分零生产改动）

- 位置：只在 01-runtime 仓库根新建 `tests/ed030_agent_protocols.check.py`。文件名不是 `test_*.py`，默认套件不会收它；显式路径加 `--import-mode=importlib` 才收集（`pyproject.toml` 的 `python_files` 与 `asyncio_mode=auto`，303 至 308 行）。07-integration 不新增这个测试文件。文件头模块说明写明两条钉死，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：A2A 两端往返无回归用例（现有 `test_m8_protocols.py` 只测模型与存储）；ACP 无文件可测。
- 改之后：写入下面这个文件。A2A 假传输法：不启真 server、不走 socket，用 `httpx.ASGITransport(app=wrapper.app)` 直连服务端 ASGI app；先经假传输 GET 名片，再构造 `A2AClient(card)` 并把它的 `http_client` 换成同一假传输的 client（`from_endpoint` 自建 client 不走假传输，故不调用它）。构造 client 前先清代理环境变量：本机 socks 代理会让 `httpx.AsyncClient` 构造直接抛错（第 2 节证据），`_clear_proxy_env` 用 `monkeypatch.delenv` 清六个代理变量。stub 执行面：`MockLLM` 必须满足 `BaseLLMProvider` 抽象（`model` 字段加四方法齐全），`EchoTool.arun` 直接回 `echo:{input}` 不经模型。ACP 侧 runner 用纯 async stub，不起进程、不连网。期望值全部是独立字面量。
- 停工线：若 A2A 任一例在不改生产代码的前提下变红，停工回报并附原文。禁止为了让断言变绿去改 `agenticx/protocols/server.py`、`client.py`、`models.py`、`tools.py`、`storage.py`。ACP 例变红先查第 5.2 节代码意图与本节断言是否矛盾再动，不许放宽断言凑绿。

```python
#!/usr/bin/env python3
"""ED-030: A2A two-end round trip pin + minimal ACP agent endpoint.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
from typing import Any

import httpx
import pytest

from agenticx.core.agent_executor import AgentExecutor
from agenticx.llms.base import BaseLLMProvider
from agenticx.llms.response import LLMResponse
from agenticx.protocols import (
    A2AClient,
    A2AWebServiceWrapper,
    AgentCard,
    InMemoryTaskStore,
)
from agenticx.protocols.acp import (
    AcpAgentHandler,
    build_handler_from_config,
    run_acp_stdio,
)
from agenticx.protocols.client import A2ATaskError
from agenticx.tools.base import BaseTool

_PROXY_VARS = (
    "http_proxy", "https_proxy", "all_proxy",
    "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY",
)


def _clear_proxy_env(monkeypatch: pytest.MonkeyPatch) -> None:
    for name in _PROXY_VARS:
        monkeypatch.delenv(name, raising=False)


class _MockLLM(BaseLLMProvider):
    """Correct stub: model field plus all four abstract methods."""

    def invoke(self, prompt: Any, **kwargs: Any) -> LLMResponse:
        return LLMResponse(
            content="mock", token_usage={"total_tokens": 1},
            cost=0.0, model_name="mock-model",
        )

    async def ainvoke(self, prompt: Any, **kwargs: Any) -> LLMResponse:
        return self.invoke(prompt)

    def stream(self, prompt: Any, **kwargs: Any):
        yield "mock"

    async def astream(self, prompt: Any, **kwargs: Any):
        yield "mock"


class _EchoTool(BaseTool):
    def __init__(self) -> None:
        super().__init__(name="echo_skill", description="Echo the input text")

    async def _arun(self, **kwargs: Any) -> str:
        return f"echo:{kwargs.get('input', '')}"

    async def arun(self, **kwargs: Any) -> str:
        return await self._arun(**kwargs)

    def _run(self, **kwargs: Any) -> str:
        return f"echo:{kwargs.get('input', '')}"


def _server_b() -> tuple[A2AWebServiceWrapper, InMemoryTaskStore]:
    executor = AgentExecutor(
        llm_provider=_MockLLM(model="mock-model"), tools=[_EchoTool()]
    )
    store = InMemoryTaskStore()
    wrapper = A2AWebServiceWrapper(
        agent_executor=executor,
        task_store=store,
        agent_id="server-b",
        agent_name="Server B",
        agent_description="stub B",
        base_url="http://a2a-b.test",
    )
    return wrapper, store


async def _a2a_client(
    monkeypatch: pytest.MonkeyPatch,
) -> tuple[A2AClient, InMemoryTaskStore]:
    _clear_proxy_env(monkeypatch)
    wrapper, store = _server_b()
    transport = httpx.ASGITransport(app=wrapper.app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://a2a-b.test"
    ) as probe:
        card_resp = await probe.get("/.well-known/agent.json")
        assert card_resp.status_code == 200
        card = AgentCard(**card_resp.json())
    client = A2AClient(card, timeout=10.0, max_retries=0)
    await client.http_client.aclose()
    client.http_client = httpx.AsyncClient(transport=transport, timeout=10.0)
    return client, store


async def test_a2a_card_discovery_via_fake_transport(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, _store = await _a2a_client(monkeypatch)
    try:
        assert client.target_agent_card.agent_id == "server-b"
        assert client.target_agent_card.name == "Server B"
        assert client.get_available_skills() == {
            "echo_skill": "Echo the input text"
        }
    finally:
        await client.close()


async def test_a2a_two_end_round_trip(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    client, store = await _a2a_client(monkeypatch)
    try:
        created = await client.create_task(
            issuer_agent_id="agent-a",
            skill_name="echo_skill",
            parameters={"input": "hello-ed030"},
        )
        assert created.status == "pending"
        done = await client.wait_for_completion(
            created.task_id, polling_interval=0.01, max_wait_time=10.0
        )
        assert done.status == "completed"
        assert done.result == "echo:hello-ed030"
        assert done.error is None
        stored = await store.get_task(created.task_id)
        assert stored is not None
        assert stored.status == "completed"
        assert stored.result == "echo:hello-ed030"
        assert stored.issuer_agent_id == "agent-a"
        assert stored.target_agent_id == "server-b"
    finally:
        await client.close()


async def test_a2a_unknown_skill_fails_server_side(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _clear_proxy_env(monkeypatch)
    wrapper, _store = _server_b()
    transport = httpx.ASGITransport(app=wrapper.app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://a2a-b.test"
    ) as c:
        posted = await c.post(
            "/tasks",
            json={
                "issuer_agent_id": "agent-a",
                "skill_name": "no_such_skill",
                "parameters": {},
            },
        )
        assert posted.status_code == 202
        assert posted.json()["status"] == "pending"
        task_id = posted.json()["task_id"]
        body = posted.json()
        for _ in range(200):
            body = (await c.get(f"/tasks/{task_id}")).json()
            if body["status"] in ("completed", "failed"):
                break
            await asyncio.sleep(0.01)
        assert body["status"] == "failed"
        assert body["error"] == "Skill 'no_such_skill' not found in agent tools"
        assert body["result"] is None


async def test_a2a_unknown_task_404_and_client_unknown_skill(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    _clear_proxy_env(monkeypatch)
    wrapper, _store = _server_b()
    transport = httpx.ASGITransport(app=wrapper.app)
    async with httpx.AsyncClient(
        transport=transport, base_url="http://a2a-b.test"
    ) as c:
        missing = await c.get("/tasks/00000000-0000-0000-0000-000000000000")
        assert missing.status_code == 404

    client, _store2 = await _a2a_client(monkeypatch)
    try:
        with pytest.raises(A2ATaskError) as caught:
            await client.create_task(
                issuer_agent_id="agent-a",
                skill_name="nope",
                parameters={},
            )
        assert str(caught.value) == "Skill 'nope' not found in target agent"
    finally:
        await client.close()


async def _stub_runner(*, session_id: str, cwd: str, text: str) -> str:
    return f"reply:{text}"


def _handler() -> AcpAgentHandler:
    return AcpAgentHandler(runner=_stub_runner)


def _request(msg_id: Any, method: str, params: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": msg_id, "method": method, "params": params}


async def test_acp_initialize_returns_agent_info() -> None:
    handler = _handler()
    out = await handler.handle(_request(1, "initialize", {
        "protocolVersion": 1,
        "clientCapabilities": {},
        "clientInfo": {"name": "probe-client", "version": "0"},
    }))
    assert out == [{
        "jsonrpc": "2.0",
        "id": 1,
        "result": {
            "protocolVersion": 1,
            "agentCapabilities": {
                "loadSession": False,
                "promptCapabilities": {
                    "image": False, "audio": False, "embeddedContext": False,
                },
                "mcpCapabilities": {"http": False, "sse": False},
            },
            "agentInfo": {
                "name": "AgenticX",
                "title": "AgenticX ACP Agent",
                "version": "1.0.0",
            },
        },
    }]


async def test_acp_session_new_and_prompt_round_trip() -> None:
    handler = _handler()
    new_out = await handler.handle(_request(2, "session/new", {
        "cwd": "/tmp/ed030-work", "mcpServers": [],
    }))
    assert len(new_out) == 1
    assert new_out[0]["jsonrpc"] == "2.0"
    assert new_out[0]["id"] == 2
    session_id = new_out[0]["result"]["sessionId"]
    assert isinstance(session_id, str) and session_id.startswith("acp-")

    prompt_out = await handler.handle(_request(3, "session/prompt", {
        "sessionId": session_id,
        "prompt": [{"type": "text", "text": "hello-acp"}],
    }))
    assert prompt_out == [
        {
            "jsonrpc": "2.0",
            "method": "session/update",
            "params": {
                "sessionId": session_id,
                "update": {
                    "sessionUpdate": "agent_message_chunk",
                    "content": {"type": "text", "text": "reply:hello-acp"},
                },
            },
        },
        {"jsonrpc": "2.0", "id": 3, "result": {"stopReason": "end_turn"}},
    ]


async def test_acp_prompt_unknown_session_errors() -> None:
    handler = _handler()
    out = await handler.handle(_request(4, "session/prompt", {
        "sessionId": "no-such",
        "prompt": [{"type": "text", "text": "hi"}],
    }))
    assert out == [{
        "jsonrpc": "2.0", "id": 4,
        "error": {"code": -32602, "message": "unknown session: no-such"},
    }]


async def test_acp_unknown_method_errors() -> None:
    handler = _handler()
    out = await handler.handle(_request(9, "session/load", {"sessionId": "x"}))
    assert out == [{
        "jsonrpc": "2.0", "id": 9,
        "error": {"code": -32601, "message": "method not found: session/load"},
    }]


async def test_acp_prompt_without_text_errors() -> None:
    handler = _handler()
    new_out = await handler.handle(_request(2, "session/new", {
        "cwd": "/tmp/ed030-work", "mcpServers": [],
    }))
    session_id = new_out[0]["result"]["sessionId"]
    out = await handler.handle(_request(5, "session/prompt", {
        "sessionId": session_id,
        "prompt": [{"type": "image", "mimeType": "image/png", "data": "AA=="}],
    }))
    assert out == [{
        "jsonrpc": "2.0", "id": 5,
        "error": {"code": -32602, "message": "prompt has no text content"},
    }]


async def test_acp_runner_failure_is_internal_error() -> None:
    async def boom(*, session_id: str, cwd: str, text: str) -> str:
        raise RuntimeError("executor exploded")

    handler = AcpAgentHandler(runner=boom)
    new_out = await handler.handle(_request(2, "session/new", {
        "cwd": "/tmp/ed030-work", "mcpServers": [],
    }))
    session_id = new_out[0]["result"]["sessionId"]
    out = await handler.handle(_request(6, "session/prompt", {
        "sessionId": session_id,
        "prompt": [{"type": "text", "text": "hi"}],
    }))
    assert out == [{
        "jsonrpc": "2.0", "id": 6,
        "error": {"code": -32603, "message": "executor exploded"},
    }]


async def test_acp_cancel_notification_has_no_reply() -> None:
    handler = _handler()
    new_out = await handler.handle(_request(2, "session/new", {
        "cwd": "/tmp/ed030-work", "mcpServers": [],
    }))
    session_id = new_out[0]["result"]["sessionId"]
    out = await handler.handle({
        "jsonrpc": "2.0", "method": "session/cancel",
        "params": {"sessionId": session_id},
    })
    assert out == []
    # Minimal slice: cancel does not close the session; a later prompt works.
    prompt_out = await handler.handle(_request(7, "session/prompt", {
        "sessionId": session_id,
        "prompt": [{"type": "text", "text": "again"}],
    }))
    assert prompt_out[-1] == {
        "jsonrpc": "2.0", "id": 7, "result": {"stopReason": "end_turn"},
    }


async def test_acp_stdio_fake_streams() -> None:
    handler = _handler()
    incoming: asyncio.Queue[str | None] = asyncio.Queue()
    written: list[str] = []

    async def read_line() -> str | None:
        return await incoming.get()

    async def write_line(line: str) -> None:
        written.append(line)

    async def wait_written(count: int) -> list[dict[str, Any]]:
        for _ in range(200):
            if len(written) >= count:
                return [json.loads(x) for x in written]
            await asyncio.sleep(0.01)
        raise AssertionError(f"expected {count} lines, got {written}")

    serve = asyncio.create_task(run_acp_stdio(handler, read_line, write_line))
    try:
        await incoming.put(json.dumps(_request(1, "initialize", {
            "protocolVersion": 1, "clientCapabilities": {},
            "clientInfo": {"name": "probe-client", "version": "0"},
        })))
        await incoming.put("")  # blank lines are skipped
        await incoming.put(json.dumps(_request(2, "session/new", {
            "cwd": "/tmp/ed030-work", "mcpServers": [],
        })))
        rows = await wait_written(2)
        session_id = rows[1]["result"]["sessionId"]
        await incoming.put(json.dumps(_request(3, "session/prompt", {
            "sessionId": session_id,
            "prompt": [{"type": "text", "text": "hello-acp"}],
        })))
        await incoming.put("{not-json")
        rows = await wait_written(5)
        assert rows[2]["method"] == "session/update"
        assert rows[2]["params"]["update"]["content"] == {
            "type": "text", "text": "reply:hello-acp",
        }
        assert rows[3] == {
            "jsonrpc": "2.0", "id": 3, "result": {"stopReason": "end_turn"},
        }
        assert rows[4] == {
            "jsonrpc": "2.0", "id": None,
            "error": {"code": -32700, "message": "parse error"},
        }
    finally:
        await incoming.put(None)
        await asyncio.wait_for(serve, timeout=5.0)


async def test_acp_build_handler_from_config(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import agenticx.core.agent_executor as executor_module
    import agenticx.llms.provider_resolver as resolver

    seen: dict[str, Any] = {}

    class _FakeExecutor:
        def __init__(self, llm_provider: Any = None) -> None:
            seen["llm_provider"] = llm_provider

        def run(self, agent: Any, task: Any, session_key: Any = None) -> dict[str, Any]:
            seen["task_description"] = task.description
            return {"success": True, "result": f"cfg:{task.description}"}

    def _resolve(provider: str, model: str) -> Any:
        seen["resolved"] = (provider, model)
        return _MockLLM(model="mock-model")

    monkeypatch.setattr(
        resolver, "effective_session_llm_names",
        lambda provider, model: ("stub-provider", "stub-model"),
    )
    monkeypatch.setattr(
        resolver.ProviderResolver, "resolve", staticmethod(_resolve),
    )
    # build_handler_from_config lazy-imports AgentExecutor from its source
    # module at call time, so patching the source attribute is the pin point.
    monkeypatch.setattr(executor_module, "AgentExecutor", _FakeExecutor)

    handler = build_handler_from_config()
    assert isinstance(handler, AcpAgentHandler)
    assert seen["resolved"] == ("stub-provider", "stub-model")
    assert isinstance(seen["llm_provider"], _MockLLM)

    new_out = await handler.handle(_request(2, "session/new", {
        "cwd": "/tmp/ed030-work", "mcpServers": [],
    }))
    session_id = new_out[0]["result"]["sessionId"]
    prompt_out = await handler.handle(_request(3, "session/prompt", {
        "sessionId": session_id,
        "prompt": [{"type": "text", "text": "hello-config"}],
    }))
    assert prompt_out[0]["params"]["update"]["content"] == {
        "type": "text", "text": "cfg:hello-config",
    }
    assert prompt_out[-1] == {
        "jsonrpc": "2.0", "id": 3, "result": {"stopReason": "end_turn"},
    }
    assert seen["task_description"] == "hello-config"


async def test_acp_build_handler_missing_config_fails_fast(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    import agenticx.llms.provider_resolver as resolver

    monkeypatch.setattr(
        resolver, "effective_session_llm_names",
        lambda provider, model: ("", ""),
    )
    with pytest.raises(ValueError, match="no default provider/model"):
        build_handler_from_config()
```

### 5.2 新增 `agenticx/protocols/acp.py`（完整意图代码）

- 位置：01-runtime 仓库根新建此文件，与 `server.py/client.py/tools.py` 同层。文件头模块说明写明最小方法面与 transport 无关设计，并写 `Author: Damon Li`。导入全部放在文件顶部；唯独 `build_handler_from_config` 内部的 provider/executor 相关导入做函数内懒加载，理由是让 `AcpAgentHandler` 的单独导入不牵动 provider 全家桶，这是本文件唯一 documented 例外。
- 改之前：无此文件，ACP 零实现。
- 改之后：写入下面这个文件。要点：`handle` 是纯 async 分发，回包顺序即上线顺序；请求缺 `id` 一律不回（通知误用静默丢弃）；`initialized` 与未知通知丢弃；带 `result/error` 而无 `method` 的消息（response 形）丢弃、不回 error，防止对响应再回响应；`jsonrpc` 非 `"2.0"` 且带 id 回 `-32600`；prompt 的文本块按 `"\n"` 连接，非 text 块忽略，无文本回 `-32602`；runner 异常回 `-32603` 且 message 为异常原文；session 表只存内存 `{"cwd", "cancel_requested"}`，cancel 只置标志（顺序循环下不打断在跑 prompt），下一次 prompt 开始时清标志。

```python
#!/usr/bin/env python3
"""ACP (Agent Client Protocol) agent endpoint: JSON-RPC 2.0 over NDJSON stdio.

Minimal honest surface: ``initialize``, ``session/new``, ``session/prompt``
and the ``session/cancel`` notification. The handler is transport-free —
feed it one parsed JSON-RPC message, get back the outbound messages in
wire order. ``run_acp_stdio`` adapts any async line reader/writer
(production: process stdin/stdout; tests: fake streams).

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import json
import sys
import uuid
from typing import Any, Awaitable, Callable, Dict, List, Optional

from ..core.task import Task

# (session_id=..., cwd=..., text=...) -> final reply text
PromptRunner = Callable[..., Awaitable[str]]

_PROTOCOL_VERSION = 1
_INVALID_REQUEST = -32600
_METHOD_NOT_FOUND = -32601
_INVALID_PARAMS = -32602
_INTERNAL_ERROR = -32603
_PARSE_ERROR = -32700


def _result(msg_id: Any, result: Any) -> Dict[str, Any]:
    return {"jsonrpc": "2.0", "id": msg_id, "result": result}


def _error(msg_id: Any, code: int, message: str) -> Dict[str, Any]:
    return {
        "jsonrpc": "2.0",
        "id": msg_id,
        "error": {"code": code, "message": message},
    }


class AcpAgentHandler:
    """Transport-free ACP agent dispatcher over an injected prompt runner."""

    def __init__(
        self,
        runner: PromptRunner,
        *,
        agent_name: str = "AgenticX",
        agent_title: str = "AgenticX ACP Agent",
        agent_version: str = "1.0.0",
    ) -> None:
        self._runner = runner
        self._agent_name = agent_name
        self._agent_title = agent_title
        self._agent_version = agent_version
        self._sessions: Dict[str, Dict[str, Any]] = {}

    async def handle(self, message: Any) -> List[Dict[str, Any]]:
        if not isinstance(message, dict):
            return []
        method = message.get("method")
        if not isinstance(method, str) or not method:
            # Response-shaped or malformed: never answer a response.
            return []
        msg_id = message.get("id")
        is_request = "id" in message
        if message.get("jsonrpc") != "2.0":
            if is_request:
                return [_error(msg_id, _INVALID_REQUEST, "invalid request")]
            return []
        params = message.get("params")
        if not isinstance(params, dict):
            params = {}

        if method == "initialize":
            if not is_request:
                return []
            return [_result(msg_id, {
                "protocolVersion": _PROTOCOL_VERSION,
                "agentCapabilities": {
                    "loadSession": False,
                    "promptCapabilities": {
                        "image": False,
                        "audio": False,
                        "embeddedContext": False,
                    },
                    "mcpCapabilities": {"http": False, "sse": False},
                },
                "agentInfo": {
                    "name": self._agent_name,
                    "title": self._agent_title,
                    "version": self._agent_version,
                },
            })]

        if method == "session/new":
            if not is_request:
                return []
            cwd = params.get("cwd")
            if not isinstance(cwd, str) or not cwd:
                return [_error(msg_id, _INVALID_PARAMS, "missing cwd")]
            session_id = f"acp-{uuid.uuid4().hex}"
            self._sessions[session_id] = {
                "cwd": cwd, "cancel_requested": False,
            }
            return [_result(msg_id, {"sessionId": session_id})]

        if method == "session/prompt":
            if not is_request:
                return []
            session_id = params.get("sessionId")
            session = (
                self._sessions.get(session_id)
                if isinstance(session_id, str)
                else None
            )
            if session is None:
                return [_error(
                    msg_id, _INVALID_PARAMS, f"unknown session: {session_id}",
                )]
            blocks = params.get("prompt")
            if not isinstance(blocks, list):
                blocks = []
            texts = [
                block["text"]
                for block in blocks
                if isinstance(block, dict)
                and block.get("type") == "text"
                and isinstance(block.get("text"), str)
                and block.get("text")
            ]
            if not texts:
                return [_error(
                    msg_id, _INVALID_PARAMS, "prompt has no text content",
                )]
            session["cancel_requested"] = False
            try:
                reply = await self._runner(
                    session_id=session_id,
                    cwd=session["cwd"],
                    text="\n".join(texts),
                )
            except Exception as exc:
                return [_error(msg_id, _INTERNAL_ERROR, str(exc))]
            outbound: List[Dict[str, Any]] = []
            if reply:
                outbound.append({
                    "jsonrpc": "2.0",
                    "method": "session/update",
                    "params": {
                        "sessionId": session_id,
                        "update": {
                            "sessionUpdate": "agent_message_chunk",
                            "content": {"type": "text", "text": reply},
                        },
                    },
                })
            outbound.append(_result(msg_id, {"stopReason": "end_turn"}))
            return outbound

        if method == "session/cancel":
            session_id = params.get("sessionId")
            session = (
                self._sessions.get(session_id)
                if isinstance(session_id, str)
                else None
            )
            if session is not None:
                session["cancel_requested"] = True
            return []

        if is_request:
            return [_error(
                msg_id, _METHOD_NOT_FOUND, f"method not found: {method}",
            )]
        # Unknown notifications (including "initialized") are dropped.
        return []


async def run_acp_stdio(
    handler: AcpAgentHandler,
    read_line: Callable[[], Awaitable[Optional[str]]],
    write_line: Callable[[str], Awaitable[None]],
) -> None:
    """NDJSON loop: one JSON value per line; EOF (None) ends the loop."""
    while True:
        line = await read_line()
        if line is None:
            return
        stripped = line.strip()
        if not stripped:
            continue
        try:
            message = json.loads(stripped)
        except ValueError:
            await write_line(json.dumps(_error(None, _PARSE_ERROR, "parse error")))
            continue
        for outbound in await handler.handle(message):
            await write_line(json.dumps(outbound))


def make_executor_prompt_runner(executor: Any, agent: Any) -> PromptRunner:
    """Adapt ``AgentExecutor.run`` to the ACP prompt-runner contract."""

    async def run_prompt(*, session_id: str, cwd: str, text: str) -> str:
        task = Task(
            description=text,
            expected_output="A helpful response to the user prompt.",
        )
        result = await asyncio.to_thread(executor.run, agent, task, session_id)
        if not isinstance(result, dict) or not result.get("success"):
            detail = result.get("error") if isinstance(result, dict) else None
            raise RuntimeError(str(detail or "agent run failed"))
        return str(result.get("result") or "")

    return run_prompt


def build_handler_from_config(
    provider: Optional[str] = None,
    model: Optional[str] = None,
) -> AcpAgentHandler:
    """Build a handler whose runner drives a real AgentExecutor.

    Provider imports stay function-local so importing the handler never
    pulls the whole provider zoo into stdio startup.
    """
    from ..core.agent import Agent
    from ..core.agent_executor import AgentExecutor
    from ..llms.provider_resolver import (
        ProviderResolver,
        effective_session_llm_names,
    )

    provider_name, model_name = effective_session_llm_names(provider, model)
    if not provider_name or not model_name:
        raise ValueError(
            "no default provider/model configured "
            "(set default_provider/active_model in ~/.agenticx/config.yaml "
            "or pass --provider/--model)"
        )
    llm = ProviderResolver.resolve(provider_name, model_name)
    agent = Agent.fast_construct(
        name="AgenticX ACP Agent",
        role="assistant",
        goal="Respond to prompts from ACP clients over the Agent Client Protocol.",
        organization_id="default",
    )
    executor = AgentExecutor(llm_provider=llm)
    return AcpAgentHandler(
        runner=make_executor_prompt_runner(executor, agent),
    )


def serve_stdio_for_process(
    handler: AcpAgentHandler,
    stdin: Any = None,
    stdout: Any = None,
) -> None:
    """Block serving one ACP process over stdin/stdout (stdout is the wire)."""
    stdin = stdin if stdin is not None else sys.stdin
    stdout = stdout if stdout is not None else sys.stdout

    async def read_line() -> Optional[str]:
        line = await asyncio.to_thread(stdin.readline)
        return line if line else None

    async def write_line(line: str) -> None:
        def _write() -> None:
            stdout.write(line + "\n")
            stdout.flush()

        await asyncio.to_thread(_write)

    asyncio.run(run_acp_stdio(handler, read_line, write_line))
```

### 5.2.1 `agenticx/protocols/__init__.py` 导出补行

- 位置：现有 `from .tools import ...`（22 行）之后加一行 `from .acp import AcpAgentHandler, build_handler_from_config, make_executor_prompt_runner, run_acp_stdio, serve_stdio_for_process`；`__all__` 在 `"A2ASkillToolFactory"` 后加五项：`"AcpAgentHandler"`、`"build_handler_from_config"`、`"make_executor_prompt_runner"`、`"run_acp_stdio"`、`"serve_stdio_for_process"`。文件头 docstring 的 Key Components 后加一行 ACP 说明，不改其余。
- 改之前：无 ACP 导出。改之后：上述两处加行；既有 A2A 导出与 `MiningProtocol` 导出零改动。顶层 `agenticx/__init__.py` 不加 ACP 再导出（Out of scope）。

### 5.3 `agx acp` 入口（`agenticx/cli/main.py`，只加一个命令）

- 位置：`studio` 命令函数结束（866 行）之后、`serve`（869 行）之前插入。锚点代码即下方新函数；函数内懒导入沿用同文件 `studio`/`serve` 的既有写法。
- 改之前：无 `acp` 命令，编辑器无法拉起本仓 ACP agent 子进程。
- 改之后：新增下述命令。硬规则：stdout 是协议通道，命令内禁止任何 stdout 输出；配置缺失或 provider 解析失败走 stderr 并以退出码 2 结束，且必须在读 stdin 之前失败（先 `build_handler_from_config` 后 `serve_stdio_for_process`，顺序写死）。日志走既有 `configure_cli_logging`（默认 WARNING 且 loguru 静默），不新增日志开关之外的输出面。

```python
@app.command("acp")
def acp(
    provider: Optional[str] = typer.Option(None, "--provider", "-p", help="使用的 LLM 厂商"),
    model: Optional[str] = typer.Option(None, "--model", "-m", help="覆盖模型名称"),
    debug: bool = typer.Option(False, "--debug", "-d", help="调试模式，日志输出到 stderr"),
):
    """以 ACP agent 身份在 stdio 上服务（JSON-RPC，NDJSON 一行一条；stdout 为协议通道）"""
    from agenticx.cli.log_config import configure_cli_logging
    from agenticx.protocols.acp import (
        build_handler_from_config,
        serve_stdio_for_process,
    )

    configure_cli_logging(debug=debug)
    try:
        handler = build_handler_from_config(provider=provider, model=model)
    except Exception as exc:
        typer.echo(f"acp: {exc}", err=True)
        raise typer.Exit(2)
    serve_stdio_for_process(handler)
```

### 5.4 生产路径保持原样（A2A 与既有模块零改动）

- 不修改 `agenticx/protocols/models.py`、`server.py`、`client.py`、`tools.py`、`storage.py`、`interfaces.py`，不修改 `tests/test_m8_protocols.py`。
- 改之前：A2A 两端已可往返但无回归钉死，ACP 不存在。改之后：A2A 行为逐字不变，只是多了一条 hermetic 钉子；ACP 仅新增文件与入口，未触碰其它命令——判断口径是 `git diff` 里除第 9 节四个路径外无任何文件出现。

## 6. FR / NFR / AC

- **FR-1**：WHEN 测试以 `httpx.ASGITransport(app=wrapper.app)` 假传输 GET `/.well-known/agent.json`，THEN 200 且名片 `agent_id="server-b"`、`name="Server B"`、skills 恰为 `{"echo_skill": "Echo the input text"}`（源自 stub 工具注册表）。
  - AC-1.1：`tests/ed030_agent_protocols.check.py::test_a2a_card_discovery_via_fake_transport` 断言上述三项。
- **FR-2**：WHEN client A 经同一假传输 `create_task(issuer="agent-a", skill="echo_skill", parameters={"input": "hello-ed030"})`，THEN 立即回 `pending`，`wait_for_completion` 终态 `completed`、result 全文 `echo:hello-ed030`、error 为 None，且 store 内任务的 issuer/target 分别为 `agent-a`/`server-b`、status 与 result 与回包一致。
  - AC-2.1：`tests/ed030_agent_protocols.check.py::test_a2a_two_end_round_trip` 断言回包状态、终态、result 全文、store 四字段。
- **FR-3**：WHEN 直连 POST `/tasks` 发未知技能 `no_such_skill`，THEN 202 加 `pending`，随后轮询终态 `failed`、error 全文 `Skill 'no_such_skill' not found in agent tools`、result 为 None；WHEN GET 不存在任务 id，THEN HTTP 404；WHEN client 发未知技能 `nope`，THEN 抛错且消息含 `Skill 'nope' not found in target agent`。
  - AC-3.1：`tests/ed030_agent_protocols.check.py::test_a2a_unknown_skill_fails_server_side` 断言 202、终态 failed、error 全文、result None。
  - AC-3.2：`tests/ed030_agent_protocols.check.py::test_a2a_unknown_task_404_and_client_unknown_skill` 断言 404 与 client 抛错消息包含关系。
- **FR-4**：WHEN handler 收到 `initialize` 请求（id=1、protocolVersion=1），THEN 恰回一条 response，result 全文等于第 5.1 节 `test_acp_initialize_returns_agent_info` 字面量（protocolVersion=1、loadSession=false、三项 promptCapabilities 全 false、两项 mcpCapabilities 全 false、agentInfo 三字段）。WHEN 先收 `session/new`（cwd=`/tmp/ed030-work`）再收该 session 的 `session/prompt`（text=`hello-acp`），THEN new 回 `sessionId` 非空且以 `acp-` 开头；prompt 恰回两条：先 `session/update` 通知（update.content 全文 `{"type": "text", "text": "reply:hello-acp"}`），后 response `{"stopReason": "end_turn"}`，两条 id 语义正确。
  - AC-4.1：`tests/ed030_agent_protocols.check.py::test_acp_initialize_returns_agent_info` 全等断言 initialize 回包。
  - AC-4.2：`tests/ed030_agent_protocols.check.py::test_acp_session_new_and_prompt_round_trip` 断言 sessionId 形状、通知全文、response 全文，顺序不可交换。
- **FR-5**：WHEN prompt 的 sessionId 为 `no-such`，THEN 回 error code=-32602、message=`unknown session: no-such`，id 原样保留。WHEN 请求方法为 `session/load`，THEN 回 code=-32601、message=`method not found: session/load`。WHEN prompt 只有非文本块，THEN 回 code=-32602、message=`prompt has no text content`。WHEN runner 抛 `RuntimeError("executor exploded")`，THEN 回 code=-32603、message=`executor exploded`。
  - AC-5.1：`test_acp_prompt_unknown_session_errors`、`test_acp_unknown_method_errors`、`test_acp_prompt_without_text_errors`、`test_acp_runner_failure_is_internal_error` 四例全等断言各自回包。
- **FR-6**：WHEN 收到 `session/cancel` 通知（无 id，已知 session），THEN 回包为空列表，且该 session 随后仍可正常 prompt（终态 `end_turn`）。
  - AC-6.1：`tests/ed030_agent_protocols.check.py::test_acp_cancel_notification_has_no_reply` 断言空回包加后续 prompt 成功。
- **FR-7**：WHEN `run_acp_stdio` 经假流收到 initialize、空行、session/new、session/prompt、坏 JSON、EOF，THEN 依次写出 5 行：initialize 回包、new 回包（取其 sessionId 发 prompt）、`session/update` 通知、prompt 的 `end_turn` response、解析错误行 `{"jsonrpc": "2.0", "id": null, "error": {"code": -32700, "message": "parse error"}}`；空行不产生输出；EOF 后循环正常结束。
  - AC-7.1：`tests/ed030_agent_protocols.check.py::test_acp_stdio_fake_streams` 以队列假流驱动并逐行断言。
- **FR-8**：WHEN 配置解析出非空 provider/model 且 `ProviderResolver.resolve` 返回 stub llm，THEN `build_handler_from_config` 回 `AcpAgentHandler` 且 fake executor 收到该 llm；WHEN 解析回空串，THEN 抛 `ValueError` 且消息以 `no default provider/model` 开头（CLI 侧据此在读 stdin 前以退出码 2 结束）。
  - AC-8.1：`test_acp_build_handler_from_config` 与 `test_acp_build_handler_missing_config_fails_fast`（共 2 例）断言上述两面；前者还驱动一轮 prompt 并断言 chunk 全文 `cfg:hello-config` 与任务描述透传。
- **NFR-1**：全程离线 hermetic：不启真 server、不开 socket、不发模型调用、不读真实 `~/.agenticx/config.yaml`（配置例全部 monkeypatch 解析层）。A2A 侧用 ASGI 假传输，ACP 侧用 stub runner 与假流。
  - AC-NFR1.1：在 01-runtime 根目录执行 `rg -n "uvicorn|socket|urllib|18730|19223" tests/ed030_agent_protocols.check.py`，退出码为 1。判定命令输出含 `14 passed` 且不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节四个路径；A2A 五个生产文件与 `tests/test_m8_protocols.py` 保持原样，不修其既有 2 个环境 error。
  - AC-NFR2.1：实施完成后在 01-runtime 执行 `git diff --name-only` 与 `git status --short`，产品改动只有第 9 节路径，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 01-runtime 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及 pytest、pytest-asyncio、httpx、fastapi（均已在现有开发环境）。不需要网络、模型凭据、Docker 或目标机。不要在 07-integration 里创建这个测试文件。

```bash
python3.12 -m pytest tests/ed030_agent_protocols.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "uvicorn|socket|urllib|18730|19223" tests/ed030_agent_protocols.check.py
```

第一条期望退出码 0，输出含 `14 passed`，不含 `skipped`。第二条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed030_agent_protocols.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 01-runtime 仓库根目录执行。退出码为 0、输出为 14 通过且无跳过，表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `external_acp_interop=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「A2A、ACP 协议支持」可以划掉：A2A 只到库级离线往返，ACP 只到假流与 stub runner，真实编辑器子进程互通与真实模型一轮均未验。收集到的用例不是 14 个，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按第 5.1 节停工线处理，不改 A2A 生产代码。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 01-runtime 的 `agenticx/protocols/acp.py` 与 `tests/ed030_agent_protocols.check.py`，还原 `agenticx/protocols/__init__.py` 与 `agenticx/cli/main.py` 两处加行，即回到本条实施前。A2A 生产代码未动，无行为回退；ACP 入口随命令一并消失，无配置键、无数据变更、无开关可关。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 01-runtime，路径相对该仓库根：

```text
agenticx/protocols/acp.py
agenticx/protocols/__init__.py
agenticx/cli/main.py
tests/ed030_agent_protocols.check.py
```

- 不得碰的文件或函数：`agenticx/protocols/models.py` 全部；`agenticx/protocols/server.py` 的 `A2AWebServiceWrapper`；`agenticx/protocols/client.py` 的 `A2AClient`；`agenticx/protocols/tools.py` 的 `A2ASkillTool`；`agenticx/protocols/storage.py` 的 `InMemoryTaskStore`；`agenticx/studio/server.py`（含其顶部导入块，AGENTS.md 冷启动门）；`agenticx/studio/session_manager.py`；`agenticx/llms/provider_resolver.py` 全部；`agenticx/core/agent_executor.py` 全部；`tests/test_m8_protocols.py`；`examples/m9_a2a_demo.py`；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-030，协调方 2026-12-16 确认）

- D2 protocolVersion 恒 1。D3 agentInfo 字面量 AgenticX / AgenticX ACP Agent / 1.0.0。D4 命令名顶级 agx acp。
- 划线口径：离线往返 + 入口冒烟成立即划线；外部 ACP 客户端互通、真实模型一轮、A2A 鉴权/流式/push 单列缺口。
