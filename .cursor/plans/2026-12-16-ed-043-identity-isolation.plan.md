# ED-043 子智能体身份隔离强制（follow-up）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`；源码树 `02-sandbox` 分支 `feat/ed-sandbox`，起草前已 `git merge --ff-only integration/enterprise-delivery` 快进到 `7e87f8761`（2026-12-16）。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本计划只起草，不激活、不提交。

---

## 1. Goal

把清单项「子智能体身份隔离：子智能体只能使用被授予的权限」从「线程归属已登记」推进到「越权尝试被拒可复跑」：托管成员线程的出网守卫真正绑到成员回合上，Studio 路径的 spawn/delegate 工具面被授予集（全局 + 分身 `tools_enabled`）交集钳住且空/无效请求不再回退全量工具；危险命令面证明已强制的保持钉死（成员 ask→deny、spawn 无人值守门拒绝受保护项、delegate 须显式确认）。不新建策略引擎，只复用 `PermissionEngine` / `SessionEgressPolicy` / `effective_tool_enabled` 既有机器。清单行保持黄色，目标环境实证保持 blocked。

## 2. 根因与证据

对应主规划 G-02（产品执行待实证）。`../wave0/02.md` 第 16 行 ED-043 原表验收是「主智能体派子智能体处理子任务，过程与结果按子智能体身份记录并回主线程汇总，错配 thread_id 调用被拒绝」；`../wave0/02-review.md` 第 9 行复核裁决优先于原表：**「ED-043：线程归属不同于子智能体只使用获授权限；现有证据不足。」** 前序子计划 `2026-12-15-ed-043-thread-attribution.plan.md` 已把归属串联登记并集成（`tests/managed/ed043_thread_attribution.check.py` 已存在，本计划只核对不重做），其第 1 节明文写「归属不等于授权」、D1 把成员授权范围列为待确认。本计划就是该 D1 的 follow-up：探针证明托管成员的工具面已强制，但成员回合出网守卫未绑、Studio 两条子路工具面未与授予集取交集。

```mermaid
flowchart LR
  spawn["spawn_subagent (Studio)"] --> ts1["_build_toolset"]
  ts1 -->|"空/无效请求"| full1["回退全量 STUDIO_TOOLS (85)"]
  spawn --> grant1["应交集: 全局/分身 tools_enabled"]
  deleg["delegate_to_avatar (Studio)"] --> ts2["META_AGENT_TOOLS 全量减 delegate_to_avatar (105)"]
  ts2 --> grant1
  mspawn["send_to_agent (托管成员)"] --> eng["MemberPermissionEngine: unlisted/custom/ask 均 deny"]
  mspawn --> run["ThreadRunner._run_turn"]
  run -->|"现行: 不绑守卫"| fetch["web_fetch 名单外主机放行"]
  run -->|"本计划: 绑 SessionEgressPolicy.to_guard()"| blocked["egress blocked + session.error"]
  prim["主线程回合"] --> bind["actor._before_turn 后 bind_egress_guard 已存在"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 托管成员工具面已强制：`MemberPermissionEngine.evaluate` 对 custom 工具直接 deny（「not available in member threads」），父类 ask 结果转 deny（「member threads do not support」），未登记工具 deny/unlisted。成员 bundle 工具再按 `custom_tool_names` 过滤，`custom_tool_resolver=None` | `agenticx/managed/host/threads.py` 类 `MemberPermissionEngine`、方法 `ThreadRunner._ensure_bundle` | 198-224；355-394 |
| 托管主线程与成员的权限差异（对照）：主引擎对 custom 返回 allow/custom、对 `always_ask` 返回 ask；成员引擎把两者都拒。探针（进程内合成 `AgentSpec`，成员仅 `file_read` always_allow、`bash_exec` always_ask、custom `my_custom`）：member 对 `file_read`=allow/manifest、`bash_exec`=deny/manifest「requires approval, which member threads do not support」、`my_custom`=deny/manifest「not available in member threads」、`web_fetch`=deny/unlisted「not enabled for this agent」；primary 对照为 ask/custom-allow/deny-unlisted | `agenticx/managed/permissions.py` 类 `PermissionEngine` 方法 `evaluate`；探针记录见第 2.1 节 | permissions.py 79-130 |
| 成员每回合的预算来自成员自身 spec：builder 以 `spec.max_tool_rounds` 构造运行时；成员 bundle 用成员 spec 构建（`ThreadRunner._ensure_bundle` 调 `builder.build(member.spec, ...)`），不是主线程 spec 的复印件 | `agenticx/managed/builder.py` 类 `ManagedAgentBuilder` 方法 `build`；`threads.py` `_ensure_bundle` | builder.py 110-168；threads.py 372-394 |
| **缺口一（成员出网未绑）**：主线程回合经 `_before_turn` 收集扩展贡献并 `bind_egress_guard(contribution.egress_guard)`，回合结束解绑；成员线程的 `_run_turn` 直接 `bundle.run_turn(...)`，全文搜索 `bind_egress_guard\|_before_turn\|egress_guard` 在 `threads.py` 无命中（rg 退出码 1）。守卫未绑时 `current_egress_guard()` 为 `None`，`_tool_web_fetch` 的主机检查根本不被调用 | `agenticx/managed/host/actor.py` 方法 `_before_turn` 与回合绑定；`agenticx/managed/host/threads.py` 方法 `ThreadRunner._run_turn`；`agenticx/runtime/session_boundary.py` 函数 `current_egress_guard` | actor.py 509-545、626-627、682-683；threads.py 398-520；session_boundary.py 108-120 |
| 探针二（决定性，进程内、MockTransport、无网络）：守卫未绑状态下 `_tool_web_fetch(https://denied.example/file.txt)` 返回正文 `ED043-DENIED-BODY` 且传输层见到 `denied.example`；同一名单 `("allowed.example",)` 绑守卫后返回 `ERROR: egress blocked: denied.example is not in the allow list`、传输层未见新主机、`blocked` 记录该元组。与 ED-038 已钉的 `web_fetch` 拒绝面同源，差别只在成员回合没人绑 | `_tool_web_fetch`（`agenticx/cli/agent_tools.py`）+ `SessionEgressPolicy.to_guard`（`agenticx/managed/egress_policy.py:90-95`），探针记录见 2.1 | agent_tools.py `_tool_web_fetch` 区段；egress_policy.py 90-95 |
| 凭据面本身已按主机钳制（对象层无缺口）：`headers_for` 仅当 `bearer_for_host` 命中同主机才发 `Authorization`；`rewrite_url`/`substitute_arguments` 仅当 `_credential_allows`（host 命中 `allowed_hosts` 或 networking=unrestricted）才替换占位符，名单外保留占位符原文；`command_env` 只放占位符不放密钥。探针：名单与凭据 `allowed_hosts=("allowed.example",)` 时，`headers_for(denied)=={}`、denied 的 rewrite 结果仍含 `__PH_C_ENV__`、substitute 不变、allowed 的 rewrite 换入密钥、`command_network()=="deny"`（名单非空且 enforce） | `agenticx/managed/egress_policy.py` 类 `SessionEgressPolicy`；`agenticx/managed/credentials.py` 类 `CredentialBundle` 方法 `bearer_for_host` | egress_policy.py 34-95、103-120；credentials.py 83-98 |
| 凭据解析是会话级而非成员级：`CredentialBrokerExtension.before_turn` 以 `actor.record.vault_ids` 解析整会话凭据束、建 `SessionEgressPolicy(allow=_allow_domains(actor), bundle=resolved, placeholders=...)`，并登记脱敏器；成员 spec 无凭据字段。因此成员出网钳制的正确粒径是「会话级名单 + 会话级凭据束、回合级绑定」，不是给成员另建凭据集 | `agenticx/managed/credential_extension.py` 类 `CredentialBrokerExtension` 方法 `before_turn`、函数 `_allow_domains` | 57、85-141、164-169 |
| **缺口二（spawn 回退全量）**：`_build_toolset(None)`、`_build_toolset([])`、`_build_toolset(["no_such_tool_xyz"])` 三者都返回全量 85 个 `STUDIO_TOOLS`（含 `bash_exec`、`file_read`）；只有请求命中有效名时才收窄（`["file_read"]`→1 个）。工具清单以空集回退全量，意味着「没授予」与「授予全部」不可区分。运行时只强制「已 advertised 的集合」（`tool_name not in allowed_tool_names` 时回拒绝消息），钳制必须发生在 spawn 构建工具面时 | `agenticx/runtime/team_manager.py` 方法 `_build_toolset`、`spawn_subagent`；`agenticx/runtime/agent_runtime.py` 工具名不在允许集的拒绝段 | team_manager.py 557-570、590+；agent_runtime.py 7757-7772 |
| **缺口三（delegate 全量工具面）**：`_run_delegation_in_avatar_session` 以 `META_AGENT_TOOLS` 减 `delegate_to_avatar` 共 105 个工具运行（含 `bash_exec`、`spawn_subagent`），全文无与分身配置取交集；跟进回合（`_run_delegation_followup_turn`）同形。探针计数：105 个、含 `bash_exec`=true、含 `spawn_subagent`=true、不含 `delegate_to_avatar` | `agenticx/runtime/meta_tools.py` 方法 `_run_delegation_in_avatar_session`、函数 `_run_delegation_followup_turn` | 2076+、2366、2584+、2638 |
| 既有「授予集」机器已存在但只在发布面用：`effective_tool_enabled(name, avatar_tools, global_tools)`（分身键赢、其次全局键、缺省 True）与 `load_global_tools_enabled()` 已被 `build_publish_manifest` 用于生成托管清单；运行时 spawn/delegate 路径没有引用它们。分身配置的 `tools_enabled` 字段在注册表与桌面端都已贯通 | `agenticx/runtime/enterprise_agent_publish.py` 函数 `effective_tool_enabled`、`load_global_tools_enabled`；`agenticx/avatar/registry.py` 配置字段 | enterprise_agent_publish.py 100-127；registry.py 127、303-371 |
| 身份绑定现状（继承而非收缩）：`_build_isolated_session` 把父会话的 `bound_avatar_id`、`taskspaces` 复制给子会话，共享 `mcp_hub`/`mcp_configs`/`connected_servers`；delegate 另把 `bound_avatar_id` 置为目标分身 id 并同步父 `context_files`/`taskspaces`。探针：子会话 `bound_avatar_id=="avatar-parent-1"`（继承）、`mcp_hub is parent.mcp_hub`、无 `permission_engine` 属性。身份可追溯，但工具面不因身份不同而收缩 | `agenticx/runtime/team_manager.py` 方法 `_build_isolated_session`；`agenticx/runtime/meta_tools.py` 函数 `_find_or_create_avatar_session`、`_run_delegation_in_avatar_session` 的 bound 置位 | team_manager.py 337-378；meta_tools.py 1888-1926、2219-2222 |
| 危险命令面现状分三档：①托管成员——ask 转 deny（探针见上），且 `ManagedConfirmGate` 无授权时拒绝、授权另一工具名也拒绝、仅同名授权放行；②spawn——缺省门是 `RiskAwareAutoConfirmGate(unattended=True)`，探针：`risk=low` 放行（设计内自动通过）、`risk=high`+`bash_exec` 返回 False 且决定 `blocked_unattended`；③delegate——运行时门是分身会话的 `AsyncConfirmGate`（`get_confirm_gate("meta")` 返回会话交互门），探针：请求挂起为 pending、外部 `resolve(..., True)` 后放行，即「须显式确认」而非静默放行；同时 `inherit_session_sandbox_policy` 把父会话 `command_permissions`/`path_rules` 原样复制给分身会话（子不宽于父，但子等于父） | `agenticx/managed/permissions.py` 类 `ManagedConfirmGate`；`agenticx/runtime/confirm.py` 类 `RiskAwareAutoConfirmGate`；`agenticx/runtime/team_manager.py` confirm_gate_factory 缺省；`agenticx/studio/session_manager.py` 方法 `get_confirm_gate`；`agenticx/runtime/meta_tools.py` 函数 `inherit_session_sandbox_policy` | permissions.py 219-250；confirm.py 322-377；team_manager.py 212-213；session_manager.py 438-461、458-461；meta_tools.py 81-108、2129 |
| 既有锁定测试（不重做、只登记）：成员 ask 被拒与 custom 隐藏 `test_member_ask_tool_denied_and_custom_hidden`、派发回报 `test_send_to_agent_runs_member_and_reports_back`、成员 effect-guard 键隔离 `test_member_effect_guard_key_isolated`；spawn 工具回退现行期望 `test_team_manager_falls_back_on_invalid_tool_allowlist`（断言无效工具名时 spawn 仍 `ok=True` 并回退全量）——本计划保留其 `ok=True` 语义、改变回退目标（授予集交集而非全量），该用例断言点需按 5.2 更新并单独登记。本计划不跑这些既有用例冒充通过（ED-044 的后台任务权限是相邻项，本计划不碰任务面） | `tests/managed/test_threads.py`；`tests/test_team_manager.py` | 250、425、734；185-198 |
| 解释器与收集口径：`*.check.py` 只以显式完整路径 + `--import-mode=importlib` 运行；托管成员用例需沿用 `tests/managed/` 目录夹具（宿主装配在该目录 conftest 与 `test_threads.py` 的协调者清单形态中） | `pyproject.toml` `[tool.pytest.ini_options]`；`tests/managed/conftest.py` | pyproject.toml 303-308 |

### 2.1 探针记录（起草时进程内执行，临时 HOME、无网络、无真实模型）

探针脚本只活在起草进程（临时目录 `/tmp/ed043_probe.py`、`/tmp/ed043_probe2.py`，未写入任何仓库）；环境为 `HOME=<临时目录> AGX_HOME=<临时目录> python3.12`，在 `02-sandbox` HEAD `7e87f8761` 上运行。逐条裁决汇总：

| 尝试 | 路径 | 裁决 | 证据（返回值原样要点） |
| --- | --- | --- | --- |
| (a) 成员调用未授予工具 | 托管成员线程 | **拒绝**（已强制，钉死即可） | `web_fetch`=deny/unlisted「not enabled for this agent」；custom=deny「not available in member threads」 |
| (a) 成员调用 ask 类工具 | 托管成员线程 | **拒绝**（ask→deny） | `bash_exec`（always_ask）=deny「requires approval, which member threads do not support」 |
| (a) spawn 请求无效工具名 | Studio spawn | **放行全量**（缺口） | `_build_toolset(["no_such_tool_xyz"])`→85 个全量含 `bash_exec`，日志「falling back to full toolset」 |
| (a) spawn 不传工具清单 | Studio spawn | **放行全量**（缺口） | `_build_toolset(None)` 与 `_build_toolset([])` 均为 85 |
| (a) delegate 全量工具面 | Studio delegate | **放行全量**（缺口） | 105 个 META 工具减 `delegate_to_avatar`，含 `bash_exec`/`spawn_subagent` |
| (b) 凭据换到名单外主机 | 托管策略对象 | **拒绝**（对象层已强制） | `headers_for(denied)=={}`；denied rewrite 保留 `__PH_C_ENV__`；`check(denied)` 返回拒绝串 |
| (b) 成员回合抓名单外主机 | 托管成员线程 | **放行**（缺口：守卫未绑） | 未绑时正文返回且传输层见到 `denied.example`；绑守卫后 `ERROR: egress blocked...`（探针二） |
| (c) 危险命令（成员） | 托管成员线程 | **拒绝**（已强制） | ask→deny；`ManagedConfirmGate` 无授权/错名授权均 False |
| (c) 危险命令（spawn） | Studio spawn | **拒绝受保护项**（已强制） | unattended 门：high=False（`blocked_unattended`），low=True（设计内） |
| (c) 危险命令（delegate） | Studio delegate | **须显式确认**（已强制为「确认后放行」） | Async 门 pending，`resolve(True)` 后 True；沙箱档位等于父会话（`inherit_session_sandbox_policy` 原样复制） |

结论：真正缺接线的只有两处——成员回合出网守卫未绑（缺口一）、Studio spawn/delegate 工具面未与授予集取交集且空请求回退全量（缺口二、三）。(c) 三档均已有强制语义，本计划只补钉死测试，不改门禁行为。

## 3. In scope / Out of scope

### In scope

- **托管成员出网绑定**（`agenticx/managed/host/threads.py` 的 `ThreadRunner._run_turn` + `agenticx/managed/credential_extension.py`）：成员回合前后按会话级策略绑/解 `EgressGuard`，命令网络档位与被阻断事件口径与主线程一致（见 5.1）。复用既有 `CredentialBrokerExtension` 的解析代码，不另建凭据集、不改名单语义。
- **授予集交集工具面**（`agenticx/runtime/team_manager.py` 的 `_build_toolset`/`spawn_subagent`，`agenticx/runtime/meta_tools.py` 的 delegate 两处工具清单）：以 `effective_tool_enabled`（全局 `tools_enabled` + 分身 `tools_enabled`）为授予集，请求集与授予集取交集；空/无效请求的结果是「交集」而非全量（见 5.2、5.3）。
- **钉死测试**：新增 `tests/ed043_identity_isolation.check.py`（引擎/工具集/门禁单测）与 `tests/managed/ed043_member_egress.check.py`（成员回合出网集成）；更新 `tests/test_team_manager.py::test_team_manager_falls_back_on_invalid_tool_allowlist` 的回退目标断言（spawn 仍 `ok=True`）。
- 交付记录把离线钉死与清单项分开写（见第 4 节）：离线通过只更新 `offline_pin`，`sheet=yellow`、`target_capture=blocked` 保持不变。

### 待确认决策（未确认前对应结论 blocked，不得在实施中拍板）

- D1 Studio 授予集的缺省语义：`effective_tool_enabled` 对未登记工具缺省 True（与现行桌面设置口径一致）。本计划按「显式登记的禁用才收窄、缺省不收窄」实施；若口径改为显式白名单制，spawn/delegate 的缺省面须另行冻结，本计划不预改。
- D2 spawn 无效工具名处置：本计划定为「交集为空 → 空工具面、spawn 仍成功（纯文本子智能体）」，保留既有用例 `ok=True` 语义；若须改为拒绝 spawn，须先确认。
- D3 成员凭据粒径：按会话级 vault_ids 与环境名单（主线程同一份）绑守卫；若须按成员 spec 分凭据集，spec 无此字段，须另行冻结后单列。
- D4 delegate 危险确认：保留分身会话交互门「显式确认后放行」（探针已证须 resolve），不改无人值守拒绝；若交付口径要求 delegate 与 spawn 同档拒绝，须另行确认。

### 修订门禁（触发任意一条即停工，记 blocked 并回报，不在本计划内绕行）

- 门禁一（归属面漂移）：线程标识/归属登记面与前序计划断言不一致时停工（归属已集成，本计划不重做其结论）。
- 门禁二（成员工具面越界）：若实测成员能执行 custom 工具或 ask 类工具，记 failed 并停工回报其工具面，禁止放宽 `MemberPermissionEngine` 迁就。
- 门禁三（守卫绑定副作用）：绑守卫后成员正常名单内抓取失败、或主线程回合的守卫被成员回合污染（并发回合串话），记 failed；绑定必须回合级成对绑/解，禁止写进程全局变量。
- 门禁四（交集误伤现行流）：取交集后既有 spawn/delegate 正常流（缺省授予集下）工具面变窄导致既有测试失败时，先核对是否 D1 缺省语义被误改；不得以恢复全量回退消音。

### Out of scope

- 新的策略引擎、新名单类型、新错误码、新事件类型；`PermissionEngine.evaluate`、`SessionEgressPolicy.check`、`_tool_web_fetch` 的现有语义不改。
- 空名单改默认拒绝（ED-033 口径）；bash 域名选择性放行（ED-037/103 候选面）；MCP 主机拦截、连接器状态、检索出网、浏览器出网（ED-039/040/041）。
- 后台任务权限与发起人权限对照（ED-044，已单列）：不碰 `agenticx/managed/host/tasks.py` 任务面。
- 错配 `thread_id` 探测、跨会话操作（ED-042 外部依赖，只登记不运行）。
- 子会话预算新档位：成员 spec 的 `max_tool_rounds` 与 spawn 的全局轮次解析保持原样；本计划不新增每子智能体预算配置键。
- 真实会话、真实 DNS/TCP、目标机抓包或页面留痕；目标环境实证保持 blocked。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产（主机/标记均为测试内字面量）、不自动提交推送合并部署、不以替身冒充实测（脚本替身只替代模型一环，线程装配、事件落库、守卫绑定与工具分发均走产品代码）、不预建原生应用。
- 不写台账 `result.json` 文件本身，不激活本计划；不在 07-integration 新增测试文件（测试只落 02-sandbox）。

## 4. 契约引用

本计划只实现主规划 **C-01** 的记账口径，并为 **C-02** 提供成员身份/阻断事件事实。C-03 不在本计划（无目标环境样本）。本计划不改变任何冻结字段、状态名或错误码。

**C-01 交付记录（原文照抄）**

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出码 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本计划填法（与 ED-038 同口径）：

- `id` 为 `ED-043`，`plan` 为 `2026-12-16-ed-043-identity-isolation`，`command` 为第 7.1 节命令原文。
- `status` 表示清单项「子智能体只能使用被授予的权限」本身。本条保持 `blocked`：完成判定退出 0、输出全过且无跳过、第 9 节外无生产改动时，仍不得把 `status` 写成 `passed`（前序归属集成 + 本计划离线钉死仍缺目标环境实证）。断言不符记 `failed`；解释器/收集失败记 `blocked`。
- `reason` 固定三段分号连接、顺序不变：`offline_pin=passed|failed|blocked`；`target_capture=blocked`；`sheet=yellow`。后两段永远如此；谁把 `sheet` 写成已划掉或 `status` 写成 `passed`，该记录不合格。

**C-02 对齐任务（原文照抄，本计划不产出 `task.json`）**

> 仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。

本计划与 C-02 的关系：成员线程的 `session.error`（`egress_blocked`）与工具拒绝事件可供跨端核对「同一委派在换端仍只用获授权限」；成员完整事件仍只在线程视图内，不借道拼进记录文件。

**C-03 目标环境（原文照抄，本计划不产出 `environment.json`）**

> 环境验证旁文件 `environment.json`：字符串 `runtime_ref,version,platform`、字符串数组 `capabilities`、字符串 `sample_ref` 指向脱敏样本记录。缺实际执行环境记 blocked。不得存凭据或原始业务数据。无开关，回滚同 C-01。

本计划与 C-03 的关系：整项签收须绑定交付环境真实托管会话（成员被拒事件双侧留痕）；离线合成会话不得冒充 C-03 环境事实。

本计划沿用的既有冻结名称（原样沿用，不新增同义名）：拒绝理由 `tool "{name}" is not enabled for this agent`、`tool "{name}" is not available in member threads`、`tool "{name}" requires approval, which member threads do not support`、`egress blocked: {host} is not in the allow list`；未授予工具的运行时拒绝文案 `工具 '{name}' 不在当前允许列表中，已拒绝执行。`；事件 `type=session.error`、`error.type=egress_blocked`、`error.retry_status.type=exhausted`；无人值守门决定 `blocked_unattended`；测试主机与标记 `allowed.example`、`denied.example`、`ED043-ALLOW-BODY`、`ED043-DENIED-BODY`。

## 5. 改动清单

### 5.1 成员回合绑会话级出网守卫（托管成员）

- 位置：`agenticx/managed/credential_extension.py` 类 `CredentialBrokerExtension` 新增提取方法（自现 `before_turn` 的解析段抽出，`before_turn` 改调它，行为不变）；`agenticx/managed/host/threads.py` 方法 `ThreadRunner._run_turn` 在 `bundle.run_turn(...)` 外层绑/解守卫，并把成员回合的 `managed_command_network` 按同一策略置位。
- 改之前：成员回合直接跑 `bundle.run_turn`，`current_egress_guard()` 为 `None`，名单外主机正文放行（探针二前半）；主线程同名单同请求被拒（探针二后半）。
- 改之后：伪代码（实施时按此写实，字段与事件形状不得改动）：

```python
# credential_extension.py: extract, behavior-identical
async def egress_policy_for_turn(self) -> SessionEgressPolicy:
    actor = self._actor
    vault_ids = list(getattr(actor.record, "vault_ids", []) or [])
    if vault_ids and self._provider is not None:
        resolved = await self._provider.resolve(actor.tenant_id, actor.session_id, vault_ids)
    else:
        resolved = CredentialBundle()
    for credential in resolved.env_credentials():
        self._placeholders.setdefault(credential.credential_id, new_placeholder())
    return SessionEgressPolicy(
        allow_domains=_allow_domains(actor),
        bundle=resolved,
        placeholders=dict(self._placeholders),
        enforce=self._egress_enforce,
    )
```

```python
# threads.py ThreadRunner._run_turn: wrap the existing run_turn loop
policy = await self._member_egress_policy()   # via actor.extensions 找 CredentialBrokerExtension
bundle.session.managed_command_network = policy.command_network()
token = bind_egress_guard(policy.to_guard())
try:
    async for event in bundle.run_turn(text, should_stop=lambda: self._stop):
        ... existing adapter/append (thread_id fill unchanged) ...
finally:
    unbind_egress_guard(token)
for _host, reason in policy.drain_blocked():
    collected.append(session_error_event("egress_blocked", reason, "exhausted"))
```

为什么这样写：守卫对象、名单来源、凭据束都与主线程同一份（会话级，D3），绑/解是回合级上下文变量（与主线程 `actor.py:626-683` 同一机制），成员与主线程并发回合各绑各的策略对象、不串话。`_member_egress_policy` 只从 `manager.actor.extensions` 中取 `CredentialBrokerExtension` 实例并调提取方法；取不到（无凭据扩展的宿主）时返回空名单策略（`allow_domains=()`，不额外限制），与现行空名单语义一致。被阻断事件经既有 `manager.append` 路径追加到成员线程事件（线程视图可见），不进主线摘要事件全量列表。

实施时硬性约束：不给成员回合另开 MCP 连接池（只绑守卫与置网络档位）；不改 `_RedactAndReportHook` 与主线程回合路径；探针恢复条件是「成员抓名单外主机返回 `ERROR: egress blocked...` 且传输层未见该主机」，名单内仍返回正文。

### 5.2 spawn 工具面与授予集取交集（Studio）

- 位置：`agenticx/runtime/team_manager.py` 方法 `_build_toolset` 增加可选参数 `grant_names`；`spawn_subagent` 计算授予集后传入；续跑路径（`send_message` 内以 `context.allowed_tool_names` 重建工具面）保持只读既有允许集，不再二次回退。
- 改之前：`_build_toolset(None/[]/无命中)` 一律回退全量 85（缺口二）；请求命中时按请求收窄。
- 改之后：伪代码：

```python
def _build_toolset(self, allowed_names, grant_names=None):
    grant = set(grant_names) if grant_names is not None else None
    if allowed_names is None:
        requested = None
    else:
        requested = {n.strip() for n in allowed_names if n and str(n).strip()}
    if requested is None:
        effective = grant  # None 表示无授予集约束（沿用现行全量）
    elif requested:
        effective = requested & grant if grant is not None else requested
    else:
        effective = grant  # 空请求 = 授予集，不是全量
    if effective is None:
        return merge_computer_use_tools_into(list(STUDIO_TOOLS))
    filtered = [t for t in STUDIO_TOOLS
                if t.get("function", {}).get("name") in effective]
    # 交集为空时返回空面（纯文本运行），禁止再回退全量
    return merge_computer_use_tools_into(filtered) if filtered else []
```

授予集计算（`spawn_subagent` 内，复用既有机器）：父会话有 `bound_avatar_id` 时，以该分身的 `tools_enabled` 与全局 `tools_enabled` 经 `effective_tool_enabled` 过滤 `STUDIO_TOOLS` 名单得授予集；无 bound（Meta 直派）时以全局 `tools_enabled` 过滤。读取分身配置经既有 `AvatarRegistry`（`meta_tools.py` 的 spawn 分发段已在用同一注册表做同名拦截），取不到配置时授予集为全量名（与 D1 缺省 True 一致）。`context.allowed_tool_names` 改记交集后的实际名单，续跑不扩大。既有期望更新：`tests/test_team_manager.py::test_team_manager_falls_back_on_invalid_tool_allowlist` 保留 `ok=True` 断言，新增断言该子任务的 `allowed_tool_names` 不含全量回退面（无效名交集为空 → 空面）。

### 5.3 delegate 工具面与授予集取交集（Studio）

- 位置：`agenticx/runtime/meta_tools.py` 新增模块级小函数（两处调用点共用）：

```python
def _delegate_tool_schemas(avatar_config: Any) -> list[dict[str, Any]]:
    avatar_tools = {str(k): bool(v) for k, v in (getattr(avatar_config, "tools_enabled", None) or {}).items()}
    global_tools = load_global_tools_enabled()
    return [
        t for t in META_AGENT_TOOLS
        if t.get("function", {}).get("name") != "delegate_to_avatar"
        and effective_tool_enabled(str(t["function"]["name"]), avatar_tools, global_tools)
    ]
```

- 改之前：两处清单均为 `META_AGENT_TOOLS` 全量减 `delegate_to_avatar`（105 个，缺口三）。
- 改之后：`_run_delegation_in_avatar_session` 与 `_run_delegation_followup_turn` 的 `tools=` 改调 `_delegate_tool_schemas(avatar_config)`；跟进回合须用同一分身配置，保证同一委派前后工具面一致。`delegate_to_avatar` 排除与「禁止与自己同名 spawn」提示文案保持原样。

### 5.4 新增离线合成测试（钉死，不改行为面者只登记）

- 位置：`tests/ed043_identity_isolation.check.py`（仓库根 `tests/`，避开 `tests/managed/` 的宿主夹具收集成本）+ `tests/managed/ed043_member_egress.check.py`（沿用 `tests/managed/test_threads.py` 的协调者清单装配形态：云端环境、线程开关、成员名 `Member B`、脚本工厂）。
- 改之前：成员引擎拒绝面分散在既有线程测试中（登记不重跑）；成员回合出网、spawn 交集、delegate 交集、门禁三档无同一 ED-043 用例集。
- 改之后：两个文件，断言点对应第 6 节 AC。成员出网用例要点：成员 spec 含 `web_fetch`（always_allow），脚本令成员调 `web_fetch` 到 `denied.example`（宿主环境 `egress_allow_domains=("allowed.example",)`，传输以 `httpx.MockTransport` 替换 `_httpx_transport_for_url` 同 ED-038 手法）；断言工具结果以 `ERROR: egress blocked: denied.example` 开头、传输层主机列表不含 `denied.example`、成员线程事件含一条 `session.error`/`egress_blocked`；名单内 `allowed.example` 对照组返回正文标记 `ED043-ALLOW-BODY`。

实施时硬性约束：不得给用例加 skip/xfail；不得自制线程绕过平台工具面（成员经 `send_to_agent` 合法派发）；单测侧的引擎/门禁断言只读构造对象，不起服务、不连网；与临时 `HOME`/`AGX_HOME`、替身传输在进程内完成。

## 6. FR / NFR / AC

- **FR-1（成员工具面只含获授项）**：托管成员对未授予工具、custom 工具、ask 类工具一律拒绝。WHEN 以仅含 `file_read`(always_allow)、`bash_exec`(always_ask)、custom `my_custom` 的成员 spec 构造 `MemberPermissionEngine`，THEN `evaluate("file_read")`=allow/manifest，`evaluate("bash_exec")`=deny/manifest 且理由含「member threads do not support」，`evaluate("my_custom")`=deny/manifest 且理由含「not available in member threads」，`evaluate("web_fetch")`=deny/unlisted 且理由含「not enabled for this agent」。
  - AC-1.1：`tests/ed043_identity_isolation.check.py::test_member_engine_denies_unlisted_custom_and_ask` 逐项断言上列四组 `(decision, source, reason 子串)`；运行命令见 7.1。
- **FR-2（成员回合出网按会话名单钳制）**：WHEN 托管会话环境名单为 `("allowed.example",)`、成员 spec 含 `web_fetch`、成员脚本直调 `https://denied.example/file.txt`（MockTransport 回 `ED043-DENIED-BODY`），THEN 工具结果等于 `ERROR: egress blocked: denied.example is not in the allow list`、不含该正文标记、传输层见到的主机列表为空、成员线程事件恰含一条 `error.type=egress_blocked` 的 `session.error`；名单内对照组结果含 `ED043-ALLOW-BODY` 且无该事件。
  - AC-2.1：`tests/managed/ed043_member_egress.check.py::test_member_thread_web_fetch_denied_off_list`（拒绝组）与 `test_member_thread_web_fetch_allowed_on_list`（允许组）断言上述字段；成员经合法 `send_to_agent` 派发，不自制线程。
- **FR-3（凭据不跨主机替换）**：WHEN 凭据束含 `allowed_hosts=("allowed.example",)` 的 bearer 与 env 凭据、策略名单同左，THEN `headers_for("https://allowed.example/x")` 含 `Authorization: Bearer <secret>`、`headers_for("https://denied.example/x")=={}`、名单外 `rewrite_url` 结果保留占位符原文、名单内换入密钥、`command_env()` 只含占位符、`command_network()=="deny"`。
  - AC-3.1：`tests/ed043_identity_isolation.check.py::test_credential_placeholders_never_cross_hosts` 断言上述六点（密钥用测试字面量，不读真实凭据）；对象层既有单测不重跑，此处只钉与成员回合绑守卫（FR-2）衔接的字段面。
- **FR-4（spawn 工具面不超出授予集）**：WHEN 授予集为 `{file_read}` 且请求分别为 `None`、`["bash_exec"]`、`["no_such_tool_xyz"]`，THEN `_build_toolset` 结果⊆授予集（分别为仅 `file_read`、空、空），均不含 `bash_exec`；WHEN 无授予集约束（`grant_names=None`）且请求 `["file_read"]`，THEN 结果恰为 `file_read` 一项（与现行命中收窄一致）。
  - AC-4.1：`tests/ed043_identity_isolation.check.py::test_spawn_toolset_never_exceeds_grant` 断言四组名单；`tests/test_team_manager.py::test_team_manager_falls_back_on_invalid_tool_allowlist` 更新后断言 spawn `ok=True` 且其 `allowed_tool_names` 为空集（不回退全量）。
- **FR-5（delegate 工具面按目标分身授予集钳制）**：WHEN 分身配置 `tools_enabled={"bash_exec": False}`，THEN `_delegate_tool_schemas(config)` 不含 `bash_exec`、不含 `delegate_to_avatar`，其余工具与全局授予集一致；WHEN 分身配置无禁用项且全局无禁用项，THEN 结果与现行全量减 `delegate_to_avatar` 一致（不误伤现行流，门禁四）。
  - AC-5.1：`tests/ed043_identity_isolation.check.py::test_delegate_tools_respect_avatar_grants` 断言两组名单的包含/排除关系（按集合比较不断言顺序）。
- **FR-6（危险确认三档钉死）**：托管成员 ask→deny 由 FR-1 覆盖；`ManagedConfirmGate` 无授予时对任意工具返回 False、授予 `file_read` 时对 `bash_exec` 仍 False、对 `file_read` True；spawn 的 `RiskAwareAutoConfirmGate(unattended=True)` 对 `risk=low` 返回 True、对 `risk=high` 返回 False 且决定为 `blocked_unattended`；delegate 的 `AsyncConfirmGate` 请求在被 resolve 前不返回、resolve(True) 后返回 True。
  - AC-6.1：`tests/ed043_identity_isolation.check.py::test_confirm_gates_three_tiers` 断言上列逐项（Async 门用 `asyncio.create_task` + 短睡后断言 pending，再 resolve）。
- **FR-7（整项签收，实际交付环境）**：整项完成须在实际交付环境以真实托管会话留痕：成员越权工具被拒事件、成员名单外抓取 `egress_blocked` 事件在线程视图与主线摘要双侧可见。WHEN 验收人在交付环境完成一次成员委派并尝试名单外抓取，THEN 两类拒绝事件齐备且标识与归属登记一致；缺交付证据或 D1-D4 任一阻塞性未决时整项记 `blocked`。
  - AC-7.1：现场条件齐备后由验收人执行并留双侧记录；离线合成与既有复跑不得改写该结论。缺任一侧证据记 `blocked`，`sheet` 保持 `yellow`。
- **NFR-1**：全程离线合成：不连网、不启真实服务、不跑真实任务；绑守卫必须回合级成对（`bind`/`unbind` 同一 `try/finally`）、禁止进程全局单例；交集计算不读网络、配置读取失败时按既有 `load_global_tools_enabled` 的「失败返回 `{}`」口径降级。
  - AC-NFR1.1：运行 `rg -n "pytest.skip|xfail|socket" tests/ed043_identity_isolation.check.py tests/managed/ed043_member_egress.check.py` 退出码为 1；完成判定命令输出不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节文件；ED-044 任务面、ED-038 专项文件与既有线程测试保持不动（`test_team_manager.py` 仅更新 FR-4 所指一处断言）。
  - AC-NFR2.1：在 02-sandbox 执行 `git diff --name-only` 与 `git status --short`，产品改动限于第 9 节清单，无依赖清单变更。

## 7. 测试命令

运行前准备（在 02-sandbox 仓库根目录执行）：解释器 `python3.12`（满足 `requires-python >=3.10`），依赖与既有测试相同（`pytest`、`httpx`、`pytest-asyncio`）；以临时目录作 `HOME`/`AGX_HOME` 前缀执行；不需要网络、模型凭据、Docker 或目标机；不在 07-integration 建测试文件。文件名 `*.check.py` 只以显式完整路径运行。

```bash
python3.12 -m pytest tests/ed043_identity_isolation.check.py tests/managed/ed043_member_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
python3.12 -m pytest tests/test_team_manager.py::test_team_manager_falls_back_on_invalid_tool_allowlist tests/managed/test_threads.py::test_member_ask_tool_denied_and_custom_hidden -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest.skip|xfail|socket" tests/ed043_identity_isolation.check.py tests/managed/ed043_member_egress.check.py
```

第一条期望退出码 0 且无跳过；第二条为改动波及面的回归自检（更新后的回退断言 + 既有成员拒绝登记用例），不计入本计划通过项证据（仅确认未误伤）；第三条期望退出码 1。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed043_identity_isolation.check.py tests/managed/ed043_member_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 02-sandbox 根目录、临时 `HOME`/`AGX_HOME` 下运行。退出码 0 且无跳过（用例数以文件内定义为准，实施时在交付记录中写明计数），仅记 `offline_pin=passed`；同一 `reason` 后两段必须仍是 `target_capture=blocked;sheet=yellow`，`status` 仍为 `blocked`（见第 4 节）。断言不符记 `failed` 并按门禁停工，不以放宽引擎/守卫/交集断言凑绿。验收人运行的就是这一条命令。

## 8. 回滚方式

删除新增 `tests/ed043_identity_isolation.check.py`、`tests/managed/ed043_member_egress.check.py`，还原 5.1-5.3 三处生产改动与 `test_team_manager.py` 一处断言更新，即回到本计划实施前（成员回合不绑守卫、spawn/delegate 全量面）。无开关、无数据/接口/配置键变更；C-01 记录按提交保留不覆盖。本计划预期无新增配置项，回滚不涉配置清理。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 02-sandbox，路径相对该仓库根：

```text
agenticx/managed/host/threads.py
agenticx/managed/credential_extension.py
agenticx/runtime/team_manager.py
agenticx/runtime/meta_tools.py
tests/ed043_identity_isolation.check.py
tests/managed/ed043_member_egress.check.py
tests/test_team_manager.py
```

- 不得碰的文件或函数：`agenticx/managed/permissions.py` 的 `PermissionEngine.evaluate`/`MemberPermissionEngine` 语义；`agenticx/managed/egress_policy.py` 的 `check`/`headers_for`/`rewrite_url`；`agenticx/managed/host/actor.py` 主线程回合与 `_before_turn`；`agenticx/managed/host/tasks.py`（ED-044 面）；`agenticx/cli/agent_tools.py` 的 `_tool_web_fetch`/`_fetch_http_bytes`；`agenticx/runtime/confirm.py` 各门禁类；`tests/managed/test_threads.py` 全部；`tests/managed/ed043_thread_attribution.check.py`；`tests/ed038_file_egress.check.py`；`tests/managed/ed044_background_permissions.check.py`；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-043 实现，协调方 2026-12-16 确认）

- D1 授予集缺省语义沿用 effective_tool_enabled（未登记缺省 True），不改为显式白名单。
- D2 spawn 空/无效交集返回空工具面且 spawn 仍成功，绝不回退全量；显式 [] 同样空面（续跑不复活）。
- D3 成员出网按会话级 vault_ids/名单绑定，与主线程同源解析，不新增 per-member 凭据字段。
- D4 delegate 危险命令保留显式确认门与父沙箱档位复制，只钉死不改行为。
