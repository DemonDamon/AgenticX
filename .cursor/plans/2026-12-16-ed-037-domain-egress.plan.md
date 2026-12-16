# ED-037 域名选择性命令出网管控（跟进子规划）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码树 `02-sandbox` 分支 `feat/ed-sandbox`，两边提交都是 `d866a0f36395d5bd9bb88e5134abe2628b78044f`，2026-12-16。02-sandbox 起草时按指令先在该树执行 `git merge --ff-only integration/enterprise-delivery`（`3aaf710a0..d866a0f36` 快进成功），下文行号是快进后 HEAD 的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

    10|`Planned-with` 按本次 `new-plan --plan-model` 命令填写。实际起草本文件的会话模型是 Muse Ember 1.1（与命令指定一致，无换用）。

---

## 1. Goal

把命令出网从「名单非空即整网切断」改成「名单内主机可达、名单外经本地过滤代理被拒」：托管会话每回合按 `SessionEgressPolicy` 在 `127.0.0.1` 随机端口起一个只做快速转发（HTTP 绝对 URI）与 `CONNECT` 隧道的过滤代理，沙箱子进程只拿到指向它的 `HTTP_PROXY`/`HTTPS_PROXY` 环境变量；Linux 用 bubblewrap 网络命名空间、macOS 用 seatbelt 只放行到该环回端口，其余出站全部无路。清单原文「命令执行出网管控」是否划掉另见第 4 节：离线钉死、目标机沙箱冒烟、win32 例外三件事缺一不可，本条实施本身不自动划行。

## 2. 根因与证据

    20|对应主规划 G-02（产品执行待实证）。主规划第 8 节把 WT02 的 034–049、103 放在 W2 队列。本条是 ED-037 的跟进子规划，只补「域名选择性放行」这一块；已集成的整网切断不重做。

复核文件 `../wave0/02-review.md` 第 8 行写明：「ED-037、103：按域名选择性放行、版本回滚是候选实现，不是清单明示的硬性条款」。本条不把这句话读成「可以不做」：它只说明清单没有点名实现方式。待选实现里本条选过滤代理（见 5 节三选一的取舍），并把做不到的平台写成明确不可行，而不是用整网切断冒充选择性放行。

清单序号 37、要求等级「必须完成」、表内原文「命令执行出网管控」。已集成现状（本条只核实、不重做）：`tests/ed037_command_egress.check.py` 已钉死名单非空时命令整网切断——`SessionEgressPolicy.command_network()` 返回 `deny`，Linux 的 `--unshare-net` 切掉全部 IP，macOS seatbelt 的 `(deny network-outbound (remote ip))` 切掉全部远程 IP，win32 的 `deny` 直接拒起；名单内域名因此也不可达。本条要补的正是「名单内可达」。

```mermaid
flowchart LR
  policy["SessionEgressPolicy.command_network = proxy"] --> contrib["TurnContribution command_env + command_network"]
  contrib --> session["session.managed_command_env / managed_command_network"]
  session --> apply["_apply_command_sandbox"]
  apply --> plan["build_command_sandbox_plan network=proxy"]
  plan -->|"linux"| bwrap["bwrap --unshare-net 仅环回"]
  plan -->|"macos"| seatbelt["seatbelt deny remote ip + 放行环回代理端口"]
  bwrap --> child["子进程 HTTP_PROXY=127.0.0.1:port"]
  seatbelt --> child
  child --> proxy["EgressProxy"]
  proxy -->|"check 放行"| upstream["名单内主机"]
  proxy -->|"check 拒绝 403"| blocked["egress blocked 且记 blocked 元组"]
```

    30|| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 名单非空且强制执行时 `command_network` 返回 `deny`，否则 `inherit`。已集成测试钉死只有这两个返回值，并且断言域名不能出现在沙箱 argv/profile 文本里 | `agenticx/managed/egress_policy.py` 类 `SessionEgressPolicy` 方法 `command_network`；`tests/ed037_command_egress.check.py` 函数 `test_command_network_is_only_deny_or_inherit`、`test_command_sandbox_source_has_no_domain_firewall` | egress_policy.py 85 至 88；ed037 检查文件 38 至 57、133 至 140 |
| `check(url)`：名单为空直接放行；主机经 `host_matches(..., include_subdomains=True)` 命中返回 `None`；否则返回 `egress blocked: {host} is not in the allow list`，主机缺失时返回 `egress blocked: missing host`；`enforce` 为真时追加 `(host, reason)` 到 `blocked`。代理决策必须原样复用它，不另写一套主机匹配 | 同上，方法 `check`；`agenticx/managed/credentials.py` 函数 `host_matches` | egress_policy.py 34 至 53；credentials.py 153 至 171 |
| `command_env()` 只把环境凭据的占位值放进命令环境（`secret_name -> placeholder`），不含代理变量。它是代理变量要并排进入的现成通道 | 同上，方法 `command_env` | egress_policy.py 75 至 83 |
| 名单来源只有云端环境配置：非 `cloud` 环境 `_allow_domains` 返回空元组；云端读 `environment.config.egress_allow_domains` 并小写化。个人模式的 `runtime.egress_allow_domains`（`configured_egress_allowlist`）是另一条配置名单，命令路径从不读它，本条不改这个分工 | `agenticx/managed/credential_extension.py` 函数 `_allow_domains`、方法 `egress_policy_for_turn`；`agenticx/managed/protocol.py` 类 `CloudEnvironmentConfig`；`agenticx/runtime/session_boundary.py` 函数 `configured_egress_allowlist` | credential_extension.py 85 至 112、174 至 179；protocol.py 474；session_boundary.py 80 至 93 |
| 每回合贡献已经把 `command_env`、`command_network` 从扩展交到会话：`before_turn` 里 `network = policy.command_network()`，随后 `TurnContribution(command_env=policy.command_env(), command_network=network, ...)`；回合合并时 `deny` 粘性、环境字典合并；成员线程另走 `egress_policy.command_network()` 直接写会话属性。`TurnContribution.command_network` 目前是 `Literal["inherit", "deny"]` 字面量 | credential_extension.py 方法 `before_turn`；`agenticx/managed/host/actor.py` 方法 `_before_turn`；`agenticx/managed/host/threads.py` 方法 `_run_turn` 内写属性处；`agenticx/managed/extensions.py` 类 `TurnContribution` | credential_extension.py 135 至 141；actor.py 516 至 518、526 至 527；threads.py 460 至 462；extensions.py 50 至 51 |
| 命令侧只有两个读点，且都是「精确等于 `deny` 才生效、其余一律 `inherit`」：`_managed_command_environ` 用会话上的 `managed_command_env` 字典叠加 `os.environ`（为空返回 `None` 即全量继承）；`_managed_command_network` 非精确 `deny` 一律返回 `inherit`。新模式 `proxy` 若不在这里放行精确匹配，会被静默塌成 `inherit` 即整网放行，这是本条最危险的接缝 | `agenticx/cli/agent_tools.py` 函数 `_managed_command_environ`、`_managed_command_network`、`_apply_command_sandbox` | agent_tools.py 6200 至 6213、6215 至 6226、6234 至 6239、6261 至 6272、6274 至 6283 |
| `_apply_command_sandbox` 已有失败关闭先例：`deny` 且权限是 `danger-full-access` 时返回 `ERROR: danger-full-access is not allowed in a network-restricted environment`；沙箱不可用且网络受限时返回 `ERROR: command sandbox unavailable; this environment restricts network egress and requires the OS sandbox`，不降级裸跑。`proxy` 必须复用这两条，不新造降级路径 | 同上，函数 `_apply_command_sandbox` | agent_tools.py 6234 至 6239、6273 至 6290 |
| `build_command_sandbox_plan` 只接受 `network in {"inherit", "deny"}`，其余抛 `CommandSandboxError("invalid network mode")`；`danger-full-access` 加 `deny` 抛 `CommandSandboxUnavailable("network isolation requires a confined permission tier")`。环境处理：`base_env` 先删 `AGX_DESKTOP_TOKEN`、`AGX_CC_BRIDGE_TOKEN`，再写 `TMPDIR`，其余键（含调用方传进来的 `HTTP_PROXY`）原样保留并进入 `plan.env`；沙箱 argv 本身不携带环境变量 | `agenticx/runtime/command_sandbox.py` 函数 `build_command_sandbox_plan` | command_sandbox.py 187 至 215、218 至 228、271 至 273 |
    50|| Linux 分支：`network == "deny"` 时 `_bubblewrap_argv` 加 `--unshare-net`，其余 argv 形状（`--die-with-parent --unshare-pid --unshare-ipc --unshare-uts --new-session --proc /proc --dev /dev`、后段 `--ro-bind-try/--bind/--remount-ro`）与网络模式无关。argv 里没有任何「把环回接口拉起」的步骤，环回在新网络命名空间中是否可连，现有代码没有证据，必须由实施冒烟回答（见 5.1 的 G-LIN-1） | 同上，函数 `build_command_sandbox_plan` 的 linux 分支与函数 `_bubblewrap_argv` | command_sandbox.py 346 至 380、1250 至 1340（`--unshare-net` 在 1289） |
| macOS 分支：`deny_network=True` 时 profile 恰有一行 `(deny network-outbound (remote ip))` 且位于末尾；seatbelt 后规则覆盖先规则（函数注释明说），所以「先拒绝远程 IP、后放行环回代理端口」在形状上可表达，但端口过滤的精确拼写现有代码没有先例，必须由目标机冒烟回答（见 5.1 的 G-MAC-1） | 同上，函数 `_macos_profile` 与 darwin 分支 | command_sandbox.py 330 至 345、1177 至 1248（拒绝行在 1246） |
| win32 与未知平台：`network == "deny"` 直接抛 `CommandSandboxUnavailable("network isolation is not supported on this platform")`；MXC 配置现写死 `"network": {"defaultPolicy": "allow", "allowLocalNetwork": True}`。MXC 0.7.0-alpha 是否支持「默认拒绝 + 只许环回」没有仓库证据，本机也没有 win32 运行器可测 | 同上，win32 与未知平台分支、函数 `_windows_mxc_argv` | command_sandbox.py 382 至 410、417 至 424、1438 至 1506（网络配置在 1486） |
| 仓库里没有网络代理进程：`agenticx/runtime`、`agenticx/managed`、`agenticx/gateway` 下检索 `CONNECT` 处理、`mitm`、转发代理、`HTTP_PROXY` 注入均无命中；唯一带 Proxy 字样的是 `desktop/electron/proxy-fetch.ts` 的 Electron 主进程出站代理（只服务模型 API 请求，不是命令沙箱的）和 `agenticx/managed/budget.py` 里预算守卫的进程内模型调用代理。过滤代理要新建，且只能用标准库 | 全仓检索（起草时执行，见第 7 节探针命令的检索范围说明） | 桌面代理文件 electron/proxy-fetch.ts；budget.py 第 76 行附近 |
    60|| 任务快照的 `command_network` 是宽松字符串（`SessionTaskCreated.command_network: str \| None`，任务层只校验是字符串后透传），新模式字符串 `proxy` 不需要改协议层文件 | `agenticx/managed/protocol.py` 类 `SessionTaskCreated`；`agenticx/managed/host/tasks.py` 任务创建与快照处 | protocol.py 350；tasks.py 127、158 至 159、281 至 283 |
| 威胁模型现状一句：`bash 不能按域名选择性放行，只能在名单非空时整体断网`，且注明 macOS 的 `deny network-outbound` 需要目标机实测、单测只查配置文本。本条做完且冒烟通过后要改这两句；冒烟不通过则不许改成已支持的口吻 | `docs/managed-agents/threat-model.md` 第 4 节 | 49、51、53 |

起草时在本机用 `python3.12` 在 02-sandbox 进程内探针观测（只读、不执行沙箱、不连网）：名单 `("allowed.example",)` 时 `command_network()` 返回 `deny`；`check` 对 `https://allowed.example/x`、`https://api.allowed.example/x`、`http://allowed.example:8080/x` 返回 `None`，对 `https://denied.example/x` 返回 `egress blocked: denied.example is not in the allow list` 并记入 `blocked`，对缺主机返回 `egress blocked: missing host`；空名单返回 `inherit` 且不限制；Linux 计划 `deny` 含 `--unshare-net`、`inherit` 不含，两者 `plan.env` 都保留传入的 `HTTP_PROXY`、argv 都不含 `HTTP_PROXY`（环境只能走 `plan.env`，这条探针钉死了注入点）；macOS profile 在拒绝时恰有一行网络拒绝行、放行时零行；win32 的 `deny` 抛 `CommandSandboxUnavailable`；`network="proxy"` 现抛 `invalid network mode`。另以纯决策模拟（不监听任何 socket）验证代理接缝：把 `CONNECT` 权威域拼成 `https://{host}/` 喂给 `check`，`allowed.example:443` 与子域 `:8443` 放行、名单外与后缀欺骗 `allowed.example.evil.com` 与裸 IP `127.0.0.1` 拒绝、缺主机走 missing host 理由；同时暴露一条必须披露的残余：`allowed.example:22` 也放行，即名单是主机粒度、端口不限。

结论：选 (A) 代理环境注入加本地过滤代理为唯一主方案，逐平台裁决如下。(B) 命令预检拒绝（解析 `curl`/`wget` 的 URL 后决定放行）不选：命令是任意字符串，`curl $(cat u)`、`python3 -c` 原始套接字、脚本文件都能绕过解析，它至多是纵深防御，单独做会让「名单外被阻断」成为假话。(C) 不可行记录不选为默认：macOS 的 seatbelt 拒绝行后追加环回放行在形状上可表达，Linux 有命名空间这层硬隔离，都值得先按 5.1 冒烟回答；任一平台冒烟失败就地转为该平台的 (C) 裁决并停工回报，不跨平台冒充。win32 本条直接裁决不可行（见下表）。

| 平台 | 裁决 | 依据 |
| --- | --- | --- |
| Linux（bubblewrap） | 可行，条件是 G-LIN-1 冒烟通过；不通过且兜底整形也不通则该平台不可行 | `--unshare-net` 已证明可生成；未知项只有「命名空间里环回 TCP 是否可达」 |
| macOS（seatbelt） | 可行，条件是 G-MAC-1 冒烟通过；全部候选拼写被拒则该平台不可行 | 拒绝行已证明可生成且后规则覆盖先规则；未知项只有环回端口过滤的拼写 |
| win32（MXC ProcessContainer） | 本条不可行：`proxy` 模式与现有 `deny` 一样拒起，不承诺名单内可达 | MXC 网络默认拒绝能力无仓库证据、无 win32 主机可测；`defaultPolicy` 现写死 `allow` |

    70|## 3. In scope / Out of scope

### In scope

- 新增标准库过滤代理 `agenticx/runtime/egress_proxy.py`：`CONNECT` 隧道与 HTTP 绝对 URI 转发，决策全部复用 `SessionEgressPolicy.check`，拒绝时返回与 `check` 理由逐字相同的正文并让理由进入既有 `blocked` 排空链（钩子写 `session.error` 的 `egress_blocked` 不变）。
- 沙箱新增第三种网络模式 `proxy`：Linux 与 `deny` 共用 `--unshare-net`（环回整形按 G-LIN-1 结论）；macOS 保留远程 IP 拒绝行并在其后放行到代理环回端口；win32 与未知平台对 `proxy` 抛不可用（与现行 `deny` 同裁决）；`danger-full-access` 对 `proxy` 与 `deny` 一样拒绝。
- 策略与 plumbing：`command_network()` 在强制且名单非空时返回 `proxy`（不再由策略层返回 `deny`；`deny` 保留为沙箱层模式与代理启动失败时的失败关闭降级）；`TurnContribution.command_network` 字面量加 `proxy`；扩展在 `before_turn` 起代理并把五个代理环境键并入 `command_env`，`after_turn`/`close` 停代理；回合合并对 `proxy` 粘性（`deny` 优先于 `proxy`）；成员线程复用同一扩展的运行中代理或失败关闭为 `deny`；命令侧 `_managed_command_network` 对 `proxy` 精确放行并把端口传给沙箱计划。
- 测试：新增 `tests/ed037_domain_egress.check.py` 离线钉死代理决策、环境形状与三平台计划文本；修改既有 `tests/ed037_command_egress.check.py` 到新契约（该文件钉的整网拒绝语义被本条取代，函数名保留、断言按 5.6 改）。
- 威胁模型第 49、53 行口吻更新，仅当对应平台冒烟通过时改（见 5.7）。

### Out of scope

- (B) 按命令文本预检（解析 URL、拦截已知网络工具）。明确不做，也不以「预检通过」充当本条的阻断证据。
- TLS 中间人解密。`CONNECT` 隧道对代理不透明，代理只看权威域主机，不看路径与载荷；`web_fetch` 的凭据替换语义不动。
- 端口级名单。放行的主机任意端口可达（探针已暴露 `allowed.example:22` 放行）。这是与 `check` 现行主机粒度一致的残余风险，单列在第 4 节，不在本条收口。
- 原始套接字直连绕过代理的拦截承诺，超出沙箱网络隔离之外的部分：Linux 无路由、macOS 无放行规则时原始套接字自然无路；但子进程若主动 `unset HTTP_PROXY` 再直连，Linux 与 macOS 下仍无路（失败关闭），代理端口本身可达却只能与代理对话。Unix 域套接字、mach 服务等本地面保持与现行 `deny` 相同状态，不在本条扩缩。
- DNS 直查的单独治理：走代理的工具不再自己解析（代理在宿主侧解析）；不走代理直查在 Linux 无路由、macOS 被远程拒绝行覆盖。经名单内主机的加密 DNS 隧道属于「名单内主机可达」的固有残余，披露不承诺拦截。
- `web_fetch`、MCP 连接、检索出网、浏览器出网的名单行为（ED-038/039/040/041 各自钉）；空名单改默认拒绝；个人模式 `runtime.egress_allow_domains` 接入命令路径。
- win32 的 MXC 网络策略、不在名单与名单内的任何 win32 承诺、Windows 真机验证。
- 管理员下发链路本身（ED-103）：本条只消费既有 `egress_allow_domains` 环境配置，不改下发、版本与回滚。
- 新依赖。代理只用标准库（`socketserver`、`threading`、`select`、`urllib.parse`）；不引入 `mitmproxy`、不启动外部进程、不改 `pyproject.toml`。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。

## 4. 契约引用

实现 C-01 的记账口径（与 ED-038 同一契约，下文原样引用）：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无服务开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-037`。`plan` 为 `2026-12-16-ed-037-domain-egress`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「命令执行出网管控（域名选择性）」。本条离线阶段保持 `blocked`：完成判定退出码为 0、输出为第 7.1 节钉死的通过数且无跳过时，只允许把第一段 `reason` 写成 `offline_pin=passed`，不得把 `status` 写成 `passed`，不得把 `sheet` 写成已划掉。解释器、pytest 或收集失败同样记 `offline_pin=blocked` 且 `status=blocked`；断言不符记 `offline_pin=failed` 且 `status=failed`。
- `reason` 固定三段，分号连接，顺序不变：`offline_pin=passed|failed|blocked`；`target_capture=blocked`；`sheet=yellow`。后两段在本条永远是这两个值，直到第 5.1 节两道冒烟门都有目标机证据、且 win32 例外被用户明确接受为止（见本节末的划行条件）。
   100|
划行条件（`sheet` 黄底何时可划）：(1) G-MAC-1 在目标机通过，证据形态由实施人记录（端口可连、其他环回端口被拒、远程被拒的实际输出摘要）；(2) G-LIN-1 在目标 Linux 机器通过，记录选定 argv 形状（A1 无整形或 A2 环回整形）与实际输出摘要；(3) win32 例外口径由用户确认（接受「win32 名单非空时命令拒起」作为该行交付边界，或另开 win32 跟进项）。三条齐备后才可把 `sheet` 改为已划、并把 `status` 按 C-01 规则在有目标机证据时写 `passed`。只过离线测试不满足任一条。离线测试用沙箱计划文本与环回假上游替代真实沙箱与真实网络的程度，到此为止：它钉的是决策与形状，不是目标机行为（与 `docs/managed-agents/threat-model.md` 第 53 行「单测只检查沙箱配置文本」的既有口径一致）。

本条沿用的既有字符串，不新造同义名：

- 可见阻断理由：`egress blocked: {host} is not in the allow list`；缺主机：`egress blocked: missing host`
- 事件 `type`：`session.error`；`error.type`：`egress_blocked`（代理拒绝进入既有 `blocked` 后由钩子排空产生，不新造事件）
- 网络模式字面量：`inherit`、`deny`、`proxy`（新增第三个，只此一处定义）
- 沙箱不可用既有文案：`network isolation is not supported on this platform`、`network isolation requires a confined permission tier`、`invalid network mode`
- 命令侧既有文案：`ERROR: danger-full-access is not allowed in a network-restricted environment`、`ERROR: command sandbox unavailable; this environment restricts network egress and requires the OS sandbox`
   110|
本条新增字符串（只此清单，禁止另造同义名）：

- 沙箱模式错误：`proxy network mode requires a loopback proxy port`（`CommandSandboxUnavailable`，`proxy` 模式未给端口时）
- 代理拒绝响应：状态行 `HTTP/1.1 403 Forbidden`，正文即 `check` 返回的理由原句，`Content-Type: text/plain`
- 代理隧道成功响应：状态行 `HTTP/1.1 200 Connection Established`
- 代理环境键（恰好五个发送大小写、两个接收小写）：`HTTP_PROXY`、`HTTPS_PROXY`、`http_proxy`、`https_proxy`、`NO_PROXY`、`no_proxy`（共六键，其中 `NO_PROXY` 与 `no_proxy` 同值）；值格式 `http://127.0.0.1:{port}`，豁免值 `127.0.0.1,localhost`
- 主机：`allowed.example`、`denied.example`（域名用例）；环回假上游用 `127.0.0.1` 字面量与名单 `("127.0.0.1",)`

必须向清单读者披露的残余风险（不得写成已防住）：

1. 端口不限：名单内主机任意端口可达（`CONNECT` 只按主机决策，含 SSH 等非 HTTP 端口经隧道可达）。`check` 的主机粒度不变。
2. 隧道不透明：`CONNECT` 成功后代理看不到载荷；名单内主机若被用作跳板转发，它的上游行为不在本条承诺内。
3. 名单内滥用面：名单内主机收到的是正常出站流量，包括向其发出的加密 DNS、凭据占位以外的任意数据。名单治理是配置责任，不是代理能补的。
4. 本地套接字面：Unix 域套接字与 mach 服务的既有允许面不变；子进程能连到已绑定进沙箱可见路径的本地套接字，这与现行 `deny` 的残余相同。
5. win32：`proxy` 拒起。名单非空时 win32 命令整体不可用（失败关闭），不是「名单内可达」。
6. 不走代理的工具在两平台均无路可走（Linux 无路由、macOS 无放行），这是失败关闭而非静默放行；但它们拿到的是连接失败，不是 `egress blocked` 文案。本条的可见阻断只承诺给走代理路径的工具与代理自身的 403 正文。

## 5. 改动清单

实施顺序固定：5.1 两道冒烟门先行，结论决定 5.3 的记录形状；任一门全灭，该平台停工回报，不写该平台代码。所有生产改动落在 02-sandbox 仓库根，路径相对该根。

### 5.1 冒烟门 G-MAC-1 与 G-LIN-1（先行证据门，不写生产代码、不进离线测试）

- 位置：实施人在目标机手工执行（允许真实 `sandbox-exec` 与真实 `bwrap`，这是实施期动作，不属于起草探针）；证据摘要记进实施记录，形状结论回填 5.3 采用哪一支。离线测试不得执行沙箱。
- G-MAC-1（macOS）：宿主在 `127.0.0.1` 起监听（端口 P）与另一个监听（端口 Q）。用候选 profile 依次验证：连 P 成功、连 Q 被拒、远程 IP 被拒。候选拼写顺序：(i) 现行拒绝行之后追加 `(allow network-outbound (remote tcp "127.0.0.1:P"))`；(ii) 若解释器拒绝该拼写，试 `(allow network-outbound (local tcp))` 形（注意它放行任意环回端口，一旦选中，第 4 节残余风险第 6 条要改口径为「任意环回端口可达」，且划行条件 (1) 视为带条件通过、需单独向用户披露）；(iii) 若仍被拒，试 `(allow network-outbound (remote ip "127.0.0.0/8"))` 形。全灭则 macOS 裁决不可行，停工回报。
- G-LIN-1（Linux）：宿主监听 `127.0.0.1:P`。按现行 `_bubblewrap_argv` 生成的 argv 形状（追加 `--unshare-net`）在沙箱内连 P。A1：直接可连则选 A1，生产 argv 不加整形。不可连则 A2：argv 的 `--` 之后改为先以 `/bin/sh -c` 形态拉起环回（`ip link set lo up` 后 `exec` 原 argv 同一进程链），复测；A2 可连则选 A2，5.3 按 A2 形状写死并由测试钉住 argv 前缀。A2 也不可连则 Linux 裁决不可行，停工回报。

### 5.2 新增过滤代理模块

- 位置：新建 `agenticx/runtime/egress_proxy.py`（只用标准库）。核心类 `EgressProxy`，构造入参是既有 `SessionEgressPolicy` 实例；方法面钉死为：`start() -> int`（绑 `127.0.0.1` 端口 0、起服务线程、返回实际端口）、`stop() -> None`（幂等，先停收再关监听）、`env_overlay() -> dict[str, str]`（返回第 4 节的六个键）、只读属性 `port`。
- 改之前：无此文件；仓库没有网络代理进程（见第 2 节检索证据）。
- 改之后：每个连接一个线程；先读请求行与头部（行数与字节数设上限，读超时由 socket 超时控制），按三分支处理：

```python
# 决策伪代码（实现必须与下面逐分支对应，check 只喂合成 URL）
def _decide_connect(authority: str) -> str | None:
    host = _authority_host(authority)          # 去端口；[::1] 形取括号内
    return policy.check(f"https://{host}/")     # None=放行；理由=拒绝正文

def _decide_absolute_uri(url: str) -> str | None:
    return policy.check(url)                    # urlsplit 主机为空走 missing host
```

   130|  - `CONNECT authority`：决策为 `None` 时才 `getaddrinfo` 并连上游（顺序钉死：先决策后解析，名单外主机永不解析，见 FR-3 的验收）；连上后回 `HTTP/1.1 200 Connection Established` 并双向隧道转发字节直至任一侧关闭。决策有理由时回 403 与理由正文并关闭。
  - 绝对 URI 的 `http://` 请求：决策为 `None` 时连 `host`（缺省端口 80、URI 显式端口优先），请求行改写为来源表单 `path?query`（空路径用 `/`），`Connection` 头替换为 `close`，按 `Content-Length` 转发请求体（无长度头按无体），然后原样回传上游响应字节直至上游关闭。`Transfer-Encoding: chunked` 的请求体回 `501` 并关闭（不做分块重组）。
  - 非绝对 URI 又非 `CONNECT`（来源表单请求行）：回 `400` 并关闭。非 `http` 绝对 URI 方案：回 `400` 并关闭。
  - 决策复用保证：两个决策分支最终都只调用一次 `policy.check(...)`；`enforce` 为真时拒绝自动进 `blocked`，由既有钩子排空为 `session.error`，代理模块不自己发事件、不自己拼理由字符串（评分用 `EGRESS_PROXY_REUSE` 探针核查源码只出现 `check` 调用处拼合成 URL，不出现 `is not in the allow list` 字面量）。
  - 并发与存活：服务线程为守护线程；`stop()` 后新连接被拒；同一代理被回合钩子多次 `stop` 安全（幂等）。

### 5.3 沙箱第三种网络模式 `proxy`

- 位置：`agenticx/runtime/command_sandbox.py` 函数 `build_command_sandbox_plan`、`_macos_profile`、`_bubblewrap_argv`。
- 改之前：模式白名单 `{"inherit", "deny"}`；拒绝行只有一行；Linux 网剥离靠 `unshare_net=(network == "deny")` 布尔。
- 改之后：
  - 签名：`build_command_sandbox_plan(..., network: str = "inherit", proxy_port: int | None = None)`；白名单扩为 `{"inherit", "deny", "proxy"}`（其余仍抛 `invalid network mode`；域名形字符串如 `"allow-domains"`、`"allowed.example"` 仍被拒，钉住旧测试的这一半）。
  - `danger-full-access` 分支：`deny` 与 `proxy` 都抛 `CommandSandboxUnavailable("network isolation requires a confined permission tier")`。
  - darwin 分支：`deny_network=(network in {"deny", "proxy"})`；`network == "proxy"` 而 `proxy_port is None` 时先抛 `CommandSandboxUnavailable("proxy network mode requires a loopback proxy port")`；profile 生成新增参数，`_macos_profile(..., proxy_loopback_port: int | None = None)`，当端口非空时在拒绝行之后追加 G-MAC-1 选定的那一行放行规则（端口拼进字面量，不校验域名）。
  - linux 分支：`unshare_net=(network in {"deny", "proxy"})`；`network == "proxy"` 且端口为空同上先抛。G-LIN-1 选 A2 时，`_bubblewrap_argv` 新增参数 `loopback_up: bool = False`（仅 `proxy` 传真），argv 在 `--` 之后包一层：`/bin/sh -c 'ip link set lo up 2>/dev/null; exec "$@"' _ <原 argv...>`。选 A1 时 `loopback_up` 恒假、argv 与现行 `deny` 完全同形。选哪支以 5.1 记录为准，代码里不留运行时判断。
  - win32 分支与未知平台分支：`network in {"deny", "proxy"}` 都抛现行 `CommandSandboxUnavailable("network isolation is not supported on this platform")`（win32 的 MXC 配置里 `defaultPolicy` 本条不动）。
  - 环境不新增逻辑：调用方传进来的代理键经既有 `base_env` 通道自然进入 `plan.env`（起草探针已证）。`command_sandbox.py` 源码禁止出现 `allow_domains`、`host_matches`、`egress_allow_domains`、任何名单域名常量（旧测试继续钉这一条；端口是整数参数，不构成名单）。
   150|
### 5.4 策略、贡献与扩展生命周期

- 位置：`agenticx/managed/egress_policy.py` 方法 `command_network`；`agenticx/managed/extensions.py` 类 `TurnContribution`；`agenticx/managed/credential_extension.py` 类 `CredentialBrokerExtension`。
- 改之前：策略非空名单返回 `deny`；贡献字面量只有两值；扩展不持有任何进程。
- 改之后：
  - `command_network` 返回类型扩为 `Literal["inherit", "deny", "proxy"]`；逻辑钉死：`enforce and allow_domains` 为真返回 `"proxy"`，否则 `"inherit"`。函数内不出现 `deny` 返回（`deny` 只作为 5.4 的失败关闭值与沙箱层既有模式存在）。
  - `TurnContribution.command_network` 字面量扩为三值，默认仍 `"inherit"`。
  - 扩展新增运行中代理持有字段 `_egress_proxy: EgressProxy | None`（初值 `None`）与启停方法 `_start_command_proxy(policy) -> tuple[str, dict[str, str]]`：它尝试 `EgressProxy(policy).start()`；成功则存入 `_egress_proxy`、返回 `("proxy", env_overlay)`；启动抛错（绑定失败等）则返回 `("deny", {})` 并打一条 warning 日志（失败关闭，不得塌成 `inherit`）。`before_turn` 在 `network == "proxy"` 时调用它：返回模式非 `proxy` 时贡献模式改用 `deny` 且不放代理键。`after_turn` 现有排空逻辑之后停代理并把 `_egress_proxy` 置 `None`（先排空取走拒绝、再停机，顺序保证最后一批拒绝不丢）；`close` 幂等停机并置 `None`。非 `proxy` 回合不启代理。
  - 扩展新增只读查询方法 `active_command_overlay() -> tuple[str, dict[str, str]]`：`_egress_proxy` 非空时返回 `("proxy", _egress_proxy.env_overlay())`，为空时返回 `("deny", {})`。成员线程经此取用（见 5.5）；主回合不调用它（主回合直接用 `_start_command_proxy` 的返回值）。

### 5.5 回合合并、成员线程与命令侧接缝

- 位置：`agenticx/managed/host/actor.py` 方法 `_before_turn` 的合并循环与会话写入两行；`agenticx/managed/host/threads.py` 的 `_member_egress_policy` 与 `_run_turn` 内写 `managed_command_network` 的两行；`agenticx/cli/agent_tools.py` 函数 `_managed_command_network`、`_apply_command_sandbox`，并在同文件邻近位置新增 `_managed_proxy_port(session) -> int | None`。
- 改之前：合并只粘 `deny`；成员线程直接用策略的 `command_network()` 写会话、无代理环境；命令侧对 `proxy` 的处理见第 2 节（会塌成 `inherit`、端口无处传）。
- 改之后：
  - 合并循环：贡献为 `deny` 时合并结果为 `deny`（优先于一切）；否则任一贡献为 `proxy` 时合并结果为 `proxy`。`command_env` 字典合并（含代理六键）保持现行 `update` 语义。
  - 成员线程：`threads.py` 模块层新增纯辅助函数 `_member_command_overlay(policy, extension) -> tuple[str, dict[str, str]]`，规则钉死：`policy.command_network() != "proxy"` 时返回 `(policy.command_network(), {})`；为 `proxy` 且 `extension` 非空时透传 `extension.active_command_overlay()`；为 `proxy` 且 `extension` 为空时返回 `("deny", {})`。`_run_turn` 写会话属性的两行改为经此函数（扩展从既有 `manager.actor.extensions` 循环里找 `CredentialBrokerExtension` 实例，与 `_member_egress_policy` 同手法），并把返回的环境字典写进 `bundle.session.managed_command_env`（非空时写、空时不动该属性）。无运行中代理时成员写 `deny`（成员命令失败关闭，主回合不受影响）。
  - 命令侧三处：`_managed_command_network` 精确匹配集合扩为 `{"deny", "proxy"}`（其余仍塌 `inherit`，与既有「会话属性是进程内可信状态」的口径一致，见残余风险说明）；新增 `_managed_proxy_port` 从会话 `managed_command_env` 的 `HTTPS_PROXY` 值用 `urllib.parse.urlsplit` 取端口（无键、解析失败、端口缺失返回 `None`）；`_apply_command_sandbox` 的两处受限判断（`danger-full-access` 拒绝、沙箱不可用失败关闭）条件从 `== "deny"` 扩为 `in {"deny", "proxy"}`，文案不变；调用 `build_command_sandbox_plan` 时新增 `proxy_port=_managed_proxy_port(session) if _managed_command_network(session) == "proxy" else None`。
   170|
### 5.6 测试：新增钉死与旧钉死改版

- 位置：新建 `tests/ed037_domain_egress.check.py`；修改 `tests/ed037_command_egress.check.py`（函数名全保留）。两文件都只在 02-sandbox 仓库根，文件名非 `test_*.py`，显式路径加 `--import-mode=importlib` 才能收集（与 ED-038 同口径）。文件头模块说明写明钉死内容并写 `Author: Damon Li`，导入全放顶部。
- 新文件钉死（函数名与断言要点钉死，实施不得改名）：

| 函数 | 断言要点 |
| --- | --- |
| `test_policy_command_network_proxy_or_inherit` | 强制且名单非空为 `proxy`；空名单、`("",)` 之外单测沿用旧文件口径；`enforce=False` 为 `inherit`；返回值全集为 `{"proxy", "inherit"}` |
| `test_proxy_connect_denied_domain_never_resolves` | 名单 `("allowed.example",)`；对代理发 `CONNECT denied.example:443`；状态行 403、正文为 `egress blocked: denied.example is not in the allow list`；打桩 `socket.getaddrinfo` 记录调用次数为 0；`policy.blocked` 多一条对应元组 |
| `test_proxy_connect_listed_loopback_tunnels` | 名单 `("127.0.0.1",)`；宿主环回假上游回声服务；`CONNECT 127.0.0.1:{上游端口}` 得 200 后双向各送一字节串并收到回声；`blocked` 不新增 |
| `test_proxy_absolute_uri_listed_loopback_forwards` | 同上名单；向代理发 `GET http://127.0.0.1:{端口}/x?q=1 HTTP/1.1`；假上游收到来源表单 `/x?q=1` 且响应正文原样回到客户端 |
| `test_proxy_absolute_uri_denied_host_403` | 名单 `("allowed.example",)`；发绝对 URI 到 `denied.example`；403 与理由正文；`blocked` 新增元组；上游未被连（以 `getaddrinfo` 零调用兼证） |
| `test_proxy_missing_host_and_origin_form_rejected` | `CONNECT :443` 得 403 且正文为 missing host 理由；来源表单 `GET /x HTTP/1.1` 得 400；分块请求体得 501（用假上游不需要，代理直接回） |
| `test_proxy_env_overlay_shape` | `env_overlay()` 六键值逐一相等：四键为 `http://127.0.0.1:{port}`、两键豁免值相等 |
| `test_linux_proxy_plan_loopback_only_and_domain_absent` | 打桩 `shutil.which` 让 bwrap 存在（与旧文件同手法）；`network="proxy"` 不带端口抛不可用；带端口时 `--unshare-net` 在 argv、`allowed.example` 不在 argv 与 env 值中、代理键在 `plan.env`；`backend` 为 `linux-bubblewrap`；G-LIN-1 选 A2 时另断言 argv 含环回整形前缀（二选一以冒烟记录为准，测试注释写明所选支） |
| `test_macos_proxy_profile_shape` | `_macos_profile` 拒绝时网络拒绝行恰一行且在放行环通行之后语义（放行行在拒绝行之后）；端口字面量出现在放行行；域名不在 profile 文本；`deny_network=False` 零网络行不变 |
| `test_win32_and_danger_proxy_refused` | win32 与 freebsd 的 `proxy` 带端口仍抛不可用且文案为既有平台文案；`danger-full-access` 加 `proxy` 抛纵深层级文案 |
| `test_managed_network_passthrough_proxy` | `_managed_command_network` 对 `proxy` 精确返回 `proxy`、对域名形与缺失属性塌 `inherit`（沿用旧口径）；`_managed_proxy_port` 从会话环境字典解析出端口、缺键返回 `None`；经 `_managed_command_environ` 组装的环境含代理六键 |
| `test_extension_proxy_failure_fails_closed` | 构造 `CredentialBrokerExtension(SimpleNamespace(...), None, egress_enforce=True)`（扩展 `__init__` 只存字段，不需真宿主）；打桩 `EgressProxy.start` 抛 `OSError` 后调 `_start_command_proxy(policy)` 得 `("deny", {})` 且 `_egress_proxy is None`；不打桩再调一次得 `("proxy", overlay)`，`overlay` 含六键，随后 `await ext.close()` 收尾 |
| `test_active_command_overlay_reflects_running_proxy` | 同上构造先起代理成功：`active_command_overlay()` 返回 `("proxy", overlay)` 且端口与 `ext._egress_proxy.port` 一致；`await ext.close()` 后再调返回 `("deny", {})` |
| `test_merge_proxy_sticky_and_deny_wins` | 以 `LocalTurnExecutor.__new__(LocalTurnExecutor)` 绕过构造，设 `actor=SimpleNamespace(extensions=[...], redactor=None)`、`_base_tools=[]`、`_base_system_prompt=""`、`_dynamic_resolver/_dynamic_hook` 为带 `set` 空方法的假对象，`bundle=SimpleNamespace(tools=[], system_prompt="", session=SimpleNamespace())`；假扩展的 `before_turn` 分别返回 `proxy` 贡献与另一组合：场景一两贡献均 `proxy` 时合并结果 `proxy` 且会话环境含代理键；场景二一贡献 `deny` 一贡献 `proxy` 时合并结果 `deny` |
| `test_member_overlay_helper_rules` | 直调 `threads._member_command_overlay`：策略空名单时返回 `("inherit", {})`；策略非空名单加假扩展（其 `active_command_overlay` 返回运行中元组）时透传该元组；同策略加 `extension=None` 时返回 `("deny", {})` |

- 旧文件改版（`tests/ed037_command_egress.check.py`，六个函数名保留）：`test_command_network_is_only_deny_or_inherit` 改为断言策略只返回 `proxy`/`inherit` 且 `seen == {"proxy", "inherit"}`，用例表中非空名单期望值由 `deny` 改 `proxy`；`test_linux_plan_cuts_whole_net_and_omits_domain` 保留（沙箱层 `deny` 模式继续存在，钉死不变）；`test_macos_profile_denies_all_remote_ip_without_domain` 保留；`test_domain_shaped_modes_and_unsupported_hosts_refuse` 中模式拒绝一组保留，`danger-full-access` 一组期望文案不变、平台拒绝一组加 `proxy` 用例；`test_managed_command_network_keeps_only_exact_deny` 改名为保留原名但期望更新——为免改名争议，函数名保留原名，内部对 `managed_command_network="proxy"` 新增返回 `proxy` 的断言，域名形塌 `inherit` 的断言保留；`test_command_sandbox_source_has_no_domain_firewall` 保留（`command_sandbox.py` 源码禁词不变）。
- 断言不符时停工回报。禁止为了变绿去改：放宽 `check` 的匹配语义、给 `_managed_command_network` 加域名解析、把 `proxy` 塌成 `inherit` 的兜底、把 win32 改成放行。禁止把文件改名为 `test_*.py`，禁止改 `pyproject.toml` 的 `python_files`。

### 5.7 威胁模型口吻（条件改动）

- 位置：`docs/managed-agents/threat-model.md` 第 49 行（控制措施里「bash 在这种环境下直接断网」一句）与第 53 行（残余风险）。
- 改之后（仅当对应平台冒烟通过）：第 49 行改为「bash 在这种环境下经本地过滤代理按名单放行：名单内可达、名单外被拒并留下 `egress_blocked`」；第 53 行残余风险改为「bash 经代理只按主机决策，端口不限、隧道不透明；macOS 与 Linux 的沙箱网络隔离仍需目标机实测留痕，单测只钉计划文本与代理决策」。任一平台冒烟未过，该平台在两句里写明「未验证，不承诺」；win32 写明拒起。禁止在冒烟证据齐备前删除「需要目标机实测」的限定。
   190|
## 6. FR / NFR / AC

- **FR-1**：WHEN 策略强制执行且名单非空，THEN `command_network()` 返回 `proxy`；名单为空或不强制时返回 `inherit`；策略层永不返回 `deny`。
  - AC-1.1：`tests/ed037_command_egress.check.py::test_command_network_is_only_deny_or_inherit`（改版后）用例表逐行断言，末尾断言返回值集合等于 `{"proxy", "inherit"}`。
- **FR-2**：WHEN 客户端经代理对名单内主机发 `CONNECT`，THEN 代理回隧道成功并透明转发字节；WHEN 对名单外主机发 `CONNECT`，THEN 回 403 与 `check` 理由原句、连接在解析与连上游之前被关闭，且理由进入 `blocked` 供既有钩子写 `session.error`（探针见证为同形状的 `blocked` 元组，本条不新测事件写出，事件链由 ED-038 已钉的钩子负责）。
  - AC-2.1：`tests/ed037_domain_egress.check.py::test_proxy_connect_listed_loopback_tunnels` 用环回假上游断言 200 与双向回声、`blocked` 不新增。
  - AC-2.2：`test_proxy_connect_denied_domain_never_resolves` 断言 403 状态行与正文全文、`getaddrinfo` 零调用、`blocked` 新增元组等于 `[("denied.example", "egress blocked: denied.example is not in the allow list")]`（在既有元组之后追加）。
- **FR-3**：WHEN 客户端经代理发名单内主机的 HTTP 绝对 URI 请求，THEN 代理改写为来源表单转发并原样回传响应；WHEN 主机在名单外，THEN 与 CONNECT 同判（403 加理由正文、永不解析）；WHEN 请求是来源表单或分块体，THEN 分别回 400、501。
  - AC-3.1：`test_proxy_absolute_uri_listed_loopback_forwards` 断言假上游收到的请求行等于 `GET /x?q=1 HTTP/1.1` 且正文回传一致。
  - AC-3.2：`test_proxy_absolute_uri_denied_host_403` 与 `test_proxy_missing_host_and_origin_form_rejected` 断言 403/400/501 与 missing host 正文。
- **FR-4**：WHEN 回合要求 `proxy` 且代理启动成功，THEN 命令环境含六个代理键且值格式钉死；WHEN 代理启动失败，THEN 贡献模式降级 `deny` 且不含代理键（失败关闭）。
  - AC-4.1：`test_proxy_env_overlay_shape` 逐键断言六键值；`test_extension_proxy_failure_fails_closed` 用打桩启动失败断言 `_start_command_proxy` 返回 `("deny", {})` 且无运行代理，并断言不打桩时返回 `("proxy", overlay)`。
- **FR-5**：WHEN 以 `network="proxy"` 建 Linux 计划且给了端口，THEN argv 含 `--unshare-net`、名单域名不出现在 argv 与 `plan.env` 任意值中（代理键只含环回地址）、`backend` 为 `linux-bubblewrap`；不给端口抛 `CommandSandboxUnavailable` 且文案为第 4 节新字符串。
  - AC-5.1：`test_linux_proxy_plan_loopback_only_and_domain_absent` 按 5.6 表断言，并以 5.1 的 G-LIN-1 结论在注释写明选定形状（A1 时断言无整形前缀，A2 时断言含整形前缀）。
- **FR-6**：WHEN 以 `network="proxy"` 建 macOS 计划，THEN profile 的网络拒绝行恰一行、放行行在其后且含所选端口字面量、域名不在文本中；`inherit` 的 profile 保持零网络行。
  - AC-6.1：`test_macos_proxy_profile_shape` 按 5.6 表断言（用 `_macos_profile` 直调，与旧测试手法一致）。
- **FR-7**：WHEN 在 win32、freebsd 或 `danger-full-access` 下请求 `proxy`，THEN 一律拒绝且文案为既有两条之一，不降级 `inherit`。
  - AC-7.1：`test_win32_and_danger_proxy_refused` 逐平台断言异常类型与文案。
- **FR-8**：WHEN 会话属性为 `proxy`，THEN 命令侧精确识别 `proxy` 并把环境里的端口传进沙箱计划；WHEN 属性缺失或为域名形字符串，THEN 塌回 `inherit`（与现行 `deny` 的可信属性口径一致，见第 4 节残余的对应说明，此处不扩大承诺）。
  - AC-8.1：`test_managed_network_passthrough_proxy` 用 `SimpleNamespace` 会话断言三函数行为。
- **FR-9**：WHEN 贡献模式为 `proxy`，THEN 合并后模式为 `proxy` 且代理六键在会话环境中；WHEN 任一贡献为 `deny`，THEN 合并结果为 `deny`；成员线程在无运行中代理时写入 `deny` 而非 `proxy`。
  - AC-9.1：`test_merge_proxy_sticky_and_deny_wins` 按 5.6 表的构造配方直测 `LocalTurnExecutor._before_turn` 的两场景（合并结果与会话属性）；`test_active_command_overlay_reflects_running_proxy` 断言运行中与关闭后两种交接返回值；成员辅助函数 `_member_command_overlay` 由 `test_active_command_overlay_reflects_running_proxy` 之后的同文件用例 `test_member_overlay_helper_rules` 钉死三分支（策略非 `proxy` 原样、运行中透传、扩展为空降 `deny`），假扩展用带 `active_command_overlay` 方法的简单对象，策略用既有 `SessionEgressPolicy` 直构。若合并方法签名在实施时已变导致构造配方失效，停工回报配方缺口，不删本条。
- **NFR-1**：全程离线。代理测试只绑 `127.0.0.1` 环回与环回假上游；域名用例只走拒绝分支（命名解析零调用已在 FR-2 钉死）；不执行真实沙箱进程（G-LIN-1/G-MAC-1 的手工冒烟是实施期独立证据，不进 pytest）。
  - AC-NFR1.1：在 02-sandbox 根执行 `rg -n "pytest.skip|xfail|create_ma_app" tests/ed037_domain_egress.check.py tests/ed037_command_egress.check.py` 退出码为 1；完成判定输出不含 `skipped`。
- **NFR-2**：只用标准库，不新增依赖；沙箱源码禁词不回潮。
  - AC-NFR2.1：`rg -n "allow_domains|host_matches|egress_allow_domains|is not in the allow list" agenticx/runtime/command_sandbox.py` 退出码为 1；`git diff --stat` 无 `pyproject.toml`。
  - AC-NFR2.2（`EGRESS_PROXY_REUSE` 探针）：`rg -n "is not in the allow list" agenticx/runtime/egress_proxy.py` 退出码为 1（理由只能来自 `check`，代理不得自拼）。
- **NFR-3**：差异只允许第 9 节所列文件；既有 `web_fetch`/MCP 名单行为与空名单语义不变。
  - AC-NFR3.1：在 02-sandbox 执行 `git diff --name-only` 与 `git status --short`，产品改动子集于第 9 节清单。

## 7. 测试命令

运行前准备：在 02-sandbox 仓库根目录执行。需要能导入该仓库的 Python 3.12 以及 pytest、本机环回监听可用（代理与假上游都只绑 `127.0.0.1` 端口 0）。不需要外网、DNS（域名拒绝用例以打桩断言零解析）、模型凭据、Docker、bwrap 或 sandbox-exec 实装（计划文本测试打桩 `which`，与旧文件同手法）。另需 G-LIN-1/G-MAC-1 的目标机手工冒烟证据（第 5.1 节），那是实施前置门，不在本节命令里。

```bash
python3.12 -m pytest tests/ed037_domain_egress.check.py tests/ed037_command_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib
   200|rg -n "pytest.skip|xfail|create_ma_app" tests/ed037_domain_egress.check.py tests/ed037_command_egress.check.py
rg -n "allow_domains|host_matches|egress_allow_domains|is not in the allow list" agenticx/runtime/command_sandbox.py agenticx/runtime/egress_proxy.py
```

第一条期望退出码 0，输出含 `21 passed`（新文件 15 个函数加旧文件 6 个函数，含改版保留名，实施不得增删应数测试函数；增删须先改本节期望数并说明），不含 `skipped`。第二条期望退出码 1。第三条期望退出码 1（注：第三条含代理模块自拼理由探针，`command_sandbox.py` 的 `allow_domains` 等禁词与代理模块的理由字面量一并核查）。

### 7.1 完成判定

- 判定命令：`python3.12 -m pytest tests/ed037_domain_egress.check.py tests/ed037_command_egress.check.py -q --no-cov -p no:cacheprovider --import-mode=importlib`
- 说明：在 02-sandbox 仓库根目录执行。退出码为 0、输出为 `21 passed` 且无跳过，表示离线钉死成立，C-01 的 `reason` 第一段记 `offline_pin=passed`。同一份 `reason` 的后两段必须仍是 `target_capture=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单行可划（划行条件见第 4 节）；收集到的用例数不是 21，或输出含 `skipped`，记 `offline_pin=blocked`。断言不符记 `offline_pin=failed`，同时 `status=failed`，并按 5.6 节停工。验收人运行的就是这一条命令。另附非判定探针（不计入完成判定，但实施记录须附结果）：第 7 节第二、三条检索命令，以及 5.1 两道冒烟的证据摘要（无证据时本条只能标到离线通过）。

## 8. 回滚方式

无配置开关。回退办法顺序钉死：先把 `SessionEgressPolicy.command_network` 的非空返回改回 `deny`（一行恢复整网切断，`proxy` 模式与代理模块无人调用），再按提交范围撤销本条其余改动。无数据迁移、无持久化状态（代理是回合内进程，环境键只活在回合内）。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。冒烟证据（手工输出摘要）随实施记录保留，不随回退删除。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 02-sandbox，路径相对该仓库根：

```text
agenticx/runtime/egress_proxy.py
agenticx/runtime/command_sandbox.py
agenticx/managed/egress_policy.py
agenticx/managed/extensions.py
agenticx/managed/credential_extension.py
agenticx/managed/host/actor.py
agenticx/managed/host/threads.py
agenticx/cli/agent_tools.py
docs/managed-agents/threat-model.md
tests/ed037_domain_egress.check.py
tests/ed037_command_egress.check.py
```

- 不得碰的文件或函数：`agenticx/managed/egress_policy.py` 的 `check`、`rewrite_url`、`headers_for`、`substitute_arguments`、`to_guard`、`drain_blocked` 与 `command_env` 的占位逻辑；`agenticx/runtime/session_boundary.py` 的 `EgressGuard`、`egress_denial`、`configured_egress_allowlist`；`agenticx/cli/agent_tools.py` 的 `_fetch_http_bytes`、`_tool_web_fetch` 与既有确认门逻辑；`agenticx/managed/mcp_session.py`；`agenticx/managed/protocol.py` 与 `agenticx/managed/host/tasks.py`（`command_network` 字符串透传已够用）；`agenticx/managed/credentials.py`；`agenticx/project_state/verify.py`；`tests/managed/test_egress_policy.py`；`tests/test_agent_tools_egress_guard.py`；`tests/ed038_file_egress.check.py` 与其余 `ed0*.check.py`；`pyproject.toml`。
- `agenticx/cli/agent_tools.py` 只许动 `_managed_command_network`、`_apply_command_sandbox` 的受限判断与计划调用三处及新增 `_managed_proxy_port`；`agenticx/managed/host/actor.py` 只许动合并循环与会话写入段；`agenticx/managed/host/threads.py` 只许动成员策略交接段（子代理回报若未被点名要求，不授权）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 决策记录（ED-037 跟进，协调方 2026-12-16 确认）

- 方案 A（本地过滤代理 + 环境注入 + 环回隔离）批准；win32 名单非空拒起作为本条例外接受；端口不限残余接受并披露，不做端口级名单。
- G-MAC-1 已在本机以 localhost 拼写实测通过（拒绝行后追加环回端口放行）；G-LIN-1 本机无 bwrap 未跑，A1 假设落地、目标机验完翻布尔。
- 启动失败恒降级 deny，永不塌回 inherit；_managed_command_network 精确放行 proxy 字面量。
