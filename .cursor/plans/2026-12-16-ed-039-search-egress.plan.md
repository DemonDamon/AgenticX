# ED-039 检索出网管控

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，提交 `318bf9b5bcb7b5e823f29c6d6ad1f1d9d05cf987`；源码树 `02-sandbox` 分支 `feat/ed-sandbox`，提交 `4ffab0ee32deda44d932237bef158931e8e1cdbf`，工作区干净，2026-12-16。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。`Planned-with` 与实际起草本文件的会话模型同为 Muse Ember 1.1。

---

## 1. Goal

用不连网的合成测试把 `web_search` 的现状钉死为四件事：托管权限门可拒可放、企业 deny 优先、通道按配置在固定主机间路由、已绑定出网守卫不被检索消费且失败不自动转本地知识；不新增检索防火墙。清单原文「检索出网管控」保持黄色，主机级管控与本地兜底保持 blocked，等待单独决策。

## 2. 根因与证据

对应主规划 G-02（产品执行待实证）。主规划第 8 节把 WT02 的 034–049、103 放在 W2 队列。本条是该队列里的 ED-039，只给已有的权限门与固定路由补离线回归。

复核文件 `../wave0/02-review.md` 已通读。它没有点名 ED-039；相关口径有三条，本条全部遵守：第 1 行说明该复核优先于 `../wave0/02.md` 的统计，02.md 里的线索尚未实际验收；第 5 行（ED-033 条）说明未配置名单不等于已超出策略，不据此修改全局默认——本条不把空名单改成默认拒绝；第 13 行把原依赖列改为联验关联，不作为开工条件——本条不等待 ED-033 或 ED-047 先完成。第 8 行把按域名选择性放行列为 ED-037 与 103 的候选实现，不是清单明示的硬性条款；类推到本条，检索通道的主机级选择性放行须先单独决策，不得在本条里顺手把它当作本条义务实现。

`../wave0/02.md` 第 12 行把 ED-039 记为 B 需补：现有证据只有 `tests/managed/test_permissions.py:82` 的 `web_search unlisted→always_ask`（仅权限口径，无检索出网测试）；仍缺检索工具出网证据，业务句子是用户发起联网检索，已允许检索通道返回结果，未允许通道提示阻断后改用本地知识。清单泛称是检索出网管控，表内原文是「检索出网管控」，表内水位是必须完成。本条的检索面就是内置工具 `web_search`，不是 MCP 搜索服务，也不是网页快照的日期问题。

```mermaid
flowchart LR
  call["工具调用 web_search"] --> perm["PermissionEngine.evaluate"]
  perm -->|"deny / ask"| stop["停在 requires_action 或拒绝"]
  perm -->|"allow"| tool["_tool_web_search"]
  tool --> svc["WebSearchService.search"]
  svc --> ddg["DuckDuckGo html / lite 固定主机"]
  svc --> paid["bocha / tavily / serper / google / bing 固定主机"]
  paid -->|"主通道为空"| ddg
  svc --> fmt["format_results 文本"]
  guard["SessionEgressPolicy 守卫"] -.->|"检索链路无连线"| tool
  kb["本地 knowledge_search"] -.->|"失败不自动调用"| tool
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 威胁模型第 4 节只写 `web_fetch`（含重定向）和 MCP 按主机拦截、bash 整网断网并留 `session.error`（`egress_blocked`）；名单为空则不额外限制；残余风险只写 bash 不能按域名选择性放行。全节没有 `web_search`。第 5 节只写工具权限 `always_ask` 须等确认、企业 deny 优先 | `docs/managed-agents/threat-model.md` 第 4、5 节 | 49、51、53、61 |
| 工具入口只有空查询短路和异常收口：取配置建服务、调 `search`、会话非空时排队引用、格式化命中；异常收成 `ERROR: web_search failed: {exc}`。入口不读 `enabled`，不取 `current_egress_guard()`，不调 `SessionEgressPolicy.check`，不引用知识库工具 | `agenticx/cli/agent_tools.py` 函数 `_tool_web_search` | 9945 至 9968 |
| 分发层把 `web_search` 放进线程池执行，把 `web_fetch` 留在当前任务直接等待；`web_fetch` 因此能看到回合内绑定的守卫上下文变量。检索侧即使在工作线程里也从未读该变量，下节探针证实 | 同上，工具分发处 `asyncio.to_thread(_tool_web_search, ...)` 与 `await _tool_web_fetch(...)` | 14406 至 14411 |
| 路由按配置的 `default_provider` 在六个固定实现间选一个：`bocha`、`tavily`、`serper`、`google`、`bing` 各读自己的 API 密钥配置，其余（含未知值）走 DuckDuckGo HTML。主通道结果为空且主通道不是 DuckDuckGo 时，无条件回退 DuckDuckGo HTML。空查询返回空列表且不调任何通道。`enabled` 标志在本函数里从未被读 | `agenticx/studio/web_search/service.py` 类 `WebSearchService` 方法 `search`、`from_config`、`format_results` | 30 至 84 |
| 六个通道的主机全部写死在实现里，没有配置项可改主机：DuckDuckGo HTML 是 `html.duckduckgo.com`、Lite 回退是 `lite.duckduckgo.com`；其余依次是 `api.bochaai.com`、`api.tavily.com`、`google.serper.dev`、`www.googleapis.com`、`api.bing.microsoft.com`。同步 `httpx.Client` 不带事件钩子、不带守卫；单通道异常被各自吞成空列表，HTML 通道异常或挑战页再回退 Lite | `agenticx/studio/web_search/providers.py` 函数 `search_duckduckgo_lite`、`search_duckduckgo_html`、`search_bocha`、`search_tavily`、`search_serper`、`search_google_cse`、`search_bing` | 79 至 305（各通道建连行：84、120、163、198、231、259、285） |
| 配置只解析 `enabled`、`default_provider`、条数、摘要长度和各通道密钥字典；未知通道名收敛为 `duckduckgo`；`enabled` 默认真。`enabled` 为假时只有工具可见列表被剥掉（见下行），服务与工具入口都不读它 | `agenticx/studio/web_search/contracts.py` 类 `WebSearchRuntimeConfig` 方法 `from_merged_yaml`；`agenticx/cli/config_manager.py` 的 `web_search` 配置段 | contracts.py 29 至 58；config_manager.py 215、423 至 470 |
| 守卫本身存在且对抓取生效：`check` 在名单非空时按主机判断并记 `blocked`，`to_guard` 把它装进 `EgressGuard`，`bind_egress_guard` 用上下文变量保存；`_fetch_http_bytes` 每个请求先 `guard.check`。托管宿主在回合里绑定、结束时解除。检索目录 `agenticx/studio/web_search/` 全文检索 `egress`、`bind_egress`、`SessionEgressPolicy` 均无命中 | `agenticx/managed/egress_policy.py` 类 `SessionEgressPolicy`；`agenticx/runtime/session_boundary.py` 类 `EgressGuard`；`agenticx/cli/agent_tools.py` 函数 `_fetch_http_bytes`；`agenticx/managed/host/actor.py` 绑定与解除；`agenticx/managed/credential_extension.py` 函数 `_allow_domains`、钩子 `_RedactAndReportHook.after_tool_call` | egress_policy.py 34 至 100；session_boundary.py 95 至 120；agent_tools.py 10066 至 10098；actor.py 626 至 627、682 至 683；credential_extension.py 43 至 52、165 至 169 |
| 权限门是唯一已存在的检索准入控制：清单里 `web_search` 被禁用（`enabled: False`）时编译期就不生成条目，运行时判为 `deny`、`unlisted`；企业策略点名拒绝时判为 `deny`、`enterprise` 并优先于清单允许；清单显式 `always_allow` 时判为 `allow`、`manifest`。托管内置工具全集含 `web_search` | `agenticx/managed/spec.py` 常量 `MANAGED_BUILTIN_TOOLS`、函数 `_compile_tools`；`agenticx/managed/permissions.py` 类 `PermissionEngine` 方法 `evaluate`；`agenticx/managed/host/actor.py` 的权限钩子接线（`ManagedPermissionHook`） | spec.py 20 至 24、197 至 199；permissions.py 79 至 130；actor.py 全文检索 `ManagedPermissionHook` |
| `enabled` 为假时，从模型可见工具列表剥掉 `web_search` 的逻辑有两份：Studio 主入口与群聊路由器各一份，都只影响列表与提示词，不影响已进入分发的直接调用 | `agenticx/studio/server.py` 函数 `_strip_disabled_web_search_tools`；`agenticx/runtime/group_router.py` 同名函数 | server.py 2756 至 2768；group_router.py 614 至 633 |
| 本地知识库是独立工具，有独立分发与停用短路；检索入口与服务文件全文没有引用它。失败时模型只能靠下一回合自己决定是否改调本地工具，代码没有自动兜底 | `agenticx/cli/agent_tools.py` 函数 `_tool_knowledge_search` 及其分发；`_tool_web_search` 与 `agenticx/studio/web_search/` 全目录检索 `knowledge` 无命中 | agent_tools.py 9804 起、14400 至 14401；9945 至 9968 |
| 现有测试只有权限矩阵那一行钉了 `web_search` 未列入时的三元组，以及引用排队测试；`tests/` 全文检索 `WebSearchService`、`search_duckduckgo_html`、`search_bocha` 没有直接命中用例。权限矩阵用的清单本身就把 `web_search` 写成禁用 | `tests/managed/test_permissions.py` 函数 `test_evaluate_matrix`；`tests/test_smoke_search_references.py` 函数 `test_queue_web_search_batch_and_payload` | test_permissions.py 44 至 88；test_smoke_search_references.py 139 至 143 |
| 起草时在 02-sandbox 的一次性进程里调用了现有 `_tool_web_search`、`WebSearchService` 与 `PermissionEngine`，通道替换只活在该进程，没有改仓库文件，进程退出后工作区仍干净。绑定名单 `("unrelated.example",)` 的计数守卫后调 `_tool_web_search({"query": "hello"})`：结果为格式化命中 `1. ED039-HIT` 三行；通道被调用一次；计数守卫的 `check` 调用次数为 0；`policy.blocked` 为空。空查询结果为 `ERROR: web_search requires a non-empty query` 且通道零调用。`bocha` 主通道返回空时回退 DuckDuckGo 并返回同一命中。DuckDuckGo 通道抛 `RuntimeError("boom")` 时工具结果为 `ERROR: web_search failed: boom`。权限三例依次为：禁用清单 `deny/unlisted/always_ask`（理由 `tool "web_search" is not enabled for this agent`）、显式允许 `allow/manifest/always_allow`、企业拒绝 `deny/enterprise/always_ask`（干扰项互不影响） | 同上现有函数，进程内观测 | 见左列函数 |
| 专项文件默认不被收集：`python_files` 只有 `test_*.py`。显式路径加上 `--import-mode=importlib` 可以收集 `*.check.py`。解释器要求 `>=3.10` | `pyproject.toml` 字段 `requires-python` 与 `[tool.pytest.ini_options]` | 15、303 至 308 |

结论：检索的准入只有权限门，通道只有按配置名选的固定主机，主机名单对检索不生效，失败不自动转本地知识。本条只新增离线合成测试把这四件事钉死（其中第三件是把缺口钉成可见的回归信号：将来真接守卫时这条测试会变红，提醒接线者先改本条的决策记录），生产代码保持不动。清单项业务句子里的后两段——未允许通道提示阻断、阻断后改用本地知识——在代码里不存在，记 blocked 等待单独决策。本条禁止发明检索防火墙：给 `providers.py` 的同步客户端加守卫钩子、按 `egress_allow_domains` 选通道、自动改调知识库，都属新增生产行为，不在本条。

## 3. In scope / Out of scope

### In scope

- 在 02-sandbox 仓库根新增 `tests/ed039_search_egress.check.py`。它用内存替身替换通道函数，用清单编译加权限引擎测准入，用计数守卫测守卫是否被消费，用现有 `_RedactAndReportHook` 测事件（见 5.1）。
- 钉死四组现状：权限禁用拒绝、企业拒绝优先、显式允许放行；默认 DuckDuckGo 路由、付费主通道为空回退 DuckDuckGo、空查询零调用、`enabled` 为假仍可直调；绑定无关名单的守卫后检索照常返回且零检查零事件；通道抛错返回可见 `ERROR` 且不调本地工具。
- 交付记录把离线钉死、主机管控缺口和清单项分开写：离线命令通过只更新 `offline_pin`；`host_control`、`target_capture` 保持 `blocked`，`sheet` 保持 `yellow`（见第 4 节）。

### Out of scope

- 把 `SessionEgressPolicy.check` 或 `current_egress_guard()` 接进 `providers.py`、`WebSearchService` 或 `_tool_web_search`。跨线程上下文传递、同步客户端钩子位置、重定向与回退通道是否逐跳检查，都需单独设计与决策（见第 4 节 blocked 理由与第 3 节末决策清单）。
- 新增通道配置、主机可配化、按 `egress_allow_domains` 过滤或改写通道选择、新的错误码或新的事件类型。`WebSearchService.search`、`providers.*`、`_tool_web_search`、分发层的现有行为都不改。
- 失败或阻断后自动改调 `knowledge_search`，或任何本地兜底编排。提示词层引导模型改调本地工具也不在本条改。
- 空名单改为默认拒绝。威胁模型第 49 行与 `check` 的现状是空名单不额外限制；`02-review.md` 第 5 行也禁止把未配置名单当成已经超出策略。
- 命令的域名选择性放行（ED-037，只在 ED-037/103 下按候选处理）、MCP 主机拦截（ED-040）、浏览器出网（ED-041）、管理员下发与版本回滚（ED-103）、权限矩阵冲突从严（ED-045）、权限即时生效（ED-046）。
- 两份 `_strip_disabled_web_search_tools`（`server.py` 与 `group_router.py`）的去重或修改，及 `enabled` 剥离的端到端可见性测试。本条只钉服务层不读 `enabled` 这一段事实。
- 真实检索调用、真实 API 密钥、真实 DNS、目标机留痕。替身通道在进程内替换，不出网。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。02-sandbox 里已有的 `tests/ed037_command_egress.check.py`、`tests/ed038_file_egress.check.py`、`tests/managed/ed040_connector_status.check.py` 不读其内容、不改、不计入本条证据。

待单独决策的余项（决策前这些项保持 blocked）：

1. 检索主机的权威名单用云端环境的 `egress_allow_domains`（会话维度，经守卫下发），还是用本地 `web_search` 配置的通道选择（用户维度），或两者相交？个人模式下守卫恒为未绑定，届时语义如何写？
2. 同步通道客户端逐跳检查的落点（请求钩子、发请求前一次性检查、或服务层按通道主机预检），以及 DuckDuckGo HTML→Lite、付费通道→DuckDuckGo 两级回退是否都受同一名单约束。
3. 阻断时的可见文案与本地兜底形态：直接返回错误字符串让模型自行改调 `knowledge_search`，还是工具内自动降级？本地库未启用时再往下是什么结果？
4. `enabled` 为假时直调仍可达这一现状是否接受为预期，或应收进工具入口；此项与上三项无关，可独立先行决策。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。目标机实检仍缺，所以不产出 `task.json` 或 `environment.json`。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-039`。`plan` 为 `2026-12-16-ed-039-search-egress`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「检索出网管控」，不是离线命令本身。本条这项保持 `blocked`。完成判定退出码为 0、输出为 9 通过且无跳过、第 9 节以外没有生产改动时，仍不得把 `status` 写成 `passed`。解释器、pytest 或收集失败同样是 `blocked`。断言不符是 `failed`。
- `reason` 固定四段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`host_control=blocked`；`target_capture=blocked`；`sheet=yellow`。后三段在本条永远是这三个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`、把 `host_control` 写成非 `blocked`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由离线测试划掉，原因有四条：

1. 表内验收要的是运行态留痕：已允许通道返回结果，未允许通道提示阻断后改用本地知识。本条用替身通道复现同一函数，没有目标机会话；且探针已证实守卫对检索零检查、失败不转本地知识，业务句子后两段在代码里不存在。
2. 主规划第 3.2 节禁止以替身冒充实测。
3. `02-review.md` 第 1 行写明 02.md 里的线索尚未实际验收。新的合成测试仍是线索。
4. 本条明确把主机级管控和目标机实检留在 blocked。名单来源、接线落点、兜底形态和实检协议都不在本条里定（见第 3 节决策清单）。

本条沿用的既有字符串，不新造同义名：

- 权限禁用理由：`tool "web_search" is not enabled for this agent`
- 权限企业拒绝理由：`denied by enterprise policy "web_search"`
- 权限显式允许理由：`manifest policy always_allow`
- 空查询错误：`ERROR: web_search requires a non-empty query`
- 通道失败错误：`ERROR: web_search failed: boom`（`boom` 为替身异常消息）
- 无结果文本：`No search results found.`
- 成功正文标记：`ED039-HIT`
- 通道名：`duckduckgo`、`bocha`

## 5. 改动清单

### 5.1 新增离线合成测试（预期零生产改动）

- 位置：只在 02-sandbox 仓库根新建 `tests/ed039_search_egress.check.py`。不放进 `tests/managed/`，避免收集时执行该目录的 `conftest.py`。文件名不是 `test_*.py`，默认套件不会收它。07-integration 不新增这个测试文件。文件头模块说明写明要钉的现状，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件。权限、路由、空查询、守卫不消费、失败不兜底没有放在同一条 ED-039 用例里；权限矩阵那一行保持原样。
- 改之后：写入下面这个文件。期望值全部是独立字面量（起草探针的实测输出）。测试用 `monkeypatch` 把通道函数换成内存替身，把 `_tool_web_search` 内部的 `WebSearchService.from_config` 换成固定 DuckDuckGo 的服务，与用户本机 `~/.agenticx/config.yaml` 的通道配置无关；不构造云端环境，不启动托管宿主，不发真实请求。

断言不符时停工并回报。禁止为了让断言变绿去改 `agenticx/studio/web_search/`、`agenticx/cli/agent_tools.py` 的 `_tool_web_search` 与分发处、`agenticx/managed/egress_policy.py`、`agenticx/managed/permissions.py`、`agenticx/runtime/session_boundary.py`。禁止把文件改名为 `test_*.py`，禁止改 `pyproject.toml` 的 `python_files`。

```python
#!/usr/bin/env python3
"""ED-039 web_search: permission gate, fixed routing, guard never consulted.

Author: Damon Li
"""

from __future__ import annotations

from typing import Any, Callable

import pytest

from agenticx.cli import agent_tools
from agenticx.managed.credential_extension import _RedactAndReportHook
from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.permissions import PermissionEngine
from agenticx.managed.redaction import SecretRedactor
from agenticx.managed.spec import compile_spec
from agenticx.runtime.enterprise_agent_policy import EnterpriseAgentPolicy
from agenticx.runtime.session_boundary import (
    EgressGuard,
    bind_egress_guard,
    unbind_egress_guard,
)
from agenticx.studio.web_search import providers
from agenticx.studio.web_search.contracts import (
    WebSearchResult,
    WebSearchRuntimeConfig,
)
from agenticx.studio.web_search.service import WebSearchService

_HIT = WebSearchResult(
    title="ED039-HIT",
    url="https://allowed.example/x",
    snippet="ED039-SNIP",
)
_HIT_TEXT = "1. ED039-HIT\n   URL: https://allowed.example/x\n   摘要: ED039-SNIP"
_DDG_CALL = ("hello", 5, 600)


def _spec(config: dict[str, Any]):
    return compile_spec(
        "agent-1",
        1,
        {
            "schema": "agx.agent/v1",
            "model": "fake/scripted",
            "tools": [{"type": "agx_builtin", "configs": [config]}],
        },
    )


class _Sink:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    async def append(self, events: list[dict[str, Any]]) -> None:
        self.rows.extend(events)


def _install_ddg(
    monkeypatch: pytest.MonkeyPatch, calls: list[tuple[str, int, int]]
) -> None:
    def fake(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        calls.append((query, max_results, snippet_chars))
        return [_HIT]

    monkeypatch.setattr(providers, "search_duckduckgo_html", fake)


def _install_fixed_service(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(
        WebSearchService,
        "from_config",
        staticmethod(
            lambda raw=None: WebSearchService(
                WebSearchRuntimeConfig(default_provider="duckduckgo")
            )
        ),
    )


def test_permission_disabled_web_search_is_denied_unlisted() -> None:
    decision = PermissionEngine(
        _spec({"name": "web_search", "enabled": False})
    ).evaluate("web_search", {})
    assert (decision.decision, decision.source, decision.evaluated_policy) == (
        "deny",
        "unlisted",
        "always_ask",
    )
    assert decision.reason == 'tool "web_search" is not enabled for this agent'


def test_permission_allowed_web_search_is_allowed_manifest() -> None:
    decision = PermissionEngine(
        _spec({"name": "web_search", "policy": "always_allow"})
    ).evaluate("web_search", {})
    assert (decision.decision, decision.source, decision.evaluated_policy) == (
        "allow",
        "manifest",
        "always_allow",
    )
    assert decision.reason == "manifest policy always_allow"


def test_permission_enterprise_deny_beats_manifest_allow() -> None:
    engine = PermissionEngine(
        _spec({"name": "web_search", "policy": "always_allow"}),
        EnterpriseAgentPolicy(denied=("web_search",)),
    )
    decision = engine.evaluate("web_search", {})
    assert (decision.decision, decision.source, decision.evaluated_policy) == (
        "deny",
        "enterprise",
        "always_ask",
    )
    assert decision.reason == 'denied by enterprise policy "web_search"'


def test_default_duckduckgo_calls_html_provider(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="duckduckgo", max_results=5, fetch_snippet_chars=600
        )
    )
    assert svc.search("hello") == [_HIT]
    assert calls == [_DDG_CALL]


def test_paid_primary_empty_falls_back_to_duckduckgo(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    bocha_calls: list[tuple[str, str, int, int]] = []

    def fake_bocha(
        api_key: str, query: str, max_results: int, snippet_chars: int
    ) -> list[WebSearchResult]:
        bocha_calls.append((api_key, query, max_results, snippet_chars))
        return []

    monkeypatch.setattr(providers, "search_bocha", fake_bocha)
    ddg_calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, ddg_calls)
    svc = WebSearchService(
        WebSearchRuntimeConfig(
            default_provider="bocha", providers={"bocha": {"api_key": "k"}}
        )
    )
    assert svc.search("hello") == [_HIT]
    assert bocha_calls == [("k", "hello", 5, 600)]
    assert ddg_calls == [_DDG_CALL]


def test_empty_query_never_calls_provider(monkeypatch: pytest.MonkeyPatch) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    svc = WebSearchService(WebSearchRuntimeConfig())
    assert svc.search("  ") == []
    assert WebSearchService.format_results([]) == "No search results found."
    assert (
        agent_tools._tool_web_search({"query": "  "})
        == "ERROR: web_search requires a non-empty query"
    )
    assert calls == []


def test_disabled_config_flag_does_not_stop_direct_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    svc = WebSearchService(
        WebSearchRuntimeConfig(enabled=False, default_provider="duckduckgo")
    )
    assert svc.search("hello") == [_HIT]
    assert calls == [_DDG_CALL]


async def test_bound_egress_guard_is_never_consulted_by_web_search(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    calls: list[tuple[str, int, int]] = []
    _install_ddg(monkeypatch, calls)
    _install_fixed_service(monkeypatch)
    policy = SessionEgressPolicy(
        allow_domains=("unrelated.example",),
        bundle=CredentialBundle(),
        placeholders={},
    )
    checked: list[str] = []

    def check(url: str) -> str | None:
        checked.append(url)
        return policy.check(url)

    guard = EgressGuard(
        check=check, rewrite_url=policy.rewrite_url, headers_for=policy.headers_for
    )
    token = bind_egress_guard(guard)
    try:
        result = agent_tools._tool_web_search({"query": "hello"}, session=None)
    finally:
        unbind_egress_guard(token)
    assert result == _HIT_TEXT
    assert calls == [_DDG_CALL]
    assert checked == []
    assert policy.blocked == []
    sink = _Sink()
    hook = _RedactAndReportHook(sink, policy, SecretRedactor({}))
    assert await hook.after_tool_call("web_search", result, None) == result
    assert sink.rows == []


def test_provider_failure_returns_error_without_local_fallback(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    def boom(query: str, max_results: int, snippet_chars: int) -> list[WebSearchResult]:
        del query, max_results, snippet_chars
        raise RuntimeError("boom")

    monkeypatch.setattr(providers, "search_duckduckgo_html", boom)
    _install_fixed_service(monkeypatch)
    knowledge_calls: list[dict[str, Any]] = []

    def fake_knowledge(
        arguments: dict[str, Any], session: Any = None
    ) -> str:
        del session
        knowledge_calls.append(arguments)
        return "{}"

    monkeypatch.setattr(agent_tools, "_tool_knowledge_search", fake_knowledge)
    result = agent_tools._tool_web_search({"query": "hello"}, session=None)
    assert result == "ERROR: web_search failed: boom"
    assert knowledge_calls == []
```

### 5.2 生产路径保持原样（零生产改动）

- 位置：不修改 `agenticx/studio/web_search/service.py` 的 `search`，不修改 `agenticx/studio/web_search/providers.py` 的任一通道函数，不修改 `agenticx/cli/agent_tools.py` 的 `_tool_web_search` 与其分发处。
- 改之前：准入只看权限门，通道按配置名在固定主机间选，守卫不被检索消费，失败只返回错误字符串。
- 改之后：仍是这样。本条不给同步客户端加钩子，不读 `enabled` 拦截直调，不加自动兜底。若实施时发现断言与现状不符，按 5.1 节停工回报，不现场发明接线方案。

## 6. FR / NFR / AC

- **FR-1**：WHEN 清单把 `web_search` 禁用，THEN `PermissionEngine.evaluate("web_search", {})` 为 `deny/unlisted/always_ask` 且理由为 `tool "web_search" is not enabled for this agent`；WHEN 清单显式 `always_allow`，THEN 为 `allow/manifest/always_allow`；WHEN 企业策略拒绝 `web_search` 且清单允许，THEN 为 `deny/enterprise/always_ask` 且理由为 `denied by enterprise policy "web_search"`。
  - AC-1.1：`tests/ed039_search_egress.check.py::test_permission_disabled_web_search_is_denied_unlisted` 断言三元组与理由字面量。
  - AC-1.2：`tests/ed039_search_egress.check.py::test_permission_allowed_web_search_is_allowed_manifest` 断言三元组与理由字面量。
  - AC-1.3：`tests/ed039_search_egress.check.py::test_permission_enterprise_deny_beats_manifest_allow` 断言企业拒绝覆盖清单允许。
- **FR-2**：WHEN 服务配置为默认 DuckDuckGo 且查询非空，THEN 只调用 HTML 通道一次并返回其命中；WHEN 主通道为 bocha 且返回空，THEN 回退 DuckDuckGo HTML 并返回其命中；WHEN 查询为空，THEN 服务返回空列表、格式化为空结果文本、工具返回空查询错误，且通道零调用；WHEN 配置 `enabled` 为假，THEN 服务层直调仍调用通道并返回命中。
  - AC-2.1：`tests/ed039_search_egress.check.py::test_default_duckduckgo_calls_html_provider` 断言通道调用参数为 `("hello", 5, 600)` 与返回命中。
  - AC-2.2：`tests/ed039_search_egress.check.py::test_paid_primary_empty_falls_back_to_duckduckgo` 断言 bocha 调用参数、回退调用参数与返回命中。
  - AC-2.3：`tests/ed039_search_egress.check.py::test_empty_query_never_calls_provider` 断言三处空结果与通道零调用。
  - AC-2.4：`tests/ed039_search_egress.check.py::test_disabled_config_flag_does_not_stop_direct_search` 断言 `enabled=False` 时仍命中。
- **FR-3**：WHEN 名单为 `("unrelated.example",)` 的计数守卫已绑定且检索通道为 DuckDuckGo HTML 替身，THEN `_tool_web_search` 返回格式化命中原文，通道调用一次，守卫 `check` 调用次数为 0，`policy.blocked` 为空，现有钩子对该结果追加零条事件。该条钉的是缺口现状：守卫接线落地时本条必须先红、再依法改本条，不得静默放宽断言。
  - AC-3.1：`tests/ed039_search_egress.check.py::test_bound_egress_guard_is_never_consulted_by_web_search` 断言结果全文、计数守卫零调用、空 `blocked`、零事件。
- **FR-4**：WHEN DuckDuckGo 通道替身抛 `RuntimeError("boom")`，THEN 工具结果等于 `ERROR: web_search failed: boom`，且 `_tool_knowledge_search` 替身零调用。
  - AC-4.1：`tests/ed039_search_egress.check.py::test_provider_failure_returns_error_without_local_fallback` 断言错误全文与本地工具零调用。
- **NFR-1**：全程离线合成。不跳过、不预期失败、不连网、不启动托管宿主、不读用户本机检索配置决定路由（`from_config` 已被替身替换）、不把抓取或 MCP 的守卫证据写成检索通过。
  - AC-NFR1.1：在 02-sandbox 根目录执行 `rg -n "pytest.skip|xfail|socket|create_ma_app|urllib" tests/ed039_search_egress.check.py`，退出码为 1。完成判定命令的输出含 `9 passed`，且不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节那一个新文件，并且该文件只加在 02-sandbox。生产模块、既有权限与引用测试、ED-037/038/040 的测试文件保持不动。
  - AC-NFR2.1：在 02-sandbox 执行 `git diff --name-only` 与 `git status --short`，产品改动只有 `tests/ed039_search_egress.check.py`，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 02-sandbox 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及 pytest。不需要网络、模型凭据、检索通道密钥、Docker 或目标机。不要在 07-integration 里创建这个测试文件。

```bash
python3.12 -m pytest tests/ed039_search_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest.skip|xfail|socket|create_ma_app|urllib" tests/ed039_search_egress.check.py
```

第一条期望退出码 0，输出含 `9 passed`，不含 `skipped`。第二条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed039_search_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 02-sandbox 仓库根目录执行。退出码为 0、输出为 9 通过且无跳过，表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的其余三段必须仍是 `host_control=blocked;target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「检索出网管控」可以划掉。收集到的用例不是 9 个，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按 5.1 节停工，不改生产代码。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 02-sandbox 的 `tests/ed039_search_egress.check.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 02-sandbox，路径相对该仓库根：

```text
tests/ed039_search_egress.check.py
```

- 不得碰的文件或函数：`agenticx/studio/web_search/service.py` 的 `search`、`from_config`、`format_results`；`agenticx/studio/web_search/providers.py` 的全部通道函数；`agenticx/studio/web_search/contracts.py` 的 `from_merged_yaml`；`agenticx/cli/agent_tools.py` 的 `_tool_web_search`、`_tool_knowledge_search` 及其分发处；`agenticx/managed/egress_policy.py` 的 `check`、`to_guard`；`agenticx/managed/permissions.py` 的 `evaluate`；`agenticx/runtime/session_boundary.py` 的 `EgressGuard`、`bind_egress_guard`；`agenticx/managed/credential_extension.py` 的 `_RedactAndReportHook`、`_allow_domains`；`agenticx/managed/host/actor.py`；`agenticx/studio/server.py` 与 `agenticx/runtime/group_router.py` 的 `_strip_disabled_web_search_tools`；`tests/managed/test_permissions.py`；`tests/test_smoke_search_references.py`；`tests/test_agent_tools_egress_guard.py`；`tests/managed/test_egress_policy.py`；`tests/ed037_command_egress.check.py`；`tests/ed038_file_egress.check.py`；`tests/managed/ed040_connector_status.check.py`；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
