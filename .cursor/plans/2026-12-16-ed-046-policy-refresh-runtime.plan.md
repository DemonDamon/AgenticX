# ED-046 权限变更即时生效：既有会话下一回合刷新

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码树 `02-sandbox` 分支 `feat/ed-sandbox`，两边提交都是 `6037d98cf5cb66c1fa54918aaf5abb7d5649549f`，2026-12-16（02-sandbox 已先以 `git merge --ff-only integration/enterprise-delivery` 从 `8087ab204` 快进到该提交）。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本计划的源码树归属是 02-sandbox：`../wave0/02.md` 的范围就是 02-sandbox 的 ED-031 至 ED-049 与 ED-103，本条 ED-046 在其内。

---

## 1. Goal

清单原文「权限变更即时生效，越权请求被拒绝」（派单 seq 46，必须完成）拆成五段后，唯一被本计划动工的缺口是第③段的托管宿主侧：托管既有会话的下一回合（以及同一回合内的下一次工具调用）在判定工具权限时，改读宿主当前策略对象，而不是会话 bundle 构建时冻结的旧快照。实现只给 `PermissionEngine` 加一个可选的策略读取回调，三个托管构造点把回调接到现有策略源上（宿主 `config.enterprise_policy` / worker 的 `policy_loader`）；Studio 路径已经逐调用重读配置，只补钉死测试，不改其代码。云端托管的策略到达路径不存在、主动变更通知没有现成渠道，这两项保持 blocked，清单项不划掉。

## 2. 根因与证据

对应主规划 G-02（产品执行待实证）。主规划第 8 节把 WT02 的 034–049、103 放在 W2 队列。本条是 ED-046 的后续子计划：旧计划 `.cursor/plans/pending/2026-12-15-ed-046-policy-refresh.plan.md` 只做了登记表，决策 D1 至 D5 全部未决，第③段记 blocked。本计划用进程内探针把五段逐段定性，并对第③段给出最小接线；旧计划的决策处置见第 3 节末尾的沿用表。

`../wave0/02.md` 第 19 行把 ED-046 记为 B需补：证据是 `tests/test_smoke_openclaw_policy_hot_reload.py:28 test_load_policy_from_yaml_and_hot_reload` 与 `tests/managed/test_permissions.py:188`（auth.revoke 后不允许），缺口是「托管会话权限变更即时生效证据：变更后下一回合/下次调用按新策略，运行中长会话不沿用旧授权（现仅工具策略热重载与进程内 revoke）」，正常业务验收句是「管理员把某工具由允许改为禁止，用户下一回合再请求该工具被拒绝」，联验对象写 ED-103、ED-047。`../wave0/02-review.md` 第 3 行声明该复核的线索尚未实际验收，第 13 行把原依赖列改为联验关联：TC-12 联验 043–046，TC-13 联验 031–033、035、047、103。本条不等待 ED-103/047 开工，它们在当前 HEAD 已集成（见下表），本条只引用其已证范围，不重跑其结论冒充本条证据。

```mermaid
flowchart LR
  admin["管理员保存策略"] --> studio["Studio/桌面：bootstrap 同步写 config.yaml"]
  studio --> dispatch["dispatch_tool 每调用 load 策略"]
  admin --> registry["托管云端：AdminConsole 注册表 TTL 拉取环境/智能体"]
  registry --> newsess["新建会话 actor 绑定快照"]
  fresh["新建会话 bundle 构建时取 config.enterprise_policy"] --> newengine["新 PermissionEngine"]
  oldbundle["既有会话缓存 bundle + 冻结策略对象"] --> oldengine["旧 PermissionEngine 继续判定"]
  getterfix["本计划：engine 每调用经 getter 读当前策略"] --> oldengine
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| `PermissionEngine.__init__` 把 `enterprise_policy` 对象引用存进 `self._enterprise_policy`；`evaluate`/`evaluate_mcp` 每次判定都读这一个对象（经 `enterprise_denied_subject`/`enterprise_ask_subject` 传入）。策略对象本身是冻结数据类，字段不可就地改 | `agenticx/managed/permissions.py` 类 `PermissionEngine`；`agenticx/runtime/enterprise_agent_policy.py` 类 `EnterpriseAgentPolicy` | permissions.py 56、68、76 至 77、86、95、110、127、161、189；enterprise_agent_policy.py 27 至 31 |
| 判定动作本身是逐调用的：`ManagedPermissionHook.before_tool_call` 每次先 `revoke` 再调 `engine.evaluate`，deny 返回 `HookOutcome(blocked=True, reason="ERROR: ...")`。这就是 ED-047 已证的逐次判定面；行使判定的策略对象是否新鲜不在其内 | `agenticx/managed/permissions.py` 类 `ManagedPermissionHook` 方法 `before_tool_call`、`_apply_decision`；已集成的 `tests/managed/ed047_tool_approval.check.py`（停驻、单次放行、拒绝、打断、再询问全链） | permissions.py 289 至 320、328 至 329 |
| 托管宿主的 bundle 是会话级缓存且永不重建：`LocalTurnExecutor.__init__` 把 `_bundle` 置 `None` 后，`_ensure_bundle` 只在首次构建（此处构造 `PermissionEngine` 并传 `actor.service.config.enterprise_policy`），此后直接返回缓存；全仓 `_bundle` 在 actor.py 内只有这一处赋值点，没有失效重置点 | `agenticx/managed/host/actor.py` 类 `LocalTurnExecutor` 方法 `_ensure_bundle` | 370、424 至 426、452 至 456、475 |
| 成员线程同构：`ThreadRunner._ensure_bundle` 缓存 bundle，构造 `MemberPermissionEngine(member.spec, actor.service.config.enterprise_policy)`；子类只把 ask/custom 改判 deny，转发 `super().evaluate`，因此共用同一冻结对象问题 | `agenticx/managed/host/threads.py` 类 `MemberPermissionEngine`、`ThreadRunner._ensure_bundle` | 203 至 228、360 至 361、377 至 379 |
| 会话 actor 本身也在服务层缓存：`SessionService` 的取 actor 路径命中 `_actors` 缓存就直接返回，环境快照只在 actor 首次创建时经 `registry.get_environment` 取得并冻结进 `SessionActor.environment` | `agenticx/managed/host/service.py` 方法（`_actors.get` 缓存返回、`get_environment`、`SessionActor(...)` 构造） | 537 至 543、555 至 557、582 至 589 |
| 宿主策略的唯一装配点是启动期：`load_agents_file` 从开发 agents 文件读 `enterprise_agent_policy` 一次，`build_dev_config` 注入 `HostConfig.enterprise_policy`；`agenticx/managed/` 内再无对该字段的赋值（无重载端点、无文件监听）。企业运行时应用构造 `HostConfig` 时根本不传 `enterprise_policy`，永远是空默认策略 | `agenticx/managed/host/config.py` 函数 `load_agents_file`、`build_dev_config`，字段 `enterprise_policy`；`enterprise/apps/agent-runtime/ma_agent_runtime/app.py` 函数（`HostConfig(...)` 构造） | config.py 98、309、333；app.py 122 至 134 |
| ED-103 的到达 machinery 是拉取加 TTL 缓存、无推送：`TTLCache.get` 过期才未命中，`AdminConsoleAgentRegistry.get_environment` 命中缓存直接返回、过期才向管理端拉取。其已证结论是「新会话消费新快照、既有 actor 快照不变」（该测试末尾明示），只覆盖环境出网名单，不覆盖工具策略对象 | `enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py` 类 `TTLCache`、`AdminConsoleAgentRegistry`；`tests/managed/ed103_environment_policy.check.py` 函数 `test_new_session_consumes_updated_environment` | control_plane.py 40 至 78、250、312 至 335；ed103 测试 258、319 |
| 出网名单在回合开始时才按回合装配：`before_turn` 每次调 `egress_policy_for_turn()`，其名单来自 `_allow_domains(actor)` 读 `actor.environment`。装配时机是每回合，但数据源是创建时冻结的 actor 快照，所以环境名单对既有会话同样不刷新（本条不改，见第 3 节 Out of scope） | `agenticx/managed/credential_extension.py` 方法 `before_turn`、函数 `_allow_domains`、`egress_policy_for_turn` | 108、114、174 至 178 |
| Studio 路径与托管路径相反，是逐调用重读：`_dispatch_tool_async_unredacted` 每次调用都执行 `load_enterprise_agent_policy()`，deny 返回 `ERROR: 企业策略禁止执行「{subject}」。如需使用请联系管理员。`，ask 复用同一刚加载对象；`load_enterprise_agent_policy` 每次读 `ConfigManager` 的 `enterprise.enabled/token/agent_action_policy`，底层 `_load_yaml` 按 `(mtime_ns, size, inode)` 指纹缓存，外部写盘后指纹变化即重新解析 | `agenticx/cli/agent_tools.py` 函数 `_dispatch_tool_async_unredacted`；`agenticx/runtime/enterprise_agent_policy.py` 函数 `load_enterprise_agent_policy`；`agenticx/cli/config_manager.py` 函数 `get_value`、`_load_yaml` | agent_tools.py 14119、14148、14171、14223；enterprise_agent_policy.py 81 至 94；config_manager.py 286 至 293、570 至 579 |
| Studio 的到达段是 Electron 同步写盘：`scheduleEnterpriseCapabilitySync` 从门户 `/api/desktop/bootstrap` 取 `agentActions`，归一后写 `cfg.enterprise.agent_action_policy` 再 `saveAgxConfig`；触发点只有三处（Studio 就绪通知、IPC 手动同步、登录轮询成功），没有周期轮询；MCP 枢纽的逐调用加载在 `agenticx/tools/mcp_hub.py` 同样每次调用 `load_enterprise_agent_policy()`，不是本条的面 | `desktop/electron/main.ts` 函数 `scheduleEnterpriseCapabilitySync`、`notifyRendererStudioReady`，IPC 处理器 `enterprise-sync-capabilities`；`agenticx/tools/mcp_hub.py` 方法 `call_tool` | main.ts 2352 至 2357、2399、2408 至 2419、2440 至 2447、8136、9296；mcp_hub.py 205 至 215 |
| 桌面 worker 路径：`enterprise_worker.py` 把 `load_enterprise_agent_policy` 作为 `enterprise_policy_loader` 注入 `WorkItemRunner`，但 runner 只在认领 assignment 时调用一次 `self._policy_loader()` 构造 engine，同一 assignment 内的多回合循环复用该 bundle；新 assignment 才重新加载 | `agenticx/runtime/enterprise_worker.py` 方法 `_ma_worker_for`；`agenticx/managed/worker/runner.py` 类 `WorkItemRunner` 方法 `_run_acked` | enterprise_worker.py 500 至 505；runner.py 77、137、177 至 196 |
| 企业 deny 的优先级已在当前 HEAD 钉死：`evaluate` 最先查 enterprise deny（后于此才看 custom/platform/manifest），ED-045 的严格从严矩阵在 `tests/ed045_precedence_enforcement.check.py` 与 `tests/managed/ed045_policy_precedence.check.py`，修复提交 `8087ab204` 已随集成进入当前 HEAD。本条 getter 只换策略对象来源，不动判定顺序 | `agenticx/managed/permissions.py` 方法 `evaluate`（deny 检查在首位） | 86 至 91 |
| ED-043 的成员交集结论在当前 HEAD：`MemberPermissionEngine` 把成员线程的 ask 与 custom 一律改判 deny，成员出网由会话级出网策略约束（`tests/ed043_identity_isolation.check.py`、`tests/managed/ed043_member_egress.check.py`）。getter 经 `super().evaluate` 生效时这两条改判必须原样保留 | `agenticx/managed/host/threads.py` 类 `MemberPermissionEngine` | 203 至 228 |
| 波次记录所引的热重载先例是另一个对象：`enable_policy_hot_reload` 把新层直接写回 `ToolPolicyStack._layers/_default_allow`，服务对象是 `agenticx/core/hooks/tool_hooks.py` 的工具策略栈，与 `PermissionEngine` 不相干；它只能说明「就地换内容」的旧手法存在，不能证明托管会话已支持策略刷新 | `agenticx/core/hooks/tool_hooks.py` 函数 `load_policy_from_yaml`、`enable_policy_hot_reload` | 172、223 至 243 |
| 起草时探针 A（纯进程内、临时 HOME、临时 config 路径）：以空策略 A 构造 `PermissionEngine`，`bash_exec` 判定为 `allow/manifest`（`manifest policy always_allow`）。随后把持有者对象的 `enterprise_policy` 换成禁止 `bash_exec` 的策略 B，并把 config.yaml 改写为 `denied_tools: ['bash_exec']`：`load_enterprise_agent_policy()` 返回 `denied=["bash_exec"]` 且 `denied_subject="bash_exec"`；但原 engine 再次判定仍是 `allow/manifest`，自查 `engine_policy_is_A=true`、`engine_policy_is_B=false`、`same_object_as_loaded1=false`。用新加载的 B 新构一个 engine，判定为 `deny/enterprise`，理由 `denied by enterprise policy "bash_exec"`。Studio 派发同进程翻转后返回全文 `ERROR: 企业策略禁止执行「bash_exec」。如需使用请联系管理员。`，未执行命令 | 同上 `PermissionEngine`、`load_enterprise_agent_policy`、`_dispatch_tool_async_unredacted`，进程内观测（探针脚本在 repo 外临时目录，未写仓库文件） | 见左列函数 |
| 起草时探针 B（真托管会话、脚本化模型、ASGI 直连、临时数据目录）：`test-token` 会话在空策略下第一回合调用 `echo ED046-T1` 成功放行（tool_result 为 `exit_code=0` 加 stdout `ED046-T1`）。随后把服务配置对象换成禁止 `bash_exec` 的策略并确认配置字段已是 `["bash_exec"]`、bundle 已存在。同一既有会话第二回合再次调用 `echo ED046-T2`，结果仍是 `exit_code=0` 加 stdout `ED046-T2`，无拒绝文本、无 `session.error` 事件——旧 bundle 的旧策略对象实际作出了这次放行决定。另开新会话调用同类命令，tool_result 为 `ERROR: denied by enterprise policy "bash_exec"`，命令未执行，同样无 `session.error` 事件。翻转策略本身没有产生任何事件行 | 同上 `create_ma_app`、脚本化 LLM、`PermissionEngine` 链，进程内观测 | 见左列函数与探针输出 |
| 起草时探针过程发现：用后台任务方式发脚本命令时，任务完成会唤醒 continuation 并多消耗一轮脚本化模型步（首探针第二回合无工具调用，系脚本提前耗尽，结论作废）；改前台即时 `echo` 并关任务后两回合步序稳定，才得到上行可比结果。实现测试必须沿用前台即时命令，禁用后台命令（见 5.5） | `agenticx/managed/host/actor.py` 类 `LocalTurnExecutor` 方法 `_run` 的 continuation 循环 | 690 至 720 |

五段逐段裁定（探针证据与代码锚点合并，托管云端、开发宿主、Studio、桌面 worker 四条路径分开写，不互相冒充）：

| 时点 | Studio/桌面 | 托管开发宿主 | 托管云端（企业运行时） | 桌面 worker |
| --- | --- | --- | --- | --- |
| ① 管理员保存 | 有路径：门户 `agentActions` 经 bootstrap 同步写 `config.yaml`（探针以同形态写盘模拟其后半段，前半段真实管理员保存未实测） | agents 文件在启动前写入即保存面 | 环境名单由管理端保存（ED-103 已引用）；工具策略无保存源、不落此宿主 | 同 Studio（共用本机 config.yaml） |
| ② 运行时收到 | 同步触发时写盘；无周期轮询；写盘后指纹变化即被每次 `get_value` 重新解析 | 启动时一次读入；运行中无重读路径 | 环境靠注册表 TTL 拉取（过期才重取，无推送失效）；工具策略恒为空默认，等于永不收到 | assignment 认领时读一次 |
| ③ 既有会话下一回合 | 通过：逐调用加载，探针派发已拒 | 不通过：探针第二回合仍放行（冻结对象） | 不通过：工具策略恒空；环境名单另见 ED-103 的「既有会话不刷新」结论 | assignment 内不通过、新 assignment 通过（构造锚点，未做会话探针，实现时以单测钉构造语义） |
| ④ 全新会话 | 通过（逐调用加载天然覆盖） | 通过：探针新会话被拒 | 环境通过（ED-103 已证） | 通过（新 assignment 重构 engine） |
| ⑤ 用户可见提示 | 拒绝时可见：派发 `ERROR: 企业策略禁止执行...` 文本；另有动作审计事件（非用户面） | 拒绝时可见：tool_result 的 `ERROR: denied by enterprise policy "..."`；无 `session.error`；主动通知无 | 同开发宿主；且工具策略恒空时拒绝根本不会发生 | 拒绝时可见：同 hook 的 ERROR 文本经远程回流 |

结论：第③段在 Studio 已成立、在托管宿主不成立，差在 PermissionEngine 冻结了策略对象。本条只补这一处接线并把四条路径的每段结论钉进离线测试；第②段的托管云端工具策略到达与第⑤段的主动通知没有现成机制，保持 blocked，不在本条新造。

## 3. In scope / Out of scope

### In scope

- `agenticx/managed/permissions.py`：`PermissionEngine` 增加可选关键字 `enterprise_policy_getter`。传入时每次判定（`evaluate` 与 `evaluate_mcp`）现读当前策略，优先级不变；不传时行为与今日逐字一致（`MemberPermissionEngine` 子类经 `super()` 自动享有）。
- `agenticx/managed/host/actor.py`：`LocalTurnExecutor._ensure_bundle` 构造 engine 时传入 `enterprise_policy_getter=lambda: actor.service.config.enterprise_policy`，回调捕获配置对象本身而不是当时字段值。
- `agenticx/managed/host/threads.py`：`ThreadRunner._ensure_bundle` 构造 `MemberPermissionEngine` 时传入同一配置对象回调。
- `agenticx/managed/worker/runner.py`：`_run_acked` 构造 engine 时传入 `enterprise_policy_getter=self._policy_loader`，替换「认领时调用一次、结果冻结」；loader 默认值本身（空策略类）不动。
- 新增离线测试 `tests/managed/ed046_policy_refresh.check.py`（02-sandbox）：引擎无重构刷新、托管既有会话两回合翻转、新会话回归、Studio 派发翻转四组钉死（正文见 5.5）。
- 交付记录按第 4 节口径分段填写：离线钉死与云端到达分开记，`sheet` 保持黄色。

旧计划 D1 至 D5 处置（本条的沿用与收窄）：

| 决策 | 处置 |
| --- | --- |
| D1 刷新路径 | 部分落定：消费侧统一为「判定时刻现拉当前策略对象」（宿主配置对象 / worker loader / Studio 配置文件三者同为拉取语义，不建推送）。云端工具策略的来源仍未定，归第①②段 blocked |
| D2 时效语义 | 不承诺秒数。现拉语义意味着「收到之后下一回合/下次调用生效」；Studio 的收到时刻仍受三处同步触发约束，窗口外承诺不在本条 |
| D3 提示渠道 | 拒绝时提示以既有文本为准（托管 tool_result、Studio 派发 ERROR）。主动通知（变更发生即推给既有会话用户）无现成渠道，本条不新造，保持 blocked |
| D4 在途任务处置 | 正在执行的工具不回收；下一回合与同一回合内的下一次调用按现拉策略判定（getter 是逐调用语义，此点须验收人确认，见第 6 节 FR-1 的边界说明） |
| D5 权威源 | Studio 与桌面 worker 权威源是本机 `config.yaml` 的 `enterprise.agent_action_policy`；托管开发宿主是启动文件形成的配置对象；托管云端工具策略无权威源（空默认），保持 blocked |

### Out of scope

- 任何推送、失效广播、长连接通知、版本号：不加。现有拉取触发点（注册表 TTL、桌面同步三处触发、逐调用读文件）一个不少也不新增。
- 托管云端工具策略的下发面：`enterprise/apps/agent-runtime/ma_agent_runtime/app.py` 的 `HostConfig` 构造、`control_plane.py` 的注册表类、管理员侧的任何保存端点都不在本条。本条不替 D5 的云端归属拍板。
- 既有会话的环境名单刷新：`SessionActor.environment`、服务层 `_actors` 缓存、`credential_extension` 的出网装配都不动。ED-103 的「运行中会话快照不刷新」口径对环境名单保持原样；若将来要改，须另行裁定，与本条的工具策略现拉分开验收。
- 主动通知面：不新造 `session.error` 类型、不加 SSE 事件、不加界面横幅。第⑤段只钉「拒绝时既有文本可见」，主动得知保持 blocked。
- `agenticx/cli/agent_tools.py` 的 Studio 派发逻辑、`agenticx/runtime/enterprise_agent_policy.py` 的加载逻辑、`desktop/electron/main.ts` 的同步触发与归一化：全部不动，只加测试钉死已有行为。
- `agenticx/core/hooks/tool_hooks.py` 的 `ToolPolicyStack` 热重载、`spec`/manifest 在会话内的任何变更（会话绑定的 agent 版本面不变）、`ToolAuthorization` 单槽语义。
- 真实管理员保存、真实门户 bootstrap、目标机留痕、托管宿主进程重启后的状态：本条只有离线合成证据。
- 主规划第 3.2 节相关条目：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-046`。`plan` 为 `2026-12-16-ed-046-policy-refresh-runtime`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「权限变更即时生效，越权请求被拒绝」，不是离线命令本身。本条这项保持 `blocked`。完成判定退出码为 0、输出为 4 通过且无跳过时，仍不得把 `status` 写成 `passed`。解释器、pytest 或收集失败同样是 `blocked`。断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`cloud_tool_policy_receipt=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由离线测试划掉，原因有三条：

1. 托管云端的工具策略没有管理员保存到运行时的到达路径（第 2 节锚点：企业运行时构造宿主配置时不传策略、注册表只承载环境与智能体）。清单句在该部署面不可端到端验收。
2. 主规划第 3.2 节禁止以替身冒充实测；本条用配置对象替换与临时文件改写模拟「收到」，没有真实管理员变更走通五段全链。
3. 主动通知（第⑤段）没有现成渠道且本条明确不新造，目标留痕仍缺。

本条沿用的既有字符串，不新造同义名：

- 判定值：`allow`、`ask`、`deny`；策略来源：`enterprise`、`manifest`、`custom`、`platform`、`unlisted`
- 托管拒绝文本：`ERROR: denied by enterprise policy "{subject}"`
- Studio 拒绝全文：`ERROR: 企业策略禁止执行「{subject}」。如需使用请联系管理员。`
- 工具与标记：`bash_exec`、`ED046-T1`、`ED046-T2`

## 5. 改动清单

### 5.1 `PermissionEngine` 增加可选策略读取回调

- 位置：`agenticx/managed/permissions.py` 类 `PermissionEngine`（init 在 59 至 68 行、`enterprise_policy` 属性在 75 至 77 行，`evaluate`/`evaluate_mcp` 的六处策略引用在 86、95、110、127、161、189 行）。全部导入放在文件顶部，不新增模块。
- 改之前：`__init__` 把传入对象存为 `self._enterprise_policy`；`enterprise_policy` 属性直接返回它；六处判定都读 `self._enterprise_policy`。
- 改之后：

```python
    def __init__(
        self,
        spec: AgentSpec,
        enterprise_policy: EnterpriseAgentPolicy | None = None,
        platform_tools: frozenset[str] = frozenset(),
        *,
        enterprise_policy_getter: Callable[[], EnterpriseAgentPolicy] | None = None,
    ) -> None:
        self._spec = spec
        if enterprise_policy is None:
            enterprise_policy = EnterpriseAgentPolicy()
        self._enterprise_policy = enterprise_policy
        self._enterprise_getter = enterprise_policy_getter
        self._platform_tools = platform_tools

    @property
    def enterprise_policy(self) -> EnterpriseAgentPolicy:
        if self._enterprise_getter is not None:
            return self._enterprise_getter()
        return self._enterprise_policy
```

`evaluate` 与 `evaluate_mcp` 内六处 `self._enterprise_policy` 全部改为 `self.enterprise_policy`（经属性现读）。`Callable` 已在该文件顶部导入（`from collections.abc import Callable`，第 7 行），不新增导入。为什么这样改：冻结的传入对象仍是无回调时的缺省来源，ED-045 等全部既有构造点（`PermissionEngine(spec, policy)` 两参形态）逐字不变；有回调时判定对象随调用变化，bundle 无需重建。禁止为了本条去改六处判定顺序、理由文本或 `ToolPolicy` 映射。

### 5.2 托管宿主主线程构造点接回调

- 位置：`agenticx/managed/host/actor.py` 类 `LocalTurnExecutor` 方法 `_ensure_bundle`（452 至 456 行构造 engine 的那一段）。
- 改之前：

```python
        engine = PermissionEngine(
            actor.spec,
            actor.service.config.enterprise_policy,
            platform_tools=frozenset(platform_names),
        )
```

- 改之后：

```python
        engine = PermissionEngine(
            actor.spec,
            actor.service.config.enterprise_policy,
            platform_tools=frozenset(platform_names),
            enterprise_policy_getter=lambda: actor.service.config.enterprise_policy,
        )
```

为什么这样改：回调每次读配置对象的当前字段；bundle 构建时传的字段值只是无回调语义的备份。禁止顺手改 bundle 缓存、禁止在本条给 `_ensure_bundle` 加重建分支。

### 5.3 成员线程构造点接回调

- 位置：`agenticx/managed/host/threads.py` 类 `ThreadRunner` 方法 `_ensure_bundle`（377 至 379 行）。
- 改之前：

```python
        engine = MemberPermissionEngine(
            member.spec, actor.service.config.enterprise_policy
        )
```

- 改之后：

```python
        engine = MemberPermissionEngine(
            member.spec,
            actor.service.config.enterprise_policy,
            enterprise_policy_getter=lambda: actor.service.config.enterprise_policy,
        )
```

为什么这样改：成员线程与主线程共用同一配置对象，交集语义（ask/custom 改判 deny）全在子类 `evaluate` 内、本条不碰。禁止改子类改判逻辑。

### 5.4 桌面 worker 构造点接 loader 回调

- 位置：`agenticx/managed/worker/runner.py` 类 `WorkItemRunner` 方法 `_run_acked`（137 行，`engine = PermissionEngine(spec, self._policy_loader())`）。
- 改之前：`engine = PermissionEngine(spec, self._policy_loader())`（调用一次、冻结结果）。
- 改之后：

```python
            engine = PermissionEngine(
                spec,
                self._policy_loader(),
                enterprise_policy_getter=self._policy_loader,
            )
```

为什么这样改：真实装配传入的 loader 是 `load_enterprise_agent_policy`（`enterprise_worker.py:504`），逐调用读本机 `config.yaml`，于是 assignment 内每一回合的判定都现读文件，与 Studio 派发同语义；缺省 loader 是空策略类，每次返回空对象，无行为变化。禁止改 `enterprise_worker.py` 的装配与 loader 缺省值。

### 5.5 新增离线合成测试

- 位置：只在 02-sandbox 仓库根新建 `tests/managed/ed046_policy_refresh.check.py`。该目录的 `conftest.py` 提供 `make_config` 与自动隔离夹具（项目配置指到临时路径、关效果账本），本文件复用其 `make_config`，与 ED-103/047 同形态。文件名不是 `test_*.py`，默认套件不收集。文件头模块说明写明三组钉死（引擎现读、既有会话两回合、新会话与 Studio 回归），并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件。托管既有会话在翻转策略后仍按旧策略放行（第 2 节探针 B 已实证，当前代码下第 6 节 FR-1 用例必然失败，它就是本条的先红用例）。
- 改之后：写入下面这个文件（`_manifest()` 沿用 ED-103 形态；第二组会话用例关任务走前台即时 `echo`，不得改回后台命令，原因见第 2 节最后一行证据。翻转动作只换服务配置对象的字段，与探针 B 同一到达面；测试文件不得声称这等同云端真实到达）。断言不符时停工并回报，禁止改断言或改生产代码之外的绕行。

```python
#!/usr/bin/env python3
"""ED-046 policy refresh: an existing session re-reads current policy.

Offline synthetic pins only:
- an engine with a getter reflects a flipped policy without rebuild,
  and one without a getter keeps the frozen-object behavior;
- a managed session allowed in turn 1 is denied in turn 2 after the
  host config policy flips to deny bash_exec;
- a brand-new session after the flip is denied the same way;
- the Studio dispatch path denies after config.yaml flips file-side.

The flip stands in for runtime receipt on the managed host; the
cloud delivery path for tool policy does not exist yet and is not
claimed here. No network, no real accounts, no services started.

Run explicitly by path only; not part of default collection.

Author: Damon Li
"""

from __future__ import annotations

import asyncio
import time
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import httpx
import pytest

from agenticx.cli import agent_tools
from agenticx.cli.config_manager import ConfigManager
from agenticx.managed.host.app import create_ma_app
from agenticx.managed.permissions import PermissionEngine
from agenticx.managed.spec import compile_spec
from agenticx.managed.testing import PerSessionScriptFactory, ScriptStep, tool_call
from agenticx.runtime.enterprise_agent_policy import (
    EnterpriseAgentPolicy,
    load_enterprise_agent_policy,
)
from tests.managed.conftest import make_config

_TOOL = "bash_exec"
_DENIED_TEXT = 'denied by enterprise policy "bash_exec"'


def _manifest() -> dict[str, Any]:
    return {
        "schema": "agx.agent/v1",
        "model": "fake/scripted",
        "system": "test",
        "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
        "runtime": {"max_tool_rounds": 8},
    }


def _spec():
    return compile_spec(
        "agent-1",
        1,
        {
            "schema": "agx.agent/v1",
            "model": "fake/scripted",
            "tools": [{"type": "agx_builtin", "default_policy": "always_allow"}],
        },
    )


def test_engine_getter_reflects_flip_without_rebuild() -> None:
    holder = SimpleNamespace(enterprise_policy=EnterpriseAgentPolicy())
    engine = PermissionEngine(
        _spec(),
        holder.enterprise_policy,
        enterprise_policy_getter=lambda: holder.enterprise_policy,
    )
    frozen = PermissionEngine(_spec(), holder.enterprise_policy)
    before = engine.evaluate(_TOOL, {"command": "echo hi"})
    assert (before.decision, before.source) == ("allow", "manifest")

    holder.enterprise_policy = EnterpriseAgentPolicy(denied=(_TOOL,))
    after = engine.evaluate(_TOOL, {"command": "echo hi"})
    assert (after.decision, after.source, after.subject) == (
        "deny",
        "enterprise",
        _TOOL,
    )
    assert after.reason == f'denied by enterprise policy "{_TOOL}"'
    # No-getter construction keeps the frozen-object contract.
    assert frozen.evaluate(_TOOL, {"command": "echo hi"}).decision == "allow"


async def _events(client: httpx.AsyncClient, session_id: str) -> list[dict[str, Any]]:
    response = await client.get(
        f"/ma/v1/sessions/{session_id}/events", params={"limit": 500}
    )
    assert response.status_code == 200, response.text
    return response.json()["data"]


async def _wait_idle(client: httpx.AsyncClient, session_id: str) -> None:
    deadline = time.monotonic() + 15
    last: dict[str, Any] = {}
    while time.monotonic() < deadline:
        response = await client.get(f"/ma/v1/sessions/{session_id}")
        assert response.status_code == 200, response.text
        last = response.json()
        reason = last.get("stop_reason") or {}
        if last.get("status") == "idle" and reason.get("type") == "end_turn":
            return
        await asyncio.sleep(0.05)
    rows = await _events(client, session_id)
    raise AssertionError(
        {
            "status": last.get("status"),
            "events": [row["type"] for row in rows],
        }
    )


async def _post(client: httpx.AsyncClient, session_id: str, text: str) -> None:
    response = await client.post(
        f"/ma/v1/sessions/{session_id}/events",
        json={
            "events": [
                {
                    "type": "user.message",
                    "content": [{"type": "text", "text": text}],
                }
            ]
        },
    )
    assert response.status_code == 200, response.text


def _tool_result_texts(rows: list[dict[str, Any]]) -> list[str]:
    texts: list[str] = []
    for row in rows:
        if row["type"] != "agent.tool_result":
            continue
        for block in row.get("content") or []:
            if isinstance(block, dict) and isinstance(block.get("text"), str):
                texts.append(block["text"])
    return texts


def _bash_uses(rows: list[dict[str, Any]]) -> int:
    return sum(
        1
        for row in rows
        if row["type"] == "agent.tool_use" and row.get("name") == _TOOL
    )


def _steps() -> list[ScriptStep]:
    return [
        ScriptStep(
            "",
            [tool_call(_TOOL, {"command": "echo ED046-T1"}, "c1")],
        ),
        ScriptStep("turn-done-1"),
        ScriptStep(
            "",
            [tool_call(_TOOL, {"command": "echo ED046-T2"}, "c2")],
        ),
        ScriptStep("turn-done-2"),
    ]


async def _drive(
    tmp_path: Path,
    *,
    flip_before_session: bool,
) -> dict[str, Any]:
    config = make_config(
        tmp_path,
        manifest=_manifest(),
        policy=EnterpriseAgentPolicy(),
    )
    factory = PerSessionScriptFactory(_steps())
    app = create_ma_app(config, llm_factory=factory)
    await app.state.ma.startup()
    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(
            transport=transport,
            base_url="http://ma",
            headers={"Authorization": "Bearer test-token"},
            timeout=30,
            trust_env=False,
        ) as client:
            if flip_before_session:
                app.state.ma.service.config.enterprise_policy = (
                    EnterpriseAgentPolicy(denied=(_TOOL,))
                )
                created = await client.post(
                    "/ma/v1/sessions", json={"agent_id": "demo"}
                )
                assert created.status_code == 201, created.text
                session_id = created.json()["id"]
                await _post(client, session_id, "only-turn")
                await _wait_idle(client, session_id)
                rows = await _events(client, session_id)
                return {
                    "uses": _bash_uses(rows),
                    "results": _tool_result_texts(rows),
                    "errors": [r["type"] for r in rows if r["type"] == "session.error"],
                }

            created = await client.post(
                "/ma/v1/sessions", json={"agent_id": "demo"}
            )
            assert created.status_code == 201, created.text
            session_id = created.json()["id"]
            await _post(client, session_id, "turn1")
            await _wait_idle(client, session_id)
            rows1 = await _events(client, session_id)
            first_results = _tool_result_texts(rows1)

            app.state.ma.service.config.enterprise_policy = (
                EnterpriseAgentPolicy(denied=(_TOOL,))
            )
            await _post(client, session_id, "turn2")
            await _wait_idle(client, session_id)
            rows2 = await _events(client, session_id)
            return {
                "uses": _bash_uses(rows2),
                "first_results": first_results,
                "results": _tool_result_texts(rows2),
                "errors": [r["type"] for r in rows2 if r["type"] == "session.error"],
                "session_id": session_id,
            }
    finally:
        await app.state.ma.shutdown()


async def test_existing_session_next_turn_denies_after_flip(tmp_path: Path) -> None:
    got = await _drive(tmp_path, flip_before_session=False)
    assert "ED046-T1" in "\n".join(got["first_results"])
    joined = "\n".join(got["results"])
    assert got["uses"] == 2
    assert _DENIED_TEXT in joined
    assert "ED046-T2" not in joined
    assert got["errors"] == []


async def test_new_session_after_flip_denies(tmp_path: Path) -> None:
    got = await _drive(tmp_path, flip_before_session=True)
    joined = "\n".join(got["results"])
    assert got["uses"] == 1
    assert _DENIED_TEXT in joined
    assert "ED046-T1" not in joined
    assert got["errors"] == []


async def test_studio_dispatch_denies_after_config_flip(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    global_cfg = tmp_path / "global-config.yaml"
    monkeypatch.setattr(ConfigManager, "GLOBAL_CONFIG_PATH", global_cfg)
    ConfigManager._invalidate_yaml_cache(None)
    global_cfg.write_text(
        "enterprise:\n"
        "  enabled: true\n"
        "  token: probe-token\n"
        "  agent_action_policy:\n"
        "    denied_tools: []\n",
        encoding="utf-8",
    )
    assert load_enterprise_agent_policy().denied == ()

    global_cfg.write_text(
        "enterprise:\n"
        "  enabled: true\n"
        "  token: probe-token\n"
        "  agent_action_policy:\n"
        "    denied_tools: ['bash_exec']\n",
        encoding="utf-8",
    )
    assert load_enterprise_agent_policy().denied == (_TOOL,)
    result = await agent_tools._dispatch_tool_async_unredacted(
        _TOOL, {"command": "echo should-not-run"}, SimpleNamespace()
    )
    assert result == "ERROR: 企业策略禁止执行「bash_exec」。如需使用请联系管理员。"
```

## 6. FR / NFR / AC

- **FR-1（托管既有会话第③段）**：WHEN 托管会话已在空策略下执行过一回合 `bash_exec`（tool_result 含 stdout `ED046-T1`），服务配置换成禁止 `bash_exec` 的策略（本条的收到面），THEN 同一会话的下一回合再次调用被拒绝：tool_result 含拒绝文本、不含本次命令标记 `ED046-T2`、该会话 `bash_exec` 的 tool_use 总数为 2、整段事件无 `session.error`。边界说明：getter 逐调用现读，故同一回合内的下一次调用同样适用新策略；已在执行的单次工具不回收。WHEN 用例未跑到拒绝分支即系统性放行，说明构造点仍冻结旧对象，按断言不符记 `failed` 并停工核查 5.2 的回调捕获对象，禁止改断言绕行。
  - AC-1.1：`tests/managed/ed046_policy_refresh.check.py::test_existing_session_next_turn_denies_after_flip` 按 5.5 的前台 echo 与逐步断言执行；运行命令见第 7.1 节，退出码为 0。
- **FR-2（托管新会话回归）**：WHEN 沿用同一压后策略新建会话再调用 `bash_exec`，THEN tool_result 含同一拒绝文本、命令标记未出现在结果中、tool_use 为 1、无 `session.error`。这与 ED-103 的新会话消费结论同形，仅策略字段从环境名单换成工具策略。
  - AC-2.1：`tests/managed/ed046_policy_refresh.check.py::test_new_session_after_flip_denies` 退出码为 0（同一命令）。
- **FR-3（Studio 既有路径钉死）**：WHEN 本机配置文件中的 `enterprise.agent_action_policy.denied_tools` 由空改成 `['bash_exec']`（模拟 Electron 同步写盘的后半段），THEN 下一工具调用的策略加载结果即为禁止名单，派发返回拒绝全文且命令不执行；本条不改派发代码。WHEN 断言失败，停工回报，禁止改派发逻辑迁就测试。
  - AC-3.1：`tests/managed/ed046_policy_refresh.check.py::test_studio_dispatch_denies_after_config_flip` 的三步断言（翻转前为空、翻转后为 `("bash_exec",)`、派发结果逐字等于拒绝全文）全部通过（同一命令）。
- **FR-4（引擎现读与兼容）**：WHEN engine 带 getter 且持有者策略翻转，THEN 不重构即可由 allow/manifest 变为 deny/enterprise 且 subject 与理由逐字为既有文本；WHEN engine 不带 getter，THEN 翻转持有者不影响其判定（冻结契约不变，ED-045 既有构造点全量复用）。
  - AC-4.1：`tests/managed/ed046_policy_refresh.check.py::test_engine_getter_reflects_flip_without_rebuild` 退出码为 0（同一命令）；并在 02-sandbox 复跑既有 `tests/ed045_precedence_enforcement.check.py` 与 `tests/managed/ed047_tool_approval.check.py`、`tests/managed/ed103_environment_policy.check.py`（命令见第 7 节），均退出码 0。
- **NFR-1**：全程离线合成：脚本化模型、ASGI 直连、临时数据与配置目录，不连网、不启真实端口、不读真实账号配置、不跳过、不预期失败。托管会话用例必须前台即时命令（后台任务完成唤醒会打乱步序，见第 2 节证据行），翻转只允许发生在服务配置对象与临时配置文件这两个既有表面上，禁止测试内 monkeypatch 引擎判定本身。
  - AC-NFR1.1：在 02-sandbox 根目录执行 `rg -n "pytest.skip|xfail|monkeypatch.*evaluate|socket" tests/managed/ed046_policy_refresh.check.py`，退出码为 1；完成判定命令输出含 `4 passed` 且不含 `skipped`。
- **NFR-2**：差异只允许出现在第 9 节五个文件，产品改动为 4 个托管源文件加 1 个新测试文件；既有 ED-033/045/047/103 与 ED-043 测试、Studio 派发与加载逻辑、桌面同步、注册表与环境快照语义全部不动。
  - AC-NFR2.1：在 02-sandbox 执行 `git diff --name-only` 与 `git status --short`，只有第 9 节清单内文件（且新测试文件为未跟踪新增），无依赖清单与配置变更。

## 7. 测试命令

运行前准备：在 02-sandbox 仓库根目录执行，需要能导入该仓库的 Python 3.12 以及 pytest、httpx（与同目录既有托管测试相同）。不需要网络、模型凭据、Docker、目标机或真实账号。托管会话用例经 `tests/managed/conftest.py` 的隔离夹具把项目配置与数据目录指到临时路径。不要在 07-integration 里创建这个测试文件。

```bash
python3.12 -m pytest tests/managed/ed046_policy_refresh.check.py -q
python3.12 -m pytest tests/ed045_precedence_enforcement.check.py tests/managed/ed047_tool_approval.check.py tests/managed/ed103_environment_policy.check.py -q
rg -n "pytest.skip|xfail|monkeypatch.*evaluate|socket" tests/managed/ed046_policy_refresh.check.py
```

第一条期望退出码 0，输出含 `4 passed`，不含 `skipped`。第二条期望退出码 0（既有矩阵与逐次判定、新会话环境快照回归）。第三条期望退出码 1。实现前先在未改代码的树上跑第一条中的 FR-1 用例确认先红，再落 5.1 至 5.4 的接线。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/managed/ed046_policy_refresh.check.py -q`
- 说明：在 02-sandbox 仓库根目录执行。退出码为 0、输出为 4 通过且无跳过，表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `cloud_tool_policy_receipt=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「权限变更即时生效，越权请求被拒绝」可以划掉：云端工具策略到达与主动通知仍 blocked。第 7 节第二条回归命令任一失败同样记 `failed` 并停工。收集到的用例不是 4 个、解释器低于 3.10 或输出含 `skipped`，记 `offline_pin=blocked`。验收人运行的就是这一条命令。

## 8. 回滚方式

还原 `agenticx/managed/permissions.py`、`agenticx/managed/host/actor.py`、`agenticx/managed/host/threads.py`、`agenticx/managed/worker/runner.py` 四个文件并删除 `tests/managed/ed046_policy_refresh.check.py` 即回到本条实施前。本条预期没有接口、配置键、数据或事件形状变更：无回调构造点的行为与改动前逐字一致，改动后构造点读到同一当前策略时判定不变。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 02-sandbox，路径相对该仓库根：

```text
agenticx/managed/permissions.py
agenticx/managed/host/actor.py
agenticx/managed/host/threads.py
agenticx/managed/worker/runner.py
tests/managed/ed046_policy_refresh.check.py
```

- 不得碰的文件或函数：`agenticx/cli/agent_tools.py` 的 `_dispatch_tool_async_unredacted` 及其企业策略加载；`agenticx/runtime/enterprise_agent_policy.py` 的 `load_enterprise_agent_policy`、`policy_from_mapping`；`desktop/electron/main.ts` 的 `scheduleEnterpriseCapabilitySync` 与三处触发点；`enterprise/apps/agent-runtime/ma_agent_runtime/control_plane.py` 的 `TTLCache` 与 `AdminConsoleAgentRegistry`、`app.py` 的 `HostConfig` 构造；`agenticx/managed/host/service.py` 的 `_actors` 缓存与 actor 构造、`agenticx/managed/credential_extension.py` 的回合装配；`agenticx/core/hooks/tool_hooks.py` 的 `ToolPolicyStack` 热重载；`agenticx/runtime/enterprise_worker.py` 的 worker 装配（loader 缺省值在 runner 内、属第 5.4 节允许面之外的文件不动）；`tests/managed/ed103_environment_policy.check.py`、`tests/managed/ed047_tool_approval.check.py`、`tests/ed045_precedence_enforcement.check.py`、`tests/managed/ed045_policy_precedence.check.py`、`tests/managed/ed043_member_egress.check.py`、`tests/ed043_identity_isolation.check.py`、`tests/managed/ed033_policy_denial.check.py`；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 协调方默认口径（ED-046 跟进，2026-12-16）

- 逐调用语义：同一回合内下一次调用也按新策略（按计划「是」设计）。
- 云端工具策略到达路径与主动变更通知不建，保持 blocked 单列。
- Studio 同步 cadence 不加周期轮询；ED-103 环境快照对既有会话不刷新口径不变（本条只管工具策略）。
