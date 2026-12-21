# near-team-workspace-master

Planned-with: GPT-6.3 Astra
Suggested-Impl-Model: 本文件是主规划，不直接实施
Plan-Kind: master

**文档类型：** 主规划。只定判断、差距、冻结契约、分层职责、子规划清单、波次和验收门。
**不是：** 实施清单。子规划按第 9 节的要求单独成文，先放 `pending/`，校验通过后再移到规划根目录实施。

**依据：** `research/near-team-workspace/brief.md`，用户提供的 16 张交互截图，代码基线 aa2504271。

---

## 1. 判断：做不做

### 1.1 已经有的（不得重做）

| 能力 | 已落地位置（路径 + 符号） | 依据 |
| --- | --- | --- |
| 团队和工牌 | `agenticx/team/registry.py` TeamRegistry | 2026-12-18-near-agent-team-master |
| 企业协作 | `enterprise/apps/web-portal/src/lib/collab-room/sql-store.ts` createRoom、createProject | sql-store.test.ts |

### 1.2 仍然缺的

| 编号 | 差距 | 证据（路径、符号、行号或复现方式） | 用户能感知的后果 |
| --- | --- | --- | --- |
| G-01 | 导航割裂 | `desktop/src/components/AvatarSidebar.tsx` VIEW_NAV_DEFS | 两个一级概念 |
| G-02 | 真人共享与管理 | `desktop/src/components/teams/api.ts` TEAM_SPACE_ACTOR 固定本机身份 | 无法跨账号接续、转让 |
| G-03 | 团队执行资源 | `TeamSpaceView.saveTeam` 只提交三个字段 | 无法从界面设置仓库和环境 |
| G-04 | 工作结果分散 | `TeamSpaceView` 只挂成员和流程 | 缺统一任务和产物视图 |
| G-05 | 流程默认打开工程表单 | `TeamFlowsPanel.submitCreate` 直接 setOpenFlow，`FlowCanvas` 同屏展示节点和边 | 不能直观地描述、复用和回看流程 |
| G-06 | 缺少项目总览首屏，个人项目与本机群聊未融合 | `TeamSpaceView` 自动跳入上次本机团队的 `Agent Flow`，顶部叠加两层 Tab，无新建总览页；`Team` 与 `GroupChatConfig` 彼此割裂 | 用户进入后直接看到一堆流程，找不到创建入口，且无法在一个项目内连贯使用群聊、事项、任务看板、Flow 和产物 |

### 1.3 结论

做。W1 单入口、共享团队会话、项目手动归属和团队管理；W2 团队执行资源与多 Agent 协同；W3 任务与产物双视图。先让真人能协作，再扩展执行和检索。

## 2. 参照：借什么、不借什么

| 参照来源（调研证据编号） | 借鉴 | 不借鉴 |
| --- | --- | --- |
| 用户图13–16 | 团队切换、邀请、配置和治理 | 不推断后台鉴权 |
| 用户图1–12 | 任务、产物、流程、常用 Agent | 不照搬图标和会员 |

## 3. 北极星与非目标

### 3.1 一句话

> 一个团队在多个可选项目中共用真人、Agent 和执行资源，不建项目也能派任务。

### 3.2 非目标（全计划有效，不得顺手做）

- 不自动合并或上传本机数据，不扩大项目、私聊或子群权限，不重做群聊、调度或云计算平台。

## 4. 分层职责

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| Near | 选择团队、展示成员和项目、复用共享会话 | 不自行授权 |
| 企业服务 | 认证、成员、归属、团队会话 | 不读个人本机团队 |
| Studio | 本地团队与流程 | 不代理企业账号 |

## 5. 冻结契约

子规划只能实现这些契约，不能改写。字段名、文件名、事件名、状态名、错误码都以本节为准。确实要改，先改这里，并在第 10 节记下原因。

### C-01 导航及共享会话

- `teams` 为唯一协作导航，关闭时恢复 `collab`。保留 `collab` 旧路由和全部项目入口；本机 `/api/teams` 与企业房间分域。仅 `room_kind=team`、`project_id=null`、未归档房间是共享团队，id 即团队 id，复用 `collabRoomList/Get`、`CollabRoomConversation`、`@Meta`。恢复选择必须重新验证列表，账号变化清空共享详情。
- 归属差距：G-01，G-02。回滚开关：桌面 `TEAM_SPACE_ENTRY_ENABLED`。

### C-02 企业团队管理

- `POST /api/desktop/team-workspaces`，IPC `teamWorkspaceCommand(input)`。联合类型 `{action:"create",title:string}` 或 `{action:"invite"|"transfer",team_id:string,user_id:string}` 或 `{action:"dissolve",team_id:string}` 或 `{action:"link"|"unlink",team_id:string,project_id:string}`。ID 为 ULID。成功 `data:{team_id:string}`，IPC `{ok:boolean,data?:{team_id:string},error?:string}`；400 无效输入，401 未登录，403 拒绝，404 不存在。服务端取租户和用户，真人成员角色 `owner|admin|member`。转让只允许 owner 给已加入的其他真人；解散、邀请限 owner/admin。事务锁团队，解散归档、成员退出而非删除。项目在现有 settings 记录 `team_id?:string`，仅项目所有者兼团队管理者显式关联，不能覆盖其他团队；仅列出已有权限的项目，不传播权限。解散移除关联。普通房间、项目主群不得变为团队。
- 归属差距：G-02。回滚：停用命令并回退该批代码，不删除数据。

ID 例外：`user_id` 按 `isValidCollabUserId` 接受 `/^[A-Za-z0-9_-]{1,64}$/`，兼容存量企业账号；团队和项目 ID 仍为 ULID。

### C-03 资源与工作视图

- 本机 PATCH `/api/teams/{id}` 沿用 `norms:string,repo_bindings:{kind:string,path:string}[],cloud_env:Record<string,unknown>`，只保存资源引用，禁止明文密钥；区分配置与运行。共享资源必须由企业端授权，禁止从本机自动发布。任务必须带团队 ID，可选项目 ID，执行记录和产物按同一上下文授权。后续波次接线前另行补齐执行端契约。
- 归属差距：G-03、G-04。回滚：回退对应波次，不变更存量任务。

### C-04 Agent Flow 工作台（G-05）

- 用户追加的图 3–7 优先于 W2。团队配置与 Agent Flow 分页；描述交给 `POST /api/flows/compose`，生成 v1.1 的步骤和说明，校验后才保存。手动为默认；每日定时复用 run_flow；仓库事件显式选定仓库后由本机 Studio 轮询。历史 `trigger_type` 允许 `manual|schedule|github`，无来源的老记录显示未知。
- 共享只在用户主动选择企业团队后发布只读快照。服务端确定作者和当前有效成员，接收者不继承本机权限、模型或触发器，复制前重新确认。回滚关闭 `FLOW_CANVAS_ENTRY_ENABLED`，暂停事件监听，原流程与记录不删除。

### C-05 项目空间总览与 5-Tab 统一工作台（G-06）

- 侧边栏唯一入口显示名更新为「项目空间」（英文 `Projects`），内部 `mainView` 仍保持 `"teams"` 兼容；`TEAM_SPACE_ENTRY_ENABLED=false` 时回退原 `"collab"`。
- 进入「项目空间」默认展示**项目总览首页**（不再自动跳进上次团队的 Flow 列表），单行顶部提供 `全部 / 个人项目 / 协作项目` 筛选、搜索和 `+ 新建项目` 主按钮。
- **个人项目 1:1 绑定本机群聊**：`Team` 新增可选字段 `group_id: str = ""`（`to_dict()` 为空时省略以兼容既有精确键断言）；`POST /api/teams` 支持可选布尔 `auto_create_group`（默认 `false`），为 `true` 且 `scope == "local"` 且 `app.state.group_registry` 可用时自动创建同名 `GroupChatConfig`（`routing="intelligent"`）并持久化 `group_id`；新增 `POST /api/teams/{team_id}/ensure-group` 为存量未绑定本机团队一键创建并绑定群聊（仅创建者可调用，已有则幂等返回）。当 `team.group_id` 存在时，增删 agent 成员同步 `GroupChatConfig.avatar_ids`，改名同步 `group.name`。
- **个人项目统一 5-Tab 工作台**：`对话`（项目助理与成员概览、一键进入项目群聊、未绑定旧项目提供一键开通群聊）、`任务总览`（真实聚合 `/api/groups/{group_id}/work-items` 事项与 `/api/flows/runs?team_id=...` 运行记录，提供看板/表格双视图与人手验收/暂停/恢复）、`Agent Flow`（复用 `TeamFlowsPanel`）、`产物空间`（真实调用 `/api/teams/{team_id}/artifacts` 与 `/content` 列表及正文预览）、`项目配置`（左侧分栏：成员与班底 / 规范与环境 / 项目操作）。
- **协作项目统一入口**：总览页兼容展示企业协作项目（`enterprise_projects`，点进 `openProject`）与企业共享团队（`room_kind="team"`，点进 `SharedTeamWorkspace` 并支持 `← 项目空间` 返回总览）；未绑定 Team 的存量本机专家群聊也在「个人项目」中兼容展示，可直接进入群聊。
- 回滚开关：`TEAM_SPACE_ENTRY_ENABLED` 与提交回退，不删既有团队、群聊或企业项目数据。

### C-06 项目 1:N 群聊、项目助理跨群视野与侧栏项目树（G-06 深化）

- **1:N 归属**：`GroupChatConfig` 新增可选字段 `team_id: str = ""`、`group_kind: str = ""`（`"main"` | `"sub"`）。一个项目可挂 1 个主群（`team.group_id` 指针兼容）+ 任意多个临时小群/单聊（`group.team_id == team.id`）。
- **后端路由**：
  - `GET /api/teams/{team_id}/groups`：返回所有归属该项目的群聊（主群排最前，其余按更新时间倒序）。
  - `POST /api/teams/{team_id}/groups`（`{name?, avatar_ids, actor?}`）：仅创建者；从本项目已登记的 agent 成员中校验并勾选 0..N 个 `avatar_id`（非本项目成员的 `avatar_id` 返回 422 `invalid_team_payload`）创建 `group_kind="sub"` 群聊；`name` 为空时由所选角色名或项目名自动命名。
  - `POST /api/teams/{team_id}/groups/adopt`（`{group_id, actor?}`）：仅创建者；将未归属（`team_id == ""`）的存量群聊归入本项目（已归属其他项目返回 409 `group_already_assigned`；群不存在 404 `group_not_found`）。
  - `POST /api/teams/from-group`（`{group_id, name?, actor?}`）：将未归属的存量群聊一键升级为个人项目，复制其现有 `avatar_ids` 为项目数字专家成员，并绑定 `team.group_id = group.id`、`group.team_id = team.id`、`group.group_kind = "main"`。
- **项目助理跨群视野**：`agenticx/team/project_context.py` 提供 `build_project_context_block(group_id)`，在 `meta_agent.py` 的群聊提示词拼装中调用；汇总同一 `team_id` 下其他群聊的最近消息片段与未验收事项（上限约 2000 字），严格按 `team_id` 隔离，绝不读取其他项目或非项目会话。
- **前端体验**：
  - `ProjectSpaceHome` 不再把未归属旧群聊平铺成项目卡片，而是底部默认折叠收纳为「未归属的历史群聊（N）」，支持「打开 / 归入项目 / 升级为项目」。
  - `ProjectDialogueWorkbench` 展示本项目所有群聊列表并提供「发起讨论」弹窗（从班底任选 1..N 个成员）。
  - `SidebarSpaces` 在左侧「空间」树中展示个人项目节点，展开即可直接切换该项目下的主群与历史小群。

## 6. 关键数据流

```mermaid
flowchart LR
  A[团队空间] --> B[本机团队与流程]
  A --> C[企业团队]
  C --> D[团队助理共享会话]
  C --> E[权限内关联项目]
  A --> F[原有全部项目]
  E --> G[原项目会话]
  F --> G
```

## 7. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 账号切换和旧请求回写 | 身份变化时销毁共享视图、校验最新请求 |
| 多人同时转让 | 事务内锁房间后重查权限及成员 |
| 项目内容泄漏 | 原项目 ACL 独立，归属不授权 |

## 8. 子规划清单

规划模型和实施模型由用户指定。用户没定的写「待用户指定」，不要替他填。

| 子规划 | 文件名（先放 `pending/`） | 内容 | 差距 | 波次 | 依赖 | 规划模型（用户指定） | 实施模型（用户指定） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| S-01 | 2026-12-20-ntw-01-workspace.plan.md | 协作工作台、房间治理、项目关联 | G-01/02 | W1 | 无 | GPT-6.3 Astra | GPT-6.3 Astra |
| S-Flow | 2026-12-20-ntw-flow-experience.plan.md | 流程工作台、构建和共享 | G-05 | W1.1 | S-01 | GPT-6.3 Astra | GPT-6.3 Astra |
| S-P1 | 2026-12-21-ntw-02-project-space-p1.plan.md | 项目空间总览、1:1 群聊绑定与 5-Tab 工作台 | G-04/06 | W2 | S-Flow | Gemini Neon | Gemini Neon |
| S-P2A | 2026-12-21-ntw-03-workbench-p2.plan.md | 对话工牌工作台（工作详情、能力配置与自动组队） | G-06 | W3 | S-P1 | Gemini Neon | Muse Ember 1.1 |
| S-P2B | 2026-12-21-ntw-04-resources-p2.plan.md | 规范/仓库/云环境编辑与流程执行上下文注入 | G-03 | W3 | S-P1 | Gemini Neon | Muse Ember 1.1 |
| S-P3 | 2026-12-21-ntw-05-global-board-p3.plan.md | 项目空间首页跨项目全局任务看板/表格 | G-04 | W3 | S-P1 | Gemini Neon | Muse Ember 1.1 |

**合入顺序：** 依次推进，用户指定同一模型处理跨端权限一致性和界面交互。

**起草节奏：** 只起草当前这一波的子规划。上一波合入后，再按实际落地的接口起草下一波。

### 验收门

每一波写明由谁验证。验证人由用户指定，不能是这一波的实施模型。

| 波次 | 进入下一波的条件 | 验证人（用户指定） |
| --- | --- | --- |
| W1 | S-01 的桌面测试与企业团队测试通过；双账号验收另报 | script |
| W1.1 | 流程创建、历史、三类触发、企业成员隔离测试通过 | script |
| W2 | S-P1 后端 1:1 绑定与同步 pytest + 桌面项目空间总览与 5-Tab 工作台 vitest 全绿 + 视觉验证 | script |
| W3 | S-P2A / S-P2B / S-P3 全部子任务由 Muse Ember 1.1 并行实施，Gemini Neon 独立复核 diff、跑全套测试与视觉截图 | Gemini Neon |

## 9. 子规划必须包含的内容

1. 标题，随后四行：`Planned-with`、`Suggested-Impl-Model`、`Plan-Kind: sub`、`Parent-Plan: 2026-12-20-near-team-workspace-master`。
2. Goal：一句话。
3. 根因与证据：对应的 G-编号，实际读过的文件路径、符号、行号。
4. In scope / Out of scope：Out of scope 至少包含第 3.2 节里相关的条目。
5. 契约引用：实现哪些 C-编号，字段原样照抄。
6. 改动清单：文件路径、函数或类名、锚点代码、改之前和改之后。
7. FR / NFR / AC：每条 FR 至少一条 `AC-<FR 号>.<序号>`，写明测试文件、测试函数、断言点。
8. 测试命令：能直接复制运行。
9. 完成判定：一条命令，退出码为 0 就算这份子规划做完了。验证人运行的就是这一条。
10. 回滚方式。
11. 越界边界：不得碰的文件或函数。

一个子规划最多跨两个技术栈。跨三个就拆开。

## 10. 变更记录

| 日期 | 变更 | 原因 |
| --- | --- | --- |
| 2026-12-20 | 初稿 | 用户确认多项目可选归属 |
| 2026-12-20 | C-02 区分用户与资源 ID | `desktop-collab-room-http.ts` 明确存量用户可为短 ID |
| 2026-12-20 | 新增 C-04、W1.1 | 用户指定先简化流程创建、分享、查看与运行 |
| 2026-12-21 | 新增 G-06、C-05 与 S-P1 | 用户确认将「团队空间」统一为「项目空间」（个人项目 + 协作项目），个人项目自动 1:1 绑定本机群聊，并提供总览首屏与 5-Tab 工作台 |
