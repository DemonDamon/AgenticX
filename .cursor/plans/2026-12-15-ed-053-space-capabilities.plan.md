# ED-053 空间技能与连接器共享

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: Muse Ember 1.1
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 规划基线分支 `integration/enterprise-delivery`，提交 `f19428b28e9e7fb8e64e9edddb995f338dde2ba5`；源码考证于 04 树同一提交，2026-12-15。下文行号是考证时的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。

---

## 1. Goal

核对项目空间内技能与连接器共享的真实链路：空间设置如何绑定、成员如何可见、房间任务实际从哪个入口消费能力——有可验入口则逐层钉死，无入口则明确 blocked 并列出待决面，不以存储回读、企业分配或房间消息冒充共享成立。

## 2. 根因与证据

对应主规划 G-03、G-04（ED-053 在 W2 的 WT04 队列，与 054/055/056 同属空间面）。口径以 `../wave0/04-review.md` 第 9 行优先：`collab-room/index.ts:132-159` 有项目创建、查询和成员入口，按空间验证技能与连接器共享、新任务继承上下文与记忆、空间改名后重开续用及删除。静态考证结论：项目与成员入口真实存在，空间级技能/连接器绑定只有项目设置一处存储面，未找到其被房间执行路径消费的入口；企业能力分配（ED-092 面）、个人偏好开关（ED-026 面）与房间消息流是三条相邻但不同面的链路，均不得顶替空间共享的证据。

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 项目与成员入口真实存在：创建、列表、详情（含房间）、加成员四动作齐备，项目自带主房间与成员数 | `enterprise/apps/web-portal/src/lib/collab-room/index.ts` 的 `createProject`/`listProjects`/`getProject`/`addProjectMember`；类型 `CollabProject`（`types.ts`） | 132 至 159；`types.ts` 18 至 32 |
| 两端路由面不对称：门户项目路由仅 GET；桌面项目路由有创建、详情、加成员与开直接会话——设置面只在创建时写入，无任何更新端点 | 门户 `src/app/api/projects/route.ts` 与 `[projectId]/route.ts`（均仅 `GET`）；桌面 `src/app/api/desktop/projects/route.ts`（`POST` 读设置）与 `[projectId]/members/route.ts`（仅 `POST`） | 见左列 |
| 空间级绑定只有一处：项目设置三组字符串清单（连接器/专家/技能），创建时归一（缺省补空、逐项去空白、非字符串或非数组判 invalid），落库为 JSON、读取时解析回填——全仓静态检索未见执行侧读取这三组清单 | 类型 `CollabProjectSettings` 与存储读写在 `lib/collab-room/types.ts`、`sql-store.ts`（创建落 JSON、行解析回填）；归一在桌面创建路由的设置读取段 | `types.ts` 12 至 16；`sql-store.ts` 1004 至 1049、165；桌面路由 28 至 36 |
| 房间执行的能力来源不在空间上：智能体回复按智能体自身的能力清单加载可用连接器（仅取企业侧 active 项），元智能体与托管路径同为智能体维度——项目设置不在这条链上 | `lib/collab-room/agent-reply.ts` 的连接器加载段（`hasMcpCapability(agent.capabilityIds)` → 按租户加载 active 连接器）；`agent-mcp-servers.ts` 的 `loadActiveMcpServers`；智能体类型为 iam-core 的 `EnterpriseAgent` | `agent-reply.ts` 274 至 275；`agent-executor.ts` 1、69 |
| 智能体入房可见性复用企业分配面：加智能体成员前以当前用户分配键核对智能体可见键，不可见返回既有 40301——这是 ED-092 企业分配的门卫用法，不是空间把技能共享给成员 | `src/app/api/rooms/[roomId]/members/route.ts` 的智能体成员添加段（`resolveAssignmentKeysForUser` 比对 `agent.assignmentKeys`） | 14 至 39 |
| 相邻三面各归其主、不得顶替：ED-092 是能力包按全员/部门/用户分配并只下发 active+published 项；ED-026 是用户对自己能力集的个人关停偏好（`effectiveFromView` 的 optOuts 与 surface 过滤）；房间消息是内容与历史注入流（归 054 记忆继承面） | `lib/capability-packs-reader.ts` 的视图加载与派生；`lib/capability-opt-outs-store.ts`；`lib/collab-room/agent-reply.ts` 的历史注入段 | 见左列 |
| 既有测试对设置面只有空清单回读夹具：桌面创建、门户列表/详情用例的设置均为三空数组，无归一、无效拒绝与非空回读断言，更无消费断言 | `src/app/api/desktop/projects/__tests__/route.test.ts`、`src/app/api/projects/__tests__/route.test.ts` | 见左列 |

结论：空间共享当前卡在「绑定面与执行面之间无接线」——项目设置能存能读，但没有任何已核实的入口证明房间任务实际使用了空间绑定的技能/连接器。因此本条整体上限 `blocked`：离线只钉存储归一、双路回读与成员前置门三层（证明上限逐层声明），执行消费面单列 blocked 并附待决面，禁止用回读绿或房间消息绿冒充共享成立。

## 3. In scope / Out of scope

### In scope

- 项目设置创建归一离线钉死：缺省补空、逐项去空白与空项丢弃、非法形状拒绝（见 5.1）。
- 门户与桌面详情对同一合成项目设置原样透传（仅接口层，见 5.2）。
- 成员前置门登记：非成员不可见项目面的既有语义与本条的衔接点（见 5.3，不新建成员体系）。
- 执行消费面结论与待决面（见 5.4）：无入口即 blocked，决策点逐项列明。

### Out of scope

- 把项目设置接进执行面（智能体能力清单并集、权限合成语义）——属决策后的新实施面，不在本条预设。
- ED-092 企业分配/能力包发布面、ED-026 个人偏好面、054 记忆继承面、055 改名删除面、056 双人共推面的任何改造（只引用其边界）。
- 技能/连接器的真实执行与联网调用（本条全程合成数据离线验证）。

## 4. 契约引用

实现 C-01（交付记录）与 C-02（对齐任务），字段原样照抄；跨端映射只用脱敏别名，不回写线上数据：

- C-01：记录文件仅限本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`，本条编号为 `ED-053`；字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；`stdout_file` 为同目录脱敏日志名；`status` 取 `blocked|failed|passed`；环境缺失或跳过为 `blocked`，断言不符为 `failed`；仅独立复跑退出码为 0、无必测跳过且证据齐全才可 `passed`；重测保留旧记录。`reason` 分段写明设置归一、存储回读、成员前置门、执行消费四项结论；执行消费分项未验时整条上限 `blocked`。
- C-02：仅针对跨端联验，记录旁文件 `task.json`：`account_ref,session_ref,task_ref,kernel,terminal_state` 为非空字符串，`event_refs,artifact_refs` 为字符串数组，按发生顺序；标识只用脱敏别名，跨端保持同一映射。终态 `completed|failed|cancelled`，无终态不得报成功。仅比对，不增改线上字段或接口。回滚同 C-01。现场双成员联验时 `account_ref` 记录空间所有者别名，第二成员别名只进本地证据文件（`task.json` 无第二账号字段，不新造字段名）；`task_ref` 为空间/房间别名，`event_refs` 按序记录建空间、绑设置、成员入房、任务执行各步证据引用。
- 现状与验收分账口径：现状只记录代码事实——设置在创建时落库、详情可回读、执行链读智能体自身能力清单。验收要求另行判定——共享成立须以「成员在空间内实际用上被绑定的技能/连接器」的证据为准；回读一致、路由 200、房间消息流通均不构成共享成立的证明。任何分项的通过结论必须出现其判定证据本身。
- 待决面（不在本条实施，决策后另行立项）：① 项目设置是否正式成为空间共享绑定面（接执行面则与既有存储字段同名沿用，不另造字段）；② 接入点与合成语义——房间执行时并入智能体能力清单还是空间内另设可用集、与企业分配不可见项冲突时谁优先（成员借空间使用其未被分配能力的权限边界）；③ 设置的写面——仅创建时一次，还是补更新端点（与 055 改名/设置更新面衔接）；④ 设置中标识的校验语义——创建时是否校验为企业已启用且对创建者可见，防把未分配能力绑进空间后被他人使用。

## 5. 改动清单

### 5.1 项目设置创建归一离线钉死（补测试，预期零生产改动）

- 位置：`enterprise/apps/web-portal/src/app/api/desktop/projects/__tests__/route.test.ts`（桌面创建路由测试面）。
- 以 `readSettings` 为准：省略整个 `settings` 时创建入参为 `undefined`；传 `{}` 时三清单均为空数组；仅提供一组时保留其归一值并补齐其余空数组。成功时断言创建恰一次并检查实际入参。逐项去空白、空项丢弃、顺序保持；三组清单逐一覆盖非数组（非空标量）或含非字符串项，设置本身为数组/非空标量也返回 40001 且不调用创建。只证明接口归一，不证明存储或消费。

### 5.2 两端详情接口透传一致（仅测试）

- 位置：门户 `enterprise/apps/web-portal/src/app/api/projects/__tests__/route.test.ts` 与桌面 `enterprise/apps/web-portal/src/app/api/desktop/projects/__tests__/route.test.ts` 的详情用例面。
- 两端 getProject 替身返回相同项目和三组不同的非空清单，响应逐项与独立字面量比对。门户列表保留空清单。C-01 存储回读记 blocked：未实际执行写入或查询；成员错误映射也不证明真实成员判定。

### 5.3 成员前置门衔接登记（以既有面为准，缺口才补）

- 位置：门户与桌面项目详情测试面；成员禁用错误类与路由错误映射为考证锚点（`CollabRoomForbiddenError`、`collab-room-http` 的错误响应函数）。
- 改之后：先核既有成员/隔离用例（房间成员面与会话隔离面已覆盖非成员门）；本节只在项目详情面补一条：以合成非成员身份请求详情、替身以成员禁用错误拒绝时，断言路由按既有映射返回对应状态码且响应不含设置内容。若既有映射对该错误无明确状态预期则记为差距写入证据，不硬写期望。此门是共享的前置条件证据，不构成共享本身。

### 5.4 执行消费面 blocked 与现场协议（决策后执行）

- 位置：证据目录 `.rdflow/local/enterprise-delivery/ED-053/<当前完整提交SHA>/`（含 `task.json`、`onsite-evidence.md` 与双端截图），不新增仓库文件。
- 改之后：当前状态下本节结论为 blocked，理由如实记录：静态考证未找到项目设置进入房间执行路径的入口（执行链只读智能体自身能力清单），离线亦无入口可测，禁止造伪测试冒充。前置决策（第 4 节待决面）落地后才执行现场协议：所有者建空间并绑定一技能一连接器 → 第二成员入房 → 成员在空间内新建任务并实际使用被绑定能力（以任务事件中工具调用指向的服务端/技能标识为据）→ 非成员同名任务不可见设置且不可用。证据正文须逐字包含机检标记 `ED-053` 与 `terminal_state` 各至少一次。

## 6. FR / NFR / AC

- **FR-1**：WHEN 桌面创建项目时提交设置，THEN 缺省补空、逐项去空白丢空项，非法形状被拒且不落创建。
  - AC-1.1：`desktop/projects/__tests__/route.test.ts` 以合成请求体断言上述归一结果进入创建入参、非法情形返回既有 invalid 口径且创建替身未被调用；命令 `pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/desktop/projects/__tests__/route.test.ts`。
- **FR-2**：WHEN 两端详情路由获得同一合成项目，THEN 两端原样返回设置（仅接口透传）。
  - AC-2.1：`projects/__tests__/route.test.ts` 与 `desktop/projects/__tests__/route.test.ts` 详情用例断言两端设置深相等，独立期望来自合成项目定义；命令 `pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/projects/__tests__/route.test.ts src/app/api/desktop/projects/__tests__/route.test.ts`。
- **FR-3**：WHEN 非项目成员读取项目详情，THEN 路由按既有成员门拒绝且响应不泄露设置内容。
  - AC-3.1：`projects/__tests__/route.test.ts` 与 `desktop/projects/__tests__/route.test.ts` 详情面以成员禁用替身断言既有映射状态码与无设置字段；既有映射状态以实施时核实的错误响应函数为准，无预期则记差距不硬写。
- **FR-4**：WHEN 空间成员在空间内新建任务，THEN 任务实际使用空间绑定的技能/连接器（当前 blocked：无已核实消费入口）。
  - AC-4.1：决策落地前本项记 blocked 并附静态考证结论（执行链只读智能体自身能力清单；考证面 `lib/collab-room/agent-reply.ts` 的连接器加载段）；落地后按 5.4 现场协议以双成员实际使用证据验收，离线伪测试不得计入。
- **NFR-1**：不冒充面：设置回读、路由 200、房间消息流通、智能体入房可见均不得记为空间共享成立；ED-092 分配、ED-026 偏好与 054 消息继承的证据不得跨条挪用。
  - AC-NFR1.1：验收逐分项核对证据层级（存储/回读/成员门/消费），越级表述的证据记该分项 blocked。
- **NFR-2**：不造面门：本条不新增设置写端点、不接执行链、不改分配与偏好语义；差异清单全部落在第 9 节允许范围内。
  - AC-NFR2.1：以 `git diff --name-only` 核对变更文件集与第 9 节逐字一致且无依赖清单变更。

## 7. 测试命令

运行前准备：离线部分需 `enterprise/` 已装依赖（工作目录 `enterprise/`），全程合成数据、不连真实库、不启服务。现场部分（5.4，决策后）另需两名企业成员账号与可分配的测试技能/连接器，凭据只经运维侧提供不写进仓库。

```bash
pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/desktop/projects/__tests__/route.test.ts src/app/api/projects/__tests__/route.test.ts
```

### 7.1 完成判定

- 判定命令：`pnpm --filter @agenticx/app-web-portal exec vitest run src/app/api/desktop/projects/__tests__/route.test.ts src/app/api/projects/__tests__/route.test.ts`
- 说明：本命令在仓库根目录执行。退出码为 0 只证明离线三层（归一、回读、成员门）成立；因执行消费分项仍 blocked，整条结论上限 `blocked` 并分段记账，直至第 4 节待决面决策、消费入口落地并完成 5.4 双成员现场核对后才可按 C-01 记 `passed`。

## 8. 回滚方式

删除本条新增测试断言即完成回滚；本条预期零生产改动，无接口与数据面变更可回退。现场证据与 C-01/C-02 记录按提交保留、永不删除：同 SHA 重测在原目录追加新记录文件不覆盖既有文件，新提交使用新 SHA 目录另行留证。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符：

```text
enterprise/apps/web-portal/src/app/api/desktop/projects/__tests__/route.test.ts
enterprise/apps/web-portal/src/app/api/projects/__tests__/route.test.ts
```

- 不得碰的文件或函数：全部生产代码（collab-room 存储与执行路径、项目/房间路由实现、能力分配与偏好面）、ED-092/026/054/055/056 各自的实现面（只引用其边界与既有证据）、任何执行链接入或新写端点（待决另行立项）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。
