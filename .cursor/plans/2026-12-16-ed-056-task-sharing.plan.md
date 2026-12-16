# ED-056 任务分享与多人共建

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划树 `07-integration` 分支 `integration/enterprise-delivery`，源码考证树 `04-portal` 分支 `feat/ed-portal`（起草前已执行 `git merge --ff-only integration/enterprise-delivery` 快进成功），两边提交都是 `fc0c294876d8b76287282850f5bb0a47a501c0b1`，2026-12-16。运行时面另只读核对 `07-integration` 同一提交的 `agenticx/runtime/` 文件，未改动。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本文件只起草，不激活；实施树是 `04-portal`，不是规划树。

---

## 1. Goal

把清单第 56 项「任务分享与多人共建」在本仓库的真实落点定死在门户协作空间面（项目/房间成员制），用一条不连真实库、不启服务、不联网的合成测试钉死已有机器能证明的三件事——两名项目成员在同一主房间交替发消息推进同一任务面且互相读回同一有序历史、非成员读/发被拒、项目级加成员只有所有者/管理员可为——并把机器里不存在的三件（任务级指派与状态模型、共建在场/轮次与共同编辑语义、真实双账号现场共推）如实记为 blocked，不发明共编系统。清单原文「任务分享与多人共建」保持黄色，本条离线通过也不能把它划掉（见第 4 节）。

## 2. 根因与证据

对应主规划 G-03（ED-056 在主规划第 8 节 W2 的 WT04 队列 `026、053–056、073–074、080` 内）。本条先解决映射，再谈机器，因为三份材料对「56」指向的面不一致，按证据强度排序如下。

### 2.1 映射裁决：本条绑定面 (1) 门户协作项目空间/房间

- 清单侧输入（起草任务给出，仓库内无清单原件可复核，见第 10 节 D4）：序号 56，原文「任务分享与多人共建」，等级建议完成，表内模块为「底层框架｜沙箱与安全」下的工作空间区。
- `../wave0/02.md` 第 1 行范围是 ED-031~049 与 ED-103，全文没有 ED-056 行；`../wave0/02-review.md` 通篇未点名 056。沙箱线（WT02）没有这一行，说明 056 的主责面不是任务环境/沙箱实例/出网策略——若清单本意是沙箱会话级共享，波次考证时最应在 02 线落行。
- `../wave0/04.md` 第 7 行是全仓唯一一条 ED-056 映射：`createProject`（`collab-room/index.ts:132`）、`addProjectMember`（同文件 154 行）、桌面创建项目带 `member_user_ids`（`desktop/projects/route.ts:92`），判级 A已有待验，验收句为「创建者邀请成员入项目房间、多人交替发消息且 Worker 领取任务回写引用；非成员读/发应被拒」。
- `../wave0/04-review.md` 第 9 行对 053–056 给出优先口径（其第 1 行声明复核修正优先于原表）：「056 需两名成员实际查看和共同推进同一个任务，单有房间消息不足」。这句比 04.md 原验收句更严：交替发消息只是必要条件，不是共建的充分证明。本条按复核口径执行，离线层只钉到存储语义层，现场共推记 blocked（见第 5.3 节）。
- `../wave0/07.md` 第 35 行用例反查把 TC-07 组成 `021 053 054 055 056`，与 04 线空间五条同组，侧面印证 056 属空间协作簇而非沙箱簇。
- 主规划第 8 节 W2 队列把 056 放在 WT04（门户）组内（`026、053–056、073–074、080`），第 4 节分层职责定 WT04 负责「网页及手机网页、会话外壳」，WT02 负责「任务环境及策略产品验收」。归属与 04.md 一致。
- 清单模块标签的「工作空间区」与门户项目空间读法相容；「底层框架｜沙箱与安全」前缀更像清单的归档分类而非验收面定义。ED-055 是现成先例：04.md 曾把 055 映射为门户会话改名/软删/恢复，与清单原文和 04-review 口径冲突，最后按清单原文+复核口径改绑桌面 taskspace（见 `2026-12-16-ed-055-workspace-lifecycle.plan.md` 第 2 节）。先例说明：波次原表与清单字面冲突时以复核口径为准，而本条复核口径与清单字面（任务分享、多人共建）在门户空间面上是相容的，不构成冲突。

据此裁决：**清单 56 的主张最可信地绑定面 (1) 门户协作项目空间/房间成员制共建**。改绑条件见第 10 节 D1——须清单侧给出与上述证据相悖的验收句原件，本条不预埋面 (2)/(3) 的实现。

### 2.2 三个候选面逐一核对（本条只向面 (1) 的离线层负责）

| 候选面 | 是什么 | 已有机器 | 与「多人共建」的距离 | 本条处置 |
| --- | --- | --- | --- | --- |
| (1) 门户协作项目空间/房间 + Worker 任务 | 同租户多名人类成员在项目主房间/子房间/直聊房里以消息推进任务，智能体回复与桌面 Worker 任务回写同一房间 | 项目建/列/取/加成员、房间建/加人/加智能体/移除/离开、消息序号与幂等、子房与合并回流、SSE 事件流、Worker 领取/完成/失败租约 | 存储与路由层已能表达「两成员同房交替推进」；但无任务级指派/状态模型、无在场/轮次、无共同编辑、真人双账号现场未验 | **本条主面**。离线钉存储层三件事（见第 6 节 FR-1~FR-3），其余 blocked |
| (2) 运行时/桌面分身委派与子智能体任务同步 | 单机单用户内 Meta 把任务委派给分身真实会话，同步任务空间与上下文文件（ED-054 已合入并补提示注入） | `delegate_to_avatar` 克隆父任务空间、合并上下文文件、继承沙箱策略（`meta_tools.py` 2101–2129）；委派提示已注入任务空间/正文/主体记忆（同文件 2213–2265，ED-054 合入）；子智能体隔离会话拷键名与父摘要 + 同步任务空间路径（`team_manager.py` 337–366、483–500） | 这是「一个用户、多个智能体身份」在同一台机器内的任务转交，没有第二个用户身份、没有跨用户权限判定。把它叫多人共建会把单用户委派冒充多用户协作 | 只读引用为相邻面。**不认领**：面 (2) 的证据不得为面 (1) 凑数，本条不碰运行时文件 |
| (3) ED-021 冻结会话分享 | 所有者把门户会话在分享时刻冻结副本（可见正文+产物版本钉子）授给同租户指定成员只读查看，可撤销 | 已集成：`sharing.ts`/`sharing.test.ts` 在门户树存在，集成提交 `afa36edfc`（invited conversation sharing）+ `da83e31c7`（三表迁移）均已合入 | 冻结分享是单向只读观看，设计上明确不授予回复/编辑/再授权（ED-021 计划第 3 节 Out of scope）。与「共同推进」正相反 | **不重新认领**。本条 prohibition list 明文禁碰 `sharing.ts` 面；ED-021 已交付事实只在第 2.3 节登记 |

```mermaid
flowchart LR
  proj["createProject 建项目+主房间"] --> members["addProjectMember<br/>owner/admin 门"]
  members --> room["主房间消息<br/>seq 递增 + clientMsgId 幂等"]
  room -->|"@智能体触发"| agent["agent-reply 最近30条"]
  agent -->|"桌面工人"| worker["Worker claim/complete<br/>单领取租约"]
  worker --> room
  room -.->|"无在场/轮次/共编"| missing["在场·轮次·任务指派：不存在"]
  deleg["运行时委派同步 (面2)"] -.->|"单机单用户，不认领"| room
  frozen["ED-021 冻结分享 (面3)"] -.->|"只读冻结，已集成，不重认领"| room
```

### 2.3 面 (1) 现状证据（考证于 04-portal，提交 `fc0c29487`）

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 项目四动作齐备：建、列、取（含房间列表）、加成员；项目自带主房间、所有者、成员数与三组能力清单设置 | `enterprise/apps/web-portal/src/lib/collab-room/index.ts` 的 `createProject`/`listProjects`/`getProject`/`addProjectMember`；类型 `CollabProject`/`CollabProjectSettings`/`CollabRoomRole`（`owner`/`admin`/`member`） | index.ts 132、146、150、154；types.ts 8、12–16、18–32 |
| 房间面齐备：建房、房间详情、成员列表、加人类成员、加智能体成员、移除成员、离开房间、列消息、发消息、子房、直聊房、合并回流与合并批准 | 同文件 `createRoom`/`getRoom`/`listMembers`/`addHumanMember`/`addAgentMember`/`removeMember`/`leaveRoom`/`listMessages`/`appendMessage`/`createSubRoom`/`openDirectRoom`/`mergeBack`/`approveMerge` | index.ts 60–209 |
| 成员门唯一实现：房间存在且同租户才继续；调用者是活跃人类成员（`left_at is null`）才放行，否则 Forbidden；跨租户按 NotFound 不泄露存在性。注释明示与「离开只写 left_at」配套 | `lib/collab-room/sql-store.ts` 私有方法 `requireActiveMember` | 238–266 |
| 读/发都过成员门：列表、详情、消息读、消息写均先 `requireActiveMember`；发消息在事务内取 `max(seq)+1`，空内容拒绝、`clientMsgId` 超 64 拒绝、同房同 `clientMsgId` 返回原消息、唯一冲突重试 | 同文件 `listRooms`/`getRoom`/`listMessages`/`appendMessage`/`findMessageByClientMsgId` | 578–640（重试段在内） |
| 项目级加成员有角色门：调用者须主房间所有者或管理员，否则 Forbidden（文案 `owner or admin required`） | 同文件 `addProjectMember` | 1173–1186 |
| 房间级加人与移除**只有成员门、没有角色门**：`addHumanMember` 只要求调用者是活跃成员（任意成员可加人，含目标须同租户既有用户、重复加活跃成员幂等、离开后重加复活并更新角色）；`removeMember` 只要求调用者是活跃成员、无角色与「能否移除所有者」判定，移除只写 `left_at` 不删行 | 同文件 `addHumanMember`、`removeMember`、`leaveRoom` | 356–445；513–542 |
| 桌面入口可建带成员项目：`POST /api/desktop/projects` 读 `member_user_ids`（逐项校验 user_id 形状与显示名）后建项目并记审计 `project.create`；门户项目路由只有 GET，桌面详情 GET、加成员 POST、直聊 POST | `src/app/api/desktop/projects/route.ts` 的 `POST`/`readMembers`；`src/app/api/projects/route.ts` 与 `[projectId]/route.ts` 均仅 GET | route.ts 38–110 |
| 智能体回复链读最近 30 条：云端、桌面工人、Meta 三路均 `listMessages(limit:30)` 后截尾拼提示；`@` 触发分发到云端回复或桌面 Worker 入队，结果以系统消息回写同房（`appendAgentMessageAsSystem` 不要求调用者是成员、只按租户+房间写） | `lib/collab-room/agent-reply.ts` 的三路构建与 `dispatchAgentMention`；`meta-reply.ts` 同面；`sql-store.ts` 的 `appendAgentMessageAsSystem` | agent-reply.ts 79、99、127、233、331–345；meta-reply.ts 146 |
| Worker 任务是智能体任务、不是人类任务：任务带 `tenantId/agentId/roomId/triggerMessageId/requestedBy`，状态 `queued/claimed/completed/failed/expired`；领取用 `FOR UPDATE SKIP LOCKED` 单赢家 + 10 分钟租约；完成/失败须同一用户同一设备，异设备 Conflict；租约过期重排、第三次过期失败、排队超 24h 过期 | `lib/worker-tasks/types.ts` 的 `AgentTask`/`AgentTaskStatus`；`lib/worker-tasks/sql-store.ts` 的 `enqueueAgentTask`/`claimNextTask`/`completeTask`/`failTask` 与 `LEASE_MS` | types.ts 17–36；sql-store.ts 12、110、298–419 |
| 实时面只有游标与消息帧：SSE 事件四类 `room_cursor`/`room_message`/`room_ping`/`room_closed`，无在场名单、输入中、轮次或锁定帧 | `lib/collab-room/events.ts` 类型 `CollabRoomEvent` 与 `formatCollabRoomEventSse` | 全文 1–12 |
| 既有测试已钉的面（本条只引用、不重测）：存储层 24 条含房间成员门、跨租户不可见、消息序号与幂等、项目建主房与三组设置回读、成员可见性、子房成员校验、直聊幂等、合并两种模式；Worker 6 条含最老先领、双并发单赢家、异设备完成拒绝、租约重排与第三次过期、排队过期、PG skip-locked 语句；路由层有子房/合并的 401 与成功路径 | `lib/collab-room/sql-store.test.ts`（`SqlCollabRoomStore` 与 `project collaboration store` 两块）；`lib/worker-tasks/__tests__/sql-store.test.ts`；`src/app/api/desktop/rooms/__tests__/project-collab.test.ts` | sql-store.test.ts 95–851；worker 测试 283–392；project-collab 78–156 |
| 既有测试**没有**钉的面（本条补）：两名成员在同一主房间交替发消息并互相读回同一有序历史（现仅单用户发消息与幂等、仅邀请成员读回设置）；非成员对主房间的读/发拒绝（现仅房间级与项目可见性，项目主房面未串）；项目级加成员角色门（纯成员被拒、所有者可加，现路由测试只 mock 存储、无存储层角色断言）；成员间以相同 `clientMsgId` 重试跨发送者返回原消息（现幂等用例为同一发送者） | 上列三文件全量检索（`addProjectMember` 在存储测试零命中；双成员交替追加零命中） | 见左列 |
| 面 (2) 相邻证据（只读核对，不认领）：委派克隆父任务空间并追加分身工作目录、合并父上下文文件、输入附绝对路径提示；ED-054 合入后提示另注入任务空间块、上下文正文块与主体记忆召回；子智能体隔离会话拷父上下文文件字典与任务空间路径、提示为键名+父摘要+任务空间块。所有同步都发生在单机同一用户上下文内，无第二个用户身份参数 | `agenticx/runtime/meta_tools.py` 的 `_clone_taskspaces`/`_run_delegation_in_avatar_session`；`agenticx/runtime/team_manager.py` 的 `_build_isolated_session`/`_build_subagent_system_prompt`（07-integration 同提交只读） | meta_tools.py 113–126、2101–2129、2213–2265；team_manager.py 337–366、483–500 |
| 面 (3) 已集成登记：冻结分享实现与测试在树、集成与三表迁移提交已入历史；其契约是所有者→同租户指定成员的只读冻结快照 + 产物版本钉子，后续更新须重新分享 | `enterprise/apps/web-portal/src/lib/chat-history/sharing.ts` 与 `sharing.test.ts`；git 历史 `afa36edfc`、`da83e31c7`；契约见 `2026-12-15-ed-021-session-artifact-sharing.plan.md` 第 4 节 | 见左列 |

结论（逐项判）：

- 已成立且可离线钉：项目主房多人成员制（建项目带成员、列/取按成员可见）、同房消息有序追加与幂等、非成员拒读拒发、项目加成员 owner/admin 门、Worker 单设备领取租约（既有测试）。
- 缺失且本条不发明：任务级指派/状态模型（人类任务无 assignee/status，任务只是房间消息）、在场/输入中/轮次交替规则、共同编辑同一产出物的锁与冲突语义、成员级查看/编辑/执行三档权限（现只有成员有无 + 项目加成员一处角色门，房间加人/移除无角色门）。
- 现场缺口：04-review 要求的「两名成员实际查看和共同推进同一个任务」在真人双账号 + 真实智能体/Worker 回写链上未验；本条离线层用内存假客户端以两个合成用户上下文模拟存储语义，只证明到存储层，不冒充现场。

## 3. In scope / Out of scope

### In scope

- 在 04-portal 的 `enterprise/apps/web-portal/src/lib/collab-room/sql-store.test.ts` 的 `project collaboration store` 描述块内新增 4 条离线合成用例（见 5.1）：双成员交替推进同主房、非成员拒读拒发、项目加成员角色门、跨成员相同 `clientMsgId` 幂等返回原消息。构造复用既有内存假客户端与 `setupProject` 双成员夹具（所有者 USER + 受邀 OTHER），期望全部独立字面量。
- 为角色门成功路径补假客户端的 `users` 表谓词（同租户按 id 命中合成用户行），仅限测试文件内，照既有假客户端按参数过滤行数据的写法，不按测试标识硬编码返回值（见 5.1）。
- 交付记录分段记账：存储层共推段离线通过记 `passed`，现场双人共推段保持 `blocked`，`sheet` 保持 `yellow`（见第 4 节）。

### Out of scope

- 在场（presence/typing）、轮次交替、共同编辑、编辑锁、冲突合并的任何新建系统；前端房间视图与 SSE 帧的任何改动。
- 任务级模型新建：不给房间消息加指派人/状态，不建人类任务表，不改 Worker 任务的领取、租约与设备绑定语义。
- 房间级 `addHumanMember`/`removeMember` 的角色门收紧（任意成员可加人/可移除的现状只登记、不在本条改语义；收紧与否见第 10 节 D2）。
- 路由层与存储层生产代码的任何修改，包括项目设置消费面（ED-053 待决面）、上下文/记忆继承（ED-054 两份计划各归其条）、空间改名删除（ED-055）、工作空间列表隔离键（ED-080）。本条不读、不改、不以其证据凑数。
- 面 (2) 运行时/桌面委派与子智能体同步的任何改动或认领；面 (3) ED-021 冻结分享的任何复用、扩展或重新认领（已集成，只引用其已交付事实）。
- 真实数据库、真实企业账号、真实智能体服务、目标机留痕。离线替身只验存储函数语义，不冒充双人现场实测。
- 主规划第 3.2 节：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 不写 C-01 的 `result.json` 文件本身，不激活本计划，不提交。

## 4. 契约引用

本条只实现 C-01 的记账口径。C-02、C-03 不在本条：没有跨端联验任务，也没有目标环境样本。现场双人共推（见 5.3）完成前不产出 `task.json`，更不得以离线结果填充终态。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-056`。`plan` 为 `2026-12-16-ed-056-task-sharing`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「任务分享与多人共建」整行，不是离线命令本身。本条整行保持 `blocked`。第 7.1 节命令退出码为 0、`project collaboration store` 块含新增 4 条用例且无跳过、第 9 节以外没有生产改动时，也不得把 `status` 写成 `passed`，因为 04-review 要求的现场双人共推未验、且在场/任务模型两件缺失。解释器、vitest 或收集失败同样是 `blocked`。断言不符是 `failed`。
- `reason` 固定三段，分号连接，顺序不变：`room_coadvance=passed|failed|blocked`；`live_two_user_task=blocked`（本条永远是这个值）；`sheet=yellow`（本条永远是这个值）。第一段只允许在第 7.1 节退出码为 0 且 4 条新增用例通过时写 `passed`。谁把 `status` 写成 `passed`，或把 `sheet` 写成已划掉，这条记录就不合格。

清单项不能由本条离线测试划掉，原因有四条：

1. 04-review 第 9 行要求两名成员**实际**查看和共同推进同一个任务。内存假客户端以两个合成用户上下文调用存储函数，证明的是存储语义，不是两名真人在各自账号里推进任务、也不是智能体/Worker 在同房回写被两人依次接续的端到端链。
2. 主规划第 3.2 节禁止以替身冒充实测。真人双账号、真实网关与桌面 Worker 的现场协议不在本条（见 5.3）。
3. 在场/轮次与任务级指派在现代码中不存在（第 2.3 节已核对）。「多人共建」若按字面要求共同编辑同一产出物或任务状态流转，本条离线绿证明不了它。
4. 清单模块标签与波次映射的裁决虽已在本条第 2.1 节定死，但清单侧验收句原件未回核（第 10 节 D4）。裁决被推翻时本条结论须重估，划线结论不得先行。

本条沿用的既有字符串，不新造同义名：

- 角色门文案：`owner or admin required`
- 成员门错误类：`CollabRoomForbiddenError`（默认文案 `not a room member`）；跨租户项目错误类：`CollabRoomNotFoundError`
- 合成标记：`ED056-A1`、`ED056-B1`、`ED056-A2`；幂等键：`ed056-a1`、`ed056-b1`、`ed056-a2`
- 合成用户：复用既有常量 `USER`（所有者）与 `OTHER`（受邀成员）；新增第三人常量在本测试文件内按既有 ULID 形状定义（如 `01USERCCCCCCCCCCCCCCCCCC`），不得与既有常量重名

## 5. 改动清单

### 5.1 存储层双人共推四条用例（补测试，预期零生产改动）

- 位置：`enterprise/apps/web-portal/src/lib/collab-room/sql-store.test.ts` 的 `project collaboration store` 描述块（既有 `setupProject` 已建所有者 USER + 受邀 OTHER 的项目与主房间，新用例复用它；既有 24 条用例逐字不动，只在块尾追加）。
- 改之前：双成员在同一项目主房交替发消息、非成员对主房拒读拒发、项目加成员角色门、跨成员幂等重试四件事没有用例；存储层测试对 `addProjectMember` 零命中。
- 改之后：追加以下 4 条（函数名与正文标记按此写，期望值独立字面量）。角色门成功路径需要假客户端补 `users` 谓词：`createMemoryClient` 的 respond 函数新增一支——SQL 含 `from users` 时按参数（租户、id）在本测试文件内维护的合成用户行数组中过滤命中返回一行（行含 `id`、`tenant_id`、`email`、`display_name`）；查无此人返回零行走既有「member is not in this tenant」路径。不得按用例名或标记字符串硬编码分支。

```ts
// ED-056: two members alternately advance the same project main room;
// both read back the same ordered history. Store semantics only.
it("two project members alternate messages in the main room and read one history", async () => {
  const { store, project } = await setupProject();
  const roomId = project.main_room_id;
  const ctxB = { tenantId: TENANT, userId: OTHER };

  const a1 = await store.appendMessage(ctx, roomId, {
    senderType: "human", senderId: USER, senderName: "Alice",
    content: "ED056-A1", clientMsgId: "ed056-a1",
  });
  const b1 = await store.appendMessage(ctxB, roomId, {
    senderType: "human", senderId: OTHER, senderName: "Bob",
    content: "ED056-B1", clientMsgId: "ed056-b1",
  });
  const a2 = await store.appendMessage(ctx, roomId, {
    senderType: "human", senderId: USER, senderName: "Alice",
    content: "ED056-A2", clientMsgId: "ed056-a2",
  });
  expect(a1.seq).toBeLessThan(b1.seq);
  expect(b1.seq).toBeLessThan(a2.seq);

  const seenByA = await store.listMessages(ctx, roomId);
  const seenByB = await store.listMessages(ctxB, roomId);
  expect(seenByB.map((m) => m.content)).toEqual(["ED056-A1", "ED056-B1", "ED056-A2"]);
  expect(seenByA.map((m) => m.id)).toEqual(seenByB.map((m) => m.id));
});

// ED-056: a same-tenant non-member is refused read and append on the main room.
it("non-member cannot read or append in the project main room", async () => {
  const { store, project } = await setupProject();
  const roomId = project.main_room_id;
  const ctxC = { tenantId: TENANT, userId: THIRD };

  await expect(store.listMessages(ctxC, roomId)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
  await expect(store.appendMessage(ctxC, roomId, {
    senderType: "human", senderId: THIRD, senderName: "Carol",
    content: "ED056-A1", clientMsgId: "ed056-c1",
  })).rejects.toBeInstanceOf(CollabRoomForbiddenError);
  await expect(store.getProject(ctxC, project.id)).rejects.toBeInstanceOf(CollabRoomForbiddenError);
});

// ED-056: project membership is managed by owner/admin only (store gate).
it("plain member cannot add a project member; owner can", async () => {
  const { store, project } = await setupProject();
  const ctxB = { tenantId: TENANT, userId: OTHER };

  await expect(store.addProjectMember(ctxB, project.id, {
    userId: THIRD, displayName: "Carol",
  })).rejects.toBeInstanceOf(CollabRoomForbiddenError);

  const added = await store.addProjectMember(ctx, project.id, {
    userId: THIRD, displayName: "Carol",
  });
  expect(added.member_id).toBe(THIRD);
  expect(added.room_role).toBe("member");
  const seen = await store.listMessages(
    { tenantId: TENANT, userId: THIRD }, project.main_room_id,
  );
  expect(seen).toEqual([]);
});

// ED-056: a retry carrying another member's clientMsgId returns the original.
it("member retry with the other member's clientMsgId returns the original message", async () => {
  const { store, project } = await setupProject();
  const roomId = project.main_room_id;
  const ctxB = { tenantId: TENANT, userId: OTHER };

  const a1 = await store.appendMessage(ctx, roomId, {
    senderType: "human", senderId: USER, senderName: "Alice",
    content: "ED056-A1", clientMsgId: "ed056-a1",
  });
  const retry = await store.appendMessage(ctxB, roomId, {
    senderType: "human", senderId: OTHER, senderName: "Bob",
    content: "ED056-B1", clientMsgId: "ed056-a1",
  });
  expect(retry.id).toBe(a1.id);
  expect(retry.seq).toBe(a1.seq);
  expect(retry.content).toBe("ED056-A1");
});
```

断言不符时停工并回报。禁止为了让断言变绿去改 `sql-store.ts`、`index.ts`、`types.ts`、`events.ts`、`agent-reply.ts`、`meta-reply.ts` 或任何路由。成员门拒绝断言的是错误类（Forbidden），不硬写文案相等；若实施时核实的实际拒绝形态与上不一致（如 `getProject` 对同租户非成员实际抛 NotFound 而非 Forbidden），停工回报并先更正本计划口径，不得改断言凑绿、不得改生产代码。

### 5.2 生产路径保持原样（零生产改动）

- 位置：不修改 `lib/collab-room/` 全部生产文件、`lib/worker-tasks/` 全部文件、项目/房间路由（含 `desktop/projects` 与 `desktop/rooms` 两组）、`lib/chat-history/sharing.ts` 面、`agenticx/runtime/meta_tools.py` 与 `team_manager.py`。
- 改之前：成员门、项目角色门、消息序号与幂等、Worker 单领取语义均已在生产路径工作；缺的是双成员串联用例与角色门存储层断言。
- 改之后：仍是这样。本条不增加任务模型、不加在场帧、不收紧房间级角色门、不动 SSE 形状。

### 5.3 blocked 面登记与现场协议（只登记，不造用例）

以下子声称在本条记 blocked，证据是第 2 节锚点，离线结论不得越级：

- 真实双账号现场共推：两名企业成员各自登录，在同一项目房间内先后查看、接续推进同一任务（含智能体 `dispatchAgentMention` 回写与桌面 Worker 领取回写被第二人继续接续的完整链）。现场协议（待决后执行）：所有者建项目并邀请第二成员 → 第一成员发任务消息并 @ 智能体/Worker 执行 → 第二成员在自己账号读到结果并追加推进消息 → 第三名非成员同路径被拒。证据须含参与者别名、房间 seq 序与回写引用，凭据只经运维侧提供不写仓库。
- 在场与轮次：`events.ts` 四帧之外无在场/输入中/轮次语义；谁先发言、能否同时执行无规则。本条不定义、不实现。
- 共同编辑：无共享产出物的并发编辑、锁或冲突处理；房间消息是唯一协作介质，最终编辑面归 ED-020、产物身份归 ED-082，本条不跨条借用。
- 并发执行权利：Worker 领取是设备级单赢家（既有 6 条 Worker 测试已钉，本条引用不重测）；两名成员同时发消息在真实库的序号原子性靠事务 `max(seq)+1` 与唯一冲突重试，内存假客户端串行执行证明不了真并发，记 blocked。
- 房间级角色门缺口：房间加人/移除只有成员门（第 2.3 节）。本条只钉项目级门；房间级收紧属语义变更，待第 10 节 D2 裁决后另立实施条。

## 6. FR / NFR / AC

- **FR-1**：WHEN 所有者（USER）与受邀成员（OTHER）在同一项目主房间交替追加三条消息（`ED056-A1`/`ED056-B1`/`ED056-A2`，各自独立 `clientMsgId`），THEN 三条消息的 `seq` 严格递增，两名成员各自 `listMessages` 读回同一有序历史（内容序列相等、id 序列相等）。
  - AC-1.1：`lib/collab-room/sql-store.test.ts::two project members alternate messages in the main room and read one history` 按 5.1 字面断言递增关系与两端读回序列；命令见第 7 节。
- **FR-2**：WHEN 同租户第三人（非项目成员）对该主房间调用 `listMessages`/`appendMessage`、对项目调用 `getProject`，THEN 三者均以 `CollabRoomForbiddenError` 拒绝，第三人的消息不进入房间历史。
  - AC-2.1：同文件 `non-member cannot read or append in the project main room` 断言三处错误类；以实施时核实的实际错误类为准，与 5.1 末段停工条款联动。
- **FR-3**：WHEN 项目普通成员（OTHER，角色 `member`）调用 `addProjectMember`，THEN 被拒（错误类 `CollabRoomForbiddenError`，生产门文案为 `owner or admin required`，断言只核错误类）；WHEN 所有者调用同一动作新增第三人，THEN 新增成员 `member_id` 等于第三人、`room_role` 为 `member`，且第三人随后能以自己上下文读取主房间（空历史不报错）。
  - AC-3.1：同文件 `plain member cannot add a project member; owner can` 断言拒绝侧与成功侧；成功侧依赖 5.1 所述假客户端 `users` 谓词扩支，该扩支必须按租户+id 参数过滤合成用户行。
- **FR-4**：WHEN 第二名成员以与第一名成员原消息相同的 `clientMsgId`（`ed056-a1`）再次追加（内容不同），THEN 返回行等于原行（`id` 与 `seq` 相同、内容仍为原消息 `ED056-A1`），房间内不新增第二条。
  - AC-4.1：同文件 `member retry with the other member's clientMsgId returns the original message` 断言三字段相等；既有同发送者幂等用例（`appendMessage with the same clientMsgId returns the original seq`）保持不动，本条只补跨发送者面。
- **FR-5**：WHEN 两名成员实际在各自企业账号内共同推进同一任务（含智能体/Worker 回写被第二人接续），THEN 全链成立（当前 blocked：无已核实端到端离线入口可测）。
  - AC-5.1：本项无离线通过用例。离线只许引用既有证据：Worker 单领取与设备绑定（`lib/worker-tasks/__tests__/sql-store.test.ts` 六条）、房间消息历史注入最近 30 条（`agent-reply.ts`/`meta-reply.ts` 锚点）。验收人按 5.3 现场协议取证前，本条记 blocked；禁止以 FR-1 的存储层交替绿或 ED-021 冻结分享绿冒充本项成立。
- **NFR-1**：全程离线合成。不连真实库、不启服务、不联网、不使用真实账号；两名成员只是同一内存假客户端上的两个合成用户上下文。
  - AC-NFR1.1：在 04-portal 的 `enterprise/apps/web-portal` 目录对新增用例代码检索 `fetch|http|createRoom|localhost` 无命中（新增代码段内），完成判定命令输出不含 `skipped`。
- **NFR-2**：差异只允许出现第 9 节那一个测试文件，只在 `project collaboration store` 块尾追加用例与假客户端 `users` 谓词扩支；既有 24 条用例与生产模块保持不动。
  - AC-NFR2.1：在 04-portal 执行 `git diff --name-only` 与 `git status --short`，由本条引入的产品改动只有 `enterprise/apps/web-portal/src/lib/collab-room/sql-store.test.ts`，没有依赖清单变更。

## 7. 测试命令

运行前准备：在 04-portal 的 `enterprise/` 目录执行，依赖已按门户现行规约安装（`enterprise/node_modules` 存在）。不需要网络、真实数据库、模型凭据或服务进程。不要在 07-integration 里创建测试文件。

```bash
pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/collab-room/sql-store.test.ts
pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/worker-tasks/__tests__/sql-store.test.ts
```

第一条是完成判定命令；第二条是 Worker 既有语义的回归参照（FR-5 引用面），期望同样退出码 0，但不进完成判定——它与本条新增代码无关，失败只说明相邻面漂移，须单独回报。

### 7.1 完成判定

- 判定命令：`pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/collab-room/sql-store.test.ts`
- 说明：在 04-portal 的 `enterprise/` 目录执行。退出码为 0 且输出无 `skipped`、含新增 4 条 ED-056 用例，表示离线钉子成立，C-01 的 `reason` 第一段记 `room_coadvance=passed`；同一份 `reason` 的后两段必须仍是 `live_two_user_task=blocked;sheet=yellow`，`status` 必须仍是 `blocked`。退出码 0 不表示清单项「任务分享与多人共建」可以划掉。用例总数以考证日该文件 24 条为基线，预期 28 条；基线在实施前已变化的，按「实施前计数 + 4」核对新增差值，不得减少。收集失败记 `room_coadvance=blocked`。断言不符记 `room_coadvance=failed`，同时 `status=failed`，并按 5.1 节停工，不改生产代码。验收人运行的就是这一条命令。

## 8. 回滚方式

删除 `sql-store.test.ts` 中本条新增的 4 条用例、第三人常量与假客户端 `users` 谓词扩支即回到本条实施前。本条预期没有生产代码、接口、配置键或数据变更。C-01 记录按提交保留：同 SHA 重测在原目录追加新记录文件，不覆盖既有文件。没有开关可关。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符。实施发生在 04-portal，路径相对该仓库根：

```text
enterprise/apps/web-portal/src/lib/collab-room/sql-store.test.ts
```

- 不得碰的文件或函数：`enterprise/apps/web-portal/src/lib/collab-room/` 全部生产文件（含 `sql-store.ts` 的 `requireActiveMember`、`appendMessage`、`addProjectMember`、`addHumanMember`、`removeMember`、`createProject`，`index.ts`、`types.ts`、`events.ts`、`agent-reply.ts`、`meta-reply.ts`）；`lib/worker-tasks/` 全部文件；`src/app/api/desktop/projects/`、`src/app/api/desktop/rooms/`、`src/app/api/projects/`、`src/app/api/rooms/` 全部路由与既有路由测试；`lib/chat-history/sharing.ts` 与 `sharing.test.ts`（ED-021 面）；`agenticx/runtime/meta_tools.py` 与 `agenticx/runtime/team_manager.py`（面 (2)）；既有 24 条存储用例的函数体；`package.json`/`pnpm-lock.yaml` 与任何依赖清单。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 开放决策

- D1（映射推翻条件）：本条按第 2.1 节绑定面 (1)。若清单侧验收句原件证明 56 指桌面同一机器多人共用任务空间/沙箱会话（面 (2)）或只读冻结分享（面 (3)），须先改本计划第 2.1 节裁决并换实施树，再谈代码；面 (3) 已有 ED-021 已集成结论，改绑面 (3) 等于声明 56 已由 021 覆盖，须主规划侧确认后另行收口。
- D2（房间级角色门）：房间加人/移除现为任意成员可为（第 2.3 节）。是否收紧到 owner/admin（与项目门一致）、移除所有者是否禁止、管理员能否移除所有者，三项待裁决；裁决前本条不改语义、不写收紧断言。
- D3（共建语义清单）：「多人共建」最终以哪组子声称验收——仅双人同房接续消息，还是须含任务指派/状态、 在场/轮次、共同编辑产出物？子声称未定前，5.3 的 blocked 面不预设要建哪件；定后按件单独立项。
- D4（清单原件回核）：起草时清单序号、原文与模块标签来自起草任务转述，仓库树内无清单原件（`research/enterprise-delivery/` 在考证树不存在）。激活前须以清单原件逐字回核序号 56 的原文、模块与等级；回核不符时先更新第 2.1 节再实施。
- D5（同号撞车提醒）：ED-054 存在两份计划（space-sharing 与 context-inheritance）并已在决策记录中分工。本条引用 054 时只指 context-inheritance 的运行时提示面与 space-sharing 的存储回读面，各归其条；本条结论不替 054 两面背书，也不被其绿反向证明。
