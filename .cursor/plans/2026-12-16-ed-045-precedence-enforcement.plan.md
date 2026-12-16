# ED-045 策略冲突从严执行（运行时强制跟进）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，提交 `99a5de240`；源码树 `02-sandbox` 分支 `feat/ed-sandbox`，起草前已在该树执行 `git merge --ff-only integration/enterprise-delivery` 并成功（`11ee18ec0..99a5de240` fast-forward，仅新增 ED-043 计划文件），HEAD 同为 `99a5de240`，2026-12-16。下文行号是起草时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

`Planned-with` 按本次 `new-plan --plan-model` 命令填写。实际起草本文件的会话模型是 Muse Ember 1.1（与命令一致）。主规划第 7 节要求换用时记下原因和实际起草者，本条无换用。

---

## 1. Goal

把 ED-045 从「登记层钉住口径」推进到「运行时从严」：对五组策略来源冲突逐对实测后，只补三处实测为松侧获胜的最小接线——托管主线程的自定义工具不再绕过企业 deny/always_ask、平台工具不再绕过企业 always_ask、MCPHub 直调不再绕过企业 deny；其余各对实测已从严的只钉回归测试，不改行为。清单原文「策略冲突时从严执行」在本条离线范围内的结论分开记账：目标机全链仍 `blocked`，表内保持黄色，本条不单独划表（见第 4 节）。

前置登记计划 `2026-12-15-ed-045-policy-precedence.plan.md` 已交付 `tests/managed/ed045_policy_precedence.check.py`（registration-only pin）：公开口径三句与 ED-033/ED-047 既有记录登记齐全，但明确写了「runtime enforcement not proven end to end」、矩阵缺口 blocked（D2）、提示渠道 blocked（D3）。本条是它的运行时跟进，不重做登记面，只在登记面之外补判定与派发层的实测与接线。

## 2. 根因与证据

对应主规划差距 **G-02**（产品执行待实证；主规划第 5 节契约表与第 8 节把 WT02 的 034–049、103 放在 W2 队列，本条为 ED-045）。主规划工作线表第 59 行：WT02 sandbox 归 `02-sandbox` 树、通用入口改写不属本线——本条 owning tree 即 `02-sandbox`，核对无误。

上游口径两份已通读：

- `../wave0/02.md` ED-045 行（B需补）：「企业 deny 优先于 Manifest allow」与现存例外单测并存，缺口为「冲突从严矩阵：各来源 allow/ask/deny 组合一律取最严且无例外工具的测试（现自定义工具例外）」。依赖列 ED-032、ED-033、ED-047。
- `../wave0/02-review.md`：第 1 行声明复核优先于 02.md 统计；ED-045 未被点名改口径，第 13 行把原依赖列改为联验关联（TC-12 含 043–046、TC-13 含 031–033、035、047、103），不作为开工前置。本条不等待 ED-033/046/103。

起草时在 02-sandbox HEAD 一次性进程内做了合成探针（临时 `HOME=/tmp/ed045-probe-home`、假 broker/gate/hub/transport、无网络无模型，探针脚本只活在起草进程，未改仓库文件，树状态干净）。五组冲突逐对结果如下，「严格」= 更严一侧获胜，「松」= 更松一侧获胜：

| # | 冲突对（合成构造） | 探针结果（decision/source 或返回值） | 胜负 | 锚点 |
| --- | --- | --- | --- | --- |
| 1a | 清单 `always_allow` 的 builtin vs 企业 deny `file_*` | `deny/enterprise/always_ask` | 严格（企业 deny 胜） | `agenticx/managed/permissions.py` `PermissionEngine.evaluate` 95–100 |
| 1b | 清单 `always_ask` 的 builtin vs 企业 deny `bash_exec` | `deny/enterprise/always_ask` | 严格（deny 胜过 ask） | 同上 95–100，先于 111–119 |
| 1c | 清单 `always_allow` vs 企业 always_ask `git:push`（`bash_exec` 命令 `git push origin main`） | `ask/enterprise/always_ask`；对无该 subject 的命令为 `allow/manifest` | 严格（企业 ask 胜过清单 allow） | 同上 111–119；subject 生成 `agenticx/runtime/enterprise_agent_policy.py` `policy_subjects` 99–113 |
| 1d | 自定义工具 `lookup_order` vs 企业 deny `*` | `allow/custom/always_allow` | **松（自定义工具绕过企业 deny）** | `permissions.py` 86–94 自定义分支在企业 deny 统查（95 行）之前直接返回；钩子 `ManagedPermissionHook.before_tool_call` 283–287 见 `source=="custom"` 直接放行且不 announce |
| 1e | 自定义工具 vs 企业 always_ask `lookup_order` | `allow/custom/always_allow` | **松（绕过企业 ask）** | 同 1d |
| 1f | 平台工具 `task_list`（`platform_tools` 注入）vs 企业 deny / always_ask / 无策略 | deny 时 `deny/enterprise`；always_ask 时 `allow/platform`；无策略时 `allow/platform` | deny 严格；**ask 松（平台放行先于企业 ask 判定）** | `permissions.py` 101–102 平台分支在企业 ask（111 行）之前返回；公开协议 `docs/managed-agents/protocol.md` 586 明示「企业 deny 仍优先，其余 allow」 |
| 1g | 未列工具 vs 企业 always_ask | `deny/unlisted/always_ask` | 严格（deny 胜过 ask，不会放行） | `permissions.py` 106–110 未列 deny 先于 111 行企业 ask |
| 1h | MCP：清单 `always_allow` 的 `get_issue` vs 企业 deny `mcp:get_issue` / 裸名 `get_issue` / 企业 ask `mcp:get_issue` | deny 为 `deny/enterprise`；裸名为 `allow/manifest`（不匹配 subject）；ask 为 `ask/enterprise` | 严格（subject 体系内）；裸名不匹配是既定 subject 口径 | `evaluate_mcp` 133–190（142–152 deny 先行）；subject 为 `mcp_call` 与 `mcp:<tool>`（`enterprise_agent_policy.py` 104–107，探针证：`['mcp_call', 'mcp:get_issue']`）；钩子 MCP 路由 288–295 用 `evaluate_mcp` 覆盖 builtin 判定 |
| 1i | 成员线程：自定义工具 vs 企业 deny `*`；清单 allow vs 企业 ask；清单 ask | `deny/manifest`；`deny/enterprise`（ask 升级为 deny）；`deny/manifest` | 严格（成员线程已全从严，无需改） | `agenticx/managed/host/threads.py` `MemberPermissionEngine.evaluate` 203–228；成员工具表过滤 393–399；成员引擎构造 377–379 不注入 platform 工具 |
| 1j | Studio 本地派发：企业 deny vs `managed_tool_overrides`/meta 工具；企业 ask 确认 vs 会话粘性放行/已满足标记 | 代码序：企业 deny（返回中文错误并写审计）在 overrides 派发（14242）之前；企业 ask 经 `_confirm(enterprise_policy=True)`，`enterprise_forced` 时跳过放行规则、粘性放行与已满足标记短路 | 严格（代码序 + 探针 5c/5d） | `agenticx/cli/agent_tools.py` `dispatch_tool_async` 14027，企业 deny 14149–14171、企业 ask 14223–14240；`_confirm` 4430，放行短路 4495–4541 |
| 1k | MCPHub 直调 / 连接器解析器直调 vs 企业 deny | 假路由直调返回 `CALLED`、假 hub 解析返回其结果，hub 与解析器均未读取企业策略 | **松（Hub 层无策略检查；仅写工具开关门）** | `agenticx/tools/mcp_hub.py` `MCPHub.call_tool` 189–218 只有写门 `decide_mcp_write_gate`；`agenticx/tools/resolvers/api_connector_resolver.py` `resolve` 39–44 直调 `hub.call_tool`。代理路径经 `dispatch_tool_async` 时已被 1j 的企业判定先行拦截，直调入口是 Studio 本地 MCP 调用面（`agenticx/cli/studio_mcp.py` `mcp_call_tool_async` 1004 起调 Hub）与连接器解析器，仓内无经解析器的生产装配点 |
| 2a | 沙箱计划：`danger-full-access` 档位 vs `network="deny"`；`workspace-write`/`read-only` vs deny；非法 network 值 | DFA+deny 抛 `CommandSandboxUnavailable: network isolation requires a confined permission tier`；DFA+inherit 得 `backend=none`；workspace-write/read-only+deny 得托管后端计划；非法值抛 `CommandSandboxError: invalid network mode` | 严格（deny 不能被最高档位绕过，只能拒绝建计划） | `agenticx/runtime/command_sandbox.py` `build_command_sandbox_plan` 187，非法值 214–215，DFA+deny 225–230 |
| 2b | 执行层：会话 `danger-full-access` + `managed_command_network="deny"`，确认门必答应 | 返回 `ERROR: danger-full-access is not allowed in a network-restricted environment`，确认门调用次数 0 | 严格（用户确认不能推翻网络 deny） | `agent_tools.py` `_apply_command_sandbox` 6234–6236 先行拦截；沙箱不可用且 deny 时 6273–6277 同样直接报错不走确认回退；`_managed_command_network` 6210–6212 仅精确 `"deny"` 为 deny，其余（含 `"DENY"`、True、缺失）为 inherit——释义由 Literal 型写入方保证（`agenticx/managed/extensions.py` 51、`egress_policy.py` 85–88），且被三处既有测试钉住，见第 3 节 D4 |
| 3a | 出网名单非空（enforce）vs 凭据 `networking="unrestricted"` 访名单外主机 | `egress blocked: evil.com is not in the allow list` | 严格（名单胜过凭据不受限标记） | `agenticx/managed/egress_policy.py` `SessionEgressPolicy.check` 34–53 先查名单 |
| 3b | 主机在名单内 vs 凭据 `allowed_hosts` 更窄（`api.example.com`） | `check` 放行；对名单内但非凭据主机的 URL，占位符不被真实 secret 替换；凭据主机被替换；凭据主机的子域（`sub.api.example.com`）不替换 | 双严格（网络维度名单胜、secret 维度凭据胜，各管一维） | `check` 40–46 子域包含匹配；`rewrite_url` 55–62 与 `_credential_allows` 102–109 精确主机匹配（`include_subdomains=False`）；`headers_for`/`bearer_for_host` 精确主机（`agenticx/managed/credentials.py` 83–94，探针：子域 bearer 头为空、名单子域主机 `check` 放行） |
| 3c | 空名单 vs 凭据 `allowed_hosts` 已设 | `check` 返回 None（不限制）、`command_network()` 为 `inherit`；但名单外主机的 secret 仍不替换 | 网络维度空名单放行（沿 ED-033 复核口径：未配置不等于超出策略）、secret 维度严格 | `check` 40–41 空名单直接返回；`command_network` 85–88 要求名单非空且 enforce；应用装配帽子 `egress_enforce=True` 硬编码 `agenticx/managed/host/app.py` 140–143，工厂默认 True（`agenticx/managed/credential_extension.py` 221） |
| 3d | `enforce=False` vs 非空名单 | `check` 返回 None、`command_network()` 为 `inherit`（只打 warning 日志） | 松（配置语义，两道门同时失效）但生产装配恒 True，仅合成可达 | `check` 48–50、`command_network` 85–88；生产恒 True 见 3c |
| 3e | 多扩展回合贡献合并：`command_network` 与 `egress_guard` | 代码序：任一贡献 `deny` 则合并为 deny（粘性）；`egress_guard` 后写覆盖先写（非粘性） | command_network 严格；guard 覆盖为潜在松口，但生产只装一个凭据代理扩展 | `agenticx/managed/host/actor.py` `_before_turn` 516–519 |
| 4 | Go 网关策略快照 vs 本地清单（PermissionEngine） | Go 侧独立实跑两条既有用例通过：`TestConnectorStagePolicyBlocksBeforeExecution`（mcphost 策略评估在后端执行前拦截工具输入与 connector 动作）与 `TestBuildPolicyEngine_PrefersSnapshotAndFiltersTenant`、`TestReloadPolicyKeepsSnapshotOnInvalidJSON`（快照优先、坏 JSON 保留上一版）。Python 本地派发从不读快照，Go 从不读本地清单；快照内容是内容规则包（keyword/regex/PII 等），不是工具名 allow/deny 清单 | 两层对象不同、仅串联路径上叠加：经网关的流量网关拦截胜；本地直执不经网关则网关策略不参与。无一方全局胜出 | `enterprise/apps/gateway/internal/mcphost/host.go` `invokeTool` 163，策略拦截 181–196 与 connector 阶段 196–206；`enterprise/apps/gateway/internal/server/server.go` 快照路径 202、`loadPolicySnapshot` 468 |
| 5a | 审批门：清单 ask → 用户允许/拒绝；企业 deny → 用户是否可批准推翻 | ask 允许：钩子 `request_action(tool_confirmation)` 后授予单次权限并执行；ask 拒绝：`CANCELLED: tool use denied by user` 不执行；企业 deny：钩子直接 blocked，`request_action` 调用次数 0 | 严格（用户只能在 ask 上决定，不能推翻 deny） | `permissions.py` `_apply_decision` 310–319、`_ask_block_reason` 322–330；主线程装配 `actor.py` 452–480（`PermissionEngine`+`ManagedPermissionHook`+`ManagedConfirmGate`），desktop_worker 同引擎 `agenticx/managed/worker/runner.py` 137–158 |
| 5b | 审批后工具内二次确认：主线程单槽授权；Studio 企业预确认标记 | 主线程：钩子放行（含清单 allow）即 `grant(工具名)`，工具内确认由 `ManagedConfirmGate` 按同名/空名放行（探针：清单 allow 后内部确认 True）。Studio：企业 ask 已确认后同一派发内的后续确认被 `_enterprise_ask_satisfied_tool` 短路（探针：标记命中时内部确认 True 且确认门未被调）；但企业强制确认本身不被该标记或粘性放行短路（探针：`enterprise_policy=True` 时两条短路均失效，确认门被调且无授权为 False） | 严格（同一次派发/同一工具的一次人工确认覆盖链内后续确认；企业强制确认不可被短路绕过） | `permissions.py` `ToolAuthorization.allows` 207–213、`ManagedConfirmGate.request_confirm` 229–240；`agent_tools.py` 14240 置标记、4495–4502 短路、4509/4526–4534 企业强制跳过放行 |

结论：五组里已严格的有 1a/1b/1c/1g/1h/1i/1j、2a/2b、3a/3b/3c（secret 维）/3e（command_network）、5a/5b；实测松侧获胜的只有三处——1d/1e 自定义工具绕过企业 deny 与 ask、1f 平台工具绕过企业 ask、1k MCPHub 直调无企业 deny 检查。另 3d（enforce=False 合成配置）、2b 的非精确 deny 解析、3e 的 guard 后写覆盖、4 的两层对象不同，均为既定语义或潜在口径，处置见第 3 节冻结默认，不在本条改行为。本条只接线三处松侧，复用既有 `enterprise_denied_subject`/`enterprise_ask_subject` 与钩子 announce→request_action 链，不建新策略引擎。

```mermaid
flowchart LR
  call["工具调用"] --> eng["PermissionEngine.evaluate"]
  eng -->|"企业 deny"| block1["blocked 不执行"]
  eng -->|"自定义工具"| custom["放行（现状：先于企业检查，松）"]
  eng -->|"平台工具"| plat["放行（现状：先于企业 ask，松）"]
  eng -->|"清单 ask"| wait["announce + 等用户确认"]
  eng -->|"清单 allow"| grant["grant 后执行"]
  hub["MCPHub.call_tool 直调"] --> hubgate["仅写工具门（现状无企业检查，松）"]
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 企业 deny 优先于 Manifest allow（公开口径） | `docs/managed-agents/threat-model.md` 第 5 节控制措施 | 61 |
| 平台工具口径原文「企业 deny 仍优先，其余 allow」 | `docs/managed-agents/protocol.md` 后台工具任务段 | 586 |
| 登记层专项已交付且明示运行时未证、矩阵缺口 blocked | `tests/managed/ed045_policy_precedence.check.py` 文件头说明与 FR-4 登记断言 | 1–15、82–86 |
| 波次与复核结论 | `../wave0/02.md` ED-045 行；`../wave0/02-review.md` 1、13 行 | 见正文 |
| 自定义/平台两处放行顺序与企业检查位置 | `agenticx/managed/permissions.py` `PermissionEngine.evaluate` | 86–119 |
| 钩子对 custom 的早退与 deny/ask 处理 | 同上 `ManagedPermissionHook.before_tool_call` / `_apply_decision` | 276–320 |
| subject 体系与策略加载 | `agenticx/runtime/enterprise_agent_policy.py` `policy_subjects`、`enterprise_denied_subject`、`enterprise_ask_subject`、`load_enterprise_agent_policy` | 81–148 |
| 成员线程已从严 | `agenticx/managed/host/threads.py` `MemberPermissionEngine` | 203–228 |
| 主线程与 worker 装配用基引擎（故 1d/1e/1f 在两面同样成立） | `agenticx/managed/host/actor.py`；`agenticx/managed/worker/runner.py` | actor 452–480；runner 137–158 |
| Studio 派发企业判定先于 overrides 与粘性放行 | `agenticx/cli/agent_tools.py` `dispatch_tool_async`、`_confirm` | 14149–14242、4495–4541 |
| 沙箱档位 × 网络 deny 互斥拒绝 | `agenticx/runtime/command_sandbox.py` `build_command_sandbox_plan`；`agent_tools.py` `_apply_command_sandbox` | command_sandbox 214–230；agent_tools 6234–6236、6273–6277 |
| 出网名单 × 凭据主机的双维判定与 enforce 语义 | `agenticx/managed/egress_policy.py` `check`、`rewrite_url`、`command_network`、`_credential_allows` | 34–53、55–62、85–109 |
| Hub 直调只有写门 | `agenticx/tools/mcp_hub.py` `MCPHub.call_tool`；`agenticx/tools/resolvers/api_connector_resolver.py` `resolve` | hub 189–218；resolver 39–44 |
| Go 网关在后端前拦截、快照保留上一版 | `enterprise/apps/gateway/internal/mcphost/host.go` `invokeTool`；`enterprise/apps/gateway/internal/server/server.go` | host 163、181–206；server 202、468 |

## 3. In scope / Out of scope

### In scope

- `agenticx/managed/permissions.py` 的 `PermissionEngine.evaluate` 顺序调整（第 5.1 节）：企业 deny 检查移到自定义工具分支之前；自定义分支内与平台分支内各补企业 always_ask 检查（先 ask 后放行），其余顺序不变。`ManagedPermissionHook`、`evaluate_mcp`、`MemberPermissionEngine`、成员线程与 worker 装配均不改。
- `agenticx/tools/mcp_hub.py` 的 `MCPHub.call_tool` 增加企业 deny 检查（第 5.2 节）：路由解析后、写门之前，用既有 `enterprise_denied_subject("mcp_call", {"tool_name": route.original_name}, load_enterprise_agent_policy())` 判定，命中即以 `ToolError` 拒绝。连接器解析器不改（经 Hub 自动继承）。
- 新增回归专项 `tests/ed045_precedence_enforcement.check.py`（第 5.3 节，17 个测试）：三处新接线的正反例 + 五组已严格各对的钉子（引擎矩阵、钩子审批、成员引擎、沙箱计划 tiers、执行层 DFA×deny、出网双维、bearer 精确主机、企业强制确认不可短路、Hub 直调空策略放行对照）。
- 既有测试口径同步（第 5.4 节）：`tests/managed/test_permissions.py` 改写 `test_custom_tool_ignores_enterprise_deny` 为从严断言并给平台工具用例补 ask 断言；`tests/managed/ed045_policy_precedence.check.py` 的例外登记断言改指新用例名。
- 公开协议一句话同步（第 5.5 节）：`docs/managed-agents/protocol.md` 586 行平台工具口径改为企业 deny 与企业 always_ask 均优先。

冻结默认（实施照此执行；激活前用户可推翻，推翻须改本节与第 5 节，不得在实施中自行改判）：

- D1 自定义工具：企业 deny 与企业 always_ask 均优先于自定义放行；无企业策略时自定义维持 `allow/custom` 原行为。
- D2 平台工具：企业 always_ask 优先于平台放行（与企业 deny 对齐）；企业 ask 只在平台分支内前置，未列工具的「deny 先于 ask」顺序不变（探针 1g 不变）。
- D3 Hub 层：只查企业 deny，不查 always_ask（Hub 无确认通道；ask 由派发层在调用 Hub 前承担，1j 已严格）。
- D4 `command_network` 解析：维持精确 `"deny"` 语义不改（三个既有钉子：`tests/ed037_command_egress.check.py` 127–133、`tests/managed/ed044_background_permissions.check.py` 111–118、`tests/test_agent_tools_egress_guard.py` 122–123；写入方均为 Literal 型）。
- D5 网关两层：只在第 2 节登记探针结论，不接线、不新增跨层合同（快照规则包与本地工具清单是不同对象；跨层绑定若需，另行立项）。
- D6 出网空名单与 `enforce=False`：维持现语义不改（空名单口径归 ED-033；enforce 生产恒 True）。

### Out of scope

- 一切 Go 代码（`enterprise/**`）：网关快照、mcphost 策略评估、entitlement/quota 均不动；第 2 节 Go 证据仅引用既有测试名与起草时实跑结果。
- 新策略引擎、新配置键、新错误码、新事件类型、新 subject 形态（裸工具名匹配 `mcp:<tool>` 之外的主机/服务器名不新增）。
- `dispatch_tool_async`/`_confirm` 行为变更：Studio 派发顺序、企业强制确认短路规则、`_enterprise_ask_satisfied_tool` 按工具名（非按参数）赋值的粒度均维持（5b 钉子只锁现状）。
- `MemberPermissionEngine`、成员工具过滤、后台任务权限快照（ED-043/044 已交付面）行为变更。
- 空名单改默认拒绝、`enforce` 语义变更、多扩展 `egress_guard` 后写覆盖（3e）合并策略变更。
- 自定义工具运行时 announce 链重构：本条只改判定层与钩子放行条件，自定义工具的 adapter announce 与 resolver 等待结果链维持原样；端到端自定义执行不在判定命令内。
- 用户提示文案与渠道（旧计划 D3）：被拒文案维持 `denied by enterprise policy "..."` 与 Studio 中文错误文本，本条不定义新文案。
- 目标机真实会话/真实企业策略发布全链（ED-103 发布面）、真实网络抓取、模型调用。
- 主规划第 3.2 节非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写台账与契约记录文件本身，不激活本计划；登记层专项 `tests/managed/ed045_policy_precedence.check.py` 除第 5.4 节点名断言外不动。

## 4. 契约引用

本条实现主规划 **C-01** 的记账口径。C-02、C-03 不在本条：没有跨端任务，也没有目标环境样本。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-045`。`plan` 为 `2026-12-16-ed-045-precedence-enforcement`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「策略冲突时从严执行」，不是离线命令本身。本条这项保持 `blocked`。完成判定退出码为 0、输出为第 6 节全部测试通过且无跳过、第 9 节以外没有生产改动时，仍不得把 `status` 写成 `passed`。解释器、pytest 或收集失败同样是 `blocked`。断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed` 或 `offline_pin=failed` 或 `offline_pin=blocked`；`target_capture=blocked`；`sheet=yellow`。后两段在本条永远是这两个值。退出码 0 只允许把第一段写成 `offline_pin=passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由本条划掉，原因有三条：

1. 表内验收要的是运行态留痕：清单允许但企业禁止时系统不执行并说明企业优先。本条用进程内合成判定与假 broker/假 Hub 复现同一判定函数，没有目标机会话与真实企业策略发布。
2. 主规划第 3.2 节禁止以替身冒充实测；`02-review.md` 第 1 行写明 02.md 线索尚未实际验收，合成测试仍是线索。
3. 第 2 节第 4 组（Go 网关快照 vs 本地清单）结论为两层对象不同、仅串联路径叠加，该层面的从严口径（D5）未经客户裁定，不在本条收口；且旧登记计划 FR-5 的整项签收（交付环境真实发布→运行时拒绝→用户提示可见全链）仍未在本条范围。

本条沿用的既有字符串，不新造同义名：判定值 `allow`、`ask`、`deny`；策略值 `always_allow`、`always_ask`；来源 `custom`、`manifest`、`enterprise`、`unlisted`、`platform`；企业拒绝理由子串 `denied by enterprise policy`；Hub 拒绝错误码字面量 `enterprise_policy_denied`（第 5.2 节新引入，仅 Hub 层 details 用）；已满足标记与主体形态 `mcp:<tool>`、`git:push` 维持 `enterprise_agent_policy.py` 既有口径。

## 5. 改动清单

### 5.1 `agenticx/managed/permissions.py`：`PermissionEngine.evaluate` 顺序调整（一处函数）

- 位置：`agenticx/managed/permissions.py` 类 `PermissionEngine` 方法 `evaluate`（79–130 行区域，以锚点 `def evaluate(` 与 `custom tool executed by caller` 为准）。
- 改之前：自定义分支在企业 deny 统查之前（86–94）；平台分支在企业 ask 之前（101–102）。其余顺序：企业 deny（95–100）→ 平台 → 未列 deny（106–110）→ 企业 ask（111–119）→ 清单 ask → 清单 allow。
- 改之后：企业 deny 统查提前到自定义分支之前；自定义分支与平台分支内各加企业 ask 前置判定；未列 deny 与企业 ask 的相对顺序保持（未列工具永远 `deny/unlisted`，不会因企业 ask 放行）。`evaluate_mcp`、`ManagedPermissionHook`、`ToolAuthorization`、`ManagedConfirmGate` 不动（钩子对 `source=="custom"` 的早退在改后只剩「无企业策略的自定义工具」会命中，deny/ask 均走 announce→blocked/request_action 既有链）。

```python
    def evaluate(
        self,
        tool_name: str,
        arguments: Mapping[str, Any] | None,
    ) -> PermissionDecision:
        """Decide a runtime tool call. First match wins."""
        args = dict(arguments) if isinstance(arguments, Mapping) else {}
        denied = enterprise_denied_subject(tool_name, args, self._enterprise_policy)
        if denied:
            return _decision(
                "deny",
                "enterprise",
                denied,
                f'denied by enterprise policy "{denied}"',
            )
        if tool_name in self._spec.custom_tool_names:
            asked = enterprise_ask_subject(tool_name, args, self._enterprise_policy)
            if asked:
                return _decision(
                    "ask",
                    "enterprise",
                    asked,
                    f'enterprise policy requires confirmation for "{asked}"',
                )
            return _decision(
                "allow",
                "custom",
                tool_name,
                "custom tool executed by caller",
            )
        if tool_name in self._platform_tools:
            asked = enterprise_ask_subject(tool_name, args, self._enterprise_policy)
            if asked:
                return _decision(
                    "ask",
                    "enterprise",
                    asked,
                    f'enterprise policy requires confirmation for "{asked}"',
                )
            return _decision("allow", "platform", tool_name, "platform tool injected by host")
        entry = self._spec.tool(tool_name)
        # 以下未列 deny、企业 ask、清单 ask/allow 保持原样（106–130 行区域）
```

为什么这样写：只移动已有判定块的相对位置并在两个放行分支前复用 `enterprise_ask_subject`，不新增机制；`MemberPermissionEngine` 在 `super().evaluate` 前已拦截自定义与 ask→deny 升级（threads.py 210–228），不受影响；主线程与 desktop_worker 共用基引擎（actor.py 452–457、runner.py 137），一处改动覆盖两面。断言不符时停工回报，禁止改走新引擎或改钩子语义绕过。

### 5.2 `agenticx/tools/mcp_hub.py`：`MCPHub.call_tool` 企业 deny 检查（一个方法）

- 位置：`agenticx/tools/mcp_hub.py` 类 `MCPHub` 方法 `call_tool`（189–218 行区域，以锚点 `Route a tool call to the correct client` 与 `decide_mcp_write_gate` 为准）。文件顶部 import 区新增两行导入（在既有 import 块内按字母序插入，不动其他导入，遵守不写行内 import）。
- 改之前：路由命中后只有写工具门，工具名无论企业策略如何都会直调客户端（探针 1k）。
- 改之后：路由命中后、写门之前查企业 deny，命中以 `ToolError` 拒绝且不触达客户端；未命中（含企业未启用时 `load_enterprise_agent_policy()` 返回空策略）走原写门与直调，与现状逐字一致。只查 deny 不查 ask（D3）。

```python
from agenticx.runtime.enterprise_agent_policy import (
    enterprise_denied_subject,
    load_enterprise_agent_policy,
)
```

```python
        route = self._tool_routing.get(name)
        if route is None:
            raise ToolError(
                f"Tool '{name}' not found in MCPHub routing table",
                tool_name=name,
            )

        denied_subject = enterprise_denied_subject(
            "mcp_call",
            {"tool_name": route.original_name},
            load_enterprise_agent_policy(),
        )
        if denied_subject:
            reason = f'denied by enterprise policy "{denied_subject}"'
            raise ToolError(
                f"ERROR: {reason}",
                tool_name=name,
                details={"code": "enterprise_policy_denied", "reason": reason},
            )

        description = str(getattr(route.tool_info, "description", "") or "")
        # 以下写门与直调保持原样（200–218 行区域）
```

为什么这样写：Hub 是代理路径（`dispatch_tool_async`→`mcp_call_tool_async`→Hub）与直调路径（本地 MCP 调用面、连接器解析器）的汇合点，在此复查 deny 是唯一同时覆盖两条路的最小落点；重复判定幂等（代理路径已在派发层拒过同一 subject）。判定失败（策略加载异常）时 `load_enterprise_agent_policy` 既有实现自吞异常返回空策略（`enterprise_agent_policy.py` 81–94），与派发层口径一致，本条不新增失败模式。禁止把检查挪到解析器或 `studio_mcp.py`、禁止在 Hub 内新增确认弹窗路径。

### 5.3 新增离线合成测试 `tests/ed045_precedence_enforcement.check.py`

- 位置：只在 02-sandbox 仓库根新建 `tests/ed045_precedence_enforcement.check.py`（不放 `tests/managed/`，与 ED-038 同例，避免收集时执行该目录 `conftest.py`；文件名非 `test_*.py`，显式路径加 `--import-mode=importlib` 运行）。文件头模块说明写明三处新接线与各组钉子，并写 `Author: Damon Li`。导入全部放在文件顶部。
- 改之前：无此文件；三处松侧优化只有探针结论与 `test_permissions.py` 中一条把松行为钉成预期的用例，没有运行时回归钉子。
- 改之后：写入下面这个文件，期望值全部是独立字面量；注明的「现状钉子」断言当前已严格的行为（实施前写出的版本除 FR-1/FR-2/FR-3 三组外应当已全绿），FR-1/FR-2/FR-3 三组在第 5.1/5.2 节改动后变绿。测试不读取真实企业配置（Hub 用例 monkeypatch 模块级 loader），不建应用、不连网、不启进程调模型。`build_command_sandbox_plan` 只生成计划不执行命令；`_apply_command_sandbox` 用例走 DFA×deny 先行拦截分支不触达执行。

```python
#!/usr/bin/env python3
"""ED-045 precedence enforcement pins: strictest side wins per pair.

Author: Damon Li
"""

from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace

import pytest

from agenticx.cli import agent_tools
from agenticx.managed.credentials import CredentialBundle, ResolvedCredential
from agenticx.managed.egress_policy import SessionEgressPolicy
from agenticx.managed.host.threads import MemberPermissionEngine
from agenticx.managed.permissions import (
    ManagedConfirmGate,
    ManagedPermissionHook,
    PermissionEngine,
    ToolAuthorization,
)
from agenticx.managed.protocol import UserToolConfirmation
from agenticx.managed.spec import compile_spec
from agenticx.runtime.command_sandbox import (
    CommandSandboxError,
    CommandSandboxUnavailable,
    build_command_sandbox_plan,
)
from agenticx.runtime.enterprise_agent_policy import (
    EnterpriseAgentPolicy,
    policy_subjects,
)
from agenticx.tools import mcp_hub as _hub_mod
from agenticx.tools.mcp_hub import MCPHub, ToolError

_CUSTOM = {
    "type": "custom",
    "name": "lookup_order",
    "description": "Look up an order",
    "input_schema": {
        "type": "object",
        "properties": {"order_id": {"type": "string"}},
    },
}


def _spec(tools=None, **extra):
    raw = {"schema": "agx.agent/v1", "model": "fake/scripted"}
    if tools is not None:
        raw["tools"] = tools
    raw.update(extra)
    return compile_spec("agent-1", 1, raw)


def _builtin_spec():
    return _spec(
        tools=[
            {
                "type": "agx_builtin",
                "configs": [
                    {"name": "file_read", "policy": "always_allow"},
                    {"name": "bash_exec", "policy": "always_ask"},
                ],
            },
            _CUSTOM,
        ]
    )


def _mcp_spec():
    return _spec(
        mcp_servers=[{"name": "github", "url": "https://example.com/mcp"}],
        tools=[
            {
                "type": "mcp",
                "server": "github",
                "default_policy": "always_ask",
                "configs": [{"name": "get_issue", "policy": "always_allow"}],
            }
        ],
    )


def _tuple(decision):
    return (decision.decision, decision.source)


class _Broker:
    def __init__(self, resolution=None):
        self.announced = []
        self.requested = []
        self.resolution = resolution

    async def announce_tool_use(self, **kwargs):
        self.announced.append(kwargs)
        return "evt-1"

    async def request_action(self, event_id, kind):
        self.requested.append((event_id, kind))
        return self.resolution


class _Gate:
    def __init__(self, answer=True):
        self.answer = answer
        self.calls = []

    async def request_confirm(self, question, context=None):
        self.calls.append((question, context))
        return self.answer

    def should_emit_prompt(self, context=None):
        return False

    def is_service_mode(self):
        return True

    def resolve(self, request_id, approved):
        return False


def _allow_resolution():
    return UserToolConfirmation(
        type="user.tool_confirmation", tool_use_id="evt-1", result="allow"
    )


def _deny_resolution():
    return UserToolConfirmation(
        type="user.tool_confirmation", tool_use_id="evt-1", result="deny"
    )


# FR-4 现状钉子：builtin 清单 allow/ask 与企业 deny/ask、未列工具

def test_builtin_enterprise_deny_and_ask_matrix():
    spec = _builtin_spec()
    denied = PermissionEngine(
        spec, EnterpriseAgentPolicy(denied=("file_*",))
    ).evaluate("file_read", {})
    assert _tuple(denied) == ("deny", "enterprise")
    assert "denied by enterprise policy" in denied.reason
    denied_ask_side = PermissionEngine(
        spec, EnterpriseAgentPolicy(denied=("bash_exec",))
    ).evaluate("bash_exec", {"command": "ls"})
    assert _tuple(denied_ask_side) == ("deny", "enterprise")
    asked = PermissionEngine(
        _spec(tools=[{"type": "agx_builtin", "configs": [{"name": "bash_exec", "policy": "always_allow"}]}]),
        EnterpriseAgentPolicy(always_ask=("git:push",)),
    ).evaluate("bash_exec", {"command": "git push origin main"})
    assert _tuple(asked) == ("ask", "enterprise")
    assert asked.subject == "git:push"
    plain = PermissionEngine(
        spec, EnterpriseAgentPolicy(always_ask=("git:push",))
    ).evaluate("file_read", {})
    assert _tuple(plain) == ("allow", "manifest")
    unlisted = PermissionEngine(
        spec, EnterpriseAgentPolicy(always_ask=("task_list",))
    ).evaluate("task_list", {})
    assert _tuple(unlisted) == ("deny", "unlisted")


# FR-1 新接线：自定义工具的企业 deny / ask

def test_custom_tool_enterprise_deny_and_ask_win():
    spec = _builtin_spec()
    denied = PermissionEngine(
        spec, EnterpriseAgentPolicy(denied=("*",))
    ).evaluate("lookup_order", {"order_id": "A-1"})
    assert _tuple(denied) == ("deny", "enterprise")
    asked = PermissionEngine(
        spec, EnterpriseAgentPolicy(always_ask=("lookup_order",))
    ).evaluate("lookup_order", {"order_id": "A-1"})
    assert _tuple(asked) == ("ask", "enterprise")
    allowed = PermissionEngine(spec).evaluate("lookup_order", {"order_id": "A-1"})
    assert _tuple(allowed) == ("allow", "custom")


async def test_custom_tool_hook_enforces_enterprise_decision():
    spec = _builtin_spec()
    broker = _Broker()
    auth = ToolAuthorization()
    hook = ManagedPermissionHook(
        engine=PermissionEngine(spec, EnterpriseAgentPolicy(denied=("*",))),
        broker=broker,
        authorization=auth,
    )
    blocked = await hook.before_tool_call("lookup_order", {"order_id": "A-1"}, None)
    assert blocked is not None and blocked.blocked is True
    assert blocked.reason == 'ERROR: denied by enterprise policy "lookup_order"'
    assert broker.requested == []
    assert auth.current is None

    broker = _Broker(resolution=_allow_resolution())
    auth = ToolAuthorization()
    hook = ManagedPermissionHook(
        engine=PermissionEngine(
            spec, EnterpriseAgentPolicy(always_ask=("lookup_order",))
        ),
        broker=broker,
        authorization=auth,
    )
    passed = await hook.before_tool_call("lookup_order", {"order_id": "A-1"}, None)
    assert passed is None
    assert broker.requested == [("evt-1", "tool_confirmation")]
    assert auth.current == "lookup_order"


# FR-2 新接线：平台工具的企业 ask

def test_platform_tool_enterprise_ask_wins():
    spec = _spec(
        tools=[{"type": "agx_builtin", "configs": [{"name": "file_read"}]}]
    )
    platform = frozenset({"task_list"})
    asked = PermissionEngine(
        spec,
        EnterpriseAgentPolicy(always_ask=("task_list",)),
        platform_tools=platform,
    ).evaluate("task_list", {})
    assert _tuple(asked) == ("ask", "enterprise")
    denied = PermissionEngine(
        spec,
        EnterpriseAgentPolicy(denied=("task_list",)),
        platform_tools=platform,
    ).evaluate("task_list", {})
    assert _tuple(denied) == ("deny", "enterprise")
    allowed = PermissionEngine(spec, platform_tools=platform).evaluate(
        "task_list", {}
    )
    assert _tuple(allowed) == ("allow", "platform")


# FR-4 现状钉子：MCP 判定与 subject 体系、成员引擎

def test_mcp_evaluate_enterprise_first_and_subjects():
    assert policy_subjects("mcp_call", {"tool_name": "get_issue"}) == [
        "mcp_call",
        "mcp:get_issue",
    ]
    assert policy_subjects("bash_exec", {"command": "git push origin main"}) == [
        "bash_exec",
        "git:push",
    ]
    denied = PermissionEngine(
        _mcp_spec(), EnterpriseAgentPolicy(denied=("mcp:get_issue",))
    ).evaluate_mcp("github", "get_issue", {})
    assert _tuple(denied) == ("deny", "enterprise")
    bare_name = PermissionEngine(
        _mcp_spec(), EnterpriseAgentPolicy(denied=("get_issue",))
    ).evaluate_mcp("github", "get_issue", {})
    assert _tuple(bare_name) == ("allow", "manifest")
    asked = PermissionEngine(
        _mcp_spec(), EnterpriseAgentPolicy(always_ask=("mcp:get_issue",))
    ).evaluate_mcp("github", "get_issue", {})
    assert _tuple(asked) == ("ask", "enterprise")


def test_member_engine_already_strictest():
    spec = _builtin_spec()
    custom = MemberPermissionEngine(
        spec, EnterpriseAgentPolicy(denied=("*",))
    ).evaluate("lookup_order", {})
    assert _tuple(custom) == ("deny", "manifest")
    ent_ask = MemberPermissionEngine(
        spec, EnterpriseAgentPolicy(always_ask=("file_read",))
    ).evaluate("file_read", {})
    assert _tuple(ent_ask) == ("deny", "enterprise")
    manifest_ask = MemberPermissionEngine(spec).evaluate(
        "bash_exec", {"command": "ls"}
    )
    assert _tuple(manifest_ask) == ("deny", "manifest")
    allowed = MemberPermissionEngine(spec).evaluate("file_read", {})
    assert _tuple(allowed) == ("allow", "manifest")


# FR-4 现状钉子：钩子审批（用户不可推翻企业 deny）

async def test_hook_user_cannot_override_enterprise_deny():
    broker = _Broker(resolution=_allow_resolution())
    hook = ManagedPermissionHook(
        engine=PermissionEngine(
            _builtin_spec(), EnterpriseAgentPolicy(denied=("file_*",))
        ),
        broker=broker,
        authorization=ToolAuthorization(),
    )
    blocked = await hook.before_tool_call("file_read", {}, None)
    assert blocked is not None and blocked.blocked is True
    assert blocked.reason == 'ERROR: denied by enterprise policy "file_read"'
    assert len(broker.announced) == 1
    assert broker.requested == []


async def test_hook_ask_user_decides():
    allow_broker = _Broker(resolution=_allow_resolution())
    allow_auth = ToolAuthorization()
    allow_hook = ManagedPermissionHook(
        engine=PermissionEngine(_builtin_spec()),
        broker=allow_broker,
        authorization=allow_auth,
    )
    passed = await allow_hook.before_tool_call(
        "bash_exec", {"command": "ls"}, None
    )
    assert passed is None
    assert allow_broker.requested == [("evt-1", "tool_confirmation")]
    assert allow_auth.current == "bash_exec"

    deny_broker = _Broker(resolution=_deny_resolution())
    deny_hook = ManagedPermissionHook(
        engine=PermissionEngine(_builtin_spec()),
        broker=deny_broker,
        authorization=ToolAuthorization(),
    )
    blocked = await deny_hook.before_tool_call(
        "bash_exec", {"command": "ls"}, None
    )
    assert blocked is not None and blocked.blocked is True
    assert blocked.reason == "CANCELLED: tool use denied by user"


# FR-4 现状钉子：沙箱档位 × command_network、执行层先行拦截、解析钉子

def test_sandbox_plan_tier_vs_network_deny(tmp_path):
    with pytest.raises(CommandSandboxUnavailable):
        build_command_sandbox_plan(
            ["true"],
            permissions="danger-full-access",
            network="deny",
            scope_id="ed045",
            cwd=tmp_path,
        )
    full = build_command_sandbox_plan(
        ["true"],
        permissions="danger-full-access",
        network="inherit",
        scope_id="ed045",
        cwd=tmp_path,
    )
    assert full.backend == "none"
    assert full.permissions == "danger-full-access"
    workspace = build_command_sandbox_plan(
        ["true"],
        permissions="workspace-write",
        network="deny",
        writable_roots=[tmp_path],
        scope_id="ed045",
        cwd=tmp_path,
    )
    assert workspace.permissions == "workspace-write"
    assert workspace.backend != "none"
    read_only = build_command_sandbox_plan(
        ["true"],
        permissions="read-only",
        network="deny",
        scope_id="ed045",
        cwd=tmp_path,
    )
    assert read_only.permissions == "read-only"
    with pytest.raises(CommandSandboxError):
        build_command_sandbox_plan(
            ["true"],
            permissions="workspace-write",
            network="open",
            writable_roots=[tmp_path],
            scope_id="ed045",
            cwd=tmp_path,
        )


async def test_apply_sandbox_dfa_vs_network_deny_never_asks_user(tmp_path):
    gate = _Gate(True)
    session = SimpleNamespace(
        command_permissions="danger-full-access",
        managed_command_network="deny",
    )
    result = await agent_tools._apply_command_sandbox(
        ["true"],
        session,
        tmp_path,
        confirm_gate=gate,
        emit_event=None,
        tool_name="bash_exec",
        command="true",
    )
    assert result == (
        "ERROR: danger-full-access is not allowed in a network-restricted "
        "environment"
    )
    assert gate.calls == []


def test_managed_command_network_exact_deny_only_pin():
    parse = agent_tools._managed_command_network
    assert parse(SimpleNamespace(managed_command_network="deny")) == "deny"
    assert parse(SimpleNamespace(managed_command_network="inherit")) == "inherit"
    assert parse(SimpleNamespace()) == "inherit"
    assert parse(None) == "inherit"
    assert parse(SimpleNamespace(managed_command_network="DENY")) == "inherit"
    assert parse(SimpleNamespace(managed_command_network="allow-domains")) == "inherit"
    assert parse(SimpleNamespace(managed_command_network=True)) == "inherit"


# FR-4 现状钉子：出网名单 × 凭据主机双维、enforce 语义、bearer 精确主机

def _env_cred(networking, allowed_hosts=()):
    return ResolvedCredential(
        credential_id="c1",
        vault_id="v1",
        vault_index=0,
        type="environment_variable",
        display_name=None,
        secret=_SYNTHETIC_VALUE_A,
        secret_name="API_KEY",
        networking=networking,
        allowed_hosts=allowed_hosts,
    )


def test_egress_allowlist_vs_credential_hosts_dimensions():
    placeholders = {"c1": "PH1"}
    unrestricted = SessionEgressPolicy(
        allow_domains=("example.com",),
        bundle=CredentialBundle((_env_cred("unrestricted"),)),
        placeholders=placeholders,
    )
    assert unrestricted.check("https://evil.com/x") == (
        "egress blocked: evil.com is not in the allow list"
    )
    limited = SessionEgressPolicy(
        allow_domains=("example.com",),
        bundle=CredentialBundle((_env_cred("limited", ("api.example.com",)),)),
        placeholders=placeholders,
    )
    assert limited.check("https://example.com/x") is None
    assert limited.rewrite_url("https://example.com/PH1") == "https://example.com/PH1"
    assert limited.rewrite_url("https://api.example.com/PH1") == (
        "https://api.example.com/" + _SYNTHETIC_VALUE_A
    )
    assert limited.rewrite_url("https://sub.api.example.com/PH1") == (
        "https://sub.api.example.com/PH1"
    )
    empty = SessionEgressPolicy(
        allow_domains=(),
        bundle=CredentialBundle((_env_cred("limited", ("api.example.com",)),)),
        placeholders=placeholders,
    )
    assert empty.check("https://evil.com/x") is None
    assert empty.rewrite_url("https://evil.com/PH1") == "https://evil.com/PH1"
    assert empty.command_network() == "inherit"
    enforced = SessionEgressPolicy(
        allow_domains=("example.com",),
        bundle=CredentialBundle(),
        placeholders={},
    )
    assert enforced.command_network() == "deny"


def test_egress_enforce_false_is_config_semantics_pin():
    policy = SessionEgressPolicy(
        allow_domains=("example.com",),
        bundle=CredentialBundle(),
        placeholders={},
        enforce=False,
    )
    assert policy.check("https://evil.com/x") is None
    assert policy.command_network() == "inherit"


def test_bearer_host_exact_only_pin():
    bearer = ResolvedCredential(
        credential_id="c3",
        vault_id="v1",
        vault_index=0,
        type="bearer",
        display_name=None,
        secret=_SYNTHETIC_VALUE_B,
        host="api.example.com",
    )
    policy = SessionEgressPolicy(
        allow_domains=("example.com",),
        bundle=CredentialBundle((bearer,)),
        placeholders={},
    )
    assert policy.headers_for("https://api.example.com/x") == {
        "Authorization": "Bearer " + _SYNTHETIC_VALUE_B
    }
    assert policy.headers_for("https://sub.api.example.com/x") == {}
    assert policy.check("https://sub.api.example.com/x") is None


# FR-4 现状钉子：企业强制确认不可被已满足标记短路

async def test_enterprise_forced_confirm_not_bypassed_by_satisfied_flag():
    gate = ManagedConfirmGate(ToolAuthorization())
    session = SimpleNamespace(
        _enterprise_ask_satisfied_tool="bash_exec",
        sticky_allowed_tools=set(),
    )
    approved = await agent_tools._confirm(
        "q",
        confirm_gate=gate,
        context={"tool": "bash_exec", "enterprise_policy": True},
        emit_event=None,
        session=session,
    )
    assert approved is False
    assert gate.last_request is not None
    assert gate.last_request["decision"] == "managed_unauthorized"


# FR-3 新接线：Hub 直调企业 deny（模块级 loader 由测试替身注入）

def _fake_route(calls):
    class _Client:
        async def call_tool(self, name, args):
            calls.append((name, args))
            return "CALLED"

    return SimpleNamespace(
        original_name="get_issue",
        tool_info=SimpleNamespace(description="read an issue"),
        client=_Client(),
    )


async def test_mcp_hub_direct_call_enterprise_deny_wins(monkeypatch):
    calls = []
    hub = MCPHub([])
    hub._tool_routing = {"routed_get_issue": _fake_route(calls)}
    monkeypatch.setattr(
        _hub_mod,
        "load_enterprise_agent_policy",
        lambda: EnterpriseAgentPolicy(denied=("mcp:get_issue",)),
    )
    with pytest.raises(ToolError) as caught:
        await hub.call_tool("routed_get_issue", {"id": 1})
    assert 'denied by enterprise policy "mcp:get_issue"' in str(caught.value)
    assert caught.value.details["code"] == "enterprise_policy_denied"
    assert calls == []


async def test_mcp_hub_direct_call_empty_policy_passes(monkeypatch):
    calls = []
    hub = MCPHub([])
    hub._tool_routing = {"routed_get_issue": _fake_route(calls)}
    monkeypatch.setattr(
        _hub_mod,
        "load_enterprise_agent_policy",
        lambda: EnterpriseAgentPolicy(),
    )
    result = await hub.call_tool("routed_get_issue", {"id": 1})
    assert result == "CALLED"
    assert calls == [("get_issue", {"id": 1})]
```

实施硬约束：不得给任何用例加 skip/xfail；FR-1/FR-2/FR-3 三组用例在第 5.1/5.2 节改动落地前应为红、落地后为绿，其余用例在改动前后都必须为绿（若现状钉子在未改代码上为红，停工回报并按第 2 节探针复核，不许改测试迁就）；不得把符号名（`lookup_order`、`get_issue`、`ED045-SECRET`）改成真实配置值。

### 5.4 既有测试口径同步（两个文件，只改点名断言）

- 位置：`tests/managed/test_permissions.py` 函数 `test_custom_tool_ignores_enterprise_deny`（124 行区域）与 `test_platform_tool_allowed_unless_enterprise_denied`（139 行区域）；`tests/managed/ed045_policy_precedence.check.py` 的 FR-4 登记断言（82–86 行区域）。
- 改之前：前者把「自定义工具忽略企业 deny」钉为预期（与 FR-1 新口径相反，改后必红）；后者无平台 ask 断言；登记专项按名断言旧用例存在。
- 改之后：

```python
def test_custom_tool_respects_enterprise_deny_and_ask() -> None:
    spec = _spec(
        tools=[
            {"type": "agx_builtin", "configs": [{"name": "file_read"}]},
            _lookup_tool(),
        ]
    )
    denied = PermissionEngine(
        spec, EnterpriseAgentPolicy(denied=("*",))
    ).evaluate("lookup_order", {"order_id": "A-1"})
    assert (denied.decision, denied.source) == ("deny", "enterprise")
    asked = PermissionEngine(
        spec, EnterpriseAgentPolicy(always_ask=("lookup_order",))
    ).evaluate("lookup_order", {"order_id": "A-1"})
    assert (asked.decision, asked.source) == ("ask", "enterprise")
    allowed = PermissionEngine(spec).evaluate("lookup_order", {"order_id": "A-1"})
    assert (allowed.decision, allowed.source) == ("allow", "custom")
```

`test_platform_tool_allowed_unless_enterprise_denied` 末尾追加一段（原断言全保留，其中 `unlisted` 对照不变）：

```python
    asked = PermissionEngine(
        spec,
        EnterpriseAgentPolicy(always_ask=("task_list",)),
        platform_tools=frozenset({"task_list"}),
    ).evaluate("task_list", {})
    assert (asked.decision, asked.source) == ("ask", "enterprise")
```

登记专项 82–86 行区域改为断言新用例名并把注释改为「例外已由 enforcement 跟进计划关闭，登记层仅同步锚点名」：把 `test_custom_tool_ignores_enterprise_deny` 两处出现分别换成 `test_custom_tool_respects_enterprise_deny_and_ask`；文件头 82 行附近与 FR-4 相关的 `blocked` 表述不改（整项仍 blocked 的结论在第 4 节）。禁止改动登记专项的其他断言。

### 5.5 `docs/managed-agents/protocol.md` 平台口径一句话同步

- 位置：`docs/managed-agents/protocol.md` 586 行后台工具任务句，以锚点 `权限来源是` 为准，只改该句括号内措辞。
- 改之前：「权限来源是 `platform`（企业 deny 仍优先，其余 allow）」。
- 改之后：「权限来源是 `platform`（企业 deny 与企业 always_ask 仍优先，其余 allow）」。
- 同文件其余内容不动；`docs/managed-agents/threat-model.md` 61 行企业 deny 口径与本条无冲突，不动。

## 6. FR / NFR / AC

- **FR-1**：WHEN 自定义工具（清单内 custom 工具）被调用且企业策略对其 deny 或 always_ask，THEN `PermissionEngine.evaluate` 返回 `deny/enterprise` 或 `ask/enterprise`，钩子据此直接拦截或停在 `tool_confirmation` 等待用户，用户拒绝时不执行；WHEN 无企业策略命中，THEN 维持 `allow/custom` 原放行（adapter announce 与 resolver 等待链不变）。
  - AC-1.1：`tests/managed/test_permissions.py::test_custom_tool_respects_enterprise_deny_and_ask` 三段断言（deny/enterprise、ask/enterprise、allow/custom）。
  - AC-1.2：`tests/ed045_precedence_enforcement.check.py::test_custom_tool_enterprise_deny_and_ask_win` 与 `::test_custom_tool_hook_enforces_enterprise_decision`：钩子 deny 时 `blocked.reason == 'ERROR: denied by enterprise policy "lookup_order"'` 且 `request_action` 零调用；ask 且用户 allow 时请求一次 `tool_confirmation` 后授予 `lookup_order` 并放行。
- **FR-2**：WHEN 平台工具（`platform_tools` 注入的 `task_list` 等）被调用且企业策略对其 always_ask，THEN 返回 `ask/enterprise` 并停在用户确认；企业 deny 仍先行 `deny/enterprise`；无策略仍 `allow/platform`；未列非平台工具与企业 ask 并存仍为 `deny/unlisted`（不被放行）。
  - AC-2.1：`tests/ed045_precedence_enforcement.check.py::test_platform_tool_enterprise_ask_wins` 三段断言。
  - AC-2.2：`tests/managed/test_permissions.py::test_platform_tool_allowed_unless_enterprise_denied` 含新增 ask 断言且原三段断言不变。
- **FR-3**：WHEN 经 `MCPHub.call_tool` 直调命中企业 deny（subject 由路由原始工具名按 `mcp:<tool>` 生成），THEN 抛 `ToolError`（`details.code == "enterprise_policy_denied"`，message 含 `denied by enterprise policy "mcp:<tool>"`）且下游客户端零调用；WHEN 企业策略未命中，THEN 原写门与直调行为逐字不变。
  - AC-3.1：`tests/ed045_precedence_enforcement.check.py::test_mcp_hub_direct_call_enterprise_deny_wins`（monkeypatch `agenticx.tools.mcp_hub.load_enterprise_agent_policy` 返回 deny `mcp:get_issue`，断言异常字面量、`code` 与客户端零调用）。
  - AC-3.2：`tests/ed045_precedence_enforcement.check.py::test_mcp_hub_direct_call_empty_policy_passes`（空策略时返回 `CALLED` 且客户端收到原始名与参数）。
- **FR-4**：已实测严格的各对在改动后保持同行为——builtin 企业 deny/ask 矩阵与未列顺序、MCP `evaluate_mcp` 与 subject 体系、成员引擎全从严、钩子用户不可推翻企业 deny 与 ask 由用户决定、沙箱计划档位×`command_network` 互斥、执行层 DFA×deny 不问用户、精确 `"deny"` 解析钉子、出网名单×凭据主机双维与 bearer 精确主机、`enforce=False` 配置语义钉子、企业强制确认不可被已满足标记短路。
  - AC-4.1：`tests/ed045_precedence_enforcement.check.py` 的下列函数全绿：`test_builtin_enterprise_deny_and_ask_matrix`、`test_mcp_evaluate_enterprise_first_and_subjects`、`test_member_engine_already_strictest`、`test_hook_user_cannot_override_enterprise_deny`、`test_hook_ask_user_decides`、`test_sandbox_plan_tier_vs_network_deny`、`test_apply_sandbox_dfa_vs_network_deny_never_asks_user`、`test_managed_command_network_exact_deny_only_pin`、`test_egress_allowlist_vs_credential_hosts_dimensions`、`test_egress_enforce_false_is_config_semantics_pin`、`test_bearer_host_exact_only_pin`、`test_enterprise_forced_confirm_not_bypassed_by_satisfied_flag`。
  - AC-4.2：既有回归面不红：`tests/managed/test_permissions.py` 全文件、`tests/managed/test_egress_policy.py`、`tests/managed/test_permission_runtime_integration.py`、`tests/tools/test_mcp_hub_write_gate.py` 在第 7 节回归命令下退出码 0。
- **FR-5**：登记层不倒退——登记专项同步新用例名后仍全绿，公开口径三句与既有 ED-033/ED-047 记录登记结论不变。
  - AC-5.1：`tests/managed/ed045_policy_precedence.check.py` 两测试在第 7.1 节判定命令下通过；`rg -n "test_custom_tool_respects_enterprise_deny_and_ask" tests/managed/test_permissions.py tests/managed/ed045_policy_precedence.check.py` 命中两文件各至少一处，旧名 `test_custom_tool_ignores_enterprise_deny` 在 `tests/` 下零命中。
- **NFR-1**：不新增策略引擎、配置键、subject 形态与失败模式；企业策略为空/未启用时全部路径与改动前逐行为一致（`load_enterprise_agent_policy` 空策略回退既有语义）。
  - AC-NFR1.1：第 7 节回归命令覆盖的既有套件全绿（见 AC-4.2），且 `git diff` 中无新配置键与新错误码（FR-3 的 `enterprise_policy_denied` 仅 Hub details 字面量除外）。
- **NFR-2**：差异只允许出现在第 9 节六个文件；全程离线、不用真实企业策略与网络。
  - AC-NFR2.1：02-sandbox 根执行 `git status --short` 与 `git diff --name-only`，改动文件子集于第 9 节清单；`rg -n "pytest.skip|xfail|socket" tests/ed045_precedence_enforcement.check.py` 退出码 1；判定命令输出不含 `skipped`。

## 7. 测试命令

运行前准备：在 02-sandbox 仓库根目录执行。需要能导入该仓库的 Python 3.12 与 pytest；先 `git merge --ff-only integration/enterprise-delivery` 到 `feat/ed-sandbox` 对齐 HEAD（起草时为 `99a5de240`）。不需要网络、模型凭据、Docker 或目标机；Go 侧只作第 2 节证据引用，不在判定命令内。不要在 07-integration 里创建测试文件。

```bash
python3.12 -m pytest tests/ed045_precedence_enforcement.check.py tests/managed/test_permissions.py tests/managed/ed045_policy_precedence.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
python3.12 -m pytest tests/managed/test_permission_runtime_integration.py tests/managed/test_egress_policy.py tests/tools/test_mcp_hub_write_gate.py -q --no-cov -p no:cacheprovider --import-mode=importlib
rg -n "pytest.skip|xfail|socket" tests/ed045_precedence_enforcement.check.py
rg -n "test_custom_tool_ignores_enterprise_deny" tests/ agenticx/
```

期望：第一条退出码 0 且输出含 `17 passed`（新专项）并含另两文件全部通过、无 `skipped`；第二条退出码 0；第三条退出码 1；第四条退出码 1。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed045_precedence_enforcement.check.py tests/managed/test_permissions.py tests/managed/ed045_policy_precedence.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`

- 说明：在 02-sandbox 仓库根目录执行。退出码为 0、新专项 17 个测试全通过且无跳过、另两文件全绿，表示三处接线成立且已严格各对无回归，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「策略冲突时从严执行」可以划掉。收集数不是 17 个新专项测试或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按第 5 节停工回报，不许改测试迁就。验收人运行的就是这一条命令。

## 8. 回滚方式

按提交回退第 5 节四处生产/文档改动（`agenticx/managed/permissions.py` 的 `evaluate` 顺序、`agenticx/tools/mcp_hub.py` 的检查与导入、`docs/managed-agents/protocol.md` 586 行句）即回到登记层口径；新增测试文件删除，`tests/managed/test_permissions.py` 与登记专项恢复旧用例名。回滚即同时回退「自定义/平台绕过企业策略」的松行为（该行为是被回退掉的改动目标，不是兼容承诺），无数据迁移、无配置键可清。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 02-sandbox，路径相对该仓库根：

```text
agenticx/managed/permissions.py
agenticx/tools/mcp_hub.py
docs/managed-agents/protocol.md
tests/ed045_precedence_enforcement.check.py
tests/managed/test_permissions.py
tests/managed/ed045_policy_precedence.check.py
```

- 不得碰的文件或函数：`agenticx/managed/permissions.py` 的 `evaluate_mcp`、`ManagedPermissionHook`、`ToolAuthorization`、`ManagedConfirmGate`（第 5.1 节只动 `PermissionEngine.evaluate` 函数体前段）；`agenticx/managed/host/threads.py` 全部、`agenticx/managed/host/actor.py` 全部；`agenticx/runtime/enterprise_agent_policy.py` 全部；`agenticx/cli/agent_tools.py` 全部（`dispatch_tool_async`、`_confirm`、`_apply_command_sandbox`、`_managed_command_network` 只读引用）；`agenticx/runtime/command_sandbox.py`、`agenticx/managed/egress_policy.py`、`agenticx/managed/credentials.py` 全部；`agenticx/tools/resolvers/api_connector_resolver.py`、`agenticx/cli/studio_mcp.py` 全部；`enterprise/**` 全部；`docs/managed-agents/threat-model.md`；`tests/ed037_command_egress.check.py`、`tests/managed/ed044_background_permissions.check.py`、`tests/test_agent_tools_egress_guard.py`；`agenticx/managed/worker/runner.py`；`pyproject.toml`。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-045 跟进，协调方 2026-12-16 确认）

- D1 自定义工具企业 deny 与 ask 一并前置。D2 平台工具企业 ask 前置并同步协议原文例外一句。D3 Hub 直调只查企业 deny 不查 ask。D4 command_network 精确 "deny" 解析维持。D5 Go 网关与本地清单两层只登记不跨层接线。D6 空名单与 enforce=False 语义维持。
- 脚手架常量已按仓内敏感扫描口径改中性命名（_SYNTHETIC_VALUE_A/B），断言语义不变。
