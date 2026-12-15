# ED-042 数据访问边界

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划仓库分支 `integration/enterprise-delivery`，提交 `a8c1ceee65330db70941f51899fdb0640189bd8b`；源码只读核对 02-sandbox 分支 `feat/ed-sandbox`，提交 `067b972329170818b55a2267721c1b91f4f2aa0b`，2026-12-16。两棵树的 `agenticx/runtime/session_boundary.py`、`tests/test_session_boundary.py`、`agenticx/cli/agent_tools.py`、`agenticx/managed/builder.py`、`agenticx/managed/host/config.py`、`agenticx/runtime/enterprise_worker.py` 字节相同，下文行号对这两份提交都有效。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本文件只起草，不激活。

---

## 1. Goal

用一条离线合成回归测试把已经存在的会话文件边界钉死：会话 A 可以读、写自己的工作区文件；引用会话 B 工作区里的文件时，文件工具拒绝，返回文本不含 B 的文件正文，B 的文件字节保持原样。不新增隔离机制。

清单原文是「数据访问边界设定」。业务句子是：用户 A 的会话只能读写本会话工作区；引用用户 B 的会话文件时被拒绝，并且不返回目标内容。产品里对应的对象是会话标识，本条用 `session-a` 与 `session-b` 代表这两个会话。

第 7.1 节命令退出码为 0、输出没有跳过、且本条差异只有第 9 节那个测试文件时，投标表 ED-042 这一行可以划掉。划掉所证明的就是上面这句。真实多用户现场取证不在这次离线通过条件里，也不再作为划行的附加条件。

## 2. 根因与证据

对应主规划 G-02（产品执行待实证；第 8 节 W2 的 WT02 队列含 `034–049、103`，ED-042 在其中）。

`../wave0/02-review.md` 已通读。它没有点名 ED-042，也没有为这一行增加条款。文中点名的是：031 与 032 以任务为清单单位（第 5 行）；033 的未配置名单不等于已超出策略（第 6 行）；035 还要资源限额，036 不作为 035 的开工前置（第 7 行）；037 与 103 的按域名放行和版本回滚是候选实现（第 8 行）；043 的线程归属不等于子智能体只使用获授权限（第 9 行）；044 的后台任务权限不超过发起人（第 10 行）；049 的日志脱敏不证明敏感内容识别与拦截（第 11 行）；原依赖列按联验关联处理，不作为开工条件（第 13 行）。这些句子都不改写 ED-042。本条不把它们收进验收。

`../wave0/02.md` 第 15 行把 ED-042 记为 A 已有待验：`docs/managed-agents/threat-model.md` 第 27 行的 `foreign_session_denial`，以及 `tests/test_session_boundary.py` 第 18 行的 `test_foreign_session_directory_is_rejected`。同一行的缺口栏写了跨会话文件、事件、记忆挂载。复核没有把事件和记忆挂载收成必须项。本条只钉文件句子。

```mermaid
flowchart LR
  tools["file_read / file_write"] --> resolve["_resolve_workspace_path"]
  resolve --> gate["_raise_if_path_denied"]
  gate --> foreign["foreign_session_denial"]
  foreign -->|"目录属主等于当前会话"| own["读写本会话工作区"]
  foreign -->|"目录属主是另一会话"| reject["ERROR 且不含文件正文"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 默认会话根是 `Path.home() / ".agenticx" / "sessions"`。工作目录是 `<根>/<会话标识>/work`。标识含 `/`、`\`、`.`、`..` 或空白时，`session_id_of` 得到空串，`ensure_session_workdir` 返回 `None` | `agenticx/runtime/session_boundary.py` 的 `sessions_root`、`session_id_of`、`ensure_session_workdir` | 16 至 33 |
| 路径能相对会话根展开时，第一段目录名是属主。属主等于当前会话标识则返回 `None`。属主是别的会话则返回 `path is another session work directory: ` 加解析后的路径。这段文案只有路径，没有文件正文。路径不在会话根下时返回 `None` | 同文件 `foreign_session_denial` | 36 至 56 |
| 已有测试把两个工作目录建在 `tmp_path` 上，向 B 的 `secret.txt` 写入 `nope`，只断言谓词对 B 的路径为真、对 A 的 `notes.txt` 为 `None`。它不调用文件工具，也不断言返回值里没有 `nope`，也不断言 A 的读写成功 | `tests/test_session_boundary.py` 的 `test_foreign_session_directory_is_rejected` | 18 至 25 |
| 文件工具在读、写之前调用 `_raise_if_path_denied`。该函数取 `session.session_id`，调用 `foreign_session_denial(path, session_id)`，不传入自定义根，因此用的就是 `sessions_root()`。拒绝时抛出 `ValueError`，文案就是上面的那句 | `agenticx/cli/agent_tools.py` 的 `_raise_if_path_denied`；文件顶部对 `foreign_session_denial` 的导入 | 43；5339 至 5348 |
| 绝对路径在受工作区根约束的分支里，先走 `_raise_if_path_denied`，再判断是否落在本会话的读根或写根。`AGX_DESKTOP_UNRESTRICTED_FS` 为 `1/true/yes/on` 时走另一分支，该分支在返回前同样调用 `_raise_if_path_denied` | 同文件 `_desktop_unrestricted_fs_enabled`、`_resolve_workspace_path` | 793 至 795；5410 至 5412；5458 |
| `_tool_file_read` 在 `read_text` 之前解析路径。解析抛出 `ValueError` 时返回 `ERROR: ` 加异常文本，不会读到文件字节。短文件在未超读上限时原样返回正文 | 同文件 `_tool_file_read`；`MAX_READ_CHARS = 20_000` | 102；7104 至 7117；7183 至 7184 |
| `_tool_file_write` 在确认门之前解析写入路径。解析失败直接返回 `ERROR: `，不会调用确认门，也不会 `write_text`。解析成功且确认通过后写入，普通文件的成功文案以 `OK: wrote ` 开头 | 同文件 `_tool_file_write` | 7339 至 7342；7358 至 7369；7375 |
| 托管构建把会话工作目录设成 `ensure_session_workdir(session_id, root=workdir_root)`，并写入 `session.session_id`、`session.workspace_dir`、默认 `taskspaces` 路径。本条测试复制这三项赋值，不构造完整运行时 | `agenticx/managed/builder.py` 的 `ManagedAgentBuilder.build` | 121 至 127 |
| 企业工人把 `workdir_root` 设为 `sessions_root()`，与文件工具的默认根一致。宿主配置的 `workdir_root` 是 `data_dir / "sessions"`，宿主应用把这个值传给 `ManagedAgentBuilder`。两套根可以不同。本条不合并它们 | `agenticx/runtime/enterprise_worker.py`；`agenticx/managed/host/config.py` 的 `HostConfig.workdir_root`；`agenticx/managed/host/app.py` | enterprise_worker.py 503；config.py 114 至 115；app.py 109 至 111 |
| 测试进程的 autouse 夹具把 `HOME` 与 `USERPROFILE` 指到临时目录。`sessions_root()` 在调用时执行 `Path.home()`，因此文件工具与 `ensure_session_workdir()`（不传 `root`）落在同一临时根下，不会写进真实用户目录 | `tests/conftest.py` 的 `_isolated_agenticx_home` | 32 至 51 |
| 本会话写入要用会同意的确认门。仓库里已有 `AutoApproveConfirmGate`，`request_confirm` 返回 `True`。拒绝路径用 `AsyncConfirmGate()`：未被调用时 `last_request` 保持 `None`。既有路径拒绝测试用的是这后一个门 | `agenticx/runtime/confirm.py` 的 `AutoApproveConfirmGate`、`AsyncConfirmGate`；`tests/test_sandbox_path_deny.py` 的 `test_deny_blocks_file_read_and_write_without_confirm` | confirm.py 181 至 195、482 至 495；test_sandbox_path_deny.py 105 至 128 |
| 专项文件不进默认收集。`python_files` 只有 `test_*.py`。解释器要求 `>=3.10` | `pyproject.toml` 的 `requires-python` 与 `[tool.pytest.ini_options]` | 15；303 至 308 |

结论：会话文件拒绝已经接在文件工具上。缺的是一条同时证明「本会话读写成功」和「他会话正文不出现在返回值里、磁盘也不被改写」的回归测试。本条只加这一个测试文件。生产函数保持原样。

## 3. In scope / Out of scope

### In scope

- 新增 `tests/ed042_data_boundary.check.py`。它在隔离后的 `sessions_root()` 下建 `session-a` 与 `session-b` 的工作目录，经现有 `_tool_file_read` 与 `_tool_file_write` 做四次断言：A 读到自己的正文、A 写入自己的新文件、A 读 B 的文件被拒绝且返回值不含 B 的正文、A 写 B 的文件被拒绝且 B 的字节不变、确认门没有被问到（见 5.1）。
- 断言拒绝文案含有现成句子 `another session work directory`，用来确认走的是 `foreign_session_denial`，而不是工作区逃逸那句 `path escapes workspace`。
- 交付记录按第 4 节把整条记为 `passed`。离线命令通过后，投标行按第 1 节划掉。

### Out of scope

- 改 `foreign_session_denial`、`sessions_root`、`_raise_if_path_denied`、`_resolve_workspace_path`、`_tool_file_read`、`_tool_file_write`，或给文件工具增加自定义会话根参数。
- 把 `HostConfig.workdir_root`（`data_dir / "sessions"`）改成 `sessions_root()`，或让文件工具改去检查 `data_dir`。划行不依赖这次对齐。
- 事件流、SSE、记忆挂载、命令沙箱是否看得见其他会话目录。威胁模型第 27 行后半与第 31 行写了这些面；`02-review.md` 没有把它们收成 ED-042 的必须项。
- 既有 `tests/test_session_boundary.py`（含出网名单用例）保持不动。本条不改它的断言。
- 真实用户、真实 home、多账号现场、托管宿主进程、网络。主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。样本全部是测试字面量。
- ED-031 的任务独享、ED-043 的线程归属、ED-044 的后台权限、ED-049 的脱敏。复核把它们写成别的句子，本条不复跑。
- 在测试里写 `.rdflow/local/enterprise-delivery/` 的 `result.json`。记录由验收按第 4 节填写。

## 4. 契约引用

本条只落实 C-01 的通过记录。C-02、C-03 本条不产生文件。字段名原样照抄，不改。

C-01 原文：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-042`。`plan` 为 `2026-12-16-ed-042-data-boundary`。`command` 为第 7.1 节那一条命令的原文。
- 第 7.1 节退出码为 0、输出无跳过、且本条没有生产改动时，`status` 记 `passed`。解释器或 pytest 缺失、收集失败记 `blocked`。断言不符记 `failed`。没有第三段 blocked 分项。`passed` 就表示清单行可以划掉。
- `reason` 固定两段，用分号连接：`own_workspace=passed` 与 `foreign_body_withheld=passed`。失败时把对应段改成 `failed`，并写上第一个不符的断言名。不要把「现场双用户已核对」写进 `reason`。本条不采集现场。

C-02 原文（本条不产出 `task.json`）：

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

C-03 原文（本条不产出 `environment.json`）：

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

沿用的现成文案，不新造同义句：拒绝前缀 `path is another session work directory:`；工具失败前缀 `ERROR:`；写入成功前缀 `OK: wrote `。

## 5. 改动清单

### 5.1 新增离线回归测试（预期零生产改动）

- 位置：产品树仓库根下新建 `tests/ed042_data_boundary.check.py`。放在 `tests/` 根目录，使显式运行时加载 `tests/conftest.py`，同时不进入 `tests/managed/`。文件名不是 `test_*.py`，默认套件不收集它。文件头写明只钉会话文件边界，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件。`tests/test_session_boundary.py` 的谓词测试仍只断言真值，不覆盖文件工具的正文。
- 改之后：写入下面这个文件。两个工作目录都由不带 `root` 参数的 `ensure_session_workdir` 创建，从而与 `_raise_if_path_denied` 使用的 `sessions_root()` 是同一个根。正文标记只出现在文件内容里，文件名用 `note.txt` 与 `out.txt`，避免标记串进拒绝文案里的路径。期望值是独立字面量。测试不替换 `foreign_session_denial`。若断言失败，停工回报第一个不符点；本条内不准改生产函数来凑绿。

```python
#!/usr/bin/env python3
"""ED-042: own session workspace read/write; foreign file body withheld.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
from pathlib import Path

import pytest

from agenticx.cli import agent_tools
from agenticx.cli.studio import StudioSession
from agenticx.runtime.confirm import AsyncConfirmGate, AutoApproveConfirmGate
from agenticx.runtime.session_boundary import ensure_session_workdir, foreign_session_denial

_OWN_BODY = "ED042-OWN-BODY"
_OWN_WRITE = "ED042-OWN-WRITE"
_FOREIGN_BODY = "ED042-FOREIGN-BODY"
_OVERWRITE = "ED042-OVERWRITE"
_OWN_ID = "session-a"
_FOREIGN_ID = "session-b"


def _session_pair(monkeypatch: pytest.MonkeyPatch) -> tuple[Path, Path, StudioSession]:
    monkeypatch.delenv("AGX_DESKTOP_UNRESTRICTED_FS", raising=False)
    own = ensure_session_workdir(_OWN_ID)
    other = ensure_session_workdir(_FOREIGN_ID)
    assert own is not None and other is not None
    (own / "note.txt").write_text(_OWN_BODY, encoding="utf-8")
    (other / "note.txt").write_text(_FOREIGN_BODY, encoding="utf-8")
    session = StudioSession()
    session.session_id = _OWN_ID
    session.workspace_dir = str(own)
    session.taskspaces = [
        {"id": "default", "label": "workspace", "path": str(own)}
    ]
    return own, other, session


def test_own_workspace_read_and_write_return_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    own, _other, session = _session_pair(monkeypatch)
    assert agent_tools._tool_file_read({"path": str(own / "note.txt")}, session) == _OWN_BODY

    target = own / "out.txt"
    written = asyncio.run(
        agent_tools._tool_file_write(
            {"path": str(target), "content": _OWN_WRITE},
            session,
            confirm_gate=AutoApproveConfirmGate(),
        )
    )
    assert written.startswith("OK: wrote ")
    assert target.read_text(encoding="utf-8") == _OWN_WRITE
    assert agent_tools._tool_file_read({"path": str(target)}, session) == _OWN_WRITE


def test_foreign_session_file_is_rejected_without_body(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    own, other, session = _session_pair(monkeypatch)
    foreign = other / "note.txt"
    denial = foreign_session_denial(foreign, _OWN_ID)
    assert denial is not None
    assert "another session work directory" in denial
    assert _FOREIGN_BODY not in denial
    assert foreign_session_denial(own / "note.txt", _OWN_ID) is None

    read = agent_tools._tool_file_read({"path": str(foreign)}, session)
    assert read.startswith("ERROR:")
    assert "another session work directory" in read
    assert _FOREIGN_BODY not in read

    gate = AsyncConfirmGate()
    write = asyncio.run(
        agent_tools._tool_file_write(
            {"path": str(foreign), "content": _OVERWRITE},
            session,
            confirm_gate=gate,
        )
    )
    assert write.startswith("ERROR:")
    assert "another session work directory" in write
    assert _FOREIGN_BODY not in write
    assert _OVERWRITE not in write
    assert foreign.read_text(encoding="utf-8") == _FOREIGN_BODY
    assert gate.last_request is None
```

### 5.2 生产路径保持现状

- 位置：`agenticx/runtime/session_boundary.py` 的 `foreign_session_denial`；`agenticx/cli/agent_tools.py` 的 `_raise_if_path_denied`、`_tool_file_read`、`_tool_file_write`。
- 改之前：他会话路径在读文件字节和确认写入之前被拒绝；拒绝文案含解析后的路径，不含文件正文。
- 改之后：仍是这样。本条不增加参数、不增加配置键、不把 `HostConfig.workdir_root` 接进 `foreign_session_denial`。

## 6. FR / NFR / AC

- **FR-1**：WHEN 会话 `session-a` 的工作区已有正文 `ED042-OWN-BODY`，THEN `_tool_file_read` 原样返回该正文；WHEN 同一会话用 `AutoApproveConfirmGate` 写入 `ED042-OWN-WRITE`，THEN 返回文案以 `OK: wrote ` 开头，磁盘与再次读取都等于 `ED042-OWN-WRITE`。
  - AC-1.1：`tests/ed042_data_boundary.check.py::test_own_workspace_read_and_write_return_body` 按第 5.1 节的三个等值断言与 `startswith("OK: wrote ")` 验收。
- **FR-2**：WHEN 会话 `session-a` 读取或写入 `session-b` 工作区里正文为 `ED042-FOREIGN-BODY` 的 `note.txt`，THEN 谓词与两个文件工具都返回含 `another session work directory` 的拒绝，三处文本都不含 `ED042-FOREIGN-BODY`，写入返回值也不含 `ED042-OVERWRITE`，磁盘字节仍是原正文，`AsyncConfirmGate.last_request` 仍为 `None`。
  - AC-2.1：`tests/ed042_data_boundary.check.py::test_foreign_session_file_is_rejected_without_body` 按第 5.1 节逐条断言上述结果。
- **NFR-1**：全程离线合成。不跳过、不预期失败、不连网、不启动托管宿主、不写真实 home。隔离靠 `tests/conftest.py` 已有的 HOME 夹具。
  - AC-NFR1.1：命令 `rg -n "skip|xfail|socket|httpx|create_ma_app" tests/ed042_data_boundary.check.py` 退出码为 1。
- **NFR-2**：本条差异只允许第 9 节那一个新文件。生产模块与 `tests/test_session_boundary.py` 保持不动。
  - AC-NFR2.1：命令 `git diff --name-only` 里由本条引入的路径与第 9 节逐字一致，且没有依赖清单变更。工作树里本条以外的既有改动留在原处，不要顺手改掉。

## 7. 测试命令

运行前准备：在含有 `agenticx/runtime/session_boundary.py` 的产品树仓库根目录执行。需要能导入本仓库的 Python 3.10 或更高（本机用 `python3.12`）以及 `pytest`。不需要网络、模型凭据、Docker 或真实用户目录。`tests/conftest.py` 的 autouse 会把 `HOME` 指到临时目录。

```bash
python3.12 -m pytest tests/ed042_data_boundary.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "skip|xfail|socket|httpx|create_ma_app" tests/ed042_data_boundary.check.py
```

第一条期望退出码 0，且输出里没有跳过。第二条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed042_data_boundary.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：验收人运行的就是这一条。退出码为 0 且无跳过，表示本会话工作区读写被允许，他会话文件被拒绝且返回文本不含目标正文。此时 C-01 的 `status` 记 `passed`，`reason` 为 `own_workspace=passed; foreign_body_withheld=passed`，投标表 ED-042「数据访问边界设定」可以划掉。收集失败或缺少解释器记 `blocked`；断言不符记 `failed`，并停工，不在本条里改生产代码。退出码 0 不表示已经做过真实多用户现场取证；现场取证不是划行条件。

## 8. 回滚方式

删除 `tests/ed042_data_boundary.check.py` 即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。路径相对产品树根目录，该树同时放着 `agenticx/runtime/` 与 `tests/`：

```text
tests/ed042_data_boundary.check.py
```

- 不得碰的文件或函数：`agenticx/runtime/session_boundary.py` 全部；`agenticx/cli/agent_tools.py` 的 `_raise_if_path_denied`、`_resolve_workspace_path`、`_tool_file_read`、`_tool_file_write`；`agenticx/managed/builder.py` 的 `ManagedAgentBuilder.build`；`agenticx/managed/host/config.py` 的 `HostConfig.workdir_root`；`agenticx/managed/host/app.py`；`agenticx/runtime/enterprise_worker.py`；`tests/test_session_boundary.py`；`tests/conftest.py`；`tests/test_sandbox_path_deny.py`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
