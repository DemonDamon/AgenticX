# ED-041 浏览器访问出网管控

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，提交 `318bf9b5bcb7b5e823f29c6d6ad1f1d9d05cf987`；源码树 `02-sandbox` 分支 `feat/ed-sandbox`，提交 `4ffab0ee32deda44d932237bef158931e8e1cdbf`，两者 2026-12-16 核对。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

用离线合成测试钉死浏览器导航的真实边界：当前会话绑定了托管出网名单后，公网名单内与名单外主机打开浏览器走的是同一条放行路径，私网目标在桥调用前被可见阻断；两条放行都不产生 `egress_blocked` 事件。不新增浏览器防火墙，清单项保持黄色，目标机实测保持 blocked。

## 2. 根因与证据

对应主规划 G-02（产品执行待实证）。主规划第 8 节把 WT02 的 034–049、103 放在 W2 队列。本条是该队列里的 ED-041，只给浏览器导航补离线现状钉死，不实现名单管控。

复核文件 `../wave0/02-review.md` 已通读。第 1 行说明该复核优先于 `../wave0/02.md` 的统计（原表只是文档和测试线索，未实际验收）。同一文件第 8 行只点名 ED-037 与 103 的候选实现（按域名放行、版本回滚），没有点名 ED-041，因此本条不把浏览器名单降成候选；清单对 ED-041 的要求仍是「打开未允许站点提示阻断」，只是这条要求今天不成立（见下文实测）。第 13 行把原依赖列改为联验关联，不作为开工条件。本条不等待 ED-033，也不改空名单语义。

`../wave0/02.md` 第 14 行把 ED-041 记为 C 未见：威胁模型第 4 节出站控制只有 `web_fetch`、MCP、`bash`，未列浏览器，搜索范围内未见浏览器出网文档与测试；仍需浏览器出网策略说明与测试（允许/拒绝站点、重定向、失败提示留痕）。业务句子是：浏览器打开已允许站点成功，打开未允许站点提示阻断。清单泛称是浏览器访问出网管控，表内原文是「浏览器访问出网管控」，定级必须完成。

```mermaid
flowchart LR
  open["near_browser_open"] --> guard["validate_public_http_url"]
  guard -->|"任一公网地址"| bridge["浏览器桥 open"]
  guard -->|"私网或危险目标"| err["ERROR: 不允许访问内网地址或非公网目标"]
  mguard["当前会话 EgressGuard"] -.->|"只有 web_fetch 消费"| fetch["web_fetch 的 httpx 请求钩子"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 出站控制一节只写 `web_fetch`（含重定向）和 MCP 连接按主机拦截、`bash` 整体断网；没有浏览器导航。同一节残余风险只写 `bash` 不能按域名选择性放行 | `docs/managed-agents/threat-model.md` 第 4 节 | 49、51、53 |
| `SessionEgressPolicy.check`：`allow_domains` 为空直接放行；主机命中名单返回 `None`；否则返回 `egress blocked: {host} is not in the allow list` 并记入 `blocked`。这套策略本身可用，但浏览器路径从不调用它 | `agenticx/managed/egress_policy.py` 类 `SessionEgressPolicy` 方法 `check`、`to_guard`、`drain_blocked`、`command_network` | 34 至 100 |
| 守卫用上下文变量绑定。云端环境在回合里绑定，结束解除。`egress_denial` 与 `configured_egress_allowlist` 是另一条配置名单（`runtime.egress_allow_domains`） | `agenticx/runtime/session_boundary.py` 类 `EgressGuard`、函数 `bind_egress_guard`、`current_egress_guard`、`egress_denial`、`configured_egress_allowlist`；`agenticx/managed/credential_extension.py` 函数 `_allow_domains` 与 `_RedactAndReportHook` | session_boundary.py 59 至 120；credential_extension.py 30、102 至 169 |
| 浏览器工具的入口只校验公网 URL：`UrlGuardError` 收成 `ERROR: {message}`，通过后把净化后的 URL 与会话 `profile_id` 交给浏览器桥的 `open` 动作。它没有读取 `current_egress_guard()`。全仓 `current_egress_guard()` 的唯一调用点在抓取的 httpx 请求钩子 | `agenticx/cli/agent_tools.py` 函数 `_tool_near_browser_open`；同文件导入与 `_fetch_http_bytes` 里的 `current_egress_guard()` | 4087 至 4120；43、10069 |
| 公网守卫的规则：只允许 http/https、端口 80/443、无嵌入凭据；主机名后缀命中 `localhost/local/internal/home/lan` 拦截；DNS 的任一答案不是公网地址就拦截。错误码是 `BLOCKED_URL` 或 `DNS_UNAVAILABLE`，但工具层只透出中文消息，丢弃错误码。文件头自己写明这只是 SSRF 基线，「do not treat as a perfect egress lock」。它没有名单参数，任意公网主机都通过 | `agenticx/tools/near_browser/url_guard.py` 函数 `validate_public_http_url`、`is_public_ip` | 50 至 256，重点 170 至 256 |
| 会话浏览器档案落在会话目录。测试时用环境变量 `AGX_SESSIONS_ROOT` 指到临时目录，不写真实会话目录 | `agenticx/tools/near_browser/profile.py` 函数 `default_sessions_root`、`get_or_create_browser_profile_id` | 24 至 89 |
| 现有浏览器测试只钉了私网/危险 URL 被拒、公网 URL 通过校验、私网在调用桥之前被拒、成功时回 `profile_id`。没有一条绑定出网守卫，没有对名单外公网主机下断言，没有断言 `policy.blocked` 或 `session.error` | `tests/test_near_browser_url_guard.py` 函数 `test_private_and_dangerous_urls_blocked`、`test_public_url_ok`、`test_near_browser_open_rejects_private_before_bridge`、`test_near_browser_open_returns_profile_id`；`tests/test_smoke_near_browser_tools.py` | test_near_browser_url_guard.py 87 至 204 |
| 浏览器扩展执行器另有一层拒绝名单式控制：`open` 动作按目标 URL 裁决，别的动作按当前标签页 URL 裁决；企业下发名单的命中是终局（选项页放行不能解除），内置敏感域（银行/支付/邮箱/政府）命中时除非选项页显式放行才拦截；拒绝形状是 `{ok:false, error:"blocked: sensitive domain", blocked:true, domain, category}`。这是拒绝名单，不是允许名单：未列任何名单的公网主机一律放行 | `extension/src/executor/index.js` 函数 `preActionHook`、`executeAction`；`extension/src/safety/domains.js` 函数 `agxSensitiveDomainVerdict`、`agxMatchEnterpriseDenyDomain`、`agxMatchSensitiveDomain`；`extension/src/executor/open.js` 函数 `executeOpen` | index.js 29 至 97；domains.js 193 至 210；open.js 11 至 46 |
| 企业拒绝名单从桌面配置 `enterprise.browser_deny_domains` 读出，经原生消息心跳的 pong 帧推给扩展，用户不可在选项页解除，下一次心跳（约一分钟内）生效。已有单测钉死企业命中终局、内置命中可被选项页放行、未列主机放行，以及桥的审计形状 | `desktop/electron/browser-bridge.ts` 函数 `readEnterpriseBrowserDenyDomains`；`desktop/electron/nm-socket-server.ts` pong 组装；`docs/guides/browser-extension/enterprise-deployment.md` 第 4 节；`desktop/tests/enterprise-deny-distribution.test.ts`；`desktop/tests/browser-bridge-safety-audit.test.ts` | browser-bridge.ts 176 至 190、710；nm-socket-server.ts 38、181；enterprise-deployment.md 104 至 121；enterprise-deny-distribution.test.ts 215 至 248；browser-bridge-safety-audit.test.ts 223 至 245 |
| 桌面内嵌浏览器窗格（用户在应用内浏览的 webview）没有名单或拒绝名单裁决：导航只要求 `http(s)://` 前缀，地址栏同步、重定向同步都只透传 guest 的 URL。后继的站内跳转、重定向同样不在浏览器工具的守卫视野里——守卫只看第一跳传入的 URL | `desktop/src/components/work-panel/WorkPanel.tsx` 函数 `loadWebviewUrl`、`RemoteBrowserPane` 内的 `syncFromGuest` 与导航监听 | 228 至 238、367 至 401 |
| 外部浏览器 MCP（清单里另一条浏览器面）不在托管出网检查内：托管侧只对 MCP 服务器自身的 URL 做 `check`，连接方式只建成 http/sse 两类；个人侧只对 streamable_http/sse 传输的服务器 URL 做 `egress_denial`，stdio 传输分支没有这一步。页面导航发生在该子进程拉起的 Chromium 里，不经过本仓任何 httpx 或守卫代码，本仓也没有读它的导航目标 | `agenticx/managed/mcp_session.py` 类 `SessionMcpPool` 方法 `open`；`agenticx/tools/remote_v2.py` 连接分支；示例配置 `examples/browser-use-mcp.md`、`examples/agenticx-for-delivery/mcp/playwright-mcp.json`；`agenticx/studio/server.py` 的 browser-use 不自动连接 | mcp_session.py 164 至 171；remote_v2.py 314、331 至 332、356 至 357；browser-use-mcp.md 19 至 34；playwright-mcp.json 1 至 6；server.py 2370 至 2376 |
| 托管清单类型里没有 browser 工具类型，出现 `browser` 会被清单校验拒绝；只能以 `agx_builtin`、`mcp`、`custom` 声明。浏览器工具是个人 Studio 侧的工具集合，由浏览器控制开关决定是否合并，不经过托管宿主回合的守卫绑定 | `tests/fixtures/managed_agents/manifest_cases.json`；`tests/test_smoke_near_browser_tools.py` 函数 `test_merge_near_browser_tools_enabled` | manifest_cases.json 354 至 360；test_smoke_near_browser_tools.py 62 至 80 |
| 起草时在 02-sandbox 的一次性进程里实测（进程内替换，未改仓库文件）：环境变量 `AGX_SESSIONS_ROOT` 指临时目录，`url_guard._default_resolve` 替换为只返回 `93.184.216.34`，`agent_tools._tool_near_browser_http` 替换为记录调用的假桥，策略名单 `("allowed.example",)`。直接调 `policy.check` 时 `denied.example` 正确返回并记入 `blocked`（证明守卫本身可用）。但走 `_tool_near_browser_open` 时：`https://allowed.example/page` 与 `https://denied.example/page` 都恰好调用桥一次，参数是该 URL 与同一 `profile_id`，结果都是 `{"ok": true, "url": ...}` 且带 `profile_id`，两次之后 `policy.blocked` 都是 `[]`；`http://127.0.0.1/admin` 返回 `ERROR: 不允许访问内网地址或非公网目标`，桥调用零次。再把该错误串喂给 `_RedactAndReportHook.after_tool_call`，追加事件零条 | 同上现有函数，进程内观测 | 见左列函数 |
| 专项测试文件默认不被收集：`python_files` 只有 `test_*.py`。显式路径加 `--import-mode=importlib` 可以收集 `*.check.py`。解释器要求 `>=3.10`；起草机系统 `python3` 是 3.9.6，必须用 `python3.12` | `pyproject.toml` 字段 `requires-python` 与 `[tool.pytest.ini_options]`；`tests/conftest.py` 的 HOME 隔离 | pyproject.toml 15、305 至 306；conftest.py 15、44 |

结论：浏览器导航没有按托管名单的主机管控。今天真实存在的三类控制互不对等：浏览器工具侧的公网 SSRF 守卫（任意公网主机放行、私网可见阻断）；扩展后端的敏感域与企业拒绝名单（拒绝命中才拦，未列主机放行）；MCP 服务器端点检查（只管连到哪台服务器，不管浏览器打开哪页）。本条只把第一类在名单绑定下的真实行为钉死（放行、放行、阻断、无 `egress_blocked`），生产代码保持不动。清单的第二句「打开未允许站点提示阻断」对公网未列主机今天不成立，必须留到真正的浏览器出网实现，不得在本条划线。

## 3. In scope / Out of scope

### In scope

- 在 02-sandbox 仓库根新增 `tests/ed041_browser_egress.check.py`。它绑定非空名单的 `EgressGuard`，以进程内假 DNS 与假桥调用 `_tool_near_browser_open`，再调用现有 `_RedactAndReportHook`（见 5.1）。
- 钉死三组结果：名单内公网主机到达桥；名单外公网主机同样到达桥（缺口钉死，并以一只新鲜策略直接调用 `check` 对照证明守卫本身会拒）；私网字面地址在桥调用前被可见阻断。两条放行与一条阻断都断言 `policy.blocked` 为空且钩子零事件（见第 6 节）。
- 交付记录把离线钉死、名单缺口和清单项分开写：离线命令通过只更新 `offline_pin`；`browser_allowlist` 保持 `missing`，`sheet` 保持 `yellow`，`target_capture` 保持 `blocked`（见第 4 节）。

### 待用户决定（不在本条，默认不做）

- 是否把 `current_egress_guard()` 接入 `_tool_near_browser_open`，让浏览器导航服从托管名单。这是真正的 ED-041 实现，需要单独成文：先定名单来源（云端环境名单对个人 Studio 会话是否适用）、空名单语义、错误文案与事件形状、以及内嵌 webview 与扩展后端的覆盖面。
- 浏览器子进程类工具（browser-use、Playwright MCP）页面导航的管控点位：本仓代码够不着子进程内的导航，若要管控只能在子进程配置、代理或网络层做，属另一条路线。
- 内嵌 webview 与扩展后端的拒绝名单是否要升格为允许名单，还是维持拒绝名单口径由客户确认；本条不替任何一条面拍板。

### Out of scope

- 新的浏览器防火墙、代理、第二套名单、新的错误码、新的事件类型。`validate_public_http_url`、`_tool_near_browser_open`、`SessionEgressPolicy.check` 的现有行为都不改，本条不把守卫接进浏览器路径。
- 空名单改为默认拒绝。威胁模型第 49 行和 `check` 第 40 至 41 行的现状是空名单不额外限制。ED-033 的复核口径也禁止把「未配置名单」当成已经超出策略。
- 重定向与站内跳转的名单裁决。浏览器守卫只看第一跳 URL，后续重定向、点击跳转发生在浏览器内，本条测试观察不到，也不为它编造断言。
- `web_fetch`（ED-038）、命令出网（ED-037）、检索出网（ED-039）、MCP 服务器端点（ED-040）、管理员下发（ED-103）。浏览器工具在托管清单里没有对应类型（见第 2 节），本条不新造托管浏览器工具。
- 扩展后端的敏感域/企业拒绝名单行为本身。它已有桌面单测（见第 2 节），本条不改也不重复钉。
- 桌面内嵌 webview 的导航拦截、browser-use 与 Playwright MCP 的页面导航管控。
- 真实浏览器、真实 DNS、真实站点、目标机页面留痕。测试全程用假 DNS 与假桥。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。目标机实测仍缺，所以不产出 `task.json` 或 `environment.json`。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-041`。`plan` 为 `2026-12-16-ed-041-browser-egress`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「浏览器访问出网管控」，不是离线命令本身。本条这项保持 `blocked`，且有两重原因：名单管控在产品里不存在（`browser_allowlist=missing`），目标机实测也没有（`target_capture=blocked`）。完成判定退出码为 0、输出为 3 通过且无跳过、第 9 节以外没有生产改动时，仍不得把 `status` 写成 `passed`。解释器、pytest 或收集失败同样是 `blocked`。断言与第 5.1 节钉死的现状不符是 `failed`（那表示浏览器行为已经变了，先停工回报，不得改断言凑绿）。
- `reason` 固定四段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`browser_allowlist=missing`；`target_capture=blocked`；`sheet=yellow`。后三段在本条永远是这三个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`、把 `browser_allowlist` 写成已存在、或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由本条划掉，原因有四条：

1. 业务句子的后半句今天为假：名单外公网主机打开浏览器是成功的（第 2 节的实测与第 6 节 FR-2 钉死的是这个缺口，不是达标）。
2. 主规划第 3.2 节禁止以替身冒充实测；本条的假 DNS 与假桥只钉函数行为。
3. `02-review.md` 第 1 行写明 02.md 里的线索尚未实际验收。新的合成测试仍是线索。
4. 名单管控本身待实现、目标机实测待排，两者都不在本条。本条沿用先钉现状、再等实现另行成文的顺序。

本条沿用的既有字符串，不新造同义名：

- 私网可见阻断：`ERROR: 不允许访问内网地址或非公网目标`（`url_guard.py` 常量 `_USER_BLOCKED`，工具层加 `ERROR: ` 前缀）
- 守卫对照理由：`egress blocked: denied.example is not in the allow list`
- 主机：`allowed.example`、`denied.example`、私网字面 `127.0.0.1`
- 桥调用动作：`open`；成功结果形状：`{"ok": true, "url": <净化后 URL>, "profile_id": <会话档案 id>}`

## 5. 改动清单

### 5.1 新增离线合成测试（预期零生产改动）

- 位置：只在 02-sandbox 仓库根新建 `tests/ed041_browser_egress.check.py`。不放进 `tests/managed/`，避免收集时执行该目录的 `conftest.py`。文件名不是 `test_*.py`，默认套件不会收它。07-integration 不新增这个测试文件。文件头模块说明写明三条钉死，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件。名单绑定下打开名单内/名单外公网主机、以及私网阻断后 `policy.blocked` 与事件的形状，没有放在同一条 ED-038 式用例里。`tests/test_near_browser_url_guard.py` 保持原样。
- 改之后：写入下面这个文件。期望值全部是独立字面量。测试不构造云端环境，不调用 `create_ma_app`，不启动浏览器，不做真实 DNS。DNS 只替换 `url_guard._default_resolve` 为固定公网答案，校验逻辑本身不动。

断言不符时停工并回报。禁止为了让断言变绿去改 `agenticx/tools/near_browser/url_guard.py`、`agenticx/cli/agent_tools.py` 里的 `_tool_near_browser_open` 与 `_tool_near_browser_http`、`agenticx/managed/egress_policy.py`、`agenticx/managed/credential_extension.py`。禁止把文件改名为 `test_*.py`，禁止改 `pyproject.toml` 的 `python_files`。

```python
#!/usr/bin/env python3
"""ED-041 browser open: listed host, unlisted host, private host.

Pins the 2026-12-16 behaviour: the managed egress allow list is not
consulted by browser navigation, so both public hosts reach the bridge;
a private literal is blocked before the bridge. Changing browser
egress to honour the allow list must update this file deliberately.

Author: Damon Li
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from agenticx.cli import agent_tools
from agenticx.managed.credential_extension import _RedactAndReportHook
from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.redaction import SecretRedactor
from agenticx.runtime.session_boundary import bind_egress_guard, unbind_egress_guard
from agenticx.tools.near_browser import url_guard

_ALLOW = "allowed.example"
_DENY = "denied.example"
_ALLOW_URL = "https://allowed.example/page"
_DENY_URL = "https://denied.example/page"
_PRIVATE_URL = "http://127.0.0.1/admin"
_PRIVATE_ERROR = "ERROR: 不允许访问内网地址或非公网目标"
_PUBLIC_ANSWER = "93.184.216.34"


class _Session:
    _session_id = "sess-ed041"
    session_id = "sess-ed041"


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


def _public_resolve(_hostname: str) -> list[str]:
    return [_PUBLIC_ANSWER]


async def _open(
    monkeypatch: pytest.MonkeyPatch,
    tmp_path: Path,
    url: str,
) -> tuple[str, list[tuple[str, dict[str, Any]]], SessionEgressPolicy]:
    monkeypatch.setenv("AGX_SESSIONS_ROOT", str(tmp_path))
    monkeypatch.setattr(url_guard, "_default_resolve", _public_resolve)
    calls: list[tuple[str, dict[str, Any]]] = []

    async def fake_http(_session: Any, action: str, payload: Any = None, *, timeout_sec: float) -> str:
        calls.append((action, dict(payload or {})))
        return json.dumps({"ok": True, "url": (payload or {}).get("url")})

    monkeypatch.setattr(agent_tools, "_tool_near_browser_http", fake_http)
    policy = _policy()
    token = bind_egress_guard(policy.to_guard())
    try:
        result = await agent_tools._tool_near_browser_open({"url": url}, _Session())
    finally:
        unbind_egress_guard(token)
    return result, calls, policy


async def _events(policy: SessionEgressPolicy, result: str) -> list[dict[str, Any]]:
    sink = _Sink()
    hook = _RedactAndReportHook(sink, policy, SecretRedactor({}))
    redacted = await hook.after_tool_call("near_browser_open", result, None)
    assert redacted == result
    return sink.rows


async def test_listed_public_host_open_reaches_bridge(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    result, calls, policy = await _open(monkeypatch, tmp_path, _ALLOW_URL)
    profile_id = json.loads(result)["profile_id"]
    assert profile_id
    assert json.loads(result) == {
        "ok": True,
        "url": _ALLOW_URL,
        "profile_id": profile_id,
    }
    assert calls == [("open", {"url": _ALLOW_URL, "profile_id": profile_id})]
    assert policy.blocked == []
    assert await _events(policy, result) == []


async def test_unlisted_public_host_open_also_reaches_bridge(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    # The guard itself would refuse this host; the browser path never asks it.
    fresh = _policy()
    assert fresh.check(_DENY_URL) == (
        "egress blocked: denied.example is not in the allow list"
    )

    result, calls, policy = await _open(monkeypatch, tmp_path, _DENY_URL)
    profile_id = json.loads(result)["profile_id"]
    assert profile_id
    assert json.loads(result) == {
        "ok": True,
        "url": _DENY_URL,
        "profile_id": profile_id,
    }
    assert calls == [("open", {"url": _DENY_URL, "profile_id": profile_id})]
    assert policy.blocked == []
    assert await _events(policy, result) == []


async def test_private_host_blocked_before_bridge_without_egress_event(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path
) -> None:
    result, calls, policy = await _open(monkeypatch, tmp_path, _PRIVATE_URL)
    assert result == _PRIVATE_ERROR
    assert "egress blocked" not in result
    assert calls == []
    assert policy.blocked == []
    assert await _events(policy, result) == []
```

### 5.2 生产路径保持原样（零生产改动）

- 位置：不修改 `agenticx/cli/agent_tools.py` 的 `_tool_near_browser_open`，不修改 `agenticx/tools/near_browser/url_guard.py` 的 `validate_public_http_url`，不修改 `agenticx/managed/egress_policy.py` 的 `check`，不修改 `agenticx/managed/credential_extension.py` 的 `_RedactAndReportHook`。
- 改之前：守卫绑定在会话上下文里，浏览器路径不读它；公网任意主机到达桥，私网被守卫消息以 `ERROR:` 形式拒绝，`blocked` 与事件队列都不动。
- 改之后：仍是这样。本条不把 `current_egress_guard()` 接进浏览器入口，不给 `validate_public_http_url` 加名单参数，不把私网消息改写成 `egress blocked`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 管理名单是 `("allowed.example",)` 且守卫已绑定、`https://allowed.example/page` 的假 DNS 答案为公网地址，THEN `_tool_near_browser_open` 返回恰为 `{"ok": true, "url": "https://allowed.example/page", "profile_id": <非空>}` 的 JSON，桥恰好收到一次 `open`，参数为该 URL 与同一 `profile_id`；`policy.blocked` 为空；同一策略交给 `_RedactAndReportHook` 后零条事件。
  - AC-1.1：`tests/ed041_browser_egress.check.py::test_listed_public_host_open_reaches_bridge` 断言结果全文（`profile_id` 取桥参数回填比对）、单次桥调用参数、`blocked == []`、事件列表为空。
- **FR-2**：WHEN 同一名单与绑定下打开 `https://denied.example/page`，THEN 结果与 FR-1 同形（只是 URL 换成名单外主机），桥仍恰好收到一次 `open`；对照用一只新鲜策略直接 `check` 该 URL 返回 `egress blocked: denied.example is not in the allow list`。这条的语义是钉死缺口：浏览器路径不咨询守卫，放行不产生 `blocked` 记录与事件。
  - AC-2.1：`tests/ed041_browser_egress.check.py::test_unlisted_public_host_open_also_reaches_bridge` 先断言新鲜策略 `check` 的拒绝理由全文，再断言打开结果、单次桥调用、`policy.blocked == []`、零事件。
- **FR-3**：WHEN 同一绑定下打开私网字面 `http://127.0.0.1/admin`，THEN 结果恰为 `ERROR: 不允许访问内网地址或非公网目标`，不含 `egress blocked` 字样，桥调用零次，`policy.blocked` 为空，钩子零事件。
  - AC-3.1：`tests/ed041_browser_egress.check.py::test_private_host_blocked_before_bridge_without_egress_event` 断言结果全文、不含片段、空的桥调用、空的 `blocked` 与零事件。
- **NFR-1**：全程离线合成。不跳过、不预期失败、不连网、不启动浏览器、不启动托管宿主、不以扩展端拒绝名单或 MCP 端点检查冒充浏览器导航通过。
  - AC-NFR1.1：在 02-sandbox 根目录执行 `rg -n "pytest.skip|xfail|socket|urllib|create_ma_app|playwright|subprocess" tests/ed041_browser_egress.check.py`，退出码为 1。完成判定命令的输出含 `3 passed`，且不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节那一个新文件，并且该文件只加在 02-sandbox。生产模块、既有浏览器测试、桌面与扩展代码保持不动。
  - AC-NFR2.1：在 02-sandbox 执行 `git diff --name-only` 与 `git status --short`，产品改动只有 `tests/ed041_browser_egress.check.py`，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 02-sandbox 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及 pytest（系统 `python3` 是 3.9.6，不要用它）。不需要网络、模型凭据、Docker、真实浏览器或目标机。不要在 07-integration 里创建这个测试文件。

```bash
python3.12 -m pytest tests/ed041_browser_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest.skip|xfail|socket|urllib|create_ma_app|playwright|subprocess" tests/ed041_browser_egress.check.py
```

第一条期望退出码 0，输出含 `3 passed`，不含 `skipped`。第二条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed041_browser_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 02-sandbox 仓库根目录执行。退出码为 0、输出为 3 通过且无跳过，表示离线现状钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后三段必须仍是 `browser_allowlist=missing;target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「浏览器访问出网管控」可以划掉，恰恰相反，FR-2 证明名单外公网访问今天放行。收集到的用例不是 3 个，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按 5.1 节停工，不改生产代码也不改断言。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 02-sandbox 的 `tests/ed041_browser_egress.check.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 02-sandbox，路径相对该仓库根：

```text
tests/ed041_browser_egress.check.py
```

- 不得碰的文件或函数：`agenticx/cli/agent_tools.py` 的 `_tool_near_browser_open`、`_tool_near_browser_http`、`_tool_web_fetch`；`agenticx/tools/near_browser/url_guard.py` 的 `validate_public_http_url`、`is_public_ip`、`assert_public_http_urls`；`agenticx/tools/near_browser/profile.py` 的 `get_or_create_browser_profile_id`；`agenticx/managed/egress_policy.py` 的 `check`、`command_network`、`to_guard`；`agenticx/runtime/session_boundary.py` 的 `EgressGuard`、`egress_denial`、`configured_egress_allowlist`；`agenticx/runtime/prompts/meta_agent.py` 的浏览器工具引导文案；`agenticx/managed/credential_extension.py` 的 `_RedactAndReportHook`、`_allow_domains`；`agenticx/managed/host/actor.py`；`agenticx/managed/mcp_session.py`；`agenticx/tools/remote_v2.py`；`agenticx/studio/server.py`；`extension/src/executor/index.js`、`extension/src/executor/open.js`、`extension/src/safety/domains.js`；`desktop/electron/browser-bridge.ts`、`desktop/electron/nm-socket-server.ts`、`desktop/src/components/work-panel/WorkPanel.tsx`；`tests/test_near_browser_url_guard.py`；`tests/test_smoke_near_browser_tools.py`；`tests/test_browser_use_preflight.py`；`tests/test_agent_tools_egress_guard.py`；`tests/managed/test_egress_policy.py`；`tests/ed038_file_egress.check.py`；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
