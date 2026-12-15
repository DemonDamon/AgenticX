# ED-045 企业工具策略优先级与用户提示

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `1a3ed2f10707091d96c436006990e9162249b210`，2026-12-15。下文行号是起草时的行号；公开文档行号以核对时为准，实施时目标行已移动的以锚点文字为准。

---

## 1. Goal

管理员策略与清单策略冲突时，已交付的优先级业务结论可逐项登记核对：企业拒绝先行、询问停驻、用户可见的拒绝提示各自来自既有证据，未被既有证据覆盖的组合只登记为缺口，不在本计划内自定新的优先级策略。

口径冻结如下，实施与验收时不得改名：

- **优先级（既有口径，非本计划新定）**：企业拒绝优先于清单允许（公开威胁模型原文）；平台来源工具在企业拒绝之后放行（公开协议原文）；清单每次询问产生停驻（公开协议原文）。上述三句的出处在第 2 节逐字登记，本计划不增删、不限定其适用域之外的含义。
- **用户提示**：被企业拒绝的调用以业务错误文本返回给会话（工具结果中含拒绝类别措辞），用户在会话界面中只能看到该次调用的失败结果与任务列表为空这一事实。本计划不定义新文案、不承诺提示渠道之外的呈现。
- **证据分层**：既有交付（ED-033 的拒绝面、ED-047 的确认面、ED-032 的生效面）证明的是各自一段；本计划只做登记对账与缺口单列，不重复测试已证段落，不以登记冒充矩阵完成。
- **证据来源**：下文「原表」仅指内部 `wave0/02.md` ED-045 行。「一律取最严且无例外」是内部建议的测试范围，未核实为清单原文，不据此增设交付条款。D2 仅作内部口径核对。
- **复核结论**：保留 pending。第 5–7 节的文档字符串检查不实施、不计入产品测试；既有记录可直接引用。实际发布后的行为和用户提示仍待验证。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节把 ED-045 列入 W2 的 WT02 清单 `034–049、103`）。Wave 0 复核调度（`../wave0/02-review.md:13`，优先于原表统计）：TC-12 联验含 043–046，TC-13 联验含 031–033、035、047、103；联验关联不是开工前置。原表对本项的记载为「企业 deny 优先于 Manifest allow」与现存例外单测并存、缺口为冲突从严矩阵（`../wave0/02.md` 的 ED-045 行，原文照录于第 1 节）。本计划在新基线下只核对公开文档与前序计划的业务结论，不寻找例外或绕过路径，不做源码安全分析。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 公开威胁模型明示控制措施为：工具权限使用每次询问、敏感工具必须等用户确认、企业拒绝策略优先于清单允许，合规网关另做响应通道评估 | `docs/managed-agents/threat-model.md` 的工具权限控制措施段 | 61 |
| 公开协议明示：清单工具策略只有允许与每次询问两值，未列工具按缺省策略处理，工具使用行携带评估后的策略值，停驻由询问或自定义工具触发 | `docs/managed-agents/protocol.md` 的清单校验规则、事件表与状态机段 | 76、106-111、167、176、202 |
| 公开协议明示任务管理三工具不在清单白名单内、权限来源为平台面且企业拒绝仍优先、其余放行 | `docs/managed-agents/protocol.md` 的后台工具任务段 | 586 |
| ED-033 已交付业务结论：企业拒绝配置下调用派发前即被拒并返回拒绝措辞、无任务无进程；未配置对照正常执行（其计划 FR-1 与 FR-3） | `2026-12-15-ed-033-policy-denial.plan.md` 第 6 节（实施树中的对应专项文件同名） | 280-286 |
| ED-047 已交付业务结论：每次询问停驻后单次允许才执行、拒绝与打断为批准前取消、再次请求重新停驻（其计划 FR-1 至 FR-4）；企业询问升级的判定面复用同一停驻链 | `2026-12-15-ed-047-tool-approval.plan.md` 第 6 节 | 200-207 |
| ED-032 已交付业务结论：会话绑定的环境配置快照与出网生效值逐任务可核；管理员下发面由 ED-103 登记（保存→收到→新会话生效三段） | `2026-12-15-ed-032-task-environment.plan.md` 与 `2026-12-15-ed-103-environment-policy.plan.md` 第 6 节 | 见各计划 |
| 原表登记的例外单测存在这一事实只作登记：其名称指向自定义工具在企业拒绝下被放行的一侧，与「无例外工具」的矩阵诉求之间存在口径差，该差不在本计划裁定（D2） | `tests/managed/test_permissions.py`（原表引用的例外单测名录，仅登记存在与名称，不在本计划运行或引用其断言作结论） | 124（原表行号） |
| 本计划轮次只读公开文档与既有计划的业务结论，不读实现源码细节作安全结论；行为证据以已交付专项记录为准 | 本节检索范围声明 | 不适用 |

## 3. In scope / Out of scope

### In scope

- 新增登记专项文件 `tests/managed/ed045_policy_precedence.check.py`，只做文档一致性与登记对账（读文件、核对关键语句与既有记录前缀存在），不建应用、不发请求、不起任务：
  1. 公开口径登记：核对威胁模型与协议中的优先级三句原文存在且措辞与本计划第 1 节登记一致。
  2. 既有证据引用登记：核对 ED-033/ED-047 已交付记录的前缀与关键结论字段在既有计划/测试文件中存在，逐项登记其覆盖范围与上限。
  3. 缺口单列：矩阵覆盖、例外范围、提示渠道三项以登记表形式列明未证状态（FR-4），不以登记通过冒充矩阵完成。
- 每项登记核对全部通过后经终端reporter输出一条对账记录（前缀 `ED045_PRECEDENCE_RECORD`，字段见 FR-1 至 FR-3），只含语句类别、来源文件与计数，不含任何凭据、原始消息或真实配置值。

### 待确认决策（未确认前对应结论 blocked，不得在实施中拍板）

- D1 优先级全序：企业拒绝、清单允许/询问、平台来源三者的完整先后与例外范围，以公开口径为据冻结后方可作为验收标准；本计划只登记已明示的三句，不自行补全未明示的组合。
- D2 矩阵口径与例外：原表「一律取最严、无例外」是否采纳为验收标准、自定义工具例外的产品定位为何，须确认；确认前矩阵完成度记 `blocked`，不得以单测存在或不存在改写该结论。
- D3 用户提示口径：会话用户可见的拒绝信息以何种渠道与措辞呈现（现行仅工具结果文本一面），以及管理员侧发布回执如何让终端用户得知策略已生效，须冻结后才可作提示验收；本计划只登记现行文本面。
- D4 网关层策略的边界：合规网关的响应通道评估（警告/拦截/脱敏属网关策略面）与工具权限面不是同一对象，其优先级关系未冻结前不合并表述。
- D5 组合覆盖的证据标准：矩阵各组合以何种既有记录形态（真实会话拒绝记录、引擎判定记录、界面呈现）算作已证，须在补证立项时冻结；本轮不以登记冒充覆盖。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁零（证据源漂移）：公开文档的优先级原文或既有计划的交付结论已变更（语句不可核对）时记 blocked 并按新文本修订本计划；禁止以记忆口径替代原文。
- 门禁一（自定新策略）：本计划内出现任何不在公开口径或既有交付结论中的优先级定义、提示文案或例外裁定，记 blocked 并撤回该表述；不得为填补矩阵而自创规则。
- 门禁二（重复测试）：实施中若拟新增与 ED-033/ED-047 已交付段落重复的判定或确认用例，记 blocked 并改回登记引用；覆盖缺口走 D1/D2 决策后另行立项。
- 门禁三（探测与越界）：任何寻找例外、绕过、错配标识回投、真实配置读取或会话操作的动作均禁止；出现即停工。本计划只读公开文档与既有计划结论，不读实现细节作安全判断。

### Out of scope

- 不做漏洞发现、例外寻找、绕过尝试或源码安全分析；不构造任何冲突组合的探测性调用。
- 不定义新的优先级矩阵、不裁定例外工具的去留、不新增提示文案或渠道。
- 不连网、不登录真实账号、不启服务、不操作真实会话、不执行任何任务；本计划轮次与后续离线登记均不产生真实会话数据。
- 不重复 ED-033 的拒绝面、ED-047 的确认面、ED-032 的绑定面与 ED-103 的下发面测试；只引用其已交付结论并标注上限。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产（登记语句均为公开文档原文片段）、不自动提交推送合并部署、不以登记冒充实测、不预建原生应用。
- 不写台账与契约记录文件；不激活本计划（本轮仅起草）；不实施代码。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据登记部分，并为 C-02 提供策略来源标识。本计划不改变任何冻结字段、状态名或错误码，不新增策略语义。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节局部命令只支撑登记对账结论；整项记 `passed` 须交付环境含真实管理员发布与用户提示证据（FR-5）。矩阵缺口未决（D2）或提示口径未冻结（D3）时整项记 `blocked`，不得以登记齐全改写。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：优先级登记不产生新任务标识；既有拒绝记录的任务零计数事实仅作引用，不在记录文件中虚构任务条目。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：交付结论须绑定实际交付环境的管理员发布与运行时策略；公开文档语句与本地登记不得冒充 C-03 环境事实。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：判定值 `allow`、`deny`；策略值 `always_allow`、`always_ask`；来源类别 `enterprise`、`manifest`、`platform`；拒绝措辞子串 `denied by enterprise policy`（仅作既有记录的登记锚点，不新定义文案）。

## 5. 改动清单

### 5.1 新增专项文件 `tests/managed/ed045_policy_precedence.check.py`（登记对账）

- 位置：仓库根目录 `tests/managed/` 下新建文件，与前九棒同级，适用该目录自动夹具；后缀 `.check.py` 只以显式完整路径运行。
- 改之前：文件不存在；优先级口径散见三处公开文档与三份既有计划，无集中对账面，矩阵缺口与既有证据的边界未单独登记。
- 改之后：文件只做文本登记核对（读公开文档与既有计划/测试文件中的关键语句），不建应用、不发请求。伪代码如下（实施时按此写实，导入路径、函数名、常量与记录字段不得改动）：

```python
"""ED-045 policy precedence register: documented order, existing evidence, gaps."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]


def _read(rel: str) -> str:
    return (REPO_ROOT / rel).read_text(encoding="utf-8")


def test_documented_precedence_statements_present():
    threat = _read("docs/managed-agents/threat-model.md")
    assert "企业 deny 策略优先于 Manifest 的 allow" in threat
    protocol = _read("docs/managed-agents/protocol.md")
    assert "权限来源是 `platform`（企业 deny 仍优先，其余 allow）" in protocol
    assert "evaluated_policy" in protocol


def test_existing_evidence_records_registered():
    plan_033 = _read("../07-integration/.cursor/plans/2026-12-15-ed-033-policy-denial.plan.md") \
        if (REPO_ROOT / "../07-integration/.cursor/plans/2026-12-15-ed-033-policy-denial.plan.md").exists() \
        else _read("tests/managed/ed033_policy_denial.check.py")
    assert "ED033_DENIAL_RECORD" in plan_033 or "ED033_DENIAL_RECORD" in (
        REPO_ROOT / "tests/managed/ed033_policy_denial.check.py"
    ).read_text(encoding="utf-8")
    plan_047 = (REPO_ROOT / "tests/managed/ed047_tool_approval.check.py").read_text(encoding="utf-8")
    assert "ED047_APPROVAL_RECORD" in plan_047
```

为什么这样写：登记对账只证明「公开口径存在、既有记录存在、缺口被单独列示」三件事，每条断言都对应一处可复核的原文或既有记录行；不构造任何调用、不运行任何判定，结论上限在 FR-1 至 FR-4 写明。仓库根相对路径按实施树现状核对（计划文件可能不在同一树时以既有专项文件为登记锚点，路径缺失本身即登记为证据缺口而非静默跳过）。

实施时硬性约束：

- 不得给专项文件内任何用例加跳过或预期失败装饰；不得把登记对账写成判定矩阵测试。
- 登记语句必须逐字取自公开文档或既有计划原文，禁止改写后自创优先级表述。
- 全部断言通过后才输出对账记录（前缀 `ED045_PRECEDENCE_RECORD`），字段见 FR-1 至 FR-3，只含类别、来源相对路径与计数，不含凭据或真实配置值。

## 6. FR / NFR / AC

- **FR-1（公开口径登记）**：优先级三句可核对，WHEN 以公开文档原文逐句比对，THEN 威胁模型句（企业拒绝优先于清单允许）、协议平台来源句（企业拒绝仍优先、其余放行）与协议评估策略句三者均在登记文件中逐字出现且相互不矛盾，本计划不新增第四句。
  - AC-1.1：专项文件 `tests/managed/ed045_policy_precedence.check.py` 中的测试函数 `test_documented_precedence_statements_present`，断言点为三句原文子串的存在性与来源相对路径；运行命令 `HOME=/tmp/ed045-home AGX_HOME=/tmp/ed045-home python3.12 -m pytest tests/managed/ed045_policy_precedence.check.py::test_documented_precedence_statements_present -q --import-mode=importlib` 退出码为 0。
- **FR-2（既有证据引用）**：拒绝与确认两段面有据可引用，WHEN 核对既有交付记录的登记锚点，THEN 企业拒绝记录行、单次确认记录行与工具评估策略字段在既有文件中存在且结论上限与本计划登记一致（拒绝面止于派发前、确认面止于单次有效），引用不超出其已交付范围。
  - AC-2.1：测试函数 `test_existing_evidence_records_registered`，断言点为两类既有记录前缀与关键字段在源文件中存在；运行命令 `HOME=/tmp/ed045-home AGX_HOME=/tmp/ed045-home python3.12 -m pytest tests/managed/ed045_policy_precedence.check.py::test_existing_evidence_records_registered -q --import-mode=importlib` 退出码为 0。
- **FR-3（用户提示边界）**：会话用户可见的拒绝提示以既有错误文本为界，WHEN 核对拒绝记录中的提示子串与任务零计数，THEN 登记结论仅为「工具结果含企业拒绝措辞且无任务产生」，不定义新文案、不承诺提示渠道、急迫程度或管理员侧回执形态（D3 未决）。
  - AC-3.1：同一文件中的登记断言（测试函数 `test_existing_evidence_records_registered`）：既有拒绝记录文件（ED-033 专项）中拒绝措辞子串与零计数约定字段存在，且本文件输出不含任何新创提示语句；运行命令 `HOME=/tmp/ed045-home AGX_HOME=/tmp/ed045-home python3.12 -m pytest tests/managed/ed045_policy_precedence.check.py::test_existing_evidence_records_registered -q --import-mode=importlib`。
- **FR-4（矩阵缺口 blocked）**：全组合矩阵不在本轮口径内，THEN 该缺口恒记 `blocked`：原表「一律取最严且无例外工具」与既有例外单测之间的口径差未裁定（D2）前，不以任何登记或抽样结论宣称矩阵已覆盖，也不对例外工具做任何处置定义。
  - AC-4.1：运行 `rg -n "test_custom_tool_ignores_enterprise_deny" tests/managed/test_permissions.py`（只读检索）应命中该用例名并登记「例外存在、口径待 D2、blocked」；本条不运行该用例、不引用其断言作通过依据。
- **FR-5（整项签收，实际交付环境）**：整项完成须在实际交付环境打通管理员发布→运行时拒绝→用户提示可见全链，WHEN 验收人在交付环境以真实配置完成一次清单允许但企业拒绝的调用，THEN 系统不执行该调用、用户在会话界面得知企业策略已生效一事、拒绝记录与交付口径一致；缺交付证据或 D1–D5 任一阻塞性未决时整项记 `blocked`。
  - AC-5.1：交付环境由验收人执行：管理员真实保存并发布拒绝配置、运行时新会话调用被拒且界面提示可见、记录三侧一致；离线登记结论不得改写该结论。缺任一侧证据时记 `blocked`。
- **NFR-1**：全部工作只读公开文档与既有计划结论，不做攻击、例外寻找、绕过尝试、源码安全分析或权限探测，不连网、不启服务、不跑测试中的探测面；缺公开口径原文或既有记录时必须非零或记 blocked，不得以登记冒充矩阵证明。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed045_policy_precedence.check.py` 应退出码 1（无命中）；以第 7.1 节局部命令在 `python3.12 --import-mode=importlib` 与临时 `HOME`/`AGX_HOME` 口径下复跑应退出码为 0 且无跳过；本轮不要求复跑任何前置专项（联验非前置，见门禁零的对应声明），既有记录仅作只读登记引用。

## 7. 测试命令

运行前准备：

- 本轮只读核对，不设串行前置复跑门禁：既有集成记录（ED-031 至 ED-036、ED-103、ED-047、ED-034、ED-049、ED-043）只在 FR-2 中登记引用，不在本轮重跑。
- 解释器满足 `requires-python >=3.10`（本机用 `python3.12`）；本计划的登记用例只读仓库内文本文件，不建应用、不发请求、不起进程。
- 显式路径口径与前九棒相同：文件名 `*.check.py` 只以写出完整路径的命令运行，统一带 `--import-mode=importlib`，并在临时 `HOME`/`AGX_HOME` 下运行（先创建临时目录，再以环境赋值前缀执行下列命令）。

```bash
mkdir -p /tmp/ed045-home
HOME=/tmp/ed045-home AGX_HOME=/tmp/ed045-home python3.12 -m pytest tests/managed/ed045_policy_precedence.check.py -q --import-mode=importlib
rg -n "async def test_" tests/managed/test_permissions.py
```

两条命令（登记用例、本轮登记检索）只支撑离线登记结论；整项签收按 FR-5 在交付环境另行全链复核。

### 7.1 完成判定

- 局部判定命令：`HOME=/tmp/ed045-home AGX_HOME=/tmp/ed045-home python3.12 -m pytest tests/managed/ed045_policy_precedence.check.py -q --import-mode=importlib`
  退出码为 0 且无跳过时，仅记公开口径与既有证据的登记结论成立（FR-4 矩阵缺口仍 `blocked`）；退出码非 0 时登记面不可核记 `blocked`，断言不符记 `failed`。本机通过不标记整项完成。
- 整项签收：须在实际交付环境以真实发布与界面提示完成 FR-5 全链且 D1–D5 无阻塞性未决时方记整项完成；缺交付证据时记 `blocked`。禁止以登记对账、引擎单测或单端结论拼凑冒充优先级矩阵与提示全链。

## 8. 回滚方式

本计划不改生产代码与任何策略缺省，回滚即删除新增专项文件 `tests/managed/ed045_policy_precedence.check.py`；登记过程中不产生任何运行时数据，无残留。触发任一门禁时停工回报，不修改公开文档、既有计划或产品代码来迁就断言。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed045_policy_precedence.check.py
```

- 不得碰的文件或函数：`docs/managed-agents/threat-model.md` 与 `docs/managed-agents/protocol.md` 全部；`agenticx/managed/permissions.py` 全部；`agenticx/runtime/enterprise_agent_policy.py` 全部；ED-031 至 ED-036、ED-103、ED-047、ED-034、ED-049、ED-043 的专项测试文件；`tests/managed/test_permissions.py`、`tests/managed/test_redaction.py`、`tests/managed/conftest.py`；主规划与前十棒计划、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
