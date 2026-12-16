# ED-112 智能体快速创建：工作流维度实体（workflow: 绑定、定义与执行）

Planned-with: Muse Ember 1.1
Suggested-Impl-Model: 待用户指定
Plan-Kind: sub
Parent-Plan: 2026-12-15-enterprise-delivery-master

**起草时核对过的仓库状态：** 实施树 `06-platform` 分支 `feat/ed-platform`，起草前已执行 `git merge --ff-only integration/enterprise-delivery` 快进并核对三方同 SHA `45587190ccafcf9fef0e78c88ed581c8edab690c`（`HEAD`、`integration/enterprise-delivery`、`feat/ed-platform` 三者一致，工作区干净）；只读参照树 `01-runtime` 分支 `feat/ed-runtime`，HEAD `2b25bd4a2`；本计划所在树 `07-integration` 分支 `integration/enterprise-delivery`，HEAD 同为 `45587190c`。日期 2026-12-17。下文行号是起草时核对的行号。实施时目标行已经移动的，以锚点代码为准，不要按旧行号整段替换。本会话即 `Muse Ember 1.1`，与 `new-plan --plan-model` 指定值一致，无换名事项。

---

## 1. Goal

智能体快速创建的第四个维度补齐成真实可执行的一等绑定：管理员新建工作流定义（有序步骤）存入租户表，智能体通过 `capabilityIds` 中的一条 `workflow:<ulid>` 引用它（与 `skill:` / `mcp:` 同一组合面），协作房间里该云端智能体被点名回复时按步骤顺序经现有云端工具循环逐级执行，末级输出作为回复；引用不存在、已停用、定义损坏或绑定多于一条时拒绝生成回复并在房间留下可见系统提示，不静默降级为普通回复。

清单原文为「智能体快速创建：组合工作流、技能、知识库、连接器」（sheet seq 112，建议完成）。前序切片已核对的事实：技能经目录块注入、知识库经 `knowledge_search` 循环门、连接器经网关托管三条执行线均已接通；工作流维度此前由协调者明确决定「keep blocked, do not invent one」。用户现已确认本条必须含工作流维度完成，本计划据此设计最小诚实实体，不复活旧决定。

## 2. 根因与证据

对应主规划 G-02（产品执行待实证）队列内的 ED-112 跟进条。主规划未单列 ED-112 的契约编号，本条只实现主规划 C-01 的交付记录口径（见第 4 节）。

```mermaid
flowchart LR
  admin["管理台智能体表单"] -->|"capabilityIds"| validate["validateAgentInput<br/>CAPABILITY_ID_RE"]
  validate -->|"workflow: 当前被拒"| reject["AgentValidationError<br/>能力标识不合法"]
  admin -->|"assertCapabilityIds"| packAssert["admin agents shared<br/>checkedCapabilityIds"]
  packAssert -->|"workflow: 当前被拒"| reject
  room["协作房间点名回复"] --> gate["mcp / kb / skill 三门决定<br/>直答或工具循环"]
  gate --> loop["runCloudAgentLoop"]
  loop -.->|"无工作流加载与步骤执行面"| missing["workflow 维度缺失"]
  pending["待建：enterprise_workflows<br/>+ workflow: kind + 顺序执行"] --> validate
  pending --> gate
```

| 事实 | 路径与锚点（文件、函数或类） | 起草时的行号 |
| --- | --- | --- |
| 一期组合测试明文写死「skill + connector only」，并断言 `kb:` 与 `workflow:` 引用在保存层被拒且不落库。注释说明这是阶段性收窄，不是永久拒绝 | `enterprise/packages/iam-core/src/repos/__tests__/agents-composition.test.ts`，用例 `rejects knowledge-base and workflow capability refs in phase 1 and stores nothing` | 107 至 115 |
| 智能体能力 id 的唯一格式门：正则只接受 `mcp:` / `skill:` 前缀加 26 位 ULID（或早期标准 Base32 主键）。`workflow:<ulid>`、`kb:<ulid>`、`feature:web_search` 全部被同一条正则拒绝 | `enterprise/packages/iam-core/src/repos/agents.ts` 的 `CAPABILITY_ID_RE`、`validateAgentInput` 函数能力校验段 | 132、379 至 388 |
| 起草时进程内探针：从源码抽出 `CAPABILITY_ID_RE` 与 `LEGACY_CAPABILITY_ID_RE` 原文并实际求值。结果：`skill:` / `mcp:` 为真，`workflow:01ARZ3NDEKTSV4RRFFQ69G5FAV` 为假，`kb:` 为假，`feature:web_search` 为假，小写 `workflow:` 为假。探针脚本只活在起草进程，未写仓库 | 同上两条正则，进程内求值输出 | agents.ts 132；agent-manifest-legacy.ts 7 |
| 全局能力种类的唯一入口只有 `mcp` / `skill` / `feature`；`groupCapabilityIdsByKind` 返回固定三桶，`feature` 例外走平台固定标识，其余种类要求 ULID 行主键。智能体层比全局更窄：既有测试断言 `feature:web_search` 在 `validateAgentInput` 被拒 | `enterprise/packages/config/src/capability-id.ts` 的 `CAPABILITY_KINDS`、`formatCapabilityId`、`groupCapabilityIdsByKind`；`enterprise/packages/iam-core/src/repos/__tests__/agents-validate.test.ts` 的 `rejects an illegal capability id` 用例 | capability-id.ts 12、109 至 150；agents-validate.test.ts 27 至 31 |
| 管理台新建智能体的双门：先 `validateAgentInput`，再 `assertCapabilityIds`（失败转 `AgentValidationError`）。只放宽 iam-core 一处会在管理台入口仍被第二道门拒绝 | `enterprise/apps/admin-console/src/app/api/admin/agents/shared.ts` 的 `checkedCapabilityIds`、`prepareCreateInput` | 120 至 128、150 至 151 |
| 能力包与技能依赖共用同一断言函数，两方言各一份实现且接口层只引 PG 份。函数现行为：非法 id 直接抛错，不静默丢弃。其调用点共八处：建技能依赖、改技能依赖、建能力包、改能力包成员，两方言各四处 | `enterprise/apps/admin-console/src/lib/db-stores/postgresql/capability-packs-store.ts` 的 `assertCapabilityIds`；`enterprise/apps/admin-console/src/lib/db-stores/mysql/capability-packs-store.ts` 的 `assertCapabilityIds` | PG 150 至 159，调用点 239、332、494、546；MySQL 153 起，调用点 242、341、503、545 |
| 智能体清单投影：非技能能力骑 `legacy_capability_ids` 桶保存与回读（连接器即走此路），技能另有版本锁定路。扩展 `LEGACY_CAPABILITY_ID_RE` 后，`workflow:` 会自动进入遗留桶并被投影保留，无需改清单结构 | `enterprise/packages/iam-core/src/repos/agent-manifest-legacy.ts` 的 `LEGACY_CAPABILITY_ID_RE`、`buildLegacyManifest`、`deriveProjectionCapabilityIds`、`deriveManifestFromLegacyEdit` | 7、90 至 101、120 至 136、143 至 199 |
| 知识库维度已有落点，不在本条重造：智能体 `metadata.knowledgeSearchUrl` 经白名单校验后，在云端循环登记为 `knowledge_search` 工具。工作流在 `metadata` 中没有任何对应字段 | `enterprise/apps/web-portal/src/lib/collab-room/agent-knowledge.ts` 的 `knowledgeSearchUrl`；`enterprise/apps/web-portal/src/lib/collab-room/agent-executor.ts` 的知识库登记段 | agent-knowledge.ts 1 至 25；agent-executor.ts 97 至 112 |
| Python 侧工作流定义形状为数据模型：节点含 `id` / `type` / `name` / `config`，边含 `source` / `target` / `condition`，工作流含 `id` / `name` / `version` / `organization_id` / `nodes` / `edges` | `agenticx/core/workflow.py`（01-runtime 参照树）的 `WorkflowNode`、`WorkflowEdge`、`Workflow` 类 | 6 至 36 |
| Python 执行原语全清单：图构建 `add_node` / `add_edge`（支持条件回调与条件配置）、入口与后继求值、环路与缺组件校验、节点按组件类型分派执行（AgentExecutor / BaseTool / FunctionTool / Callable / 字符串名）、`${变量}` 替换、人工审批节点暂停、整图并发执行与事件日志。条件配置已实现 `result_equals` 与 `result_contains` 两种 | `agenticx/core/workflow_engine.py`（01-runtime 参照树）的 `WorkflowGraph`、`WorkflowEngine` 类各方法 | add_node 119 至 148；add_edge 150 至 180；get_next_nodes 183 至 199；validate 210 至 240；条件求值 252 至 287；run 511 至 599；节点执行 674 至 768；变量替换 899 至 920 |
| 起草时进程内探针（01-runtime 树上以假执行器跑真引擎，未改仓库文件）：① 两步串行图完成，`${question}` 与 `${step_a}` 均被替换，节点结果按序落账；② 由存储型 `Workflow` 定义直接构造的图组件表为空，校验报「没有对应的执行组件」且整图失败——定义本身不可执行，必须有组件解析；③ 字符串组件会被 `_execute_by_name` 假执行：只回显配置且整图报完成，本条禁止复制此行为；④ 条件边 `result_equals` 按结果值选路成立；⑤ 环路被校验拒绝；⑥ 人工审批节点使整图暂停 | 同上，进程内调用 `WorkflowEngine.run` 与 `WorkflowGraph.validate` 的输出 | 见左列方法 |
| 触发面是空桩：`TriggerService.trigger_workflow` 只写一行日志，`EventDrivenTrigger` 只置监听标志。定时触发调度间隔解析存在，但回调同样落到空桩。本条不接触发器，执行入口定在协作房间回复时 | 同上，`TriggerService`、`ScheduledTrigger`、`EventDrivenTrigger` 类 | 319 至 477，空桩在 348 至 350 |
| Studio 侧没有工作流注册表与执行路由：对 `agenticx/studio/server.py` 检索 `workflow` 无工作流注册表与执行路由，`workflow` 字样仅命中代码模式技能装配两处与只读端点 `GET /api/sessions/{session_id}/loop-review` 一处函数 docstring（会话循环健康检查，非工作流 CRUD）；无按名执行端点 | `agenticx/studio/server.py`（01-runtime 参照树） | 4168、7636、9784 至 9785 |
| 企业侧实时回复的三条既有执行线与本条挂载点同处一函数：连接器走托管工具循环，知识库走循环门，技能走目录块注入；三者皆空时直答，任一非空时进循环。执行失败由外层捕获后写系统提示 | `enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts` 的 `triggerCloudAgentReply` 函数 | 244 至 350，门控在 290 至 319 |
| 云端工具循环本体：最多 6 轮，工具注册、结果回填、轮次上限后的收尾回答均已实现。工作流步骤可逐级复用它，无需新造模型调用层 | `enterprise/apps/web-portal/src/lib/collab-room/agent-executor.ts` 的 `runCloudAgentLoop`、`MAX_TOOL_ROUNDS` | 10、68 至 171 |
| 托管智能体快速路径只接管「非桌面、且无连接器与技能能力、且无知识库地址」的智能体。新增工作流种类若不在此排除，一个仅绑工作流的智能体会绕过协作房间循环、静默不执行步骤 | `enterprise/apps/web-portal/src/lib/collab-room/ma-agent-reply.ts` 的 `isManagedEligible` 函数 | 41 至 50 |
| 桌面智能体走任务入队发往员工机器，本条范围外的 Python 执行面不在 06 树内。桌面路径若放行，工作流只会被静默忽略 | `enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts` 的 `enqueueDesktopWorkerTask`、`dispatchAgentMention` | 120 至 166、355 至 373 |
| 定义存储的既有范式：技能与连接器都是租户行加 JSON 配置列——技能表存元数据与依赖数组，连接器定义表以 `(tenant_id, connector_id)` 为主键存整份 `definition` JSON，连接器服务端存 `backend_config` JSON。工作流定义与后二者同构，属结构化定义而非文件包 | `enterprise/packages/db-schema/src/schema/capability-packs.ts` 的 `enterpriseSkills`；`enterprise/packages/db-schema/src/schema/connector-gateway.ts` 的 `connectorDefinitions`；`enterprise/packages/db-schema/src/schema/mcp-servers.ts` 的 `mcpServers` | capability-packs.ts 21 至 74；connector-gateway.ts 8 至 21；mcp-servers.ts 7 至 29 |
| 智能体表的 `capability_ids` 列 PG 为文本数组、MySQL 为 JSON 数组，扩展新种类不需要改智能体表结构；增量版本敏感字段已含 `capabilityIds`，引用变更会自动产生新智能体版本 | `enterprise/packages/db-schema/src/schema/agents.ts`、`enterprise/packages/db-schema/src/mysql-schema/agents.ts` 的 `capabilityIds` 列；`enterprise/packages/iam-core/src/repos/agents.ts` 的 `updateAgent` 清单字段比较段 | PG agents.ts 33；MySQL agents.ts 28；repos/agents.ts 549 至 562 |
| 技能加载是本条加载器的同构模板：按种类分组取 id、按租户与生效状态查行、逐个回填、缺行记警告并跳过。工作流加载在「缺行」处必须比技能更严：技能漏一行只是目录少一项，工作流漏一步则执行语义损坏，故走失败关闭 | `enterprise/apps/web-portal/src/lib/collab-room/agent-skills.ts` 的 `loadAgentSkillBlock` 函数 | 20 至 69 |
| 迁移尾号已核对（非推测）：PG 目录末文件 `0089_chat_sessions_project.sql`，journal 共 89 条、末 idx 88；MySQL 目录末文件 `0063_chat_sessions_project.sql`，journal 共 64 条、末 idx 63。两者由 ED-080 占用。本条预期下一号 PG `0090`、MySQL `0064`，实施开工时必须复核尾号，撞号则顺延并同步修订本计划第 9 节通配符 | `enterprise/packages/db-schema/drizzle/` 与 `enterprise/packages/db-schema/drizzle-mysql/` 两目录及各自 `meta/_journal.json`，起草时目录列表与 journal 末条输出 | 0089 / 0063 |
| 06 树当前未装依赖：`enterprise/node_modules` 不存在，实施前需在该树执行 `pnpm install`。本条起草未安装、未运行测试套件，TS 拒绝行为证据来自源码抽出求值与既有测试用例文本 | 06 树文件系统现状；`enterprise/packages/iam-core/package.json` 的 `test` 脚本 | package.json scripts.test |

结论：工作流维度缺失的根因不在引擎——Python 引擎的图、条件与变量原语齐全，但触发面是空桩、存储型定义无组件可执行、且不在企业 TS 回复链上；企业侧缺的正是「可引用的存储定义 + 绑定种类 + 回复时执行」三件。本条在 06 单树内补齐三件：新租户表存定义、`workflow:` 进入统一能力种类与智能体绑定、协作房间云端路径逐级复用现有工具循环。Python 引擎只作定义形状与行为参照，01-runtime 零改动；桌面执行与托管智能体运行时执行明确不在本条，以失败关闭显式收口，跨树跟进另行立项。

设计决定（正文先定死，实施不得改选）：

1. **存储选新表 `enterprise_workflows`，不选智能体 `metadata` JSON，不选文件定义。** 证据链：连接器定义与连接器服务端配置、技能登记均为带租户与状态的数据库行加 JSON 列；工作流需要被多个智能体引用、需要停用开关、需要在执行期按租户失败关闭查找，这三件事 `metadata` 内嵌做不到（内嵌即每智能体一份拷贝、无处可停、无从校验引用存在性）；文件形态是技能代码包的分发方式，工作流是结构化定义非代码包，套文件形态只会多一层同步与校验面。
2. **绑定选在 `capabilityIds` 中新增 `workflow:<ulid>` 种类，不选智能体专用字段。** 证据链：一期组合面已是 `capabilityIds` 单数组加去重加保序，清单投影对连接器已有骑遗留桶的成熟路径，新种类自动获得版本敏感与回读行为；专用字段要同时改两方言列、行映射、写入归一、更新合并、清单比较与桌面草稿等一串面，收益为零。种类进入全局 `CAPABILITY_KINDS` 后须堵住能力包侧的静默失效面（见第 5.4 节守卫）。
3. **执行选线性链顺序执行，节点只允许 `prompt` 一种。** 证据链：探针已证存储定义无组件不可执行、字符串假执行禁止复制；企业 TS 回复链没有 Python 组件注册表，可诚实落地的组件只有「带本步指令的一次工具循环回合」。分支、并行、条件、`${}` 模板替换、人工审批节点均不在本条，校验层直接拒绝，不留假执行口子。

## 3. In scope / Out of scope

### In scope

- 阶段 1（定义与绑定，全部在 `06-platform` 树）：`enterprise_workflows` 双言表与双言迁移（PG 0090 / MySQL 0064，尾号开工复核）；全局能力种类新增 `workflow` 与分组桶；纯函数定义校验器（新文件在 `@agenticx/config` 包）；智能体绑定格式门与「最多一条」；清单投影骑遗留桶；管理台工作流存储双言实现与管理路由；能力包侧接受面守卫；管理台智能体表单第三组工作流勾选列表。
- 阶段 2（执行钩子，全部在 `06-platform` 树）：门户协作房间工作流加载器（缺行 / 停用 / 定义损坏 / 多条一律失败关闭）；云端智能体回复时逐级执行定义步骤并以末级输出为回复；托管快速路径排除工作流智能体；桌面运行方式遇工作流绑定时在入队前失败关闭；回复元数据落步骤轨迹。
- 阶段 1 与阶段 2 可拆两个提交，阶段 2 不得在阶段 1 未合入时宣称完成。完成判定只认两阶段合后的 §7.1 命令。

### Out of scope

- Python 侧任何改动：`agenticx/core/workflow_engine.py`、`agenticx/core/workflow.py`、`agenticx/studio/server.py` 全部保持原样；桌面端执行、托管智能体运行时（MA）执行工作流均不在本条，见阶段 2 的失败关闭条款与第 10 节跟进项。
- 节点类型扩展：`tool` / `knowledge_search` / `agent` / `human_approval` 节点、条件边、并行分支、`${}` 模板替换、循环与重试策略、步骤级超时——校验器对上述输入明确报错，不做部分执行。
- 工作流定义版本锁定：智能体版本只锁定 `workflow:` 引用本身（与连接器同待遇），定义内容改动对已绑定智能体即时生效；版本钉住另行立项。
- 工作流作者界面：本条只有管理 API 建改定义与智能体表单勾选；图形编排、节点编辑器、运行记录列表不在本条。
- 能力包收编工作流：`workflow:` 不得进入能力包成员与技能依赖声明，门户的「我的能力」下发视图保持只发技能与连接器，本条不改其种类联合与结果形状。
- 主规划第 3.2 节的全部非目标：不改无关默认值、不复制客户资产、不自动提交推送合并部署、不以替身冒充实测、不预建原生应用。
- 本计划不激活、不提交；实施在 06 树进行。

## 4. 契约引用

本条只实现主规划 C-01 交付记录口径。C-02、C-03 不在本条：跨端联验与目标环境样本另行成立。

C-01 原样如下：

> 仅本地 `.rdflow/local/enterprise-delivery/ED-NNN/<commit>/result.json`。NNN 为三位编号，commit 为完整提交 SHA。字段 `id,commit,plan,impl,verifier,command,stdout_file,status,reason` 均为字符串；stdout_file 为同目录脱敏日志名。status 取 `blocked|failed|passed`；环境缺失或跳过为 blocked，断言不符为 failed；仅独立复跑退出 0、无必测跳过且证据齐全才可 passed。重测保留旧记录。无服务接口、无开关，退回前一已验版本。

本条填法：

- `id` 为 `ED-112`。`plan` 为 `2026-12-17-ed-112-workflow-entity`。`command` 为第 7.1 节那一条命令的原文。
- `status` 表示清单项「智能体快速创建：组合工作流、技能、知识库、连接器」含工作流维度一事，不是离线测试本身。离线命令退出码 0 且输出无跳过时，`reason` 第一段记 `offline_pin=passed`，后两段仍记 `target_capture=blocked;sheet=yellow`，`status` 仍为 `blocked`。目标机演示捕获（管理台经 API 建工作流、表单勾选绑定、协作房间点名两步顺序执行留痕）完成前不得划掉清单行。断言不符记 `failed`，按各改动节停工，不把失败改期望。
- 划线门槛单独写明：阶段 1 与阶段 2 均合入、§7.1 命令复跑退出 0、且目标演示捕获齐全（四维同绑一智能体：一条技能、一条连接器、知识库地址、工作流一条，房间内点名回复可见步骤轨迹），三者齐备才允许把 seq 112 划删线。本计划只定义划线证据口径，不在本条执行划线。

本条沿用的既有字符串与约定，不新造同义名：

- 智能体校验错误：`AgentValidationError`
- 非法能力标识文案：`能力标识不合法`
- 管理路由成功码：`00000`；参数错误码：`40000`；服务错误码：`50000`
- 管理作用域：读 `provider:read`，写 `provider:update`
- 能力 id 形状：`workflow:<26 位大写 ULID>`
- 迁移未执行提示的既有句式：`请先执行 pnpm --filter @agenticx/db-schema db:migrate`

本条新定义字符串（仅此四处，实施时原样使用）：

- 工作流不可用房间提示：`智能体「{名称}」绑定的工作流不可用，请联系管理员`
- 智能体多绑工作流错误：`一个智能体最多绑定一个工作流`
- 能力包收编工作流错误：`workflow capability ids are agent-bound only, not pack members: {id}`
- 工作流 slug 冲突错误：`workflow slug already exists`

## 5. 改动清单

实施树为 `06-platform`，下文路径均相对该仓库根。阶段 1 与阶段 2 同树串行，不跨树。

### 5.1 阶段 1：能力种类与定义校验器（`@agenticx/config` 包）

- 位置：修改 `enterprise/packages/config/src/capability-id.ts` 的 `CAPABILITY_KINDS` 与 `groupCapabilityIdsByKind`；新增 `enterprise/packages/config/src/workflow-definition.ts`；在 `enterprise/packages/config/src/index.ts` 追加一行导出（现有一行 `export * from "./capability-id";` 与 `export * from "./capability-state";`，在后者之后加 `export * from "./workflow-definition";`）。
- 改之前：种类三元；分组返回三桶；无任何工作流定义形状与校验代码。
- 改之后：

```ts
// capability-id.ts
export const CAPABILITY_KINDS = ["mcp", "skill", "feature", "workflow"] as const;
// groupCapabilityIdsByKind 的 out 初始值增加一桶：
const out: Record<CapabilityKind, string[]> = { mcp: [], skill: [], feature: [], workflow: [] };
```

```ts
// workflow-definition.ts（新文件，导入全放顶部，导出以下全部符号）
export type WorkflowNodeType = "prompt";
export type WorkflowNodeDefinition = {
  id: string;
  type: WorkflowNodeType;
  name?: string;
  config: { instruction: string };
};
export type WorkflowEdgeDefinition = { source: string; target: string };
export type WorkflowDefinition = {
  version: "1.0.0";
  nodes: WorkflowNodeDefinition[];
  edges: WorkflowEdgeDefinition[];
};
export type WorkflowDefinitionValidation =
  | { ok: true; definition: WorkflowDefinition }
  | { ok: false; errors: string[] };
export const WORKFLOW_NODE_MAX = 20;
export const WORKFLOW_INSTRUCTION_MAX = 4000;
export function validateWorkflowDefinition(input: unknown): WorkflowDefinitionValidation
```

校验规则写入 `validateWorkflowDefinition`，全部满足才 `ok`，失败返回 `errors` 数组且不抛错：

1. 输入须为记录对象；`version` 须等于字符串 `1.0.0`，否则错误 `工作流定义版本不合法`。
2. `nodes` 须为数组，长度 1 至 20；每节点须为记录对象，`id` 匹配 `^[a-z][a-z0-9_-]{0,63}$` 且全局唯一，`type` 只接受 `prompt`（其余值错误信息含该节点 id 与实际值），`config.instruction` 须为字符串、去首尾空白后长度 1 至 4000，`name` 出现时须为长度不超过 64 的字符串。
3. `edges` 缺省按空数组处理；出现时须为数组，每条边 `source` / `target` 均须指向已声明节点 id，禁止自边，同一 `(source, target)` 不重复。
4. 整图须为单条完整链：每节点入度与出度均不超过 1；入度为 0 的节点须恰有 1 个；自该入口沿唯一出边行走须恰好遍历全部节点（环、自环、断链、多入口、孤立节点一律错误）。
5. `ok` 时返回的 `definition` 是规范化拷贝：`nodes` 按链上顺序排列，`edges` 按链上升序排列，每节点 `config.instruction` 为去首尾空白后的值。存储与执行都只消费规范化结果。

`formatCapabilityId("workflow", ulid)` 与 `parseCapabilityId`、`isCapabilityId` 随种类常量自动生效，不另写分支（`feature` 的固定标识特例保持不动）。

### 5.2 阶段 1：存储表与迁移（`@agenticx/db-schema` 包）

- 位置：新增 `enterprise/packages/db-schema/src/schema/workflows.ts` 与 `enterprise/packages/db-schema/src/mysql-schema/workflows.ts`；在 `enterprise/packages/db-schema/src/schema/index.ts` 的 `export * from "./agents";` 一行之后加 `export * from "./workflows";`，在 `enterprise/packages/db-schema/src/mysql-schema/index.ts` 同一相对位置加同一行；新增 `enterprise/packages/db-schema/drizzle/0090_enterprise_workflows.sql`、`enterprise/packages/db-schema/drizzle-mysql/0064_enterprise_workflows.sql`，并给两个 `meta/_journal.json` 各追加一条目。
- 改之前：无工作流表；PG 尾号 0089、MySQL 尾号 0063。
- 改之后：两方言表同构，列清单一致，仅类型写法按方言惯例（PG `jsonb` 对 MySQL `json`、PG 时间戳对 MySQL `datetime(6)` 以 `mysql-schema/capability-packs.ts` 既有写法为准）：

```ts
// schema/workflows.ts 要点（全文件照此展开，导出类型 WorkflowRow / NewWorkflowRow）
export const enterpriseWorkflows = pgTable("enterprise_workflows", {
  id: ulid("id").primaryKey(),
  tenantId: ulid("tenant_id").notNull().references(() => tenants.id, { onDelete: "cascade" }),
  slug: varchar("slug", { length: 128 }).notNull(),
  displayName: varchar("display_name", { length: 128 }),
  description: text("description"),
  definition: jsonb("definition").notNull().$type<WorkflowDefinition>(),
  status: varchar("status", { length: 16 }).notNull().default("active"),
  ...auditColumns,
}, (table) => ({
  tenantSlugUq: uniqueIndex("enterprise_workflows_tenant_slug_uq").on(table.tenantId, table.slug),
  tenantStatusIdx: index("enterprise_workflows_tenant_status_idx").on(table.tenantId, table.status),
}));
```

`definition` 的类型导入自 `@agenticx/config` 的 `WorkflowDefinition`。`status` 只允许 `active` / `disabled`，应用层校验，列上不加检查约束（与技能表 status 同惯例）。

PG 迁移文件原样写入（文件首行注释照既有六位数迁移惯例写明 ED-112 与表用途）：

```sql
CREATE TABLE IF NOT EXISTS "enterprise_workflows" (
  "id" varchar(26) PRIMARY KEY NOT NULL,
  "tenant_id" varchar(26) NOT NULL REFERENCES "tenants"("id") ON DELETE CASCADE,
  "slug" varchar(128) NOT NULL,
  "display_name" varchar(128),
  "description" text,
  "definition" jsonb NOT NULL,
  "status" varchar(16) DEFAULT 'active' NOT NULL,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL,
  "updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS "enterprise_workflows_tenant_slug_uq"
  ON "enterprise_workflows" ("tenant_id", "slug");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "enterprise_workflows_tenant_status_idx"
  ON "enterprise_workflows" ("tenant_id", "status");
```

MySQL 迁移文件与上列列清单同构：反引号标识、`json` 定义列、两条索引名与列相同、外键名 `enterprise_workflows_tenant_fk`、语句以分号分隔不使用 `IF NOT EXISTS`（与同目录既有手写迁移一致）。两份 journal 新条目：PG `idx` 89、 `tag` 为 `0090_enterprise_workflows`；MySQL `idx` 64、 `tag` 为 `0064_enterprise_workflows`；`when` 取上一条目值加随机正增量，`version` 与 `breakpoints` 沿上一条目。快照文件不新增（既有手写迁移只到 `0009` 快照为止，后续条目无快照文件，照此办理）。开工写迁移前先重跑 `ls enterprise/packages/db-schema/drizzle/*.sql | sort | tail -3` 与 MySQL 同命令复核尾号；尾号已被在途计划占用时，文件名、journal 的 idx 与 tag 一起顺延，并同步修订本计划第 9 节两条迁移通配符后再编码。

### 5.3 阶段 1：智能体绑定校验与清单投影（`@agenticx/iam-core` 包）

- 位置：修改 `enterprise/packages/iam-core/src/repos/agents.ts` 的 `CAPABILITY_ID_RE` 与 `validateAgentInput`；修改 `enterprise/packages/iam-core/src/repos/agent-manifest-legacy.ts` 的 `LEGACY_CAPABILITY_ID_RE`。
- 改之前：两条正则均只接受 `mcp:` / `skill:`；`validateAgentInput` 只做逐条格式校验；阶段 1 组合测试断言 `workflow:` 被拒。
- 改之后：

```ts
// agents.ts:132
const CAPABILITY_ID_RE = /^(mcp|skill|workflow):(?:[0-9A-HJKMNP-TV-Z]{26}|[A-Z2-7]{26})$/;
// agent-manifest-legacy.ts:7
export const LEGACY_CAPABILITY_ID_RE = /^(mcp|skill|workflow):((?:[0-9A-HJKMNP-TV-Z]{26}|[A-Z2-7]{26}))$/;
```

在 `validateAgentInput` 的能力校验段（`agents.ts` 379 至 388 行范围）追加条数门：先对条目逐条去首尾空白并去重，再数 `workflow:` 前缀条目，多于 1 条抛 `AgentValidationError("一个智能体最多绑定一个工作流")`。格式门与条数门同段，条数门在格式全过后执行。`normalizeForWrite` 的 `dedupe` 行为不动；`createAgent`、`updateAgent`、`createAgentWithInitialVersion` 三条写路径均经 `validateAgentInput`，不另加校验点。清单侧无需改函数体：`buildLegacyManifest` 与 `deriveManifestFromLegacyEdit` 对既非 `mcp` 也非 `skill` 的已匹配种类均落入遗留桶，`deriveProjectionCapabilityIds` 从遗留桶恢复原 id，前提仅正则放行。

测试同步修订（不删除无断言替代）：`agents-composition.test.ts` 中「rejects knowledge-base and workflow」用例改名为工作流接受用例，断言建智能体绑定一条 `workflow:01ARZ3NDEKTSV4RRFFQ69G5FAV` 后存行与 `getAgent` / `listAgentsWithMa` 回读一致，且 `kb:` 引用仍被拒并存零行；`agents-validate.test.ts` 新增工作流单条接受、两条拒绝、畸形 id 拒绝三例；`agent-manifest-legacy.test.ts` 新增一条断言：输入能力含 `workflow:` 时投影回读含该条、由旧编辑派生清单再投影仍含该条。

### 5.4 阶段 1：管理台存储、守卫与路由（`@agenticx/app-admin-console`）

- 位置：新增 `enterprise/apps/admin-console/src/lib/db-stores/postgresql/workflows-store.ts` 与 `enterprise/apps/admin-console/src/lib/db-stores/mysql/workflows-store.ts`、`enterprise/apps/admin-console/src/lib/workflows-store.ts`（切换层照 `capability-packs-store.ts` 切换层写法：类型取 PG 份，函数按 `resolveDatabaseConfig().dialect` 分发）；新增 `enterprise/apps/admin-console/src/app/api/admin/workflows/route.ts` 与同目录 `[id]/route.ts`；修改两方言 `capability-packs-store.ts` 的 `assertCapabilityIds` 与 `enterprise/apps/admin-console/src/lib/capability-packs-store.ts` 的重导出行；修改 `enterprise/apps/admin-console/src/app/api/admin/agents/shared.ts` 的 `checkedCapabilityIds`。
- 改之前：无工作流存储与路由；`assertCapabilityIds(ids)` 单签名，八个调用点共用，智能体入口与能力包入口无法区别放行。
- 改之后：

```ts
// 两方言 capability-packs-store.ts 的 assertCapabilityIds 同步改为
export function assertCapabilityIds(
  ids: readonly string[],
  opts?: { allowWorkflow?: boolean },
): string[] {
  const cleaned: string[] = [];
  for (const raw of ids) {
    const id = String(raw ?? "").trim();
    if (!id) continue;
    if (!isCapabilityId(id)) throw new Error(`invalid capability id: ${id}`);
    if (id.startsWith("workflow:") && !opts?.allowWorkflow) {
      throw new Error(`workflow capability ids are agent-bound only, not pack members: ${id}`);
    }
    if (!cleaned.includes(id)) cleaned.push(id);
  }
  return cleaned;
}
```

默认行为（不带 opts 的八处调用：建改技能依赖、建改能力包成员）一律拒绝 `workflow:`；仅智能体入口在 `agents/shared.ts` 的 `checkedCapabilityIds` 传 `{ allowWorkflow: true }`。切换层重导出行不变（PG 份已含新签名，MySQL 份须逐字同步函数体）。

工作流存储导出面固定为：

```ts
export interface WorkflowRecord {
  id: string; tenantId: string; slug: string;
  displayName: string; description: string;
  definition: WorkflowDefinition; status: "active" | "disabled";
  createdAt: string; updatedAt: string;
}
export type CreateWorkflowInput = { slug: string; displayName?: string; description?: string; definition: unknown; status?: "active" | "disabled" };
export type UpdateWorkflowInput = { displayName?: string; description?: string; definition?: unknown; status?: "active" | "disabled" };
export async function listWorkflows(): Promise<WorkflowRecord[]>
export async function getWorkflow(id: string): Promise<WorkflowRecord | null>
export async function createWorkflow(input: CreateWorkflowInput): Promise<WorkflowRecord>
export async function updateWorkflow(id: string, input: UpdateWorkflowInput): Promise<WorkflowRecord>
```

存储层规则：租户取 `DEFAULT_TENANT_ID`（照 `capability-packs-store.ts` 的 `requiredTenantId` 同写法）；`slug` 匹配 `^[a-z0-9][a-z0-9-]{0,127}$`，否则抛 `slug is invalid`；建时 `status` 缺省 `active`，出现时只接受 `active` / `disabled`；`definition` 必过 `validateWorkflowDefinition`，失败抛 `Error(errors.join("; "))`，落库写规范化结果；唯一冲突沿错误链识别（PG `23505`、MySQL `1062`，写法参照 `repos/agents.ts` 的 `isUniqueViolation` 本地小助手形态）后抛 `workflow slug already exists`；改时 `id` 不存在抛 `workflow not found`，只更新传入字段；不设删除函数。行映射：`displayName` 与 `description` 空值回填空字符串（与技能行映射同口径）。

路由：`route.ts` 提供 `GET`（`requireAdminScope(["provider:read"])`，成功返回 `{ code: "00000", message: "ok", data: { workflows } }`）与 `POST`（`provider:update`，正文读 `slug` / `displayName` / `description` / `definition` / `status`，成功返回 `data: { workflow }`）；`[id]/route.ts` 提供 `GET` 单条与 `PATCH` 改（正文读 `displayName` / `description` / `definition` / `status`，建改共用存储校验）。错误映射与能力包路由同口径：校验类错误返回状态 400、码 `40000`、message 为存储层原文；缺表类错误（消息含 `enterprise_workflows` 或 `relation` 与 `does not exist`）返回 500、码 `50000`、message 换成既有迁移提示句。工作流不存在返回 404、码 `40400`、message `工作流不存在`。

### 5.5 阶段 1：管理台智能体表单勾选（`@agenticx/app-admin-console`）

- 位置：修改 `enterprise/apps/admin-console/src/lib/capability-pack-form.ts` 增加一导出；修改 `enterprise/apps/admin-console/src/app/admin/_sections/agents.tsx` 的 `safeCapabilityId` 种类联合、状态声明、并行加载数组与表单勾选网格；修改 `enterprise/apps/admin-console/messages/zh.json` 与 `enterprise/apps/admin-console/messages/en.json` 中 `pages.admin.agents.form` 段，紧挨现有的 `mcp` 与 `skill` 两键新增 `workflow` 与 `noWorkflow` 两键。
- 改之前：表单网格只有连接器与技能两组勾选；`safeCapabilityId` 只接 `mcp` / `skill`。
- 改之后：

```ts
// capability-pack-form.ts，紧挨 skillCapabilityId 之后
export function workflowCapabilityId(workflowId: string): string {
  return formatCapabilityId("workflow", workflowId);
}
// agents.tsx 的 safeCapabilityId 种类改为 "mcp" | "skill" | "workflow"，
// 分支对应 mcpCapabilityId / skillCapabilityId / workflowCapabilityId 三个导出中的一个（helper 签名保持现状，不引新导入风格）
```

`AgentsSection` 新增 `const [workflows, setWorkflows] = useState<CapabilityOption[]>([]);` 紧挨现有 `skills` / `mcpServers` 两行；`load` 的并行数组新增一条对 `/api/admin/workflows` 的 `adminFetch`（选项对象照同数组既有行写 `{ cache: "no-store" }`），解析后按 `{ id, slug, displayName, status }` 形状用 `safeCapabilityId("workflow", w.id)` 拼条目，标签取 `displayName || slug`，明细取 `slug`，`status !== "active"` 时 `disabled: true`。表单网格在技能组之后加第三组 `CapabilityList`，标题 `t("form.workflow")`、空态 `t("form.noWorkflow")`、禁用原因 `t("status.disabled")`，选中与切换回调与另两组逐字同构（共用现行 `toggleId`）。条数上限不在前端另设：勾选第二条工作流的拦截由后端 `validateAgentInput` 报错并经表单错误区显示，不在前端预判。

### 5.6 阶段 2：门户加载器与类型（`@agenticx/app-web-portal`）

- 位置：修改 `enterprise/apps/web-portal/src/lib/capability-tables.ts` 的方言表装配；新增 `enterprise/apps/web-portal/src/lib/collab-room/agent-workflows.ts`。
- 改之前：方言切换只返回 packs / assignments / members / skills / mcp 五表；门户无工作流代码。
- 改之后：`capability-tables.ts` 从 `@agenticx/db-schema` 与 `@agenticx/db-schema/mysql` 各增加 `enterpriseWorkflows` 导入（变量名 `pgWorkflows` / `myWorkflows` 照同文件现有前缀），两条返回分支都增加 `workflows` 字段，`DialectQuery` 类型不改。

`agent-workflows.ts` 导出面固定为：

```ts
import type { WorkflowDefinition } from "@agenticx/config";

export type LoadedAgentWorkflow = { id: string; slug: string; definition: WorkflowDefinition };
export type WorkflowLoadResult =
  | { state: "none" }
  | { state: "ready"; workflow: LoadedAgentWorkflow }
  | { state: "unavailable"; workflowId: string };
export type WorkflowRowLike = { id: string; slug: string; definition: unknown; status: string };
export async function loadAgentWorkflow(
  tenantId: string,
  capabilityIds: readonly string[],
  deps?: { loadRows?: (tenantId: string, ids: string[]) => Promise<WorkflowRowLike[]> },
): Promise<WorkflowLoadResult>
export function buildWorkflowStepMessages(
  base: Array<{ role: "system" | "user" | "assistant"; content: string }>,
  workflow: LoadedAgentWorkflow,
  stepIndex: number,
  priorNodeId: string | null,
  priorOutput: string | null,
): Array<{ role: "system" | "user" | "assistant"; content: string }>
```

`loadAgentWorkflow` 规则：用 `groupCapabilityIdsByKind(capabilityIds).workflow` 取 id 列表；空返回 `none`；多于一条返回 `unavailable`（`workflowId` 取第一条）并记 `room.agent.workflow_multiple` 警告；恰一条时经 `tenantId` 与 id 查行（默认实现走 `dialectCapabilityTables()` 的 `workflows` 表，查无行记 `room.agent.workflow_missing` 并返回 `unavailable`；`status !== "active"` 记 `room.agent.workflow_disabled` 并返回 `unavailable`；`validateWorkflowDefinition(row.definition)` 不过记 `room.agent.workflow_invalid` 并返回 `unavailable`；通过返回 `ready` 且 `definition` 为校验返回的规范化结果。日志只记形状信息（id 与租户），不记定义正文。

`buildWorkflowStepMessages` 规则：复制 `base`，把首条 `system` 内容改为 `${原内容}\n\n工作流步骤 ${stepIndex + 1}/${节点总数}「${节点名}」：${节点.config.instruction}`，节点名取 `node.name || node.id`；当 `priorOutput` 非空时在末尾追加一条 `{ role: "user", content: \`上一步「${priorNodeId}」的输出：\n${priorOutput}\` }`。纯同步构建，`base` 不被原地改写。

### 5.7 阶段 2：回复时顺序执行与失败关闭（`@agenticx/app-web-portal`）

- 位置：修改 `enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts` 的 `AgentReplyDeps` 类型、`resolveAgentReplyDeps`、`triggerCloudAgentReply`、`enqueueDesktopWorkerTask` 与提示文案段；修改 `enterprise/apps/web-portal/src/lib/collab-room/ma-agent-reply.ts` 的 `isManagedEligible` 及其头顶注释。`agent-executor.ts` 不动，逐级调用既有 `runCloudAgentLoop`。
- 改之前：身份门只看连接器 / 知识库 / 技能三维；托管路径排除条件只看连接器与技能；桌面路径无工作流概念。
- 改之后：

```ts
// AgentReplyDeps 增加一字段（与 loadSkillBlock 同为可选注入）
loadWorkflow?: (tenantId: string, capabilityIds: readonly string[]) => Promise<WorkflowLoadResult>;
// 文案段（signal `unavailable` / `modelDenied` 旁）新增
function workflowUnavailable(name: string): string {
  return `智能体「${name}」绑定的工作流不可用，请联系管理员`;
}
```

`triggerCloudAgentReply` 在现有连接器 / 知识库 / 技能加载同一段内增加工作流加载，结果三分支：

1. `state === "unavailable"`：立即 `appendSystemNotice(ctx, roomId, workflowUnavailable(agent.displayName), deps.appendMessage)` 并返回，不调用模型、不直答、不进托管回退。
2. `state === "ready"`：托管快速路径的进入条件不改，排除逻辑只落在 5.8 的资格函数上（绑工作流的云端智能体在该函数处即为不合格，本函数不再为工作流改动托管分支）；直答快路径条件改为三维皆空且 `state === "none"`；否则逐节点执行：`nodes` 按规范化顺序逐级 `buildWorkflowStepMessages(prompts, workflow, i, 前节点 id, 前级输出)` 后调用既有 `runCloudAgentLoop`（参数与现行循环调用逐字同构：同一 `agent`、同一 `headers`、同一 `modelName`、同一 `mcpServers`、同一 `deps` 块），收累计 `steps` 与末级 `content`；任一级抛错沿用现有外层捕获写系统提示，本次不发部分回复。末条智能体消息元数据在原有字段之上增加 `workflow: { id, slug, steps: [{ nodeId, name }] }`，名取 `node.name || node.id`；既有 `tool_steps` 字段在累计非空时照旧附带。
3. `state === "none"`：行为与现状逐字一致。

`prompts` 仍由现有 `withEnterpriseSkillContext(buildCloudAgentPrompt(agent, history), skillBlock)` 生成，工作流步骤的模型回合继续携带技能目录块与知识库工具（当时装载结果），步骤间只追加系统行与上一篇输出，不重建历史。

`enqueueDesktopWorkerTask` 在函数头第一行之后加工作流门：能力含 `workflow:` 时先写 `workflowUnavailable` 系统提示并返回，不入队、不发「排队中」提示。该门放在文件现有技能/连接器判断旁以同文件风格实现（`capabilityIds.some((id) => id.trim().startsWith("workflow:"))`，与 `hasMcpCapability` / `hasSkillCapability` 两助手同形态并新增同名 `hasWorkflowCapability` 助手供两处共用）。

`resolveAgentReplyDeps` 只透传注入的 `loadWorkflow`（`loadWorkflow: overrides?.loadWorkflow`），默认实现由调用点以 `deps.loadWorkflow ?? defaultLoadWorkflow` 形态取用（照 `loadMcpServers` 既有形态，新增本地 `defaultLoadWorkflow` 薄封装转发到 `loadAgentWorkflow`）。

### 5.8 阶段 2：托管快速路径排除（`@agenticx/app-web-portal`）

- 位置：`enterprise/apps/web-portal/src/lib/collab-room/ma-agent-reply.ts` 的 `isManagedEligible` 函数与其上方注释（现行为两行：「托管路径只接管：cloud 运行方式、无 mcp:/skill: 能力、无知识库检索地址的 Agent。」）。
- 改之前：仅绑工作流的云端智能体符合资格，会走托管运行时并绕过 5.7 的顺序执行。
- 改之后：资格条件增加 `&& !agent.capabilityIds.some((id) => id.trim().startsWith("workflow:"))`，注释同步改为三类能力与知识库地址四项齐说。效果：绑工作流的云端智能体落入协作房间既有云端循环路径（5.7），不调用托管运行时——这是本条阶段 2 的明示边界，不是行为回归；托管运行时内执行工作流留第 10 节跟进项。

### 5.9 测试改动清单（两阶段）

新增与修订的测试文件一律放在既有测试目录，命名与断言口径见第 6 节各 AC。`agents-composition.test.ts` 的旧拒绝断言按 5.3 修订，不留与新行为矛盾的期望。`agent-executor.test`（现状文件名为 `agent-loop.test.ts`）不改：逐级执行复用其已钉死的循环行为，本条新断言落在 `agent-reply.test.ts` 与新文件 `agent-workflows.test.ts`。

## 6. FR / NFR / AC

- **FR-1**：定义校验器 `validateWorkflowDefinition` 对合法单链定义返回规范化结果（节点按链序、指令去空白），对以下输入一律返回失败并带错误：版本非 `1.0.0`、节点类型非 `prompt`、指令为空或超 4000 字、节点超 20 个、id 重复或不合式、边指向未声明节点、自边、重复边、环路、多入口、断链、孤立节点。
  - AC-1.1：`enterprise/packages/config/src/__tests__/workflow-definition.test.ts` 覆盖上述每类输入独立字面量断言，并断言示例两步链规范化后节点序为 `[{id:"collect"},{id:"summarize"}]`；`enterprise/packages/config/src/__tests__/capability-id.test.ts` 增加 `workflow:` 格式化、解析与分组桶断言。
- **FR-2**：工作流可经管理路由建、查、列、改（含停用），slug 全局租户内唯一，定义在建改两时都过同一校验器，非法定义与非法 slug 返回 400， slug 冲突返回 400 且文案为 `workflow slug already exists`，缺表时返回既有迁移提示，读接口须 `provider:read` 与写接口须 `provider:update` 作用域。
  - AC-2.1：`enterprise/apps/admin-console/src/app/api/admin/workflows/__tests__/route.test.ts` 对两条路由断言上述状态码与码值，并断言建成功返回体含规范化定义；`enterprise/packages/db-schema` 的 schema parity 测试通过（`db:check:parity`）。
- **FR-3**：智能体绑定一条 `workflow:<ulid>` 可建可改可回读（去重保序继承既有行为），绑定两条被 `AgentValidationError` 拒绝且零落库，畸形 `workflow:` 引用被拒，`kb:` 引用维持被拒（知识库本轮走既有地址字段，不借本条改道）。
  - AC-3.1：`enterprise/packages/iam-core/src/repos/__tests__/agents-validate.test.ts` 与 `enterprise/packages/iam-core/src/repos/__tests__/agents-composition.test.ts` 中对应断言（见 5.3 修订清单）；管理台类型检查命令退出 0（`pnpm --filter @agenticx/app-admin-console run typecheck`）。
- **FR-4**：能力含 `workflow:` 的智能体经新建、改绑两路径后，清单投影回读仍保留该条，不被技能版本锁定逻辑误删、不降级丢失。
  - AC-4.1：`enterprise/packages/iam-core/src/repos/__tests__/agent-manifest-legacy.test.ts` 新增投影往返断言（见 5.3）；既有 `agents-visible-to-keys.test.ts` 一并复跑不回归（§7 与 §7.1 命令均含该文件）。
- **FR-5**：能力包成员与技能依赖声明中出现 `workflow:` 时被守卫拒绝并返回上文固定文案；智能体创建与改绑的同一引用经管理入口放行。
  - AC-5.1：`enterprise/apps/admin-console/src/app/api/admin/capability-packs/__tests__/route.test.ts` 新增建包携带 `workflow:` 被拒断言与建智能体携带同条被放行断言（两组独立字面量）；空值与格式非法行为与现状一致。
- **FR-6**：云端智能体绑定两步工作流被点名时，两步按链序逐级执行，后一步调用收到的消息含前一步输出标记与本步指令，末级输出成为房间内智能体消息正文，元数据含工作流 id 与两步轨迹；技能与知识库当时已装载的内容在每一步持续有效（目录块与循环门沿用同一装载结果）。
  - AC-6.1：`enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-reply.test.ts` 新增两步执行用例，桩用注入的 `loadWorkflow` 与 `requestReply` 序列双断言调用次序、第二步消息含第一步标记、最终消息正文与元数据；`enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts` 断言 `buildWorkflowStepMessages` 的系统行与上一篇追加形态。
- **FR-7**：工作流引用缺行、已停用、定义损坏或绑定多条任意一种成立时，云端智能体在点名时不调用模型、不发智能体消息，只在房间留一条 `workflowUnavailable` 系统提示；加载层对多条绑定返回不可用而非取首条继续。
  - AC-7.1：`enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts` 对加载器五态（none / ready / 缺行 / 停用 / 定义损坏 / 多条）逐一注入行桩断言；`enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-reply.test.ts` 新增不可用用例，断言系统提示全文且 `requestReply` 零调用。
- **FR-8**：绑定工作流的云端智能体不被托管快速路径接管（落入 5.7 循环执行）；绑定工作流的桌面智能体不入队，房间收到同一条系统提示。
  - AC-8.1：`enterprise/apps/web-portal/src/lib/collab-room/__tests__/ma-agent-reply.test.ts` 新增资格排除断言；`enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-reply.test.ts` 新增桌面用例，断言入队桩零调用且系统提示全文出现。
- **NFR-1**：单树边界——01-runtime 零改动，Python 引擎仅作参照；桌面与托管运行时的执行接入不在本条，以显式失败关闭收口而非静默忽略。
  - AC-NFR1.1：在 01-runtime 根目录执行 `git status --porcelain`，本条实施前后输出均为本条开始前快照（空）；在 06-platform 根目录执行 `git diff --name-only`，改动文件全在第 9 节清单内。
- **NFR-2**：迁移号防撞——开工前复核双言尾号，撞号则整套顺延并先修订本计划第 9 节通配符。
  - AC-NFR2.1：实施首个提交前在 06-platform 根目录执行 `ls enterprise/packages/db-schema/drizzle/*.sql enterprise/packages/db-schema/drizzle-mysql/*.sql | sort | tail -4`，输出末号与本计划预期一致或已按修订记录顺延，journal 末 idx 与文件名编号减一关系成立。

## 7. 测试命令

运行前准备：仅在 `06-platform` 树执行。首次进入该树先在 `enterprise/` 目录执行 `pnpm install`（起草时该树未装依赖）。无需网络业务凭据；工作流存储与路由测试用既有测试缝（假存储与注入桩），不连真库、不跑迁移、不启服务。真库验收入第 4 节的演示捕获，不在本命令内。

```bash
pnpm --filter @agenticx/config exec vitest run src/__tests__/capability-id.test.ts src/__tests__/workflow-definition.test.ts
pnpm --filter @agenticx/iam-core exec vitest run src/repos/__tests__/agents-validate.test.ts src/repos/__tests__/agents-composition.test.ts src/repos/__tests__/agent-manifest-legacy.test.ts src/repos/__tests__/agents-visible-to-keys.test.ts
pnpm --filter @agenticx/db-schema run db:check:parity
pnpm --filter @agenticx/db-schema run typecheck
pnpm --filter @agenticx/config run typecheck
pnpm --filter @agenticx/iam-core run typecheck
pnpm --filter @agenticx/app-admin-console exec vitest run src/app/api/admin/workflows/__tests__/route.test.ts src/app/api/admin/agents/__tests__/route.test.ts src/app/api/admin/capability-packs/__tests__/route.test.ts
pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/collab-room/__tests__/agent-workflows.test.ts src/lib/collab-room/__tests__/agent-reply.test.ts src/lib/collab-room/__tests__/ma-agent-reply.test.ts
pnpm --filter @agenticx/app-admin-console run typecheck
pnpm --filter @agenticx/app-web-portal run typecheck
```

显式路径加 `--import-mode=importlib` 类收集适配不适用于本条：全部测试走各包根的 vitest 默认收集，新增测试文件均带 `.test.ts` 后缀且位于既有 `__tests__` 目录。

### 7.1 完成判定

- 判定命令：`pnpm --filter @agenticx/config exec vitest run src/__tests__/capability-id.test.ts src/__tests__/workflow-definition.test.ts && pnpm --filter @agenticx/iam-core exec vitest run src/repos/__tests__/agents-validate.test.ts src/repos/__tests__/agents-composition.test.ts src/repos/__tests__/agent-manifest-legacy.test.ts src/repos/__tests__/agents-visible-to-keys.test.ts && pnpm --filter @agenticx/db-schema run db:check:parity && pnpm --filter @agenticx/app-admin-console exec vitest run src/app/api/admin/workflows/__tests__/route.test.ts src/app/api/admin/agents/__tests__/route.test.ts src/app/api/admin/capability-packs/__tests__/route.test.ts && pnpm --filter @agenticx/app-web-portal exec vitest run src/lib/collab-room/__tests__/agent-workflows.test.ts src/lib/collab-room/__tests__/agent-reply.test.ts src/lib/collab-room/__tests__/ma-agent-reply.test.ts`
- 说明：在 06-platform 仓库根目录执行。退出码 0 表示离线钉死成立，C-01 记录的 `reason` 第一段记 `offline_pin=passed`，后两段仍须为 `target_capture=blocked;sheet=yellow`，`status` 仍为 `blocked`（见第 4 节）。输出含跳过（skipped）视为证据不齐，把第一段记 `offline_pin=blocked`。任一断言不符记 `offline_pin=failed` 且 `status=failed`，按改动节停工，不改期望迁就实现。验收人运行的就是这一条命令。阶段 1 单独合入时本命令的门户两文件断言必然失败，阶段 1 提交的完成口径以第 7 节前四条命令与类型检查为准，但对清单的记账在阶段 2 合入前保持 blocked。

## 8. 回滚方式

- 代码回滚：按阶段逆序撤销对应提交。阶段 2 先回滚：回复路径恢复为绑工作流智能体走原有三门逻辑（即不执行、普通回复），阶段 1 的定义与绑定保留无害。阶段 1 再回滚：种类与绑定门恢复只收 `mcp:` / `skill:`，智能体表单恢复两组勾选。
- 数据回滚：`DROP TABLE enterprise_workflows` 两方言各一（PG 语句在迁移文件同名对象上执行，MySQL 同法），并把两份 journal 末条目一并删去。注意先后次序：应用若已存在含 `workflow:` 的智能体行，回滚绑定代码（5.3）前须先把这些行改回不含工作流引用，否则旧校验器在该智能体下次被编辑时拒绝保存。已发布智能体版本行中的清单投影同理，只读回放不受格式门影响。
- 无配置开关：本条不引入开关。无数据迁移回填、无存量定义搬运，回滚不触及 `enterprise_agents` 表结构（该表自始至终未改）。
- C-01 记录按提交保留，失败记录不删；重测在同 SHA 目录追加新 `result.json`。

## 9. 越界边界（no-scope-creep）

允许改动的文件范围如下，一行一个通配符，路径相对 `06-platform` 仓库根：

```text
enterprise/packages/config/src/capability-id.ts
enterprise/packages/config/src/workflow-definition.ts
enterprise/packages/config/src/index.ts
enterprise/packages/config/src/__tests__/capability-id.test.ts
enterprise/packages/config/src/__tests__/workflow-definition.test.ts
enterprise/packages/db-schema/src/schema/workflows.ts
enterprise/packages/db-schema/src/schema/index.ts
enterprise/packages/db-schema/src/mysql-schema/workflows.ts
enterprise/packages/db-schema/src/mysql-schema/index.ts
enterprise/packages/db-schema/drizzle/0090_enterprise_workflows.sql
enterprise/packages/db-schema/drizzle/meta/_journal.json
enterprise/packages/db-schema/drizzle-mysql/0064_enterprise_workflows.sql
enterprise/packages/db-schema/drizzle-mysql/meta/_journal.json
enterprise/packages/iam-core/src/repos/agents.ts
enterprise/packages/iam-core/src/repos/agent-manifest-legacy.ts
enterprise/packages/iam-core/src/repos/__tests__/agents-validate.test.ts
enterprise/packages/iam-core/src/repos/__tests__/agents-composition.test.ts
enterprise/packages/iam-core/src/repos/__tests__/agent-manifest-legacy.test.ts
enterprise/apps/admin-console/src/lib/db-stores/postgresql/workflows-store.ts
enterprise/apps/admin-console/src/lib/db-stores/mysql/workflows-store.ts
enterprise/apps/admin-console/src/lib/workflows-store.ts
enterprise/apps/admin-console/src/lib/db-stores/postgresql/capability-packs-store.ts
enterprise/apps/admin-console/src/lib/db-stores/mysql/capability-packs-store.ts
enterprise/apps/admin-console/src/lib/capability-packs-store.ts
enterprise/apps/admin-console/src/lib/capability-pack-form.ts
enterprise/apps/admin-console/src/app/api/admin/workflows/**
enterprise/apps/admin-console/src/app/api/admin/agents/shared.ts
enterprise/apps/admin-console/src/app/api/admin/capability-packs/__tests__/route.test.ts
enterprise/apps/admin-console/src/app/admin/_sections/agents.tsx
enterprise/apps/admin-console/messages/zh.json
enterprise/apps/admin-console/messages/en.json
enterprise/apps/web-portal/src/lib/capability-tables.ts
enterprise/apps/web-portal/src/lib/collab-room/agent-workflows.ts
enterprise/apps/web-portal/src/lib/collab-room/agent-reply.ts
enterprise/apps/web-portal/src/lib/collab-room/ma-agent-reply.ts
enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-workflows.test.ts
enterprise/apps/web-portal/src/lib/collab-room/__tests__/agent-reply.test.ts
enterprise/apps/web-portal/src/lib/collab-room/__tests__/ma-agent-reply.test.ts
```

- 不得碰的文件或函数：01-runtime 整树（尤其 `agenticx/core/workflow_engine.py` 的 `WorkflowEngine` 与 `WorkflowGraph`、`agenticx/studio/server.py` 任何段落）；06 的 `desktop/` 整树、`enterprise/apps/gateway/` 整树、`enterprise/apps/agent-runtime/` 整树；`enterprise/apps/web-portal/src/lib/collab-room/agent-executor.ts` 的 `runCloudAgentLoop` 本体（只调用不改）；`enterprise/apps/web-portal/src/lib/capability-packs-reader.ts` 的 `loadUserCapabilityView` 与 `PortalCapability` 联合（工作流桶在门户下发视图继续被忽略，不在本条放行）；`enterprise/apps/admin-console/src/lib/capability-pack-form.ts` 的 `CapabilityChoice` 与 `groupCapabilityChoices`（本条只在该文件尾部加 `workflowCapabilityId`，不大改类型）；`enterprise/packages/iam-core/src/repos/agents.ts` 中除种类正则与条数门以外的任何函数（含 `updateAgentMaSettings` 与员工登记路径）。
- 清单以外的改动一律先问用户。用户同意了，过门时加 `--allow-out-of-scope "原因"`，原因会记进台账。

## 10. 开放决策与默认落点

以下问题不阻塞实施，全部先按下表默认执行；需要改变默认时先修订本节再改代码。

| 编号 | 问题 | 默认落点（本条） | 改默认的触发条件 |
| --- | --- | --- | --- |
| OD-1 | 节点类型是否扩展到工具 / 知识检索 / 智能体 / 人工审批 | 只允许 `prompt`；其余在校验层报错 | 出现具体步骤级工具直调需求且有新的执行面证据时另立子条 |
| OD-2 | 工作流定义是否随智能体版本钉住 | 不钉：引用随智能体版本走，定义内容即时生效 | 审计要求复现历史执行口径时另设定义版本表 |
| OD-3 | 一个智能体可绑几条工作流 | 最多一条，校验层硬限 | 出现多工作流编排的真实场景证据时放松并补执行语义 |
| OD-4 | 分支 / 并行 / 条件 / `${}` 模板 | 不支持：单链顺序即全部语义，指令原文注入 | 有真实分支场景与结果判据定义时另立子条 |
| OD-5 | 桌面端与托管运行时执行 | 本条失败关闭：桌面不入队、托管路径不接管改走房间循环；托管运行时内执行与桌面本机执行均列跨树跟进（涉及 01-runtime Python 面，另行立项命名） | 跟进项立项后补执行钩子与对齐用例 |
| OD-6 | 工作流作者界面 | 本条仅管理 API 建改与表单勾选；演示建定义走 API | 产品排期出编排界面需求时另立子条 |
| OD-7 | 能力包是否收编工作流 | 不收编：成员与技能依赖两处一律拒绝并给明示错误 | 用户包治理口径变更时，连同门户下发视图一并改（同条） |

## 协调方口径（ED-112 阶段一，2026-12-17）

- OD-1 至 OD-7 默认落点全部接受：仅 prompt 节点单链、最多绑一条、能力包默认拒绝工作流。
- 阶段一（实体、存储、绑定门、管理面）单独合入，清单第 112 行不划线；阶段二执行链落地并复跑全链后再议划线。
- parity、inventory 与新 store 测试文件在第 9 节外，如实更新计数与覆盖，记 Allow-out-of-scope。
- 迁移尾号开工复核无撞号，实际使用 PG 0090 与 MySQL 0064。

## 协调方口径（ED-112 阶段二，2026-12-17）

- 阶段二执行链合入后，完整离线判定链（阶段一四组 + 门户三文件）在集成树复跑全绿才划清单第 112 行。
- 桌面与托管运行时内执行工作流为跨树跟进缺口，现行口径为失败关闭并明示，不冒充已执行。
