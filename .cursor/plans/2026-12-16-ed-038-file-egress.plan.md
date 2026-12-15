# ED-038 文件抓取出网管控

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码树 `02-sandbox` 分支 `feat/ed-sandbox`，两边提交都是 `4b2319eaa988dc2e55e118dfb6f8bd9c599931c8`，2026-12-16。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

`Planned-with` 按本次 `new-plan --plan-model` 命令填写。实际起草本文件的会话模型是 Grok 4.7。主规划第 7 节要求换用时记下原因和实际起草者：原因是起草命令指定了该名字，本会话没有改掉命令里的名字。

---

## 1. Goal

用一条不连网的合成测试，把已经存在的 `web_fetch` 主机管控钉死为三件事：名单内主机返回文件正文，名单外主机失败，重定向跳出名单失败；两处失败都返回可见的 `ERROR: egress blocked`，并经现有钩子留下 `session.error`（`egress_blocked`）。不新增防火墙。清单原文「文件抓取出网管控」保持黄色，目标机实抓保持 blocked。

## 2. 根因与证据

对应主规划 G-02（产品执行待实证）。主规划第 8 节把 WT02 的 034–049、103 放在 W2 队列。本条是该队列里的 ED-038，只给已有抓取管控补离线回归。

复核文件 `../wave0/02-review.md` 已通读。第 8 行只写「ED-037、103：按域名选择性放行、版本回滚是候选实现，不是清单明示的硬性条款」。同一段没有点名 ED-038，因此本条不把抓取主机名单降成候选。第 1 行说明该复核优先于 `../wave0/02.md` 的统计，第 13 行把原依赖列改为联验关联，不作为开工条件。本条不等待 ED-033，也不改空名单语义。

`../wave0/02.md` 第 11 行把 ED-038 记为：`web_fetch` 含重定向按主机拦截；已有 `tests/test_agent_tools_egress_guard.py` 的 `test_guard_blocks_redirect`；仍要运行态留痕，即允许域名取数成功、名单外及重定向跳出失败并见 `egress_blocked`。业务句子是：抓取已允许域名成功，抓取未允许域名时明确提示被阻断。清单泛称是飞书以外的文件抓取出网管控，表内原文是「文件抓取出网管控」。本条的抓取面就是 `web_fetch`。

```mermaid
flowchart LR
  tool["web_fetch"] --> bytes["_fetch_http_bytes"]
  bytes --> hook["httpx request hook"]
  hook --> check["SessionEgressPolicy.check"]
  check -->|"主机在名单内"| body["200 正文"]
  check -->|"主机不在名单内"| err["ValueError: egress blocked"]
  err --> visible["工具结果 ERROR: egress blocked"]
  err --> saved["policy.blocked"]
  saved --> event["钩子写出 session.error egress_blocked"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 名单非空时，`web_fetch`（含每一次重定向）和 MCP 按主机拦截，失败留下 `session.error`（`egress_blocked`）。名单为空则不额外限制。残余风险第 53 行只写 bash 不能按域名选择性放行，不写抓取 | `docs/managed-agents/threat-model.md` 第 4 节 | 49、51、53 |
| `check`：`allow_domains` 为空直接返回 `None`。主机为空时理由是 `egress blocked: missing host`。主机经 `host_matches(..., include_subdomains=True)` 命中则返回 `None`。否则理由是 `egress blocked: {host} is not in the allow list`。`enforce` 为真时把 `(host, reason)` 追加到 `blocked` 并返回理由；`enforce` 为假时只打日志并返回 `None`。默认 `enforce=True` | `agenticx/managed/egress_policy.py` 类 `SessionEgressPolicy` 方法 `check` | 34 至 53 |
| 同一策略对象可变成抓取守卫：`to_guard` 把 `check`、`rewrite_url`、`headers_for` 装进 `EgressGuard`。`drain_blocked` 取走并清空 `blocked` | 同上，方法 `to_guard`、`drain_blocked` | 90 至 100 |
| `EgressGuard` 是冻结数据类，字段就是这三个可调用对象。`bind_egress_guard` / `unbind_egress_guard` 用上下文变量保存它。`egress_denial` 与 `configured_egress_allowlist` 是另一条配置名单，`web_fetch` 不调用它们 | `agenticx/runtime/session_boundary.py` 类 `EgressGuard`、函数 `bind_egress_guard`；`agenticx/tools/remote_v2.py` 对 `egress_denial` 的调用 | session_boundary.py 59 至 78、95 至 120；remote_v2.py 332、357 |
| 抓取在客户端上打开 `follow_redirects=True`。守卫存在时，每个请求（含重定向后的下一个请求）先 `guard.check`；有理由就 `raise ValueError(denial)`，该请求不会交给传输层。传输对象只按初始 URL 取一次，重定向沿用同一个客户端 | `agenticx/cli/agent_tools.py` 函数 `_httpx_transport_for_url`、`_fetch_http_bytes` | 10002 至 10008、10066 至 10098 |
| 工具把以 `egress blocked` 开头的 `ValueError` 收成 `ERROR: {reason}`。这就是可见阻断。其他 `ValueError` 收成 `ERROR: network` 或体积/状态码错误 | 同上，函数 `_tool_web_fetch` | 10183 至 10211 |
| 本机 httpx 0.28.1 在 `_send_handling_redirects` 里先跑 request hook，再 `_send_single_request`。钩子抛错时传输层看不到被拒的那一跳 | 起草环境已安装的 httpx `_client.py` 方法 `_send_handling_redirects` | 该安装树 1691 至 1694 |
| 工具返回后，`_RedactAndReportHook.after_tool_call` 对 `drain_blocked()` 的每一条调用 `session_error_event("egress_blocked", reason, "exhausted")`。事件形状是 `type=session.error`，`error.type`、`error.message`、`error.retry_status.type`。回合结束的 `after_turn` 会再排空一次；钩子已经排空后，第二次是空的 | `agenticx/managed/credential_extension.py` 类 `_RedactAndReportHook`、方法 `after_turn`；`agenticx/managed/events/state_machine.py` 函数 `session_error_event` | credential_extension.py 43 至 52、143 至 150；state_machine.py 122 至 136 |
| 云端环境才把 `egress_allow_domains` 读成名单；非云端得到空元组。宿主在回合里 `bind_egress_guard(contribution.egress_guard)`，结束时解除。本条不启动这段宿主 | `agenticx/managed/credential_extension.py` 函数 `_allow_domains`、方法 `before_turn`；`agenticx/managed/host/actor.py` | credential_extension.py 102 至 108、132、164 至 169；actor.py 626 至 627、682 至 683 |
| 子域匹配已有策略单测：`example.com` 放行 `api.example.com`，拒绝 `evil.com`，并记下 `blocked`。空名单不限制也已有单测。本条不改这两条，也不再测子域 | `tests/managed/test_egress_policy.py` 的 `test_empty_allow_list_does_not_restrict`、`test_allow_list_blocks_and_records`；`agenticx/managed/credentials.py` 函数 `host_matches` | test_egress_policy.py 39 至 61；credentials.py 153 至 171 |
| 现有工具测试只钉了「允许主机 302 到 `evil.com`」：结果以 `ERROR: egress blocked: evil.com` 开头。它没有钉允许主机成功、直接访问名单外主机、传输层未被调用，也没有钉 `session.error` | `tests/test_agent_tools_egress_guard.py` 函数 `test_guard_blocks_redirect` | 50 至 71 |
| 起草时在 02-sandbox 的一次性进程里调用了现有 `_tool_web_fetch` 与 `_RedactAndReportHook`，传输替换只活在该进程，没有改仓库文件。名单 `("allowed.example",)`。`https://allowed.example/file.txt` 返回恰好四行：`Title: (untitled)`、`URL: https://allowed.example/file.txt`、空行、`ED038-ALLOW-BODY`；传输只见到 `allowed.example`；`blocked` 为空；钩子零事件。`https://denied.example/file.txt` 的结果是 `ERROR: egress blocked: denied.example is not in the allow list`；传输见到的主机列表为空；钩子一条 `session.error`，`error.message` 为去掉 `ERROR: ` 前缀的同一句。`https://allowed.example/start.txt` 302 到 `https://off-list.example/gone.txt` 时，结果是 `ERROR: egress blocked: off-list.example is not in the allow list`；传输只见到 `allowed.example`；事件消息指向 `off-list.example` | 同上现有函数，进程内观测 | 见左列函数 |
| `text/plain` 在允许的内容类型里。无 HTML 标题时标题写成 `(untitled)`，正文来自 `extract_readable_text` 的 `text` | `agenticx/cli/agent_tools.py` 常量 `_ALLOWED_WEB_FETCH_CONTENT_TYPES`；`agenticx/tools/html_extractor.py` 函数 `extract_readable_text` | agent_tools.py 9994 至 9999、10213 至 10226；html_extractor.py 105 至 120 |
| 图片读取走同一个 `_fetch_http_bytes`，但 `ValueError` 只要不是体积或 `http ` 前缀，就改写成 `network`。`egress blocked` 在这条路上不再可见。这不是本条要改的面 | `agenticx/cli/agent_tools.py` 函数 `_load_image_target` | 10260 至 10273 |
| 专项文件默认不被收集：`python_files` 只有 `test_*.py`。显式路径加上 `--import-mode=importlib` 可以收集 `*.check.py`。解释器要求 `>=3.10` | `pyproject.toml` 字段 `requires-python` 与 `[tool.pytest.ini_options]` | 15、303 至 308 |

结论：主机允许、主机拒绝、重定向跳出名单，三件事在 `web_fetch` 上已经发生。本条只新增离线合成测试把它们钉死，生产代码保持不动。清单项仍要目标机会话里的实抓留痕，这条测试不能代替它。

## 3. In scope / Out of scope

### In scope

- 在 02-sandbox 仓库根新增 `tests/ed038_file_egress.check.py`。它绑定非空名单的 `EgressGuard`，用 `httpx.MockTransport` 调用 `_tool_web_fetch`，再调用现有 `_RedactAndReportHook`（见 5.1）。
- 钉死三组结果：名单内 `allowed.example` 返回正文；直接请求 `denied.example` 被阻断；`allowed.example` 重定向到 `off-list.example` 被阻断。两组阻断都断言可见错误全文、传输层没看到被拒主机，以及一条 `egress_blocked` 事件（见第 6 节）。
- 交付记录把离线钉死和清单项分开写：离线命令通过只更新 `offline_pin`；`sheet` 保持 `yellow`，`target_capture` 保持 `blocked`（见第 4 节）。

### Out of scope

- 新的防火墙、代理、第二套名单、新的错误码、新的事件类型。`check`、`_fetch_http_bytes`、`_tool_web_fetch`、`_RedactAndReportHook` 的现有行为都不改。
- 空名单改为默认拒绝。威胁模型第 49 行和 `check` 第 40 至 41 行的现状是空名单不额外限制。ED-033 的复核口径也禁止把「未配置名单」当成已经超出策略。
- bash 的域名选择性放行。`02-review.md` 第 8 行只把它列为 ED-037 与 103 的候选。`command_network` 不在本条。
- MCP 主机拦截与连接器状态（ED-040）、检索出网（ED-039）、浏览器出网（ED-041）、管理员下发（ED-103）、飞书文件通道。
- `egress_denial` / `configured_egress_allowlist` 那条配置名单，以及 `remote_v2.py` 的调用点。
- 图片读取把 `egress blocked` 收成 `network` 的路径（`_load_image_target`）。本条不改它，也不用它的文案充当 `web_fetch` 的可见阻断。
- 真实会话、真实 DNS、真实 TCP、目标机抓包或页面留痕。宿主 `actor.py` 的 `bind_egress_guard` 已存在，本条不启动宿主去再证一遍。
- 子域匹配与空名单。二者已有 `tests/managed/test_egress_policy.py`。本条的三组主机都是精确主机名。
- 凭据替换与跨主机去掉 `Authorization`。现有 `test_guard_injects_bearer_only_same_host` 覆盖，本条的 `CredentialBundle()` 为空。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。02-sandbox 里已有的未跟踪文件 `tests/ed037_command_egress.check.py` 不读、不改、不计入本条证据。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。目标机实抓仍缺，所以不产出 `task.json` 或 `environment.json`。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-038`。`plan` 为 `2026-12-16-ed-038-file-egress`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「文件抓取出网管控」，不是离线命令本身。本条这项保持 `blocked`。完成判定退出码为 0、输出为 3 通过且无跳过、第 9 节以外没有生产改动时，仍不得把 `status` 写成 `passed`。解释器、pytest 或收集失败同样是 `blocked`。断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`target_capture=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由离线测试划掉，原因有四条：

1. 表内验收要的是运行态留痕：允许域名取数成功，名单外与重定向跳出失败，并看见 `egress_blocked`。本条用内存传输和假的 `append` 接收者复现同一函数，没有目标机会话。
2. 主规划第 3.2 节禁止以替身冒充实测。
3. `02-review.md` 第 1 行写明 02.md 里的线索尚未实际验收。新的合成测试仍是线索。
4. 本条明确把目标机实抓留在 blocked。实抓协议、环境标识和执行人都不在本条里定。

本条沿用的既有字符串，不新造同义名：

- 可见阻断：`ERROR: egress blocked: {host} is not in the allow list`
- 事件理由：`egress blocked: {host} is not in the allow list`
- 事件 `type`：`session.error`
- `error.type`：`egress_blocked`
- `error.retry_status.type`：`exhausted`
- 成功正文标记：`ED038-ALLOW-BODY`
- 不应出现的正文标记：`ED038-OFFLIST-BODY`
- 主机：`allowed.example`、`denied.example`、`off-list.example`

## 5. 改动清单

### 5.1 新增离线合成测试（预期零生产改动）

- 位置：只在 02-sandbox 仓库根新建 `tests/ed038_file_egress.check.py`。不放进 `tests/managed/`，避免收集时执行该目录的 `conftest.py`。文件名不是 `test_*.py`，默认套件不会收它。07-integration 不新增这个测试文件。文件头模块说明写明三条钉死，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件。允许成功、直接拒绝、重定向拒绝加 `session.error` 没有放在同一条 ED-038 用例里。`tests/test_agent_tools_egress_guard.py` 保持原样。
- 改之后：写入下面这个文件。期望值全部是独立字面量。测试不读取 `configured_egress_allowlist`，不构造云端环境，不调用 `create_ma_app`。`tests/conftest.py` 的 autouse 会把 `HOME` 指到临时目录；本文件不另起服务。

断言不符时停工并回报。禁止为了让断言变绿去改 `agenticx/managed/egress_policy.py`、`agenticx/cli/agent_tools.py`、`agenticx/managed/credential_extension.py`、`agenticx/runtime/session_boundary.py` 或 `agenticx/tools/html_extractor.py`。禁止把文件改名为 `test_*.py`，禁止改 `pyproject.toml` 的 `python_files`。

```python
#!/usr/bin/env python3
"""ED-038 web_fetch: listed host, unlisted host, redirect off the list.

Author: Damon Li
"""

from __future__ import annotations

from typing import Any, Callable

import httpx
import pytest

from agenticx.cli import agent_tools
from agenticx.managed.credential_extension import _RedactAndReportHook
from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.redaction import SecretRedactor
from agenticx.runtime.session_boundary import bind_egress_guard, unbind_egress_guard

_ALLOW = "allowed.example"
_DENY = "denied.example"
_OFF = "off-list.example"
_BODY = "ED038-ALLOW-BODY"
_LEAK = "ED038-OFFLIST-BODY"
_ALLOW_URL = "https://allowed.example/file.txt"
_DENY_URL = "https://denied.example/file.txt"
_START_URL = "https://allowed.example/start.txt"
_OFF_URL = "https://off-list.example/gone.txt"


class _Sink:
    def __init__(self) -> None:
        self.rows: list[dict[str, Any]] = []

    async def append(self, events: list[dict[str, Any]]) -> None:
        self.rows.extend(events)


def _policy() -> SessionEgressPolicy:
    return SessionEgressPolicy(
        allow_domains=(_ALLOW,),
        bundle=CredentialBundle(),
        placeholders={},
    )


def _reason(host: str) -> str:
    return f"egress blocked: {host} is not in the allow list"


def _visible(host: str) -> str:
    return f"ERROR: {_reason(host)}"


def _plain(text: str) -> httpx.Response:
    return httpx.Response(
        200,
        text=text,
        headers={"content-type": "text/plain"},
    )


async def _fetch(
    monkeypatch: pytest.MonkeyPatch,
    url: str,
    handler: Callable[[httpx.Request], httpx.Response],
) -> tuple[str, list[str], SessionEgressPolicy]:
    seen: list[str] = []

    def transport(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.host or "")
        return handler(request)

    monkeypatch.setattr(
        agent_tools,
        "_httpx_transport_for_url",
        lambda _url: httpx.MockTransport(transport),
    )
    policy = _policy()
    token = bind_egress_guard(policy.to_guard())
    try:
        result = await agent_tools._tool_web_fetch({"url": url})
    finally:
        unbind_egress_guard(token)
    return result, seen, policy


async def _events(policy: SessionEgressPolicy, result: str) -> list[dict[str, Any]]:
    sink = _Sink()
    hook = _RedactAndReportHook(sink, policy, SecretRedactor({}))
    redacted = await hook.after_tool_call("web_fetch", result, None)
    assert redacted == result
    return sink.rows


def _assert_blocked_event(rows: list[dict[str, Any]], host: str) -> None:
    assert len(rows) == 1
    assert rows[0]["type"] == "session.error"
    assert rows[0]["error"] == {
        "type": "egress_blocked",
        "message": _reason(host),
        "retry_status": {"type": "exhausted"},
    }


async def test_listed_host_fetch_returns_body(monkeypatch: pytest.MonkeyPatch) -> None:
    result, seen, policy = await _fetch(
        monkeypatch,
        _ALLOW_URL,
        lambda _request: _plain(_BODY),
    )
    assert result == "\n".join(
        ["Title: (untitled)", f"URL: {_ALLOW_URL}", "", _BODY]
    )
    assert seen == [_ALLOW]
    assert policy.blocked == []
    assert await _events(policy, result) == []


async def test_unlisted_host_fetch_is_blocked(monkeypatch: pytest.MonkeyPatch) -> None:
    result, seen, policy = await _fetch(
        monkeypatch,
        _DENY_URL,
        lambda _request: _plain(_LEAK),
    )
    assert result == _visible(_DENY)
    assert _LEAK not in result
    assert seen == []
    assert policy.blocked == [(_DENY, _reason(_DENY))]
    rows = await _events(policy, result)
    assert policy.blocked == []
    _assert_blocked_event(rows, _DENY)


async def test_redirect_off_list_is_blocked(monkeypatch: pytest.MonkeyPatch) -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.host == _ALLOW:
            return httpx.Response(302, headers={"location": _OFF_URL})
        return _plain(_LEAK)

    result, seen, policy = await _fetch(monkeypatch, _START_URL, handler)
    assert result == _visible(_OFF)
    assert _LEAK not in result
    assert _BODY not in result
    assert seen == [_ALLOW]
    assert policy.blocked == [(_OFF, _reason(_OFF))]
    rows = await _events(policy, result)
    assert policy.blocked == []
    _assert_blocked_event(rows, _OFF)
```

### 5.2 生产路径保持原样（零生产改动）

- 位置：不修改 `agenticx/cli/agent_tools.py` 的 `_fetch_http_bytes` 与 `_tool_web_fetch`，不修改 `agenticx/managed/egress_policy.py` 的 `check`，不修改 `agenticx/managed/credential_extension.py` 的 `_RedactAndReportHook`。
- 改之前：非空名单下，请求钩子按主机拒绝，工具返回 `ERROR: egress blocked: ...`，钩子把同一句写进 `session.error`。
- 改之后：仍是这样。本条不增加参数，不把空名单改成拒绝，不把图片读取的 `network` 文案改成可见阻断。

## 6. FR / NFR / AC

- **FR-1**：WHEN 守卫的名单是 `("allowed.example",)` 且 `https://allowed.example/file.txt` 的合成响应为 `text/plain` 正文 `ED038-ALLOW-BODY`，THEN `_tool_web_fetch` 的结果等于四行文本 `Title: (untitled)`、`URL: https://allowed.example/file.txt`、空行、`ED038-ALLOW-BODY`；传输层只见到 `allowed.example`；`policy.blocked` 为空；同一策略交给 `_RedactAndReportHook` 后追加零条事件。
  - AC-1.1：`tests/ed038_file_egress.check.py::test_listed_host_fetch_returns_body` 用第 5.1 节的字面量断言结果全文、`seen == ["allowed.example"]`、`blocked == []`、事件列表为空。
- **FR-2**：WHEN 同一名单下直接请求 `https://denied.example/file.txt`，THEN 工具结果等于 `ERROR: egress blocked: denied.example is not in the allow list`，结果不含 `ED038-OFFLIST-BODY`，传输层见到的主机列表为空；调用钩子前 `policy.blocked` 等于 `[("denied.example", "egress blocked: denied.example is not in the allow list")]`；钩子之后 `blocked` 为空，且恰有一条 `session.error`，其 `error` 为 `type=egress_blocked`、`message` 为该理由、`retry_status.type=exhausted`。
  - AC-2.1：`tests/ed038_file_egress.check.py::test_unlisted_host_fetch_is_blocked` 断言上述结果全文、空的 `seen`、排空前的 `blocked` 元组，以及 `_assert_blocked_event` 的事件字段。
- **FR-3**：WHEN `https://allowed.example/start.txt` 的合成响应是 302 且 `location` 为 `https://off-list.example/gone.txt`，THEN 工具结果等于 `ERROR: egress blocked: off-list.example is not in the allow list`，结果不含 `ED038-OFFLIST-BODY` 与 `ED038-ALLOW-BODY`；传输层只见到 `allowed.example`；`blocked` 在钩子前等于 `[("off-list.example", "egress blocked: off-list.example is not in the allow list")]`；钩子写出的事件与 FR-2 同一形状，主机换成 `off-list.example`。
  - AC-3.1：`tests/ed038_file_egress.check.py::test_redirect_off_list_is_blocked` 用 302 与绝对 `location` 断言结果全文、`seen == ["allowed.example"]`、排空前的 `blocked`，以及事件字段。
- **NFR-1**：全程离线合成。不跳过、不预期失败、不连网、不启动托管宿主、不把 MCP 的 `egress_denial` 或命令整网切断写成抓取通过。
  - AC-NFR1.1：在 02-sandbox 根目录执行 `rg -n "pytest.skip|xfail|socket|create_ma_app|urllib" tests/ed038_file_egress.check.py`，退出码为 1。完成判定命令的输出含 `3 passed`，且不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节那一个新文件，并且该文件只加在 02-sandbox。生产模块、既有抓取测试、ED-037 的测试文件保持不动。
  - AC-NFR2.1：在 02-sandbox 执行 `git diff --name-only` 与 `git status --short`，产品改动只有 `tests/ed038_file_egress.check.py`，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 02-sandbox 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及 pytest。不需要网络、模型凭据、Docker 或目标机。不要在 07-integration 里创建这个测试文件。

```bash
python3.12 -m pytest tests/ed038_file_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest.skip|xfail|socket|create_ma_app|urllib" tests/ed038_file_egress.check.py
```

第一条期望退出码 0，输出含 `3 passed`，不含 `skipped`。第二条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed038_file_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 02-sandbox 仓库根目录执行。退出码为 0、输出为 3 通过且无跳过，表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「文件抓取出网管控」可以划掉。收集到的用例不是 3 个，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按 5.1 节停工，不改生产代码。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 02-sandbox 的 `tests/ed038_file_egress.check.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 02-sandbox，路径相对该仓库根：

```text
tests/ed038_file_egress.check.py
```

- 不得碰的文件或函数：`agenticx/managed/egress_policy.py` 的 `check`、`command_network`、`to_guard`；`agenticx/runtime/session_boundary.py` 的 `EgressGuard`、`egress_denial`、`configured_egress_allowlist`；`agenticx/cli/agent_tools.py` 的 `_fetch_http_bytes`、`_tool_web_fetch`、`_load_image_target`、`_managed_command_network`；`agenticx/managed/credential_extension.py` 的 `_RedactAndReportHook`、`_allow_domains`；`agenticx/managed/host/actor.py`；`agenticx/tools/html_extractor.py`；`agenticx/tools/remote_v2.py`；`tests/test_agent_tools_egress_guard.py`；`tests/managed/test_egress_policy.py`；`tests/managed/test_mcp_session.py`；`tests/managed/ed040_connector_status.check.py`；`tests/ed037_command_egress.check.py`；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
