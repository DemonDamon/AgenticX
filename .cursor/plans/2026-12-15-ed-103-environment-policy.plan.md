# ED-103 管理员环境策略下发与生效核验

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 分支 `integration/enterprise-delivery`，提交 `4db2b3400fd733345b79815b3b18b2078bdf0475`，2026-12-15。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

管理员设置的环境策略沿「保存 → 目标环境收到 → 新任务生效」三段逐段留证：每一段的通过只证明该段事实，配置快照一致绝不冒充执行生效，用户端不能改写已绑定环境的配置字段。

三段口径冻结如下，实施与验收时不得跳段或改名：

- **保存段**：管理员经管理端环境接口（写权限范围）提交配置，经校验与归一化后持久化；保存成功只证明配置被存下并可按标识读回，不证明任何运行时已收到或已生效。
- **收到段**：目标运行时在缓存未命中时经内部接口拉取该配置并进入其缓存；收到只证明运行时在取数时刻持有该快照（缓存命中窗口内持有的是旧快照，须如实标注），不证明任务已按它执行。
- **生效段**：在收到之后新建的会话（运行中会话的快照不刷新，见决策 D2）中，任务实际消费了该配置的可观察部分（已证消费点只有出网名单转命令网络值一链，为 ED-032 结论），且终态与记录可核。镜像、后端执行、空闲秒数在当前宿主任务链中无消费点，其「生效」不得在本地结论中宣称（见 FR-5 与决策 D5）。
- **不可覆盖**：终端用户创建会话时至多在既有绑定规则内选择环境标识，不存在改写绑定环境配置字段的用户端通路（写操作要求管理写权限范围，且用户端不发出环境配置写请求）；「可选既有环境」与「锁 Agent 默认环境」的产品语义待确认（决策 D3），确认前不得把可选性写成可覆盖配置。

回滚不是本项验收的必选条款：复核口径已把版本回滚列为候选实现而非清单明示硬性条款（第 2 节），本计划只在决策表 D6 中登记其去留，不把「能回滚」设为通过条件。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 8 节把 ED-103 列入交付侧单列）与 **G-04** 的环境面。Wave 0 复核口径（`../wave0/02-review.md:8`，优先于 `../wave0/02.md` 原表）：按域名选择性放行、版本回滚是候选实现、不是清单明示硬性条款；103 的验收必须包含管理员下发且用户不可覆盖。原表缺口为「仅环境配置入口，无发布/版本/下发生命周期」与「需发布、版本号、下发到目标环境/会话生效、回滚、已运行会话刷新口径」（`../wave0/02.md` 的 ED-103 行）；本计划在新基线下核实后的分工是：下发与收到两段在企业运行时已有真实产品路径，生效段只有出网一链可证，其余字段与运行中刷新无消费点，均按决策表处置而不是默认通过。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 管理端写路径：环境创建/更新接口要求管理写权限范围，请求字段经白名单后交给仓储层；仓储在写入前做输入校验与配置归一化并持久化到环境表，读回按租户与标识进行 | `enterprise/apps/admin-console/src/app/api/ma/v1/environments/route.ts` 的 `POST` 处理器；`enterprise/packages/iam-core/src/repos/ma-environments.ts` 函数 `validateEnvironmentInput`、`normalizeEnvironmentConfig`、`createMaEnvironment`、`updateMaEnvironment`、`getMaEnvironment` | route.ts:66-79；ma-environments.ts:215、239、321、327、361 |
| 云端配置的冻结字段与取值域在管理面与协议面一致：`sandbox_backend` 限三值、`image` 可空、出网名单为字符串数组、空闲秒数 60–86400 缺省 3600 | `enterprise/packages/iam-core/src/repos/ma-environments.ts` 类型 `CloudEnvConfig`；`agenticx/managed/protocol.py` 类 `CloudEnvironmentConfig` | ma-environments.ts:18-24；protocol.py:465-470 |
| 目标运行时收到段在企业运行时真实存在：注册表按「租户+环境标识」查 TTL 缓存，未命中时经内部接口 `GET /api/internal/ma/environments/{id}` 拉取、校验类型与后端可用性后放入缓存；缓存秒数来自运行时设置（缺省 10 秒），过期由单调时钟判定 | `enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py` 类 `AdminConsoleClient` 的 `get_environment`、类 `AdminConsoleAgentRegistry` 的 `get_environment`、类 `TTLCache`；`enterprise/apps/agent-runtime/ma_agent_runtime/app.py` 的注册表装配；`enterprise/apps/agent-runtime/ma_agent_runtime/config.py` 设置字段 `registry_cache_seconds` | control_plane.py:136-144、251-332、40-77；app.py:94-100；config.py:173 |
| 收到段的既有离线先例齐备：假内部传输计数请求、验证隐式本地环境不发请求、验证整数版本永久缓存与生效版 TTL、远程后端被拒 | `enterprise/apps/agent-runtime/tests/test_control_plane.py` 测试 `test_implicit_local_environment`、`test_effective_cache_ttl`、`test_remote_backend_rejected` 及其假传输装配 | 76、108-118、137-154 |
| 生效段的装配点在会话创建：服务层按请求/ defaults 解析环境、校验存在与启用后把标识锁进会话记录，执行器构造时持有该环境记录对象；任务链对该记录的实际消费只有出网名单转命令网络一链（ED-032 已证），运行中会话不回读注册表 | `agenticx/managed/host/service.py` 方法 `create_session`；`agenticx/managed/host/actor.py` 类 `SessionActor` 的环境持有与 `_before_turn` 的命令网络写入 | service.py:195-245；actor.py:138-160、506-526 |
| 后端字段有一个真实的拒绝消费点：企业运行时对云端配置的 `sandbox_backend="remote"` 在取环境时直接报错拒绝（其余后端标签、镜像与空闲秒数在该运行时同样只作快照透传） | `enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py` 类 `AdminConsoleAgentRegistry` 的 `get_environment` 后端可用性检查 | 312-332（拒绝在 327-331） |
| 独立 Python 宿主与企业运行时是两条装配路径：独立宿主默认使用静态注册表（启动时由配置文档装入环境表，运行中不刷新），其协议注释写明管理面拉取替换尚待后续；企业运行时则装配上述拉取注册表并以空的静态环境表起步 | `agenticx/managed/host/registry.py` 类 `StaticAgentRegistry` 及其协议说明；`agenticx/managed/host/app.py` 的注册表缺省装配；`enterprise/apps/agent-runtime/ma_agent_runtime/app.py` 的宿主配置装配（环境表留空、注册表注入） | registry.py:16-17、42-80；host/app.py:100-123；runtime app.py:94-135 |
| 用户端不发出环境配置写请求、且环境标识来自 Agent 默认环境：桌面端建会话仅在桌面工人目标时传该默认标识、云端目标不传（由服务端按默认规则解析）；门户侧按标识只读取目录信息；会话创建接口本身接受可选环境标识字段并在服务层校验其存在与启用 | `desktop/src/components/managed/ManagedChatPane.tsx` 的建会话载荷组装；`enterprise/apps/web-portal/src/lib/desktop-agent-catalog.ts` 的环境解析；`agenticx/managed/protocol.py` 的会话创建请求与 `agenticx/managed/host/service.py` 的校验 | ManagedChatPane.tsx:198-216；desktop-agent-catalog.ts:54-58；protocol.py 会话创建请求；service.py:205-218 |
| 内部读路径的既有测试面：管理端环境路由测试与仓储校验测试均已存在（运行命令见第 7 节），其通过只证明保存与读回段，不证明运行时收到或任务生效 | `enterprise/apps/admin-console/src/app/api/ma/v1/__tests__/environments-route.test.ts`；`enterprise/packages/iam-core/src/repos/__tests__/ma-environments.test.ts` | 见文件 |
| 专项只以显式完整路径运行：Python 专项命名 `*.check.py` 不匹配默认收集模式 `test_*.py`；TypeScript 既有测试按包的既有命令运行，不在本计划内改名或新增 | `pyproject.toml` 的 `[tool.pytest.ini_options]`；各包 `package.json` 的测试脚本 | pyproject.toml:305-308 |

## 3. In scope / Out of scope

### In scope

- 新增 Python 专项测试文件 `tests/managed/ed103_environment_policy.check.py`，含两段离线业务流程核对（全部进程内假对象与临时根，无真实服务/账号/网络）：
  1. 收到段：以假内部传输与可控时钟驱动企业运行时注册表，证明未命中拉取、TTL 窗口内命中旧快照、过期后重取新快照的完整时序（离线合成业务流程）。
  2. 生效段：以可替换的假注册表注入独立宿主应用，先以旧配置建会话并跑完一项任务，再切换上游配置建二个会话跑一项任务，证明新会话消费新生效值（出网非空转命令网络拒绝）、先建会话的记录与快照不变（运行中不刷新如实标注）。
- 每段通过后经终端reporter输出结构化记录（前缀与字段见 FR-2/FR-3），只含标识、类别、计数与生效值，不含凭据、原始消息或命令参数原文。
- 既有 TypeScript 测试（路由、仓储、运行时注册表、桌面/门户环境选择）只复跑取证，不新增用例、不改其断言。

### 待确认决策（未确认前对应结论 blocked，不得在实施中拍板）

- D1 双路径收敛：独立 Python 宿主的静态注册表（启动装载、运行不刷新）与企业运行时的拉取注册表是否长期并存，还是独立宿主也切换为拉取；未定前，Python 宿主侧的「收到」结论只适用于企业运行时路径。
- D2 运行中刷新：已运行会话不随配置更新（现行事实）。是否接受「仅新会话生效」为正式语义、抑或要求运行中会话在下一回合重读，须确认；确认前任何「已运行会话已刷新」的说法不成立。
- D3 环境选择语义：会话创建请求可否指定任意已发布环境，还是必须锁 Agent 默认环境。「用户不可覆盖」当前只按「配置字段无用户写通路」解释（本计划 FR-4）；若口径指后者，须另行冻结选择规则与拒绝形态。
- D4 收到时效：现行只有 TTL 拉取、无推送失效。缺省 10 秒与可调范围是否接受为正式时效语义，须确认；在线下结论中缓存窗口内的旧快照必须如实标注、不得改口称最新。
- D5 字段消费缺口：镜像、空闲秒数、docker/subprocess 后端标签在任务执行链无消费点（远程后端的拒绝点除外）。若验收要求这些字段实际改变执行，须另立子规划补消费点；在补齐前其生效结论为 blocked，快照一致不计入。
- D6 版本与回滚：配置版本标识、发布序号与回滚能力旁系于本期必选结论之外（复核口径），仅登记去留；若后续要求可回滚记录，须冻结版本号字段与旧值保留规则后另行立项。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁零（串行前置未满足）：ED-031 至 ED-035 及 ED-036 的专项文件任一不存在、或其显式路径复跑未通过时记 blocked；ED-033 的策略判定面与 ED-032 的绑定记录格式是本计划生效段的前提。
- 门禁一（收到段不可观察）：若运行时注册表取数/缓存路径已变更（假传输先例：`enterprise/apps/agent-runtime/tests/test_control_plane.py` 的装配）导致拉取次数与时序不可核，记 blocked；待补证位置是注册表的取数与缓存段，禁止以配置快照比对冒充收到证据。
- 门禁二（生效段漂移）：若会话环境锁定点、出网转命令网络的生效点任一已移动，记 blocked 并按新锚点修订本计划；禁止用创建响应回显或快照一致冒充生效。
- 门禁三（用户覆盖面被误判）：若发现用户端存在可写环境配置字段的真实通路，或会话创建可绕过环境校验，记 failed 并停工回报；本计划不实际尝试越权写入，只核对既有通路与权限范围的静态事实和既有测试。
- 门禁四（真实环境依赖）：任何需要真实账号、真实服务、真实数据库或外网的复跑条件缺失时记 blocked（离线合成部分除外）；禁止以合成结论冒充交付环境收到/生效结论。
- 门禁五（断言不符）：保存读回、拉取时序、生效值或覆盖核对任一断言不成立时记 failed；禁止修改管理端、运行时或宿主产品代码来让断言变绿。

### Out of scope

- 不做攻击、绕过、漏洞探测；不实际尝试越权改配置、不构造恶意载荷、不验证拒绝的可绕性。
- 不做真实网络访问、不使用真实账号或真实环境、不启动任何服务或容器、不连真实数据库。
- 不实现推送失效、后台同步任务、配置版本管理或回滚机制；D1–D6 未确认前不写任何对应逻辑。
- 不改变会话创建的默认规则、不改变空名单语义、不改 TTL 缺省与配置取值域；合成测试只在测试进程内注入配置。
- 不新造管理接口、不给环境或会话记录增加字段；合成记录是测试侧关联输出，不是产品接口。
- 主规划第 3.2 节非目标中与本计划相关的条目全部遵守：不改无关默认值、不复制客户资产（测试环境为虚构标识与字面量）、不自动提交推送合并部署、不以替身冒充实测（假传输/假时钟只用于收到时序这一段，其结论上限在 FR-2 写明）、不预建原生应用。
- 不写台账与契约记录文件；不激活本计划（本轮仅起草）；不实施本计划之外的任何改动。

## 4. 契约引用

本计划只实现主规划 **C-01** 的证据生产部分，并为 C-02/C-03 提供下发与生效的原始事实。本计划不改变任何冻结字段、状态名或错误码，不新增接口。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划与 C-01 的关系：第 7.1 节局部命令只支撑离线三段结论；整项记 `passed` 须交付环境以同一产品路径完成保存→收到→新任务生效全链并留齐 FR-6 记录。决策 D1–D6、离线合成或缺交付证据未齐时记 `blocked`；任一段断言不符记 `failed`。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：生效段样本的会话与任务标识可供联验对齐；环境快照字段不是 C-02 字段，不借道塞入。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：交付结论的环境标识必须与收到段拉取到的快照一致；离线合成环境与假时钟仅属局部回归的测试数据，不得冒充 C-03 环境事实。

本计划使用的既有冻结名称（原样沿用，不新增同义名）：写权限范围 `ma:environments:write`、读权限范围 `ma:environments:read`、会话写范围 `ma:sessions:write`；错误码 `environment_not_found` 与内部拒绝码 `invalid_request`（远程后端拒绝）；云端配置字段 `sandbox_backend`、`image`、`egress_allow_domains`、`idle_ttl_seconds`；命令网络值 `deny`、`inherit`；事件类型 `session.task_created`、`session.task_completed`。

## 5. 改动清单

### 5.1 新增专项文件 `tests/managed/ed103_environment_policy.check.py`

- 位置：仓库根目录 `tests/managed/` 下新建文件，与前五棒同级，适用该目录自动夹具；后缀 `.check.py` 只以显式完整路径运行。
- 改之前：文件不存在；保存、收到、生效三段各自有孤立证据（路由测试、注册表单测、ED-032 会话级绑定），没有串成一条离线业务流程的逐段记录。
- 改之后：文件包含假内部传输装配（引用既有先例的记录型假对象形态）、可控时钟、两段核对（收到时序、新会话生效）与记录输出。伪代码如下（实施时按此写实，导入路径、函数名、常量与记录字段不得改动）：

```python
"""ED-103 admin environment policy delivery: saved -> received -> effective."""

from __future__ import annotations

import json
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

import httpx
import pytest

from agenticx.managed.host.app import create_ma_app
from agenticx.managed.protocol import EnvironmentRecord
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call


def _env_body(env_id: str, *, egress: list[str], backend: str = "subprocess") -> dict[str, Any]:
    return {
        "id": env_id,
        "tenant_id": "dev",
        "name": "ED-103 synthetic environment",
        "type": "cloud",
        "config": {
            "type": "cloud",
            "sandbox_backend": backend,
            "image": "python:3.11-slim",
            "egress_allow_domains": egress,
            "idle_ttl_seconds": 120,
        },
        "status": "active",
    }


class _FakeAdminTransport:
    """In-process stand-in for the internal environment read endpoint."""

    def __init__(self, environments: dict[str, dict[str, Any]]):
        self.environments = environments
        self.requests: list[str] = []

    async def handle_async_request(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(str(request.url))
        env_id = request.url.path.rsplit("/", 1)[-1]
        body = self.environments.get(env_id)
        if body is None:
            return httpx.Response(404, json={})
        return httpx.Response(200, json={"environment": body})
```

收到段核对骨架（合成业务流程，无真实运输）：

```python
async def test_runtime_receives_saved_environment_after_ttl():
    clock = {"now": 1000.0}
    env_id = "01" + "0" * 24  # ULID-shaped synthetic identifier
    fake = _FakeAdminTransport({env_id: _env_body(env_id, egress=[])})
    client = AdminConsoleClient("http://admin.test", "internal", transport=fake)
    registry = AdminConsoleAgentRegistry(
        client, cache_seconds=10, implicit_local_env=True,
        clock=lambda: clock["now"],
    )
    first = await registry.get_environment("dev", env_id)
    assert first is not None and first.config.egress_allow_domains == []
    assert len(fake.requests) == 1

    # Admin updates the saved configuration upstream.
    fake.environments[env_id] = _env_body(env_id, egress=["allowed.example"])
    within_ttl = await registry.get_environment("dev", env_id)
    assert within_ttl.config.egress_allow_domains == []  # stale snapshot, labelled
    assert len(fake.requests) == 1

    clock["now"] += 11  # past the 10s TTL
    after_ttl = await registry.get_environment("dev", env_id)
    assert after_ttl.config.egress_allow_domains == ["allowed.example"]
    assert len(fake.requests) == 2
    await client.aclose()
```

生效段核对骨架（假注册表注入独立宿主，新会话消费、旧会话不刷新）：

```python
class _MutableRegistry:
    """AgentRegistry double whose environment snapshot can be swapped."""

    def __init__(self, agent_record, version_record, environment):
        ...
    async def get_agent(self, tenant_id, agent_id): ...
    async def get_version(self, tenant_id, agent_id, version): ...
    async def get_environment(self, tenant_id, environment_id):
        return self._environment if environment_id == self._environment.id else None


async def test_new_session_consumes_updated_environment(tmp_path, monkeypatch, request):
    # Session 1 binds the old snapshot (empty egress -> inherit) and
    # completes one background task under it.
    old_env = EnvironmentRecord.model_validate(_env_body(ENV_ID, egress=[]))
    registry = _MutableRegistry(agent_record, version_record, old_env)
    app = create_ma_app(config, llm_factory=factory, registry=registry)
    session1_id, first_task = await _drive_one_task(app)
    assert first_task["command_network"] == "inherit"

    # Upstream config changes after session 1 already exists.
    registry._environment = EnvironmentRecord.model_validate(
        _env_body(ENV_ID, egress=["allowed.example"])
    )
    session2_id, second_task = await _drive_one_task(app)
    assert second_task["command_network"] == "deny"
    # The first session's actor snapshot is unchanged (no refresh).
    actor1 = app.state.ma.service._actors[("dev", session1_id)]
    assert actor1.environment.config.egress_allow_domains == []
    _emit_record(request, session_id=session2_id, task=second_task,
                 surface="new_session_effective")
```

为什么这样写：收到段用假传输与假时钟证明的是时序语义（拉取次数、TTL 窗口、过期重取），不是网络连通性；生效段用可替换注册表注入证明的是新会话在创建时刻消费的快照与先建会话快照的不变性，两段各自的证据上限在第 6 节写明。驱动与事件、进程、列表核对沿用 ED-031–033 同形辅助，不另造任务链。

实施时硬性约束：

- 离线合成 only：假传输、假时钟、假注册表均在测试进程内；不连真实管理服务、不启真实进程外服务、不访问网络；任务仍是临时根内的无害短命令。
- 不得给专项文件内任何用例加跳过或预期失败装饰；会话与任务必须经真实产品入口（`create_ma_app` + HTTP 接口），注册表替身只替换环境读取面，不替换任务执行面。
- 记录输出在断言全部通过后，字段只含标识、类别、计数与生效值，不含凭据、原始消息或参数原文；TTL 窗口内的旧快照必须标为旧快照语义，不得改口称最新。
- 文件名保持 `*.check.py` 且只显式路径运行；同一显式路径命令在交付环境复跑是整项签收的唯一产品层复跑方式（FR-6）。

## 6. FR / NFR / AC

- **FR-1（保存段，离线既有测试取证）**：管理员保存的环境配置可按标识读回且经校验归一，WHEN 以管理写权限提交含四项云端配置字段的环境定义，THEN 接口返回已保存的规范化记录、按标识读回值严格一致，未经校验的非法输入被拒；该段结论只证明保存与读回，不证明收到或生效。
  - AC-1.1：复跑既有测试 `enterprise/apps/admin-console/src/app/api/ma/v1/__tests__/environments-route.test.ts` 与 `enterprise/packages/iam-core/src/repos/__tests__/ma-environments.test.ts`，命令分别为 `pnpm -C enterprise/apps/admin-console exec vitest run src/app/api/ma/v1/__tests__/environments-route.test.ts` 与 `pnpm -C enterprise/packages/iam-core exec vitest run src/repos/__tests__/ma-environments.test.ts`，退出码均为 0；其通过范围按各文件断言登记，不得外延到运行时收到段。
- **FR-2（收到段，离线合成）**：目标运行时的拉取与缓存时序可核，WHEN 上游保存的配置在测试中途变更，THEN 首次取数拉取一次、TTL 窗口内仍返回旧快照且不新增拉取、时钟推进过期后重取新快照，拉取次数逐项可核且窗口内旧值被如实标注。
  - AC-2.1：专项文件中的测试函数 `test_runtime_receives_saved_environment_after_ttl`，构造数据为假内部传输与可控时钟（初始时钟值、10 秒缓存、推进 11 秒），断言点为三阶段的拉取次数序列 `1 → 1 → 2` 与各阶段快照的出网名单值；运行命令 `python3.12 -m pytest tests/managed/ed103_environment_policy.check.py::test_runtime_receives_saved_environment_after_ttl -q` 退出码为 0。
- **FR-3（生效段，新会话限定）**：配置变更只对新建会话生效，WHEN 上游环境快照在第一个会话执行期间变更、随后以同一注册表创建第二个会话，THEN 第二个会话的任务消费新生效值（出网非空对应命令网络拒绝值）、第一个会话的运行中快照不变，两个任务各自留有终态与实际退出码记录；已运行会话不刷新是如实标注的现行语义（决策 D2），不冒充已刷新。
  - AC-3.1：专项测试函数 `test_new_session_consumes_updated_environment`，构造数据为可替换注册表与两次单任务会话（旧快照名单为空、新快照名单非空），断言点为两会话的命令网络生效值分别为继承与拒绝、第一会话快照不变、两任务终态成功与实际退出码；运行命令 `python3.12 -m pytest tests/managed/ed103_environment_policy.check.py::test_new_session_consumes_updated_environment -q` 退出码为 0。
- **FR-4（用户端不可覆盖，语义限定）**：终端用户无改写环境配置字段的通路，WHEN 用户端创建会话未指定环境、指定未知标识、以及桌面/门户既有界面状态被复核，THEN 默认解析到 Agent 绑定环境、未知或停用环境被创建校验拒绝（错误码 `environment_not_found`）、界面侧环境标识只来自 Agent 默认环境且无配置写入口；本条不断言「可选既有环境」口径（待 D3 确认），只断言配置字段不可由用户改写这一面。
  - AC-4.1：专项文件中的服务级用例（以假注册表或默认环境经真实创建接口验证未指定与未知标识两种输入）加既有桌面测试 `desktop/src/components/managed/ManagedChatPane.test.tsx` 的环境标识断言复跑；运行命令为 `python3.12 -m pytest tests/managed/ed103_environment_policy.check.py -q` 与 `pnpm -C desktop exec vitest run src/components/managed/ManagedChatPane.test.tsx`，退出码均为 0（桌面测试超出范围时登记为未验证、对应结论记 blocked，不改写成通过）。
- **FR-5（字段消费诚实边界）**：只有已被执行链消费的字段可称生效，WHEN 核对镜像、空闲秒数与后端标签三类字段，THEN 结论只登记为快照一致：后端标签仅在远程值时存在拒绝消费点（既有运行时测试为证），其余标签值、镜像与空闲秒数在现行任务链中无执行改变，任何将其称为已生效的说法均不成立（整项层面记 blocked，待 D5 补消费点或由验收人接受记录层口径）。
  - AC-5.1：复跑既有测试 `enterprise/apps/agent-runtime/tests/test_control_plane.py::test_remote_backend_rejected`（命令 `python3.12 -m pytest enterprise/apps/agent-runtime/tests/test_control_plane.py::test_remote_backend_rejected -q`，在该包目录下以其既有配置运行）退出码为 0；同时运行 `rg -n "idle_ttl_seconds|image" agenticx/managed/host/tasks.py agenticx/managed/host/actor.py` 应无命中（记录任务链无该两字段消费点），两项结果一并留证。
- **FR-6（整项签收，实际交付环境）**：整项完成须在实际交付环境打通保存→收到→新任务生效全链：管理员真实保存并发布、运行时在可接受时延内收到、用户以新会话真实任务消费生效值且界面侧不可改写，WHEN 三段记录齐备且相互标识一致，THEN 记整项通过；任一段缺交付记录、运行时实际路径与离线合成路径不一致、或 D1–D6 有未决项与结论冲突时整项记 `blocked`。回滚能力不作为本条通过条件（见 D6）。
  - AC-6.1：在交付环境由验收人执行：管理面真实保存一次配置变更 → 运行时取数时序留痕（拉取时刻与快照值）→ 新会话任务按新值执行并留终态记录 → 用户端界面状态确认不可改写；四项输出与标识在同一证据中可互相核对。无交付环境或任一环节不可核时记 `blocked`，离线合成结论不得改写。
- **NFR-1**：全部工作只用合成业务流程与界面状态核对，不做攻击、绕过、漏洞探测，不访问真实网络/账号/环境，不启动服务；缺真实下发链、决策未确认或环境不可得时必须非零或记 blocked，不得以快照一致冒充生效。
  - AC-NFR1.1：运行 `rg -n "skip|xfail" tests/managed/ed103_environment_policy.check.py` 应退出码 1（无命中）；以系统 `python3`（3.9）运行第 7.1 节局部命令的同形命令 `python3 -m pytest tests/managed/ed103_environment_policy.check.py -q` 应退出码非 0；串行前置以 ED-031 至 ED-036 产品层显式命令复跑留证（见第 7 节），任一失败按门禁零记 blocked。

## 7. 测试命令

运行前准备：

- 串行前置先行：依次以 `python3.12` 显式路径复跑 ED-031、ED-032、ED-033、ED-035、ED-036 五份专项文件；任一失败按门禁零停工。
- Python 侧解释器满足 `requires-python >=3.10`；企业运行时既有测试在其包目录下按其既有配置运行；TypeScript 既有测试按各包的 `vitest` 运行。全部离线：假传输、假时钟、临时根，无真实服务与网络。
- 显式路径口径与前五棒相同：Python 专项文件名 `*.check.py` 只以写出完整路径的命令运行。

```bash
python3.12 -m pytest tests/managed/ed031_session_task_instances.check.py -q
python3.12 -m pytest tests/managed/ed032_task_environment_binding.check.py -q
python3.12 -m pytest tests/managed/ed033_policy_denial.check.py -q
python3.12 -m pytest tests/managed/ed035_resource_lifecycle.check.py -q
python3.12 -m pytest tests/managed/ed036_readiness_latency.check.py -q
python3.12 -m pytest tests/managed/ed103_environment_policy.check.py -q
```

前五条为串行前置与门禁证据，第六条为本计划 Python 侧局部判定；TypeScript 既有测试（保存段与界面状态）按第 6 节 AC-1.1/AC-4.1 的命令另行复跑留证，不计入 Python 局部判定。整项签收按 FR-6 在交付环境打通三段全链后另行登记。

### 7.1 完成判定

- 局部判定命令：`python3.12 -m pytest tests/managed/ed103_environment_policy.check.py -q`
  退出码为 0 且无跳过时，仅记离线三段中 Python 侧可测部分（收到时序、新会话生效、用户默认绑定与未知环境拒绝）局部通过；保存段与界面状态以 AC-1.1/AC-4.1 的 TypeScript 复跑结果为准，两者齐备才构成离线层面的完整局部结论。退出码非 0 时环境或产品链不可用记 `blocked`，断言不符记 `failed`。
- 整项签收：须在实际交付环境完成 FR-6 全链（管理员真实下发、运行时真实收到、新任务真实生效、用户端真实不可改写）且 D1–D6 无阻塞性未决时方记整项完成；缺任一段交付记录时记 `blocked`。配置快照一致、缓存命中或回滚副本的存在均不构成整项完成；回滚能力的缺失本身不阻塞本条。

## 8. 回滚方式

本计划不改生产代码与任何缺省值，回滚即删除新增专项文件 `tests/managed/ed103_environment_policy.check.py`；测试内注入的假传输、假时钟与假注册表随测试进程结束，无残留。配置数据本身的回滚不是本计划的实施内容（D6），亦不作为验收条件。触发任一门禁时停工回报。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围，写成通配符，一行一个，放在代码块里。`advance` 在离开实施阶段时，会把这份 plan 名下改过的文件逐个对照，不在范围里的过不了门。plan 文件自己、`.rdflow/` 下的台账、这个工作项的调研目录不用列。

```text
tests/managed/ed103_environment_policy.check.py
```

- 不得碰的文件或函数：`agenticx/managed/protocol.py` 的 `CloudEnvironmentConfig`；`agenticx/managed/host/registry.py` 全部；`agenticx/managed/host/service.py` 的 `create_session`；`agenticx/managed/host/actor.py` 的环境持有与生效写入；`agenticx/managed/host/app.py` 的注册表装配；`enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py` 的注册表与缓存；`enterprise/apps/admin-console/` 与 `enterprise/packages/iam-core/`、`enterprise/packages/core-api/` 全部；`desktop/src/components/managed/` 与 `enterprise/apps/web-portal/` 全部；ED-031 至 ED-036 的专项测试文件；主规划与前六棒计划、`.rdflow/` 台账。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
