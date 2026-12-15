# ED-037 命令执行网络控制

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划与源码基线均为分支 `integration/enterprise-delivery`，提交 `4b2319eaa988dc2e55e118dfb6f8bd9c599931c8`。源码考证于 02-sandbox 对该分支 `git merge --ff-only` 之后的同一提交，2026-12-16。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

本条是通用的命令执行网络控制，必须完成的是把已经存在的「整网拒绝 / 继承」钉成离线合成测试。它不是 ED-040 的 MCP 主机名单。

---

## 1. Goal

用一条不连网、不启动真实沙箱进程的合成测试，把 shell 命令的网络控制钉死为只有 `deny`（切断全部 IP）和 `inherit`（不额外限制）两种结果；域名级命令防火墙当前不存在，本条不实现它，交付记录里该分项保持 blocked，等待单独决策。

## 2. 根因与证据

对应主规划 G-02（产品执行待实证；第 8 节 W2 队列含 WT02 037）。口径以 `../wave0/02-review.md` 第 8 行为准，优先于 `../wave0/02.md` 第 10 行：按域名选择性放行是候选实现，不是清单明示的硬性条款。`02.md` 第 10 行把 ED-037 记为「命令出网仅整体断网，不是域名策略」，并写出「访问已允许域名成功、未允许域名失败」的业务句子；复核口径否定把该句子当成必须实现的硬条款。本条因此只钉死整体断网 / 继承，不把候选域名策略写成要交付的防火墙。

ED-040 已另案集成。它的对象是 MCP 连接按主机拦截（`tests/managed/test_mcp_session.py` 的 `test_mcp_blocked_by_egress`，起草时第 205 行；`tests/managed/ed040_connector_status.check.py`）。`SessionEgressPolicy.check` 对 URL 做主机匹配，服务的是抓取与 MCP，不是 shell 命令。本条不得改那条主机名单，也不得用 MCP 用例充当命令出网证据。

```mermaid
flowchart LR
  domains["云端 egress_allow_domains"] --> policy["SessionEgressPolicy.command_network"]
  policy -->|"enforce 且名单元组非空"| deny["deny"]
  policy -->|"否则"| inherit["inherit"]
  deny --> reader["_managed_command_network"]
  inherit --> reader
  reader --> plan["build_command_sandbox_plan"]
  plan --> linux["Linux: --unshare-net"]
  plan --> mac["macOS: deny network-outbound remote ip"]
  plan --> other["win32 与其他平台: 拒绝启动"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 命令网络只有两个返回值。`enforce` 为真且 `allow_domains` 元组为真时返回 `deny`，其余返回 `inherit`。空元组为假，所以空名单得到 `inherit`。元组 `("",)` 为真，方法本身不去掉空白字符串。没有第三种返回值，返回类型注解就是这两个字面量 | `agenticx/managed/egress_policy.py` 类 `SessionEgressPolicy` 方法 `command_network` | 85 至 88 |
| URL 主机匹配存在，但只作用在 `check`：名单为空直接返回 `None`；主机命中 `host_matches(..., include_subdomains=True)` 则放行，否则在 `enforce` 时记下 `egress blocked`。shell 计划构建不调用 `check` | 同上文件方法 `check`；`agenticx/runtime/command_sandbox.py` 全文无 `allow_domains`、`host_matches`、`egress_allow_domains` | egress_policy.py 34 至 53；command_sandbox.py 经全文检索无这三词 |
| 威胁模型写明 bash 在名单非空时直接断网，名单为空则不额外限制；残余风险写明不能按域名选择性放行，macOS 的 `deny network-outbound` 要在目标机实测，单测只检查沙箱配置文本。本条按「单测只检查配置文本」做离线钉死，不做目标机实测，也不补域名放行 | `docs/managed-agents/threat-model.md` 第 4 节出站滥用 | 49、53 |
| 回合把策略结果放进贡献：云端环境才读取 `egress_allow_domains` 并去掉空白项；非云端得到空元组。宿主安装凭据扩展时 `egress_enforce=True`。贡献字段默认是 `inherit` | `agenticx/managed/credential_extension.py` 方法 `before_turn` 与函数 `_allow_domains`；`agenticx/managed/host/app.py` 的 `install_credential_broker(..., egress_enforce=True)`；`agenticx/managed/extensions.py` 类 `TurnContribution` 字段 `command_network` | credential_extension.py 102 至 108、125 至 131、164 至 169；app.py 140 至 143；extensions.py 51 |
| 执行束只把精确的 `deny` 提升为会话上的 `managed_command_network`，其余保持贡献默认值 `inherit`。本条不重开真实会话去再证这条装配，ED-032/033/044/103 已观察过会话上的该字段 | `agenticx/managed/host/actor.py` 方法 `_before_turn` | 516 至 517、526 |
| shell 侧只认精确字符串 `deny`，其他任何值包括缺失都变成 `inherit`。然后把该字符串传给沙箱计划。`deny` 且权限为 `danger-full-access` 时直接返回错误文本；`deny` 且沙箱后端不可用时也返回错误文本，不把网络留着继续跑 | `agenticx/cli/agent_tools.py` 函数 `_managed_command_network`、`_apply_command_sandbox` | 6204 至 6206、6228 至 6231、6255 至 6272 |
| 计划函数只接受 `inherit` 与 `deny`。`deny` 切断子进程全部 IP，只在受限权限档生效。`danger-full-access` 加 `deny` 抛出 `CommandSandboxUnavailable`，文案含 `confined permission tier`。非法模式抛出 `CommandSandboxError`，文案为 `invalid network mode` | `agenticx/runtime/command_sandbox.py` 函数 `build_command_sandbox_plan` | 187 至 215、224 至 228 |
| Linux 的整网切断是 argv 里的 `--unshare-net`，没有按主机放行的参数。macOS 的整网切断是配置文本里单独一行 `(deny network-outbound (remote ip))`，没有按域名允许的规则。win32 与其他平台在 `deny` 时抛出 `network isolation is not supported on this platform`，不会生成一份按域名过滤的配置。Windows 那份 `defaultPolicy: allow` 的 JSON 只在没有走 `deny` 拒绝分支时才会被编码 | 同上文件：Linux 分支、`_macos_profile`、win32 分支、其他平台分支、`_bubblewrap_argv`、Windows JSON | 346 至 366、381 至 384、415 至 418、1177 至 1182、1245 至 1246、1259、1288 至 1289、1483 至 1486 |
| 已有测试各自钉了一段，但没有把「策略返回值、shell 计划文本、域名字符串不出现、非法域名形态被拒绝」放在同一条 ED-037 用例里。空名单与非空名单的 `command_network` 已有断言，但没有 `enforce=False`，也没有断言计划文本不含域名。Linux `--unshare-net` 与 macOS 那一行已有断言，但没有和策略返回值接上 | `tests/managed/test_egress_policy.py` 的 `test_empty_allow_list_does_not_restrict` 与 `test_allow_list_blocks_and_records`；`tests/test_command_sandbox_network.py`；`tests/test_agent_tools_egress_guard.py` 的 `test_managed_command_env_overlay` | test_egress_policy.py 39 至 61；test_command_sandbox_network.py 22 至 69；test_agent_tools_egress_guard.py 122 至 123 |
| 专项文件不进入默认收集：`python_files` 只有 `test_*.py`。解释器要求 `>=3.10` | `pyproject.toml` 的 `requires-python` 与 `[tool.pytest.ini_options]` | 15、303 至 308 |

结论：域名级命令防火墙不存在。存在的命令控制是整网 `deny` 或 `inherit`。本条用新的离线合成测试把这条现状钉死，生产代码保持不动。域名策略记 blocked，等待决策；决策之前禁止在本条里新增第三种网络模式、按主机的 seatbelt 规则或出站代理。

## 3. In scope / Out of scope

### In scope

- 新增 `tests/ed037_command_egress.check.py`。它只构造 `SessionEgressPolicy`、调用 `build_command_sandbox_plan` 与 `_macos_profile`、调用 `_managed_command_network`，并读取 `command_sandbox.py` 源码做缺席断言（见 5.1）。
- 钉死六组策略返回值、Linux 整网切断且 argv 不含域名、macOS 整网拒绝远程 IP 且配置文本不含域名、域名形态的网络模式与不受支持的平台被拒绝、会话字段读取只保留精确 `deny`、沙箱模块源码不含域名防火墙标识（见第 6 节）。
- 交付记录的 `reason` 分段写明通用控制与域名策略两条结论（见第 4 节）。通用控制随完成判定命令通过可记 `passed`；域名策略保持 `blocked`。

### Out of scope

- 实现、设计或预埋域名级命令防火墙，包括第三种 `network` 值、按主机允许的 seatbelt 行、按域名的 bubblewrap 参数、终止 TLS 的出站代理。威胁模型第 19 行已写这一版不做透明替换代理。
- MCP 主机名单与连接器状态（ED-040）：`SessionEgressPolicy.check`、`SessionMcpPool`、`tests/managed/test_mcp_session.py`、`tests/managed/ed040_connector_status.check.py`。
- 抓取重定向按主机拦截（ED-038）、检索出网（ED-039）、浏览器出网（ED-041）、空名单改成默认拒绝（ED-033 复核口径禁止）、企业拒绝优先（ED-045）、管理员下发与版本回滚（ED-103）。
- 真实会话、真实 `sandbox-exec` / `bwrap` 进程、目标机断网实测、任何套接字。macOS 目标机实测仍是威胁模型写下的残余项，不在本条完成条件里。
- 改 `command_network`、`_allow_domains`、`_managed_command_network` 或沙箱计划的现有行为。`("",)` 得到 `deny` 是方法对元组真值的现状，本条只断言，不把它改成先去空白。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测。

## 4. 契约引用

本条只实现 C-01。C-02、C-03 不在本条：没有跨端任务记录，也没有目标环境样本文件。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-037`。`plan` 为 `2026-12-16-ed-037-command-egress`。`command` 为第 7.1 节那一条命令的原文。
- `status` 只表示通用命令网络控制。完成判定命令退出码为 0、输出无跳过、且第 9 节以外没有生产改动时，`status` 记 `passed`。解释器或 pytest 缺失、收集失败记 `blocked`。断言不符记 `failed`。
- `reason` 固定两段，用分号连接：`generic=passed` 或 `generic=failed` 或 `generic=blocked`，以及 `domain_policy=blocked`。第二段在本条永远是 `domain_policy=blocked`。退出码 0 不得写成域名放行已经实现或已经实测。谁把 `reason` 写成域名策略已通过，这条记录就不合格，须改回两段写法，不能靠改生产代码去圆。

### 域名策略待决策（本计划不实施）

当前没有命令域名防火墙，只有整网 `deny` / `inherit`。是否要做「命令访问已允许域名成功、未允许域名失败」、用 seatbelt、网络命名空间还是代理，本条不选、不写接口、不写配置字段。决策落地前，第 5.1 节的缺席断言保持为失败闸：沙箱模块一旦出现域名防火墙标识，测试失败并停工回报，禁止在本条里把防火墙补完，也禁止删掉缺席断言让命令变绿。

## 5. 改动清单

### 5.1 新增离线合成测试（预期零生产改动）

- 位置：新建 `tests/ed037_command_egress.check.py`。放在 `tests/` 根下，不放进 `tests/managed/`，这样收集时不会执行 `tests/managed/conftest.py`。文件名不是 `test_*.py`，默认套件不会收它。文件头模块说明写明只钉整网 `deny` / `inherit`，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件。既有 `tests/test_command_sandbox_network.py`、`tests/managed/test_egress_policy.py`、`tests/test_agent_tools_egress_guard.py` 保持原样，本条不改它们。
- 改之后：写入下面这个文件。期望值全部是独立字面量。测试不调用 `policy.check`，不打开套接字，不执行 `sandbox-exec` 或 `bwrap`。Linux 分支用 `shutil.which` 替身返回 `/usr/bin/bwrap`，与 `tests/test_command_sandbox_network.py` 的 `test_bwrap_unshare_net` 同一手法。macOS 只调用 `_macos_profile`，不调用 `build_command_sandbox_plan(platform_name="darwin")`，避免探测本机 `/usr/bin/sandbox-exec`。`build_command_sandbox_plan` 在 Linux、win32、freebsd 路径上会按现有实现在进程临时目录创建 `agenticx-command-sandbox` 私有目录，这是计划函数的现状，不是联网。

```python
#!/usr/bin/env python3
"""ED-037 shell command network: whole-network deny or inherit only.

Author: Damon Li
"""

from __future__ import annotations

import shutil
from pathlib import Path
from types import SimpleNamespace

import pytest

from agenticx.cli.agent_tools import _managed_command_network
from agenticx.managed.credentials import CredentialBundle
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.runtime.command_sandbox import (
    CommandSandboxError,
    CommandSandboxUnavailable,
    _macos_profile,
    build_command_sandbox_plan,
)

_DOMAIN = "allowed.example"
_ROOT = Path(__file__).resolve().parents[1]
_DENY_LINE = "(deny network-outbound (remote ip))"


def _policy(domains: tuple[str, ...], *, enforce: bool) -> SessionEgressPolicy:
    return SessionEgressPolicy(
        allow_domains=domains,
        bundle=CredentialBundle(),
        placeholders={},
        enforce=enforce,
    )


def test_command_network_is_only_deny_or_inherit() -> None:
    cases = (
        ((), True, "inherit"),
        ((_DOMAIN,), True, "deny"),
        ((_DOMAIN, "other.example"), True, "deny"),
        ((_DOMAIN,), False, "inherit"),
        (("",), True, "deny"),
        ((), False, "inherit"),
    )
    seen = set()
    for domains, enforce, expected in cases:
        got = _policy(domains, enforce=enforce).command_network()
        assert got == expected
        seen.add(got)
    assert seen == {"deny", "inherit"}


def test_linux_plan_cuts_whole_net_and_omits_domain(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    real_which = shutil.which

    def which(cmd: str, *args: object, **kwargs: object) -> str | None:
        if cmd == "bwrap":
            return "/usr/bin/bwrap"
        return real_which(cmd, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(shutil, "which", which)
    denied = build_command_sandbox_plan(
        ["/bin/true"],
        writable_roots=[workspace],
        platform_name="linux",
        network=_policy((_DOMAIN,), enforce=True).command_network(),
    )
    inherited = build_command_sandbox_plan(
        ["/bin/true"],
        writable_roots=[workspace],
        platform_name="linux",
        network=_policy((_DOMAIN,), enforce=False).command_network(),
    )
    assert "--unshare-net" in denied.argv
    assert "--unshare-net" not in inherited.argv
    denied_text = "\n".join(denied.argv)
    assert _DOMAIN not in denied_text
    assert "remote ip" not in denied_text
    assert denied.backend == "linux-bubblewrap"
    assert inherited.backend == "linux-bubblewrap"


def test_macos_profile_denies_all_remote_ip_without_domain(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    denied = _macos_profile([workspace], deny_network=True)
    inherited = _macos_profile([workspace], deny_network=False)
    assert denied.count(_DENY_LINE) == 1
    assert _DENY_LINE not in inherited
    assert _DOMAIN not in denied
    assert "(allow network" not in denied
    assert "--unshare-net" not in denied


def test_domain_shaped_modes_and_unsupported_hosts_refuse(tmp_path: Path) -> None:
    workspace = tmp_path / "ws"
    workspace.mkdir()
    for mode in ("allow-domains", _DOMAIN):
        with pytest.raises(CommandSandboxError, match="invalid network mode"):
            build_command_sandbox_plan(["/bin/true"], network=mode)
    with pytest.raises(CommandSandboxUnavailable, match="confined permission tier"):
        build_command_sandbox_plan(
            ["/bin/true"],
            permissions="danger-full-access",
            network="deny",
        )
    for host in ("win32", "freebsd"):
        with pytest.raises(
            CommandSandboxUnavailable,
            match="network isolation is not supported on this platform",
        ):
            build_command_sandbox_plan(
                ["/bin/true"],
                writable_roots=[workspace],
                platform_name=host,
                network="deny",
            )


def test_managed_command_network_keeps_only_exact_deny() -> None:
    assert _managed_command_network(SimpleNamespace(managed_command_network="deny")) == "deny"
    assert _managed_command_network(SimpleNamespace(managed_command_network="inherit")) == "inherit"
    assert _managed_command_network(SimpleNamespace()) == "inherit"
    assert _managed_command_network(None) == "inherit"
    assert _managed_command_network(SimpleNamespace(managed_command_network="allow-domains")) == "inherit"
    assert _managed_command_network(SimpleNamespace(managed_command_network=_DOMAIN)) == "inherit"


def test_command_sandbox_source_has_no_domain_firewall() -> None:
    text = (_ROOT / "agenticx/runtime/command_sandbox.py").read_text(encoding="utf-8")
    for token in ("allow_domains", "host_matches", "egress_allow_domains"):
        assert token not in text
    assert _DENY_LINE in text
    assert "--unshare-net" in text
```

### 5.2 域名策略保持缺席（零生产改动）

- 位置：不修改 `agenticx/managed/egress_policy.py` 的 `command_network`、`agenticx/runtime/command_sandbox.py` 的 `build_command_sandbox_plan` 与 `_macos_profile`、`agenticx/cli/agent_tools.py` 的 `_managed_command_network`。
- 改之前：命令路径只消费 `deny` 或 `inherit`；沙箱模块没有域名标识。
- 改之后：仍是这样。本条不新增参数、不新增配置键、不把 `allow_domains` 传进沙箱计划。域名分项只出现在 C-01 的 `reason` 里，值为 `domain_policy=blocked`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 用合成名单构造 `SessionEgressPolicy`，THEN `command_network()` 只返回 `deny` 或 `inherit`：空名单为 `inherit`；非空名单且 `enforce=True` 为 `deny`；非空名单且 `enforce=False` 为 `inherit`；元组 `("",)` 且 `enforce=True` 为 `deny`。
  - AC-1.1：`tests/ed037_command_egress.check.py::test_command_network_is_only_deny_or_inherit` 用第 5.1 节那六组字面量断言返回值，并断言实际出现过的返回值集合等于 `{"deny", "inherit"}`。
- **FR-2**：WHEN 策略给出 `deny`，THEN Linux 计划 argv 含 `--unshare-net` 且整段 argv 不含域名 `allowed.example`；WHEN 同一名单在 `enforce=False` 下给出 `inherit`，THEN argv 不含 `--unshare-net`。两条计划的 `backend` 都是 `linux-bubblewrap`。
  - AC-2.1：`tests/ed037_command_egress.check.py::test_linux_plan_cuts_whole_net_and_omits_domain` 用临时目录与 `bwrap` 路径替身断言上述四点；替身不执行 `bwrap`。
- **FR-3**：WHEN `deny_network=True`，THEN macOS 配置文本恰好含一行 `(deny network-outbound (remote ip))`，不含域名、不含 `(allow network`、不含 `--unshare-net`；WHEN `deny_network=False`，THEN 该拒绝行不出现。
  - AC-3.1：`tests/ed037_command_egress.check.py::test_macos_profile_denies_all_remote_ip_without_domain` 直接调用 `_macos_profile`，不探测本机 `sandbox-exec`。
- **FR-4**：WHEN 网络模式是 `allow-domains` 或域名字符串，THEN 抛出 `CommandSandboxError` 且文案含 `invalid network mode`；WHEN `danger-full-access` 搭配 `deny`，THEN 抛出 `CommandSandboxUnavailable` 且文案含 `confined permission tier`；WHEN 平台是 `win32` 或 `freebsd` 且模式为 `deny`，THEN 抛出 `CommandSandboxUnavailable` 且文案含 `network isolation is not supported on this platform`。这些路径都不生成按域名放行的计划。
  - AC-4.1：`tests/ed037_command_egress.check.py::test_domain_shaped_modes_and_unsupported_hosts_refuse` 按第 5.1 节的四个 `pytest.raises` 断言异常类型与文案子串。
- **FR-5**：WHEN 读取会话上的命令网络值，THEN 只有精确的 `deny` 保持为 `deny`；`inherit`、缺失、`None` 会话、`allow-domains`、域名字符串都得到 `inherit`。
  - AC-5.1：`tests/ed037_command_egress.check.py::test_managed_command_network_keeps_only_exact_deny` 用 `SimpleNamespace` 断言这六种输入。
- **FR-6**：WHEN 读取 `agenticx/runtime/command_sandbox.py` 源码，THEN 其中没有 `allow_domains`、`host_matches`、`egress_allow_domains`，同时仍有整网切断的两处文本 `(deny network-outbound (remote ip))` 与 `--unshare-net`。
  - AC-6.1：`tests/ed037_command_egress.check.py::test_command_sandbox_source_has_no_domain_firewall` 从本文件向上一层定位仓库根再读该源码。标识出现则本条停工，不在本计划内补防火墙，也不删除该断言。
- **NFR-1**：全程离线合成。不跳过、不预期失败、不连网、不启动托管宿主、不把 MCP 主机拦截或 URL `check` 的结果写成命令出网通过。
  - AC-NFR1.1：命令 `rg -n "skip|xfail|socket|httpx|create_ma_app|policy.check" tests/ed037_command_egress.check.py` 退出码为 1。
- **NFR-2**：差异只允许出现第 9 节那一个新文件。生产模块与 ED-040 文件保持不动。
  - AC-NFR2.1：命令 `git diff --name-only` 的结果与第 9 节逐字一致，且没有依赖清单变更。

## 7. 测试命令

运行前准备：在仓库根目录执行。需要能导入本仓库的 Python 3.10 或更高（本机用 `python3.12`）以及 `pytest`。不需要网络、模型凭据、Docker、真实 `bwrap` 或真实 `sandbox-exec`。根目录 `tests/conftest.py` 的 autouse 会把 `HOME` 指到临时目录；本文件不另外起服务。

```bash
python3.12 -m pytest tests/ed037_command_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "skip|xfail|socket|httpx|create_ma_app|policy.check" tests/ed037_command_egress.check.py
```

第二条期望退出码 1。第一条期望退出码 0，且输出里没有跳过。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed037_command_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：退出码为 0 且无跳过，表示通用命令网络控制（整网 `deny` / `inherit`）的离线合成测试通过，C-01 的 `status` 可记 `passed`，`reason` 的第一段记 `generic=passed`。同一份 `reason` 的第二段必须仍是 `domain_policy=blocked`。退出码 0 不表示域名策略已实现或已实测。收集失败或缺少解释器记 `generic=blocked`；断言不符记 `generic=failed`。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 `tests/ed037_command_egress.check.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
tests/ed037_command_egress.check.py
```

- 不得碰的文件或函数：`agenticx/managed/egress_policy.py` 的 `check` 与 `command_network`；`agenticx/runtime/command_sandbox.py` 的 `build_command_sandbox_plan`、`_macos_profile`、`_bubblewrap_argv`；`agenticx/cli/agent_tools.py` 的 `_managed_command_network` 与 `_apply_command_sandbox`；`agenticx/managed/credential_extension.py`；`agenticx/managed/host/actor.py`；`tests/managed/test_mcp_session.py`；`tests/managed/ed040_connector_status.check.py`；`tests/managed/test_egress_policy.py`；`tests/test_command_sandbox_network.py`；`tests/test_agent_tools_egress_guard.py`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
