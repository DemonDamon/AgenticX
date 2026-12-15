# ED-049 会话事件与审计记录脱敏留痕

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `3d01ba4c8d3914f5b2b973f859e9b6831118ccf2`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

会话事件、任务日志与沙箱审计记录在正常业务回放中可追溯且不显露秘密原文：已知秘密只以占位符或脱敏标记出现，调用时间、工具与结果字段完整可核；未配置范围内的敏感内容识别不作任何宣称。

口径冻结如下，实施与验收时不得改名：

- **已知秘密值**：仅指已登记到会话脱敏器的秘密原文（凭据解析得到的真实值）。脱敏是按已知值精确匹配替换，不是敏感内容识别器；未登记的秘密、个人信息或任意敏感文本不在本计划结论内（复核口径：日志脱敏不证明敏感内容识别与拦截）。
- **占位符**：环境型凭据进入沙箱命令环境时是不透明占位值（`agxsec_` 前缀格式），真实值只在出网改写环节被替换使用；日志与事件中出现占位符属正常业务呈现，不等于泄漏。
- **留痕字段**：事件行含时间戳与序列、工具使用行含工具名与输入、工具结果行含结果内容；沙箱审计条目含时间、沙箱标识、操作、代码哈希、退出码与耗时。本计划核对这些字段的可追溯完整性，不核对任何超出其定义的内容分类。
- **依赖单列**：ED-042（会话边界）是本计划的外部依赖，仅在此单列、不在本计划运行其跨会话用例、更不以同会话证据替代其验收；跨会话不可见的结论须由其专项交付（见 FR-4）。
- **复核定位**：按复核口径（`../wave0/02-review.md:11`），本项暂不计入已有待验；原表「A已有待验」标签已被复核推翻，本计划不沿用该计数，离线结论只证明下述分项。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节把 ED-049 列入 W2 的 WT02 清单 `034–049、103`）。Wave 0 复核口径（`../wave0/02-review.md:11`，优先于 `../wave0/02.md` 原表）：日志脱敏不证明敏感内容识别与拦截，暂不计入已有待验。原表缺口为「事件/日志/审计不出现密钥原文，敏感字段为占位或脱敏标记，审计含时间/工具/结果」，依赖列为 ED-042（`../wave0/02.md` 的 ED-049 行）；新基线核实后确认：已知值脱敏与占位符链路真实存在且单测覆盖较好，审计条目的字段级留痕可核，但敏感内容识别不在产品语义内，须按第 1 节口径收窄结论。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 脱敏器按已知值精确匹配：短于 8 字符的值被忽略，长值优先，多值合并为单一正则，替换为带标签的脱敏标记；深度替换保持结构与键名不变 | `agenticx/managed/redaction.py` 类 `SecretRedactor`（方法 `redact`、`redact_obj`）、常量 `REDACT_MIN_LEN` | 16、20-83 |
| 流式脱敏防跨分片泄漏：分片尾部可能切断秘密前缀时先扣留尾部再输出，冲洗时统一替换 | `agenticx/managed/redaction.py` 类 `StreamRedactor` | 86-120 |
| 进程级日志工厂统一脱敏：日志记录工厂包装后对消息与异常文本统一替换，失败时保留原记录回退 | `agenticx/managed/redaction.py` 函数 `install_log_redaction` 与类 `ProcessSecretRegistry` | 123-181 |
| 会话事件在落库前脱敏：凭据扩展每轮以会话凭据构建脱敏器并登记到会话，事件追加时对整个事件对象深度替换后才写事件日志 | `agenticx/managed/host/actor.py` 类 `SessionActor` 方法 `append`；`agenticx/managed/credential_extension.py` 类 `CredentialExtension` 方法 `before_turn`、`after_turn` 的登记与注销 | actor.py:177-180；credential_extension.py:85-150 |
| 命令环境只放占位符：环境型凭据在沙箱命令环境里是占位值，真值只在出网 URL 改写与请求头组装环节按主机规则替换；占位符格式固定为 `agxsec_` 加 32 位十六进制 | `agenticx/managed/credentials.py` 函数 `new_placeholder` 与本地凭据提供者；`agenticx/managed/egress_policy.py` 类 `SessionEgressPolicy` 方法 `command_env`、`rewrite_url`、`headers_for` | credentials.py:174-175、197-260；egress_policy.py:55-87 |
| 沙箱审计条目不落代码原文：条目只保存代码的截断哈希（SHA-256 前 16 位十六进制），并带时间戳、沙箱标识、操作、退出码、耗时、后端与语言；按沙箱标识可查 | `agenticx/sandbox/audit.py` 类 `AuditEntry`、`SandboxAuditTrail` 方法 `record`、`query`；类 `SandboxBase` 方法 `_audit_record`（各后端执行成功或返回结果后调用） | audit.py:22-119（哈希在 79）；base.py:81-98 |
| 既有脱敏单测已覆盖四面：最长优先与最小长度、深度对象替换、分片流不泄漏、日志工厂的消息与异常文本 | `tests/managed/test_redaction.py` 测试 `test_longest_first_and_min_len`、`test_redact_obj_deep`、`test_stream_redactor_split_secret`、`test_log_factory_redacts_message_and_exception` | 21、37、52、65 |
| 既有会话级先例：注入秘密的环境变量不出现在任务事件与日志文件中（脱敏后断言），以及凭据桥接全链中的占位符与脱敏标记断言 | `tests/managed/test_session_tasks.py` 测试 `test_task_events_do_not_contain_env`；`tests/managed/test_credential_broker_e2e.py`（占位符与日志断言面） | test_session_tasks.py:339-365；见文件 |
| 事件与审计的可追溯字段同源：事件行含标识、会话、序列与创建时间，工具使用行含工具名与输入，工具结果行含内容与错误标记；审计条目含上述代码哈希面字段——两套留痕的字段集合即本计划 FR-3 的核对面 | `agenticx/managed/protocol.py` 的事件基类与工具事件类型；`agenticx/sandbox/audit.py` 类 `AuditEntry` | protocol.py:202-280；audit.py:22-40 |
| ED-042 的既有单测只证明会话目录边界拒绝，不证明审计可见范围；其专项计划尚未登记（本轮核查时无 ED-042 计划文件），故本计划把依赖单列为外部依赖而非已交付事实 | `tests/test_session_boundary.py` 测试 `test_foreign_session_directory_is_rejected`；计划登记检索范围（无 ED-042 文件） | 18 |
| 专项只以显式完整路径运行（`*.check.py` 不匹配默认收集模式），解释器须满足 `requires-python >=3.10`；本计划轮次只读源码，不触真实配置、数据、密钥或日志文件 | `pyproject.toml` 的 `[tool.pytest.ini_options]` 与字段 `requires-python` | 305-308；15 |

## 3. In scope / Out of scope

### In scope

- 新增产品层专项测试文件 `tests/managed/ed049_audit_redaction.check.py`，含三段离线核对（全部合成无害样本、临时根隔离）：
  1. 会话事件追溯展示：以运行时生成的唯一普通合成标签（非凭据）经脚本回复与回声任务出现，断言事件行与任务日志按同一任务标识关联且时间、工具、结果字段可核。注册秘密在会话事件中的脱敏显示无法用现有非凭据接缝证明，该分项记 blocked（见 FR-2 后半），不模拟凭据存储、不回显环境变量。
  2. 沙箱审计留痕：以真实沙箱执行（含审计轨迹注入）后逐行解析落盘 JSONL，按同一沙箱标识、操作与代码哈希匹配本次操作，断言时间、操作、退出码与查询结果一致且代码明文、标签原文不出现在审计文件全文中；无文件、空文件或无无关匹配记录均不通过。
  3. 既有脱敏单测只复跑取证，不新增其断言面、不改其文件。
- 每段全部断言通过后经终端reporter输出结构化记录（前缀 `ED049_AUDIT_RECORD`，字段见 FR-2/FR-3），只含标识、字段名、计数与类别标记，不含被脱敏原文、不含原始消息全文或凭据。

### 待确认决策（未确认前对应结论 blocked，不得在实施中拍板）

- D1 识别范围：脱敏严格限于已登记的已知秘密值；是否扩展到未知模式（个人信息、未登记口令形态等）识别，须先冻结识别规则与误报口径再立项。确认前不得以本计划证据宣称敏感内容识别或拦截能力。
- D2 最小长度：短于 8 字符的已登记值不被脱敏是现行语义。该下限是否接受为正式口径、短秘密的替代保护是否另行存在，须确认；本计划只如实登记该边界。
- D3 占位符在命令内的语义：沙箱内命令读到环境变量时得到占位符而非真值；业务上依赖在沙箱内使用真值的用法不在本计划验收内，其兼容口径（改写仅发生在出网环节）须在交付说明中如实标注。
- D4 管理员可见面：交付环境中管理员经哪个界面查看会话事件与审计记录、可见字段与留存期为何，须以交付产品为准冻结后才可整项签收；本地合成结论不替代该可见面证据。
- D5 审计留痕的权威源：会话事件与沙箱审计是两套记录（前者以会话序列为序、含工具与结果，后者以沙箱标识为序、含代码哈希与耗时）。交付核对以哪套为准、两套如何对账，须确认；未确认前两套分别登记、互不冒充。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁零（串行前置未满足）：串行前置任一专项复跑失败时记 blocked。ED-042 在此不作运行门禁、仅作外部依赖单列（FR-4）：不运行其跨会话用例、不以任何同会话证据替代其验收，其结论缺席不阻塞同会话分项、但跨会话结论恒 blocked。
- 门禁一（产品链前置）：复跑既有真实会话用例 `tests/managed/test_session_tasks.py` 中 `test_session_stays_running_until_task_done` 与 `test_task_events_do_not_contain_env`；任一失败记 blocked。
- 门禁二（脱敏面漂移）：若事件追加脱敏、占位符注入或审计哈希写入任一锚点已移动导致字段不可核，记 blocked 并按新锚点修订本计划；禁止以内部对象状态冒充对外显示结果。
- 门禁三（真实数据越界）：任何环节触及真实配置、真实密钥、真实日志或真实会话数据即停工；全部样本必须是测试内合成字面量与临时根产物。
- 门禁四（断言不符）：真值出现在任一被断言的显示面（事件行、工具结果、任务日志、审计文件）时记 failed 并停工回报其字段与面；禁止修改脱敏器、事件追加路径或审计实现来凑绿。

### Out of scope

- 不做漏洞发现、探测或绕过：不尝试未登记秘密的注入、不构造分片攻击、不验证脱敏可绕性；流式分片不泄漏只以既有单测为据。
- 不做敏感内容识别或拦截验收（D1）；不核对个人信息分类、意图识别或任何拦截策略。
- 不跨会话操作、不冒充 ED-042 的隔离结论；不读写任何真实日志文件与凭据存储（合成凭据只经测试内夹具与临时根）。
- 不改脱敏器的最小长度、占位符格式、审计字段集合或任何缺省值；缺口只登记、不在本计划修复。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产（秘密样本为虚构字面量）、不自动提交推送合并部署、不以替身冒充实测（会话事件与审计条目均来自真实产品路径的落库产物）、不预建原生应用。
- 不写台账与契约记录文件；不激活本计划（本轮仅起草）；不实施代码。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分，并为 C-02/C-03 提供留痕原始事实。本计划不改变任何冻结字段、状态名或错误码。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节局部命令只支撑离线三段结论；整项记 `passed` 须交付环境含管理员可见面证据（FR-5）。任一断言面出现真值记 `failed`；缺交付可见面或 D1–D5 有阻塞性未决记 `blocked`，不得以单测通过改写。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：留痕记录只引用会话/任务/沙箱标识与字段类别，供联验按标识对齐；被脱敏原文永不进入任何记录文件。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：交付结论须绑定实际交付环境中的管理员可见面与运行时留痕路径；合成凭据与临时审计文件只属局部回归数据，不得冒充 C-03 环境事实或写入任何环境记录。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：脱敏标记形态 `[REDACTED:<label>]`；占位符前缀 `agxsec_`；审计字段 `timestamp`、`sandbox_id`、`operation`、`code_hash`、`exit_code`、`duration_ms`、`backend`、`language`；事件字段 `seq`、`created_at` 与工具事件的 `name`、`input`、`content`、`is_error`。

## 5. 改动清单

### 5.1 新增专项文件 `tests/managed/ed049_audit_redaction.check.py`

- 位置：仓库根目录 `tests/managed/` 下新建文件，与前七棒同级，适用该目录自动夹具；后缀 `.check.py` 只以显式完整路径运行。
- 改之前：文件不存在；脱敏单测已覆盖纯函数与流式/日志工厂面，但真实会话事件行与沙箱审计文件是否不显真值、无同链可核的回放断言。
- 改之后：文件包含会话级脱敏驱动、审计条目核对与三组断言。伪代码如下（实施时按此写实，导入路径、函数名、常量与记录字段不得改动）：

```python
"""ED-049 audit redaction traceability over real session/sandbox paths."""

from __future__ import annotations

import asyncio
import hashlib
import json
import time
import uuid
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host.app import create_ma_app
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from agenticx.sandbox import Sandbox, SandboxType
from agenticx.sandbox.audit import SandboxAuditTrail
from tests.managed.conftest import make_config

MARKER = f"ed049-ordinary-{uuid.uuid4().hex[:12]}"  # ordinary label, not a credential


async def test_session_events_trace_ordinary_marker(tmp_path, monkeypatch, request):
    # Ordinary-label traceability only: a scripted reply and one echo
    # task carry the unique marker; display rows and the task log are
    # correlated by task_id and checked for time/tool/result fields.
    # Registered-secret redaction inside session events has no
    # non-credential seam here and stays blocked (FR-2 second half).
    ...
    events = await _events(client, session_id)
    # 运行中回执只负责关联任务；以相同任务的完成输出核对实际业务标记。
    assert created["tool"]["tool_use_id"] == use_id
    assert created["task_id"] == completed["task_id"] == task_id
    assert completed["state"] == "succeeded" and MARKER in completed["result"]["output"]
    log_path = workdir / f".ma/tasks/{task_id}.log"
    assert log_path.is_file() and MARKER in log_path.read_text(encoding="utf-8")
    _emit(request, {"session_id": session_id, "surface": "session_traceability",
                    "task_id": task_id, "marker_in_events": True,
                    "log_exists": True})


async def test_sandbox_audit_entry_traceable_without_plaintext(tmp_path, request):
    code = f"print('{MARKER}')\nprint('ed049-audit-ok')"
    trail = SandboxAuditTrail(log_dir=str(tmp_path / "audit"))
    async with Sandbox.create(
        type=SandboxType.CODE_INTERPRETER, backend="subprocess", audit_trail=trail
    ) as sandbox:
        result = await sandbox.execute(code)
        assert result.success is True
        sandbox_id = sandbox.sandbox_id

    files = sorted((tmp_path / "audit").glob("*.jsonl"))
    assert files, "audit log file must exist"
    parsed = [json.loads(line) for f in files
              for line in f.read_text(encoding="utf-8").splitlines() if line.strip()]
    assert parsed, "audit JSONL must be non-empty"
    expected_hash = hashlib.sha256(code.encode("utf-8")).hexdigest()[:16]
    matched = [e for e in parsed
               if e.get("sandbox_id") == sandbox_id
               and e.get("operation") == "execute"
               and e.get("code_hash") == expected_hash]
    assert matched, "this operation's audit entry must be present"
    for entry in matched:
        assert entry["timestamp"] > 0 and entry["exit_code"] == 0
    queried = [e for e in trail.query(sandbox_id=sandbox_id, operation="execute")
               if e.code_hash == expected_hash]
    assert [(e.timestamp, e.operation, e.exit_code, e.code_hash) for e in queried] == \
        [(e["timestamp"], e["operation"], e["exit_code"], e["code_hash"]) for e in matched]
    raw = "".join(f.read_text(encoding="utf-8") for f in files)
    assert MARKER not in raw
    assert code.splitlines()[0] not in raw
    _emit(request, {"sandbox_id": sandbox_id, "surface": "sandbox_audit",
                    "literal_leaked": False, "entry_count": len(matched)})
```

为什么这样写：会话级只断言普通唯一标记在两个真实显示面（事件行与任务日志）按同一任务关联且时间、工具、结果字段齐全，断言对象是落盘显示产物本身；注册秘密的会话级脱敏显示没有非凭据生成接缝，按 FR-2 后半记 blocked，不模拟凭据存储、不回显环境变量凑数。审计组逐行解析落盘 JSONL 并按同一沙箱、操作与代码哈希匹配本次执行，再与查询结果逐字段对账——文件缺失、空文件或只有无关记录时断言在存在性一层即失败，不进入全文零命中判定。唯一标记只存在于测试进程与临时根，测试结束即消失。

实施时硬性约束：

- 不得给专项文件内任何用例加跳过或预期失败装饰；不得把断言对象换成脱敏器返回值或内部字典替身——显示面必须是事件接口读回的行与落盘文件。
- 唯一业务关联标记由测试在运行时生成普通字面量，只允许出现在临时根产物与断言对象中；结构化记录只输出计数与类别，不回显标记原文（断言失败时看字段定位即可），更不得引入任何凭据字面量充当标记。
- 审计组只用 subprocess 后端与固定回声代码；不访问网络、不启真实容器。
- 文件名保持 `*.check.py` 且只显式路径运行；同一显式路径命令在交付环境复跑是整项签收的唯一产品层复跑方式（FR-5），本轮离线结论上限见第 7.1 节。

## 6. FR / NFR / AC

- **FR-1（复用既有覆盖，离线）**：已知值脱敏的纯函数语义如既有实现，WHEN 以既有脱敏测试集驱动深浅值、深度对象、分片流与日志工厂四面，THEN 长值优先、阈值以下不登记、深度替换不改键名、分片不泄漏、日志消息与异常文本均被替换，既有四测试全绿。
  - AC-1.1：复跑 `python3.12 -m pytest tests/managed/test_redaction.py::test_longest_first_and_min_len tests/managed/test_redaction.py::test_redact_obj_deep tests/managed/test_redaction.py::test_stream_redactor_split_secret tests/managed/test_redaction.py::test_log_factory_redacts_message_and_exception -q` 退出码为 0；其范围只证明已知值替换语义，不证明敏感内容识别（D1）。
- **FR-2（会话事件追溯展示，普通标记）**：事件行与任务日志按同一任务关联可核，WHEN 唯一普通业务标记经脚本回复与回声任务两路出现，THEN 两路显示面均含该标记、任务日志文件按任务标识存在且含标记、事件行的序列与时间及工具名、结果字段齐全，会话正常终态；已注册秘密在会话事件中的脱敏显示没有非凭据接缝可证，该分项记 `blocked`，不以本条普通标记结论冒充。
  - AC-2.1：专项文件中测试函数 `test_session_events_trace_ordinary_marker`，断言点为两路标记可见、日志文件存在且按任务标识关联、终态正常，全部通过后输出一条 `ED049_AUDIT_RECORD`；运行命令 `python3.12 -m pytest tests/managed/ed049_audit_redaction.check.py::test_session_events_trace_ordinary_marker -q` 退出码为 0。脱敏分项的 blocked 状态在记录中单独登记（`surface="session_redaction"`、`blocked_reason="no_non_credential_seam"`），不得与本条通过结论合并表述。
- **FR-3（沙箱审计留痕，逐行解析）**：本次操作的审计记录存在、可匹配且与查询一致，WHEN 以注入审计轨迹的真实沙箱执行含唯一标记的固定代码，THEN 落盘 JSONL 文件存在且非空、逐行解析后按同一沙箱标识、操作类型与代码哈希匹配到本次执行的条目至少一项、每条匹配项的时间为正有限数且退出码与实际结果一致、查询返回与落盘匹配项在时间/操作/退出码/哈希四字段上逐条相等、全文不含标记原文与代码首行明文；无文件、空文件或只有无关记录时任一前项即失败，不得以空消费通过。
  - AC-3.1：测试函数 `test_sandbox_audit_entry_traceable_without_plaintext`，断言点为上述存在性、四字段对账与全文零命中；运行命令 `python3.12 -m pytest tests/managed/ed049_audit_redaction.check.py::test_sandbox_audit_entry_traceable_without_plaintext -q` 退出码为 0。
- **FR-4（ED-042 外部依赖，仅列示）**：跨会话边界不属本计划验收面，WHEN 核对本计划的记录与结论是否被外推为跨会话隔离证据，THEN 本计划只单列 ED-042 为外部依赖、其专项就绪与否不在本计划运行、其既有跨会话用例不在本计划复跑也不作替代验收，跨会话结论恒以其专项交付为准（本计划记 `blocked` 于该面，同会话分项不受牵连）。
  - AC-4.1：运行 `rg -n "ED-042" .cursor/plans/pending/2026-12-15-ed-049-audit-redaction.plan.md`（在集成树根目录执行）应命中依赖单列段落即登记依赖已列示；本计划不运行任何跨会话用例、不以其结果改写 FR-1 至 FR-3 结论。
- **FR-5（整项签收，实际交付环境与管理员可见面）**：整项完成须在实际交付环境让管理员在其可见面核对留痕，WHEN 验收人在交付环境以合成业务样本产生一次调用后查看会话事件与审计记录，THEN 两面均不见秘密原文、敏感字段为占位或标记、且时间/工具/结果可逐条追溯；缺可见面证据或 D1–D5 任一阻塞性未决时整项记 `blocked`。
  - AC-5.1：交付环境由验收人执行：以合成样本完成一次调用后在管理员可见面留存事件与审计视图并逐项核对零明文与字段完整；离线合成结论不得改写该结论。缺任一面证据时记 `blocked`。
- **NFR-1**：全部工作只用普通合成标记与既有离线覆盖，不触真实配置/数据/密钥/日志，不做漏洞发现、探测绕过或跨会话操作，不连网、不启服务；缺真实会话链、缺串行前置或显示面不可核时必须非零或记 blocked，不得以纯函数单测冒充显示面证据。运行口径统一为 `python3.12` 加 `--import-mode=importlib` 显式路径，不以其他解释器版本的成败作门禁。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed049_audit_redaction.check.py` 应退出码 1（无命中）；以第 7.1 节局部命令在 `python3.12 --import-mode=importlib` 口径下复跑应退出码为 0 且无跳过；串行前置以 ED-031 至 ED-036、ED-047、ED-103、ED-034 产品层显式命令复跑留证（见第 7 节），任一失败按门禁零记 blocked。

## 7. 测试命令

运行前准备：

- 串行前置先行：依次以 `python3.12` 显式路径加 `--import-mode=importlib` 复跑 ED-031、ED-032、ED-033、ED-035、ED-036、ED-103、ED-047、ED-034 八份专项文件；任一失败按门禁零停工。ED-042 仅作外部依赖单列，不运行其跨会话用例、不作替代验收（见 FR-4）。
- 解释器满足 `requires-python >=3.10`；依赖与同目录既有托管测试相同（`pytest`、`pytest-asyncio`、`httpx`），经 ASGI 直连应用，不需真实端口、数据库或凭据文件（合成凭据只入临时存储）。
- 操作系统命令沙箱须存在（`sandbox-exec` 或 `bwrap`），否则按门禁记 blocked；全部样本在临时根内运行。
- 显式路径口径与前八棒相同：文件名 `*.check.py` 只以写出完整路径的命令运行。

```bash
python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed103_environment_policy.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed047_tool_approval.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed034_confirmation_ui.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/ed049_audit_redaction.check.py -q --import-mode=importlib
python3.12 -m pytest tests/managed/test_redaction.py -q --import-mode=importlib
```

前八条为串行前置与门禁证据，第九条为本计划 Python 侧局部判定，第十条为复用覆盖；整项签收按 FR-5 在交付环境以管理员可见面另行全链复核。

### 7.1 完成判定

- 局部判定命令：`python3.12 -m pytest tests/managed/ed049_audit_redaction.check.py -q --import-mode=importlib`
  退出码为 0 且无跳过时，仅记离线可证分项成立（既有脱敏语义、普通标记追溯、审计逐行对账）；会话级注册秘密脱敏显示分项记 `blocked`（无非凭据接缝，见 FR-2 后半），ED-042 仅外部依赖列示、不作运行门禁或替代验收。退出码非 0 时环境或产品链不可用记 `blocked`，断言不符（任一显示面出现不应出现的明文）记 `failed`。本机通过不标记整项完成，本项亦不计为已有待验。
- 整项签收：须在实际交付环境以管理员可见面完成 FR-5 全链且 D1–D5 无阻塞性未决时方记整项完成；缺可见面证据、发现明文留存或缺交付记录时记 `blocked`/`failed`（明文留存按断言不符记 `failed`）。禁止以纯函数单测、同会话证据或组件测试拼凑冒充管理员可见面与敏感内容识别结论。

## 8. 回滚方式

本计划不改生产代码与任何脱敏缺省值，回滚即删除新增专项文件 `tests/managed/ed049_audit_redaction.check.py`；测试内合成标记与临时审计文件随进程结束消失，无残留。触发任一门禁时停工回报，不修改脱敏器、事件追加路径或审计实现来迁就断言。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed049_audit_redaction.check.py
```

- 不得碰的文件或函数：`agenticx/managed/redaction.py` 全部；`agenticx/managed/credentials.py` 的凭据解析与占位符；`agenticx/managed/credential_extension.py` 的登记与回合钩子；`agenticx/managed/host/actor.py` 的事件追加脱敏段；`agenticx/managed/egress_policy.py` 的改写面；`agenticx/sandbox/audit.py` 全部与 `agenticx/sandbox/base.py` 的审计记录点；`tests/managed/test_redaction.py`、`tests/managed/test_w4_vault_gate.py`、`tests/managed/test_session_tasks.py`、`tests/test_session_boundary.py`、`tests/test_sandbox_audit.py`；ED-031 至 ED-036、ED-047、ED-103、ED-034 的专项测试文件；主规划与前九棒计划、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
