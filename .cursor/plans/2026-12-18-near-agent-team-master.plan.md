# Near 团队能力补齐 Master Plan

Planned-with: DeepSeek V4.1 Flash 1214（原规划，飞书文档）
Suggested-Impl-Model: GLM-5.4（沿用前序约定：子规划与实施统一使用）
Plan-Kind: master
Status: active
Plan-Id: 2026-12-18-near-agent-team-master

> 来源：对标某代码协作产品的 Agent Team 能力后形成的产品规划（飞书文档 rev 1，2026-12-18），本文是落盘到仓库的执行版 master plan，只定判断、冻结契约、子规划清单、波次与验收门，不写具体改哪一行。
> 代码基线：`main` @ `0d96ca185`（2026-12-18 拉取后复核）；开发分支 `feat/near-agent-team`。
> **执行约定：** 逐份推进：写一份 subplan、做一份、提交一个 commit，不并行。子规划与实施都由独立 subagent 完成（模型按前序约定记 `GLM-5.4`），主会话审 subplan、独立复跑测试、看 diff、决定验收；前一份验收通过后才规划下一份，下一份以前几份实际落地的接口为准。中间不需逐份请示，全部完成后由主会话做端到端验收，再问用户是否合入 main / push。本文档是本系列唯一的状态与验收控制点。

## 判断：做不做

### 已经有的（不得重做）

数字专家与人设、专家群聊与团队模板、群内调度与工作项、子智能体团队、定时任务、企业协作与云端执行、企业 workflow、知识与产物、飞书连接器九项能力均已落地，位置见下方「现状盘点」表。本次全部沿用，不重做、不替换。

### 仍然缺的

| 编号 | 差距 | 证据（路径、符号） | 用户能感知的后果 |
|---|---|---|---|
| G1 | 没有以团队为主键的对象与空间入口 | `agenticx/runtime/group_router.py`（组长只在群聊上下文内存在） | 建好的班底散在各处，换一个群就得重搭 |
| G2 | 角色配置没有导师归属，也没有版本与回滚 | `agenticx/avatar/registry.py`（`AvatarConfig` 无版本字段） | 角色提示词改坏了无法恢复，也说不清是谁改的 |
| G3 | 没有团队助理，不能读仓库自动搭班 | `desktop/src/components/groups/group-templates.ts`（静态模板） | 只能手工逐个建角色 |
| G4 | 协作步骤不能沉淀为多角色流程，没有画布，不能定时运行 | `enterprise/packages/config/src/workflow-definition.ts`（节点只允许 `prompt`）、`desktop/src/components/automation/types.ts`（`AutomationTask` 为单条 prompt） | 固定流程每次都要人手重排，无法复用 |
| G5 | 流程运行没有人工确认、条件退回和产物落盘 | `enterprise/apps/web-portal/src/lib/collab-room/agent-workflows.ts`（单链执行） | 关键步骤没人把关，出错只能整条重来 |
| G6 | 没有团队级产物空间 | `SessionArtifactList`、`RunArtifactList`（产物按会话组织） | 团队成果找不到、说不清来源 |
| G7 | 没有邀请链接与可安全分享的能力包 | `chat_session_shares`（一次性快照分享） | 团队配置无法安全地交接给他人 |
| G8 | 团队与飞书群没有绑定，群里没有团队助理入口 | gateway feishu connector（只做个人会话连接） | 在飞书群里叫不动团队 |

### 结论

做。分六波交付，每一波单独可验收、可回退：先立团队对象与工牌版本（波 1），再补桌面入口与团队助理（波 2），然后是流程定义与运行（波 3）、画布与定时（波 4）、产物与分享（波 5）、飞书入口（波 6）。每一波都以前一波实际落地的接口为准。

## Goal

把「团队」做成 Near Desktop 的一等对象：团队有成员与真人导师、有可版本化回滚的角色工牌、有独立的团队助理入口与读仓库自动搭班能力；固定协作步骤可沉淀为多角色 Agent Flow（含人工确认、条件退回、产物落盘），可画布核对、可试跑、可在本地或云端定时运行；团队成果沉淀到团队级产物空间，可邀请协作、可作为能力包安全分享，并支持飞书群 @ 团队助理。

## Root cause

### 现状盘点

| 能力 | 证据（路径/符号） | 缺什么 |
|---|---|---|
| 数字专家与人设 | `agenticx/avatar/registry.py`（`AvatarConfig`、`AvatarRegistry`，YAML 落盘 `~/.agenticx/avatars/<id>/`）、`desktop/src/components/AvatarSettingsPanel.tsx` | 配置归属个人本机，按「专家」维度而非「团队」维度；无导师归属与版本 |
| 专家群聊与团队模板 | `desktop/src/components/groups/group-templates.ts`（静态模板）、`group-template-creation.ts`（批量创建 + 回滚）、Studio `/api/groups` | 模板是静态角色预设，不会读仓库或目标动态搭班 |
| 群内调度与工作项 | `agenticx/runtime/group_router.py`（组长 Meta 路由、@ 指派）、`agenticx/studio/server.py` L8400-L8875 群接口与 `human-members`/`work-items` | 组长只在群聊上下文内存在，无整队能力注册表与独立入口 |
| 子智能体团队 | `agenticx/runtime/team_manager.py`（并发/深度/超时）、`desktop` SubAgentPanel / SpawnsColumn | 面向单次任务的动态 spawn，不是可沉淀的职能团队 |
| 定时任务 | `desktop/src/components/automation/types.ts`（`AutomationTask` = 单 prompt + frequency + workspace/model） | 只能定时跑一条 prompt，不能跑多角色 Flow |
| 企业协作与云端执行 | `enterprise/apps/web-portal/src/lib/collab-room/{types.ts,sql-store.ts,agent-workflows.ts,agent-executor.ts}`、桌面 `ProjectCollabView` 等 | 依赖企业账号、租户内房间，不是桌面本地团队空间 |
| 企业 workflow | `enterprise/packages/config/src/workflow-definition.ts`（v1.0，节点只允许 `prompt`，单链，无分支/条件/人工节点） | 无多角色负责人、无画布、无 human_confirm、无产物落盘 |
| 知识与产物 | 多脑知识/Wiki、`SessionArtifactList`、`RunArtifactList`、`desktop-share-artifacts.ts`、`chat_session_shares` | 产物按会话组织；分享是一次性快照，不是团队级资产 |
| 飞书 | 桌面个人会话绑定 sidecar、gateway feishu connector | 无「团队 ↔ 飞书群」绑定与群里 @ 团队助理 |

### 根因

现有能力散落在群聊、定时任务、企业协作房间与会话分享四处，彼此没有以「团队」为主键串起来。缺的不是单点功能数量，而是团队对象模型与一条可沉淀的流程执行链路。

## 北极星与非目标

- 北极星：用户在 Near 里建一支团队、指定导师维护角色工牌，一句话生成多角色 Agent Flow，在人工确认节点停顿、批准后继续，最终产物沉淀在团队空间并可安全分享。
- 非目标：不做模型训练/微调，不替换 LLM 提供方与路由；不新建独立网关、权限体系或团队平台服务（沿用 Studio API / Enterprise Gateway / Portal 边界）；不替换数字专家、专家群聊、子智能体与企业房间；不做跨租户数据混用，不把本地个人会话数据默认上传企业侧。

## 分层职责

| 层 | 负责 | 不负责 |
|---|---|---|
| 团队对象层（SDK/Studio） | Team、TeamMember、导师与工牌版本、TeamAssistant 能力注册表、团队规范/仓库/云环境配置、本地持久化 | 不渲染 UI，不直接调用模型 |
| 编排执行层 | WorkflowDefinition v1.1 校验、FlowRun 状态机、人工确认门、条件退回、产物汇总；本机与云端执行器复用同一状态机 | 不定义新的审批体系（复用审批收件箱与 Portal） |
| 产物与分享层 | ArtifactSpace 聚合与版本、邀请链接、能力包导出/导入、秘密过滤与审计 | 不把原始会话/知识正文/凭据打进能力包 |
| 入口层（桌面/飞书/企业） | Near 团队空间与导师卡片、Flow 画布与试跑、产物空间视图、飞书群绑定入口；企业 portal 兼容 | 不复制一套后端执行逻辑 |

## 冻结契约

### C-01 Team 对象

- 本地团队持久化根目录：`~/.agenticx/teams/<team_id>/team.yaml`（按 `AGX_HOME` 解析，复用 `agenticx/avatar/registry.py` 的路径解析风格）。
- 字段：`id`、`scope`（`"local"` | `"tenant"`）、`name`、`description`、`norms`（团队规范文本）、`repo_bindings`（list，元素 `{path, kind}`）、`cloud_env`（对象，可为空）、`created_by`、`created_at`、`updated_at`。
- API 根路径：`/api/teams`（Studio `agenticx/studio/server.py` 注册）。
  - `GET /api/teams` → `{teams: [...]}`
  - `POST /api/teams`（body `name`，可选 `description/norms/repo_bindings/cloud_env`）→ `{team: {...}}`
  - `GET /api/teams/{team_id}` → `{team: {...}, members: [...]}`
  - `PATCH /api/teams/{team_id}`（可改 `name/description/norms/repo_bindings/cloud_env`）→ `{team: {...}}`
  - `DELETE /api/teams/{team_id}` → `{ok: true}`
- 错误码：不存在 → HTTP 404 `detail="team_not_found"`；重名 → HTTP 409 `detail="team_name_conflict"`；非法字段 → HTTP 422。
- 回滚开关：`AGX_TEAM_SPACE`（默认开启）；关闭时 `/api/teams*` 返回 404，旧群聊与专家行为不变。

### C-02 TeamMember 与导师制 / 工牌版本

- 成员存储：`~/.agenticx/teams/<team_id>/members.yaml`；成员字段：`team_id`、`member_id`、`member_kind`（`"agent"` | `"human"`）、`avatar_id`（agent 必填）、`user_id`（human 必填）、`role_key`、`role_name`、`mentor_user_id`、`co_mentors`（list[str]）、`card_version`（int，从 1 起）、`card`（`{prompt, tools, skills, brains}`）、`card_history`（list，元素 `{version, card, updated_by, updated_at}`）。
- 工牌即配置版本：修改 `card` 必须先生成新版本并写 `card_history`；回滚到指定版本 = 追加一条新版本（其 `card` 等于目标版本），不回删历史。
- API：
  - `GET /api/teams/{team_id}/members` → `{members: [...]}`
  - `POST /api/teams/{team_id}/members`（`member_kind` + 对应 id，可选 `role_key/role_name/mentor_user_id/co_mentors/card`）→ `{member: {...}}`
  - `PATCH /api/teams/{team_id}/members/{member_id}`（改 `card` / 导师）→ `{member: {...}}`
  - `GET /api/teams/{team_id}/members/{member_id}/card/diff?version=N` → `{from_version, to_version, changes: [{field, before, after}]}`（当前激活版本 vs 指定历史版本，用于发布前 diff 预览）
  - `POST /api/teams/{team_id}/members/{member_id}/card/rollback`（body `version`）→ `{member: {...}}`
  - `DELETE /api/teams/{team_id}/members/{member_id}` → `{ok: true}`
- 错误码：团队不存在 404 `team_not_found`；成员不存在 404 `team_member_not_found`；版本不存在 404 `card_version_not_found`；无权限 403 `mentor_permission_denied`。
- 权限语义：`mentor_user_id` 或 `co_mentors` 包含当前操作者可改该成员工牌；团队管理员（本地为团队创建者）可改成员与团队设置；普通成员只读。本地模式下操作者由请求头/请求体 `actor` 传入，缺省为 `"local-owner"`（兼容单人桌面使用）。
- 兼容：`AvatarConfig` 不新增导师字段；同一 avatar 在不同团队可持不同工牌。

### C-03 TeamAssistant 能力注册表

- 挂在 Team 下：`assistant` 字段 `{model, capability_registry: [{role_key, role_name, skills, tools, deliverables, boundaries}], entry_bindings}`；随 `team.yaml` 持久化。
- API：`GET/PUT /api/teams/{team_id}/assistant`；注册表内容可注入团队助理系统提示（只读上下文）。
- 冷启动建队：`POST /api/teams/{team_id}/assistant/propose`（body `{repo_path?, goal}`）返回岗位方案 `{roles: [...]}`；`POST /api/teams/{team_id}/assistant/apply` 批量创建成员，失败时整体回滚（删除本次已创建成员，返回错误）。

### C-04 工作流定义 v1.1

- 位置：`enterprise/packages/config/src/workflow-definition.ts`。`version` 接受 `"1.0.0"` 与 `"1.1.0"`；`"1.0.0"` 行为与现有校验完全一致（回归不破）。
- v1.1 节点类型：`prompt`（沿用）、`role_step`（`config: {agent_id, instruction, input_refs?, output_contract?}`）、`human_confirm`（`config: {approver, summary?, allow_return?, on_timeout?}`）、`condition`（`config: {predicate, true_target, false_target}`）、`artifact_out`（`config: {title_template, path_template, source_node}`）。
- 边：`prompt` / `role_step` / `artifact_out` 的出边沿用线性约束；`condition` 必须有两条带 `branch: "true" | "false"` 的出边指向 `true_target` / `false_target`，`branch` 字段仅 `condition` 节点出边允许；`human_confirm` 最多一条默认出边 + 可选 `branch: "return"` 退回边。
- 节点上限 `WORKFLOW_NODE_MAX = 20`；`WORKFLOW_INSTRUCTION_MAX = 4000` 沿用。

### C-05 FlowRun 状态机

- 状态：`running` | `waiting_human` | `succeeded` | `failed` | `returned` | `cancelled`。
- `human_confirm` 节点必须挂起为 `waiting_human`，不存在跳过配置；决策接口：`POST /api/flows/runs/{run_id}/decision`（body `{approved: bool, comment?}`），未挂起或重复决策 → 409 `flow_run_not_waiting`。
- `condition` 判定为假时触发 `return` 分支并记录退回节点，不重跑其他已通过分支。
- `artifact_out` 汇总节点产物写入产物空间并回填 `artifact_refs`。
- 本机执行入口（Studio）与云端执行器（enterprise `agent-executor` / `agent-workflows`）共用同一状态名与请求/响应字段；首版本机实现落 Studio。

### C-06 ArtifactSpace

- 记录字段：`team_id, artifact_id, path, title, mime, digest, version, source_kind（session | flow_run | upload）, source_run, source_member, created_at`。
- 落盘：`~/.agenticx/teams/<team_id>/artifacts/`（索引 `index.json`）；同名同 digest 去重，内容变化生成新 `version`。
- API：`GET /api/teams/{team_id}/artifacts`、`POST /api/teams/{team_id}/artifacts`（上传/登记）、`GET /api/teams/{team_id}/artifacts/{artifact_id}`。

### C-07 邀请与能力包

- 邀请链接：`POST /api/teams/{team_id}/invites`（body `{role, expires_at?}`）→ `{invite_id, token, url, role, expires_at}`；`POST /api/teams/invites/accept`（body `{token, actor}`）加入团队；过期/撤销 → 410 `invite_expired`。
- 能力包：导出 Team/Flow 为 bundle，默认排除原始会话、知识库正文、凭据；沿用 `desktop/electron/desktop-share-artifacts.ts` 的文件名与密钥过滤口径；导出/导入/下载写审计事件；分享链接可撤销（`chat_session_shares` 口径）。

### C-08 飞书群绑定

- `POST /api/teams/{team_id}/channels/feishu` 登记 `{chat_id, binding_id}`；入站 @ 团队助理事件走 sidecar 事件通道，回传进展卡携带 `team_id`、`run_id`、产物入口。首版只做绑定与状态查询 API，不新造消息协议。

> 实施核对（2026-12-18）：仓库里不存在名为「sidecar 事件通道」的组件。飞书入站的现有形态是 `agx feishu` 子进程经 WebSocket 长连接进入 `agenticx/gateway/feishu_longconn.py`，另一条是 `/webhook/feishu` 回调网关，两处都不解析 @ 提及，也没有现成的卡片构造函数。按本节最后一句，首版只交付绑定登记、状态查询与进展卡的数据构造（见 `2026-12-18-nat-11-feishu-group-entry.plan.md`）；入站 @ 团队助理事件的分发需要一份改动连接器的单独规划，届时再修订本节措辞与波 6 的验收门。

## 子规划清单

| 文件名 | 内容 | 对应缺口 | 波次 | 依赖 | 规划模型 | 实施模型 |
|---|---|---|---|---|---|---|
| `2026-12-18-nat-01-team-registry.plan.md` | Team / TeamMember / 导师与工牌版本 / 团队规范仓库云环境字段 + 本地持久化 + Studio `/api/teams*` + 测试 | G1 G2 | 波 1 | 无 | GLM-5.4 | GLM-5.4 |
| `2026-12-18-nat-02-avatar-card-sync.plan.md` | 工牌发布/回滚同步到对应 AvatarConfig 与群成员生效路径 | G2 | 波 1 | nat-01 | GLM-5.4 | GLM-5.4 |
| `2026-12-18-nat-03-team-space-ui.plan.md` | Near Desktop 团队空间、成员与角色卡片导师配置（diff 预览、版本、回滚） | G1 G2 | 波 2 | nat-01/02 | GLM-5.4 | GLM-5.4 |
| `2026-12-18-nat-04-team-assistant.plan.md` | TeamAssistant 能力注册表、冷启动岗位方案与批量建队整体回滚 | G3 | 波 2 | nat-01 | GLM-5.4 | GLM-5.4 |
| `2026-12-18-nat-05-flow-definition-v11.plan.md` | WorkflowDefinition v1.1 校验与规范化（兼容 v1.0） | G4 G5 | 波 3 | 无 | GLM-5.4 | GLM-5.4 |
| `2026-12-18-nat-06-flow-runner.plan.md` | FlowRun 状态机、human_confirm 门、condition 退回、artifact_out 汇总、Studio API | G4 G5 | 波 3 | nat-05 | GLM-5.4 | GLM-5.4 |
| `2026-12-18-nat-07-flow-canvas-ui.plan.md` | Near Desktop Flow 画布、自然语言生成草稿、手动试跑（复用 RunGraphCanvas） | G4 | 波 4 | nat-05/06 | GLM-5.4 | GLM-5.4 |
| `2026-12-18-nat-08-flow-schedule.plan.md` | Flow 定时运行（本地 automation + 云端 agent-schedules） | G4 | 波 4 | nat-06 | GLM-5.4 | GLM-5.4 |
| `2026-12-18-nat-09-artifact-space.plan.md` | 团队产物空间聚合、digest/版本、来源 run/member 追溯 | G6 | 波 5 | nat-01/06 | GLM-5.4 | GLM-5.4 |
| `2026-12-18-nat-10-share-and-bundle.plan.md` | 邀请链接、Team/Flow 能力包导出导入、秘密过滤与审计 | G7 | 波 5 | nat-01/05 | GLM-5.4 | GLM-5.4 |
| `2026-12-18-nat-11-feishu-group-entry.plan.md` | 团队 ↔ 飞书群绑定、@ 团队助理进展卡入口 | G8 | 波 6 | nat-01/06 | GLM-5.4 | GLM-5.4 |

> 只起草当前波次的子规划；前一波落地的接口进代码后再起草下一波，避免后续子规划建立在未落地的接口上。波 3 的 `nat-05` 只依赖主规划契约，可与波 1/2 独立，但按本系列串行约定排在后面执行。

## 验收门

| 波次 | 进入下一波的条件（可执行检查） | 验证人 |
|---|---|---|
| 波 1 | `nat-01` 专属 pytest 全绿 + 冷启动 `agx serve` 冒烟 `/api/health` 200 且 `/api/teams` 可建队读回；`nat-02` 发布/回滚工牌后群成员侧读到新配置且回滚生效，专属 pytest 全绿；`AGX_TEAM_SPACE=0` 时 `/api/teams*` 返回 404 | 主会话独立复跑 + 独立评审 subagent（脚本验证为主） |
| 波 2 | 桌面 `npm run build` / 相关 vitest 通过；团队空间可建队、指定导师、卡片 diff 预览与回滚；冷启动 propose/apply 失败整体回滚测试通过 | 主会话独立复跑 + 独立评审 subagent |
| 波 3 | `validateWorkflowDefinition` v1.0 回归用例与 v1.1 新用例全绿；FlowRun 人工节点不可绕过（无 decision 不前进）、批准继续、拒绝退回补证据、artifact_out 落空间测试通过 | 主会话独立复跑 + 独立评审 subagent |
| 波 4 | 桌面画布/试跑构建通过；定时触发能产生 FlowRun 并落产物 | 主会话独立复跑 + 独立评审 subagent |
| 波 5 | 产物追溯 run/member 可查；邀请链接按角色加入、过期拒绝；能力包导出不含原始会话/知识正文/凭据且可导入 | 主会话独立复跑 + 独立评审 subagent |
| 波 6 | 飞书群绑定与回传进展卡 API/事件测试通过；端到端冒烟通过 | 主会话独立复跑 + 用户最终验收 |

## 风险与对策

| 风险 | 对策 | 回滚 |
|---|---|---|
| 导师改坏全员工牌 | 工牌发布先 diff 预览再落新版本，保留历史版本 | 一键 `card/rollback` 追加回目标版本 |
| 多角色 Flow 失控 | 复用 `team_manager` 并发/深度/超时约束；节点上限 20；human_confirm 强制断点 | 停用 Flow 或取消 run，保留已产出产物 |
| 本地团队与企业房间双写不一致 | `scope` 区分，双域独立、单向导出，不做双向同步 | 按 scope 丢弃发布副本 |
| 分享泄露敏感信息 | 复用分享过滤器；能力包默认排除会话/知识正文/凭据；可撤销可审计 | 撤销链接并清理导入副本 |
| 存量兼容 | v1.0 workflow 原样可跑；旧群/旧 avatar 缺省无导师；开关 `AGX_TEAM_SPACE` 默认开 | 关开关即回到旧行为 |

## 变更记录

- 2026-12-18：初版落盘（来自飞书产品规划，冻结 C-01 至 C-08，拆出 11 份子规划分 6 波）。
- 2026-12-18：补「判断：做不做」一节，把子规划清单引用的差距编号 G1 至 G8 写明确；补 `Plan-Kind` 头部字段。契约内容未变。
- 2026-12-18：C-08 实施核对——仓库里没有「sidecar 事件通道」，飞书入站入口不解析 @ 提及。首版按契约只做绑定、状态查询与进展卡数据构造，入站分发延后到单独规划（详见 C-08 下的核对说明）。
- 2026-12-18：C-05 首版本机实现的三处取舍（详见 `2026-12-18-nat-06-flow-runner.plan.md` 第 10 节）：`human_confirm.on_timeout` 的取值在首版不生效，运行一直等到有人决策或被取消；节点只做一步不带工具的模型调用；等待确认的运行不汇入现有审批收件箱，决策记录写在运行记录里。
- 2026-12-18：C-04 实施评审后的规则补充（详见 `2026-12-18-nat-05-flow-definition-v11.plan.md` 第 10 节）：出边规则对没有任何出边的节点同样适用；`human_confirm` 同时配置 `allow_return=false` 与 `on_timeout=return` 时拒绝；环路检测覆盖只能经 false 边或 return 边到达的区域。
