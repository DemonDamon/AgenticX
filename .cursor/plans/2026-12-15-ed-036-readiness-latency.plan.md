# ED-036 任务环境就绪时延统计

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `4ce4bf6b076aa173184d6e576a0812829a8620c6`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

任务环境就绪时延按真实起止点逐样本计时并分组统计：从创建请求发出到首个任务真正可执行（创建事件落库）为止，冷热两组分别给出 P95 与失败保留结果，阈值判定只在同机同镜像的授权目标环境成立，离线统计自检与组件诊断不替代现场结论。

计时口径冻结如下（本计划与后续实施、验收均按此执行）：

- **主计时（产品层，样本单位 = 一次新会话的首个后台任务）**：T0 = 客户端发出 `POST /ma/v1/sessions` 请求的单调时钟时刻（`time.monotonic()`）；候选时刻 = 该会话首个后台任务的 `session.task_created` 事件首次被查询到的时刻，候选时长 = 候选时刻 − T0（毫秒）。候选只是代理指标、不是成功：同一任务的固定无害探针必须在总截止内实际成功完成（终态事件为成功、退出码与预期输出标记一致、任务/会话标识一致、创建事件在原序列中位于完成事件之前），该样本才记 `success`，其进入成功时长序列的数值为候选时长；探针失败、终态不符或在截止后才完成，记 `error` 或 `timeout` 且不得补记成功。只用创建响应到达时刻或会话空闲时刻都不算就绪终点：前者在执行束懒构建与首个工具分发之前就返回，后者发生在任务终态之后（第 2 节）。
- **代理指标的provenance门槛**：`session.task_created` 事件本身不携带目标沙箱后端或镜像。候选时长要计入目标环境 P95，每条样本必须另行证明 provenance——该任务按 ED-032 口径关联的会话环境标识与配置快照、以及该次调用实际捕获的命令沙箱后端名与启动程序（非空且非 `none`）；缺任一项的样本只标 `proxy_only`，只报描述统计，绝不进入目标环境 P95。
- **组件诊断计时（次级，只作定位不作签收）**：T0 = 调用沙箱实例 `start` 之前；T_end = 其 `wait_ready` 首次返回健康状态的时刻（上下文管理器进入完成）。该诊断只在 subprocess 后端离线小样本运行，不与主计时混组、不进整项判定。
- **分组键（同机同镜像）**：每条样本记录必填 `machine_key`（平台与机器标识的脱敏字面量）、`backend`（实际沙箱后端名）、`image_ref`（镜像或模板名；subprocess 后端记模板名）、`group`（`cold` 或 `hot`）。分组键任一不同即不同组，禁止跨组池化计算。
- **冷热定义（原文未定义，见假设 A4）**：`cold` = 一个全新应用进程内创建的首个会话样本；`hot` = 同一应用进程、同一分组键下其后的会话样本。两组分别统计、分别判定。
- **失败保留**：每次尝试恰一条样本记录（成功、失败、超时、异常四种出口都只留一条，不重复、不补记），`outcome` 取 `success`、`timeout`、`error`；失败样本保留字段、阶段与原因类别，计入尝试总数与失败率，但不进入 P95 的成功时长序列。晚到（截止后才观察到创建或完成）按 `timeout` 留痕、不得改判成功。只要失败数非零，整组不得仅凭 P95 记为通过（FR-5）。
- **非法耗时拒绝**：进入统计的每条成功样本时长必须是有限非负数；缺失（`None`）、负值、NaN 与正负无穷一律由汇总函数显式拒绝（抛错），不得静默跳过、不得当作零值。超时样本允许时长为已耗下界或截止值，但不进入成功序列。
- **统计与阈值**：P95 用最近秩法（见第 5 节伪代码），阈值为严格小于 1000 毫秒；等于 1000 毫秒不通过。最小样本数无原文依据，按假设 A1 为每组成功样本至少 20，少于 20 只报描述统计、不作通过判定。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节把 ED-036 列入 W2 的 WT02 清单 `034–049、103`）。Wave 0 复核口径（`../wave0/02-review.md:7`，优先于 `../wave0/02.md` 原表）：ED-036 单列就绪时延统计，不作为 ED-035 开工前置。本计划据此独立排序在 ED-035 之后（串行 031→032→033→035→036），不阻塞 ED-035 的离线结论。原表验收口径为「连续新建多会话记录从创建到可执行命令耗时，P95 小于 1 秒并留统计表」（`../wave0/02.md` 的 ED-036 行），本计划的起止点、分组与算法即按该口径落细。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 沙箱就绪的真实终点是健康轮询首次成功：上下文进入依次调用 `start` 与 `wait_ready`（超时取模板的启动超时秒数），轮询以初始 0.5 秒、因子 1.5 退避到最大 5 秒间隔调用健康检查，首次健康即返回；等待超时抛超时异常。测得的就绪时长含有此轮询粒度，不得把单次健康检查耗时冒充就绪等待总时长 | `agenticx/sandbox/base.py` 类 `SandboxBase` 方法 `wait_ready`、`__aenter__` | 211-257 |
| 健康检查本身是真执行而非空转：subprocess 后端的健康检查实际运行一段探针代码并以其成功输出判定健康，同时返回本次探针耗时（字段 `latency_ms` 只记录单次探针，不记录等待总时长，等待返回值也不携带耗时，外部计时必须自己围绕进入过程测量） | `agenticx/sandbox/backends/subprocess.py` 类 `SubprocessSandbox` 方法 `check_health`；`agenticx/sandbox/types.py` 类 `HealthStatus` 的 `latency_ms` 字段 | subprocess.py:293-330；types.py:110-130 |
| 会话创建响应远在可执行之前：创建只落会话记录并立即返回；首次回合才懒构建执行束（含工具装配与权限引擎），任务又须经工具分发、准备、子进程启动与登记后才写创建事件。因此以创建响应为终点会系统性低估就绪时延 | `agenticx/managed/host/service.py` 方法 `create_session`；`agenticx/managed/host/actor.py` 方法 `_ensure_bundle`（懒构建入口） | service.py:195-245；actor.py:424-490 |
| 任务可执行的产品终点在源码中明确：`run_bash` 先完成准备与子进程创建、建读者与等待任务，登记后台任务后在 `_arm_background` 内才追加 `session.task_created` 事件并返回含任务标识的文本；前景命令则在进程短时完成时直接返回结果。前台完成时刻混入命令自身时长，故主计时终点取后台链的创建事件、且用固定短任务（见第 5 节） | `agenticx/managed/host/tasks.py` 类 `SessionTaskManager` 方法 `run_bash`、`_arm_background`、`task_created_event` | 545-640、665-690、113-135 |
| 启动超时是模板配置而非全局常量：组件诊断的等待上界取模板启动超时秒数（缺省 60 秒）；微沙箱后端还以该值抬高其内部启动等待。会话级主计时的尝试截止无现成字段，按假设 A5 取 60 秒并把超时样本记为 `timeout` 结局保留 | `agenticx/sandbox/template.py` 类 `SandboxTemplate` 字段 `startup_timeout_seconds`；`agenticx/sandbox/backends/microsandbox.py` 方法 `start`；`agenticx/sandbox/base.py` 方法 `__aenter__` | template.py:57-60；microsandbox.py:200-201；base.py:253-257 |
| 既有「启动小于 200ms」只是单点宣称且未注明计时起止、样本数与环境，不构成可核对的就绪证据；本计划不引用它作阈值或对照值（阈值原文只在原表验收口径中给出 1 秒） | `agenticx/sandbox/README.md` 的微沙箱后端小节 | 42 |
| 仓库现存三处分位数实现方法互不一致且均非就绪统计口径：其一对已排序值按四分位取样、其二以 `int(0.9*n)` 索引取 90 分位、其三作线性插值；本计划须冻结自己的最近秩法，不得静默复用其一冒充同一统计量 | `agenticx/observability/utils.py` 的分位计算；`agenticx/runtime/async_tasks.py` 函数 `_percentile90`；`agenticx/observability/evaluation.py` 的内部分位函数 | utils.py:287-288；async_tasks.py:354-357；evaluation.py:192-198 |
| 检索到沙箱与托管测试范围内没有任何就绪耗时统计、样本表或 P95 断言；既有 ED-031–033 专项只断言事件顺序与标识关联、不计时。计时工具需在专项测试内自备（单调时钟 + 事件轮询），不新增产品接口 | `tests/sandbox/`、`tests/managed/test_session_tasks.py`、ED-031/032/033 专项文件（就绪与耗时检索范围） | 见检索范围（无命中） |
| 专项文件只以显式完整路径运行（默认收集模式 `test_*.py` 不匹配 `*.check.py`），解释器须满足 `requires-python >=3.10`；本计划轮次只读源码，不启动服务、不起容器、不连网、不连数据库 | `pyproject.toml` 的 `[tool.pytest.ini_options]` 与字段 `requires-python` | 305-308；15 |

## 3. In scope / Out of scope

### In scope

- 新增专项测试文件 `tests/managed/ed036_readiness_latency.check.py`，含三部分（全部离线、无负载）：
  1. 统计自检：测试内最近秩 P95 函数与分组汇总函数，以固定合成数组覆盖算法边界、阈值边界、分组隔离、失败保留与最小样本不足的标记。
  2. 组件诊断：subprocess 后端小样本（固定 3 个实例）的进入耗时记录，只断言记录完整性与失败保留逻辑，不作 P95 阈值结论。
  3. 会话级计时驱动：与 ED-031 同形的真实会话驱动，单调总截止覆盖创建、发消息、每轮事件轮询与终态核验的全部等待；首次观察到创建事件只记候选，须同任务固定无害探针在截止内实际成功完成才记成功，每次尝试恰留一条记录；本机只以极小样本证明驱动与记录链可用（样本数与统计结论不作就绪判定），且无 provenance 的样本只标代理指标、不进入目标环境 P95。
- 每条样本在断言通过后经终端reporter输出一行结构化记录（前缀 `ED036_SAMPLE_RECORD`），字段仅含第 6 节 FR-3/FR-4 所列标识、分组、时长与结局，不含命令参数原文、环境变量值、凭据或原始消息。
- 交付环境实测的规格冻结在 FR-5：同机同镜像、冷热分组、每组成功样本下限（假设 A1）、失败保留与严格阈值；本机不预填任何交付数值。

### 假设（原文未定，仅供内部自检参考，现场口径待确认）

本节全部假设只约束离线自检与小样本驱动的内部一致性，不是现场验收口径；交付环境实测的样本下限、冷热定义、截止与分组条件须在现场执行前取得确认，确认前相应结论一律记 blocked，不得把内部假设数值写入现场通过结论。

- A1（最小样本）：每组判定通过需要成功样本至少 20。原文只说「连续新建多会话」未给样本数；20 是本计划假设，不是原文条款。样本不足时只输出描述统计并记 `blocked`（样本不足），不得降低下限凑通过。
- A2（P95 算法）：最近秩法（排序后取 `ceil(0.95*n)` 位）。原文未定算法；仓库既有三处实现互不相同（第 2 节），不得任选其一冒充本口径。
- A3（阈值边界）：P95 严格小于 1000 毫秒为通过，等于 1000 毫秒不通过。阈值数 1 秒来自原表验收口径；严格性由「小于 1 秒」措辞确定。
- A4（冷热定义）：冷 = 新应用进程的首个会话样本，热 = 同进程同分组键的后续样本。原文仅要求同机同镜像，未定义冷热；若交付环境对冷的定义不同，以验收人确认口径修订本条，不得事后按结果挑分组。
- A5（尝试截止）：会话级样本以 60 秒为尝试截止（与模板启动超时缺省同值），超时记 `outcome="timeout"` 并保留已耗时长下界（截止值）。原文未定截止；截止值变更须同步修订本条与 FR-5。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁零（串行前置未满足）：ED-031 至 ED-035 任一产品层专项文件不存在、或显式路径复跑未通过时记 blocked；ED-035 的空闲回收本体未确认不阻塞本计划离线部分（复核口径明示 036 不作 035 前置、反之亦然），但交付整项（FR-5）以四棒交付结论齐备为前提。
- 门禁一（计时起止漂移）：若实施时产品路径已变更（任务创建事件的写入点、执行束懒构建点或健康轮询返回点任一移动）导致 T0/T_end 不再对应第 1 节定义，记 blocked 并按新锚点修订本计划后才继续，禁止沿用旧定义套新路径。
- 门禁二（分组键不可核）：样本记录缺少机器、后端、镜像/模板或冷热任一分组信息，或交付环境无法保证同机同镜像复跑，记 blocked；禁止跨组池化、禁止以本机样本混入交付组。
- 门禁三（失败被丢弃）：任一尝试无记录、失败或超时样本被从分母中删除、或以重试成功顶替首次失败样本，记 failed 并停工；失败样本必须原样保留在尝试清单中。
- 门禁四（样本不足冒充通过）：成功样本少于 A1 下限却给出通过结论，记 blocked；只允许报告描述统计与「样本不足」状态。
- 门禁五（负载与真实环境越界）：任何真实负载、并发压测、联网、登录外部服务、启动真实容器集群或删除真实数据的动作均禁止；出现即停工。离线小样本只允许本机进程内短时无害构造。
- 门禁六（晚到补记与代理冒充）：候选在总截止后才到、或完成在截止后才到时补记成功，无准备捕获与环境快照 provenance 的样本计入目标环境 P95，任一发生即记 failed 并停工；创建事件只是代理指标，缺 provenance 时其 P95 产物只许标 `proxy_only`。
- 门禁七（本轮冒充全量）：以只跑离线合成数组与受控小样本（组件 3 实例、会话冒烟数个）的同一条命令声称交付全量样本或整项通过，记 blocked；现场采样入口（如何新建会话序列）、冷组所需的进程重启方式、目标机/镜像/后端条件未给出时，现场部分一律留 blocked，不扩建压测框架凑数。

### Out of scope

- 不做压力测试、容量测试或吞吐测试；不以多样本小测冒充负载结论。组件诊断的 3 个实例与会话驱动的冒烟样本只证明计时链可用。
- 不做安全测试、不做就绪以外的性能调优立项；健康探针的执行内容沿用产品既有探针（`health_check_ok` 一类），不新造探针语义。
- 不修改任何产品代码、不新增就绪统计接口、不改启动超时或轮询间隔的缺省值；轮询粒度影响在结论中如实标注，不在本棒调参。
- 不把 ED-035 的空闲回收、ED-037 的出网域名选择性、ED-103 的策略下发混入本计划；TC-13 联验的其余条目按主规划调度另行收口。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产（分组键只用脱敏字面量）、不自动提交推送合并部署、不以替身冒充实测（交付结论必须来自真实目标环境进程；离线自检与组件诊断结论上限在 FR-1 与 FR-3 写明）、不预建原生应用。
- 不写台账与契约记录文件；不激活本计划（本轮仅起草）；不实施代码。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分与 **C-03** 的目标环境记录部分，并为 C-02 提供样本与会话/任务标识。本计划不改变任何冻结字段、状态名或错误码，不新增接口。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节局部命令只支撑离线结论；整项记 `passed` 须交付环境复跑（含主计时全量样本）退出 0、无跳过、且 FR-5 的全部分组结论齐备，该命令字符串写入 `command`。样本不足、失败非零未处理、分组不可核或缺交付环境时记 `blocked`，不得以离线自检的退出 0 改写。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：样本记录中的会话与任务标识（脱敏后）可供联验对齐；单条样本的时长不是 C-02 字段，不借道塞入。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：交付实测的环境标识（运行时、版本、平台与同机同镜像确认）必须与样本分组键一致并写入 C-03 的对应字段来源；离线合成数组与本机诊断样本仅指向测试内记录，不得冒充 C-03 的环境事实。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：请求与事件字段 `environment_id`、`session_id`、`task_id`；事件类型 `session.task_created`、`session.task_completed`；健康状态字段 `latency_ms`；模板字段 `startup_timeout_seconds`；后端名 `subprocess`、`docker`、`microsandbox`、`remote`；统计量名 `P95`（本计划冻结其最近秩定义，见第 5 节）。

## 5. 改动清单

### 5.1 新增专项文件 `tests/managed/ed036_readiness_latency.check.py`（统计自检与计时驱动）

- 位置：仓库根目录 `tests/managed/` 下新建文件，与前四棒同级，适用该目录 `conftest.py` 自动夹具；后缀 `.check.py` 只以显式完整路径运行。
- 改之前：文件不存在；仓库无就绪样本统计与 P95 断言（第 2 节检索结论），单点「小于 200ms」宣称无起止与样本定义。
- 改之后：文件包含统计纯函数、合成数组自检、组件诊断计时、会话级计时驱动。伪代码如下（实施时按此写实，函数名、记录字段与算法不得改动）：

```python
"""ED-036 readiness latency: offline statistic self-check + timing harness."""

from __future__ import annotations

import json
import math
import re
import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import httpx
import pytest

# --- frozen statistic (nearest-rank P95), no product code involved ---

def _require_valid_duration(value: float | None) -> float:
    # Reject missing / negative / non-finite durations loudly; never
    # silently skip or coerce them to zero.
    if value is None or not math.isfinite(value) or value < 0:
        raise ValueError(f"illegal duration_ms: {value!r}")
    return float(value)


def p95_nearest_rank_ms(values_ms: list[float]) -> float | None:
    if not values_ms:
        return None
    ordered = sorted(_require_valid_duration(v) for v in values_ms)
    rank = math.ceil(0.95 * len(ordered))  # 1-based nearest rank
    return ordered[rank - 1]


@dataclass(frozen=True)
class Sample:
    group_key: str        # machine|backend|image_ref|cold|hot
    outcome: str          # success | timeout | error
    duration_ms: float | None


def summarize_group(attempts: list[Sample]) -> dict[str, Any]:
    successes = [_require_valid_duration(a.duration_ms) for a in attempts
                 if a.outcome == "success"]
    failures = [a for a in attempts if a.outcome != "success"]
    p95 = p95_nearest_rank_ms(successes)
    return {
        "attempts": len(attempts),
        "successes": len(successes),
        "failures": len(failures),
        "p95_ms": p95,
        "sufficient": len(successes) >= 20,          # assumption A1
        "below_threshold": p95 is not None and p95 < 1000,  # strict, A3
    }
```

自检断言矩阵（与 FR-1/FR-2 对应）：单值数组返回该值；20 个升序值 `1..20` 的 P95 等于第 19 个值；阈值边界 999 通过、1000 不通过、1001 不通过；同组混入异组键样本时分组汇总互不串扰；失败样本不进成功序列但计入尝试与失败数；成功样本小于 20 时 `sufficient` 为假；样本计数恒等式 `attempts == successes + failures` 在每组恒成立。非法耗时矩阵：成功样本时长为 `None`、负值、`nan`、`inf` 时汇总与 P95 函数均抛错拒绝（不跳过、不归零）。尝试形态矩阵：整组全失败时成功数 0、P95 为空、失败数等于尝试数；仅 1 失败加 20 成功时 P95 只由成功序列算得、失败数恰 1（交付判定仍按门禁三/FR-5 不得通过）；超时样本（各阶段）计失败不进成功序列。

### 5.2 组件诊断计时（subprocess，小样本）

- 位置：同一文件内异步用例。测量点取 `Sandbox.create(...)` 返回的实例进入上下文管理器之前（T0）到进入完成（健康首次通过）；每样本另在进入成功后执行一次固定探针命令确认可执行，随即退出并断言临时目录已清理。样本固定为 3 个先后实例，分组键写 `backend=subprocess` 与模板名，记录前缀 `ED036_SAMPLE_RECORD`，字段见 FR-3。本组只在离线自检会话中证明计时与保留逻辑，不作毫秒阈值判定。

### 5.3 会话级计时驱动（主计时骨架，交付复跑共用）

- 位置：同一文件内的驱动辅助，与 ED-031 的真实会话驱动同形，但计时与成败判定按下列骨架写实，不得简化：单个单调总截止覆盖创建请求、发消息、每轮事件轮询与终态核验的全部等待；首次观察到任务创建事件只记录候选时长并继续核验同任务探针的实际完成，任一阶段失败、超时或异常都只返回一条样本记录，晚到结果不得改判成功。伪代码：

```python
PROBE_MARKER = "ed036-probe-ok"  # fixed harmless probe output marker


def _remaining_s(deadline: float) -> float:
    return max(0.0, deadline - time.monotonic())


async def measure_session_ready_ms(client, *, group_key: str,
                                   deadline_s: float = 60.0) -> dict[str, Any]:
    """Measure one attempt; always returns exactly one Sample-shaped dict."""
    t0 = time.monotonic()
    deadline = t0 + deadline_s  # assumption A5, internal self-check only
    session_id: str | None = None
    stage = "create_session"
    try:
        created = await asyncio.wait_for(
            client.post("/ma/v1/sessions", json={"agent_id": "demo"}),
            timeout=_remaining_s(deadline),
        )
        if created.status_code != 201:
            return _sample(group_key, "error", stage,
                           session_id=None, task_id=None,
                           candidate_ms=None, detail="create_status")
        session_id = created.json()["id"]
        stage = "post_message"
        await asyncio.wait_for(_post_message(client, session_id),
                               timeout=_remaining_s(deadline))
        stage = "await_task_created"
        candidate_ms: float | None = None
        task_id: str | None = None
        while _remaining_s(deadline) > 0:
            events = await asyncio.wait_for(
                _events(client, session_id), timeout=_remaining_s(deadline)
            )
            hit = next((r for r in events
                        if r["type"] == "session.task_created"), None)
            if hit is not None:
                candidate_ms = (time.monotonic() - t0) * 1000  # candidate only
                task_id = hit["task_id"]
                break
            await asyncio.sleep(min(0.02, _remaining_s(deadline)))
        if candidate_ms is None:
            return _sample(group_key, "timeout", stage, session_id=session_id,
                           task_id=None, candidate_ms=None)
        stage = "await_probe_terminal"
        while _remaining_s(deadline) > 0:
            events = await asyncio.wait_for(
                _events(client, session_id), timeout=_remaining_s(deadline)
            )
            done = next((r for r in events
                         if r["type"] == "session.task_completed"
                         and r.get("task_id") == task_id), None)
            if done is not None:
                ok = (
                    done["state"] == "succeeded"
                    and done["result"]["exit_code"] == 0
                    and PROBE_MARKER in done["result"].get("output", "")
                )
                created_pos = next(i for i, r in enumerate(events)
                                   if r["type"] == "session.task_created"
                                   and r.get("task_id") == task_id)
                done_pos = next(i for i, r in enumerate(events)
                                if r is done)
                ok = ok and created_pos < done_pos
                return _sample(
                    group_key, "success" if ok else "error", stage,
                    session_id=session_id, task_id=task_id,
                    candidate_ms=candidate_ms,
                    detail=None if ok else "probe_terminal_mismatch",
                    event_exit_code=done["result"].get("exit_code"),
                )
            await asyncio.sleep(min(0.02, _remaining_s(deadline)))
        # Candidate arrived in time but probe completion is late/absent:
        # late arrival never passes.
        return _sample(group_key, "timeout", stage, session_id=session_id,
                       task_id=task_id, candidate_ms=candidate_ms)
    except asyncio.TimeoutError:
        return _sample(group_key, "timeout", stage, session_id=session_id,
                       task_id=None, candidate_ms=None)
    except Exception as exc:  # every other failure: exactly one record
        return _sample(group_key, "error", stage, session_id=session_id,
                       task_id=None, candidate_ms=None,
                       detail=type(exc).__name__)
```

记录字段在 `_sample` 中固定输出：`group_key`、`outcome`、`stage`、`duration_ms`（成功时等于候选时长，即首次观察到创建事件距 T0 的毫秒数；超时/错误时为已耗下界或 `None`，且不得冒充成功时长）、`candidate_ms`、`session_id`、`task_id`、`detail`、`event_exit_code` 与 provenance 字段（`environment_id`、该任务准备捕获的沙箱后端名与启动程序；任一缺失时置 `proxy_only=true`，由汇总层拒绝其进入目标环境 P95）。每个 `await`（创建请求、发消息、每轮 `_events` 轮询、每次睡眠）都被同一总截止约束；创建成功断言改为状态码检查后走 `error` 出口，不再用裸 `assert` 中断整次尝试——尝试失败必须留痕而不是让测试崩溃丢样本。驱动脚本模型发出的固定探针须实际成功完成并回显 `ed036-probe-ok` 标记。

## 6. FR / NFR / AC

- **FR-1（离线统计自检）**：P95 算法与阈值边界确定，WHEN 以固定合成数组（单值、20 个升序值、阈值上下界）调用最近秩函数，THEN 返回值逐项等于手工最近秩期望，1000 毫秒整不通过、999 毫秒通过，2 个及以上失败样本不改变成功序列的 P95 但计入失败数。
  - AC-1.1：专项文件 `tests/managed/ed036_readiness_latency.check.py` 中的测试函数 `test_p95_nearest_rank_boundaries`，构造数据为第 5.1 节矩阵数组，断言点为各期望值、阈值真假与失败计数的精确相等；运行命令 `python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py::test_p95_nearest_rank_boundaries -q` 退出码为 0。
- **FR-2（离线统计自检）**：分组、失败保留与非法耗时拒绝规则确定，WHEN 以混有异组键、失败与超时样本的合成尝试清单分组汇总，并分别以缺失、负值、非有限时长喂入成功样本，THEN 各组成功序列互不串扰、每组尝试数等于成功加失败、非法耗时被显式拒绝而不被跳过或归零、整组全失败时成功数为零且 P95 为空、仅 1 失败加 20 成功时 P95 只由成功序列算得而失败数恰为 1、样本不足 20 的组被标为不足且不通过，任一组样本被删除即在计数恒等式上立刻显形。
  - AC-2.1：测试函数 `test_group_summary_retains_failures_and_isolates_groups` 与 `test_rejects_illegal_durations`，断言点为两组各自的尝试/成功/失败计数、P95 值、不足标记与恒等式，以及缺失/负值/`nan`/`inf` 四类非法时长均被拒绝、全失败组 P95 为空、1 失败加 20 成功组的失败计数与成功序列 P95；运行命令 `python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py::test_group_summary_retains_failures_and_isolates_groups tests/managed/ed036_readiness_latency.check.py::test_rejects_illegal_durations -q` 退出码为 0。
- **FR-3（组件诊断，非签收）**：subprocess 组件的进入耗时可逐样本记录，WHEN 以固定小样本先后进入并退出 3 个 subprocess 沙箱实例，THEN 每实例输出一条诊断样本记录（含分组键、时长种类、结局），退出后临时目录不存在，且记录条数与尝试次数严格相等；本组不作毫秒阈值判定。
  - AC-3.1：测试函数 `test_subprocess_component_readiness_samples_recorded`，断言点为 3 条记录字段齐全非空、结局均为成功或逐一保留失败、退出后临时目录不存在、汇总的尝试恒等式成立；运行命令 `python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py::test_subprocess_component_readiness_samples_recorded -q` 退出码为 0。
- **FR-4（会话级计时驱动正确性）**：主计时的候选与成功判定分离且总截止全程有效，WHEN 以本机极小样本驱动真实会话、并以替身客户端分别在每个阶段（创建、发消息、等候选、等终态）注入超时与异常，THEN 成功样本的候选时长取首次观察到创建事件的时刻、同一任务固定探针在截止内以成功终态、预期退出码与预期输出标记实际完成、创建事件在原序列中位于完成事件之前、记录恰一条且任务标识与任务列表一致；候选后超时、探针失败、创建非成功状态码与各阶段异常均恰留一条 `timeout`/`error` 记录，截止后才到的候选或完成不得改判成功；无 provenance 的样本标 `proxy_only` 不进目标 P95。本组只证明驱动链正确，不作时延数值结论。
  - AC-4.1：测试函数 `test_session_ready_measurement_ends_at_task_created` 与阶段参数化的 `test_measure_session_ready_deadline_stages`，断言点为成功样本的候选/终态核验四项、四阶段下各自恰一条记录及其结局与阶段、晚到不通过、代理标记；运行命令 `python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py::test_session_ready_measurement_ends_at_task_created tests/managed/ed036_readiness_latency.check.py::test_measure_session_ready_deadline_stages -q` 退出码为 0。
- **FR-5（整项签收，实际交付环境，本轮 blocked）**：本轮只交付离线合成统计与受控小样本正确性，不以同一条离线命令声称交付全量。整项签收须待现场条件给出后另行执行：实际交付环境、采样入口（如何连续新建会话序列）、冷组所需的进程重启方式、同机同镜像与后端/镜像确认、样本下限与截止口径的现场确认（假设 A1/A4/A5 的现场取值），缺任一项即 `blocked`，不就地扩建压测框架。WHEN 条件齐备并在交付环境以同一产品路径、同一分组键完成冷热两组全量样本（失败样本全部保留、每条成功样本带 provenance），THEN 两组分别按最近秩法计算且每组 P95 严格小于 1000 毫秒、失败数为零或失败处理结论已按门禁三另行裁定、冷热不池化，否则整项仍记 `blocked`。
  - AC-5.1：现场条件齐备后在交付环境以与本机相同的显式完整路径命令运行会话级全量样本（授权后由验收人执行），逐组核对记录数、失败数、成功数、每条样本的 provenance 与 P95；条件未给或缺任一组、样本不足、分组不可核时记 `blocked`，离线自检与本机小样本的通过不得改写该结论。本轮该 AC 的结论预先登记为 blocked（现场条件未给出），不以本机命令退出 0 代替。
- **NFR-1**：全部离线部分只用进程内计算与无害短任务，不压测、不访问网络或真实环境、不起真实容器、不用真实数据；缺真实沙箱、缺串行前置或样本不足必须非零或标记 blocked，不得以跳过、池化、删失败样本、晚到补成功或无 provenance 样本混入目标 P95 凑结论。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed036_readiness_latency.check.py` 应退出码 1（无命中）；以系统 `python3`（3.9）运行第 7.1 节局部命令的同形命令 `python3 -m pytest tests/managed/ed036_readiness_latency.check.py -q` 应退出码非 0；串行前置以 ED-031 至 ED-035 四份产品层显式命令复跑留证（见第 7 节），任一失败按门禁零记 blocked。

## 7. 测试命令

运行前准备：

- 串行前置先行：依次以 `python3.12` 显式路径复跑 ED-031、ED-032、ED-033、ED-035 四份专项文件；任一失败按门禁零停工。
- 解释器满足 `requires-python >=3.10`；依赖与同目录既有托管测试相同（`pytest`、`pytest-asyncio`、`httpx`），经 ASGI 直连应用，不需真实端口、外部服务、模型凭据或数据库。
- 操作系统命令沙箱须存在（`sandbox-exec` 或 `bwrap`），否则会话级与组件组按门禁记 blocked；测试只在临时根内运行，不写真实用户目录，不访问网络。
- 显式路径口径与前四棒相同：文件名 `*.check.py` 只以写出完整路径的命令运行。

```bash
python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q
python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q
python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q
python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py -q
python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py -q
```

前四条为串行前置与门禁证据，第五条为本计划局部判定：它只运行离线合成统计、组件小样本与会话驱动正确性检查，退出 0 只证明这三部分在本机成立，不产出交付全量样本。整项签收须待现场条件（采样入口、冷组重启方式、同机同镜像与样本下限确认）给出后，在交付环境另行全量复跑同一产品路径并核对分组统计（FR-5），本轮保持 blocked，不为凑全量扩建压测。

### 7.1 完成判定

- 局部判定命令：`python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py -q`
  退出码为 0 且无跳过时，仅记离线统计自检与计时驱动局部通过；不得把组件诊断的毫秒数或本机小样本写成同机同镜像的交付就绪结论。退出码非 0 时环境或产品链不可用记 `blocked`，断言不符记 `failed`。
- 整项签收：本轮预先登记为 `blocked`。同一条局部命令在本轮仅运行离线合成统计与受控小样本，不得声称可产出交付全量；待现场采样入口、冷组重启方式、目标机/镜像/后端条件与假设现场取值齐备后，方可在实际交付环境以同一产品路径完成 FR-5 全量样本（冷热分组、失败保留、严格阈值、逐条 provenance）并记整项完成。禁池化、删失败样本、晚到补成功、无 provenance 计入目标 P95，或把创建响应时刻当终点绕过本条。

## 8. 回滚方式

本计划不改生产代码与任何缺省值，回滚即删除新增专项文件 `tests/managed/ed036_readiness_latency.check.py`；测试内样本与统计函数随文件消失，无残留服务或数据。触发任一门禁时停工回报，不修改产品代码或既有单测来绕过。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed036_readiness_latency.check.py
```

- 不得碰的文件或函数：`agenticx/sandbox/base.py` 的 `wait_ready` 与上下文进入；`agenticx/sandbox/backends/` 全部后端；`agenticx/sandbox/template.py` 的缺省与校验；`agenticx/managed/host/service.py` 的 `create_session`；`agenticx/managed/host/actor.py` 的执行束构建；`agenticx/managed/host/tasks.py` 的任务创建与登记；`agenticx/managed/protocol.py` 的环境配置；`agenticx/observability/` 与 `agenticx/runtime/` 既有分位实现；ED-031 至 ED-035 的专项测试文件；`tests/managed/test_session_tasks.py`、`tests/managed/conftest.py`、`tests/sandbox/` 既有测试；主规划与前四棒计划、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
