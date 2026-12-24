# project-super-agent-master

Planned-with: Gemini Neon
Suggested-Impl-Model: 本文件是主规划，不直接实施
Plan-Kind: master

**文档类型：** 主规划。只定判断、差距、冻结契约、分层职责、子规划清单、波次和验收门。
**不是：** 实施清单。实施以三个子规划为准。

**依据：** 用户 2026-12-24 产品体验确认：新建项目应极简（选头像 + 填名称），创建后直接进入与该项目专属 Super Agent（默认名「团队助理」，可随时改名）的 1:1 对话；项目目标、工作规范、关联仓库与组队均可通过对话完成，同时保留顶部项目切换下拉与四栏「项目配置」页面做可视化管理。

---

## 1. 判断：做不做

### 1.1 已经有的（不得重做）

| 能力 | 已落地位置（路径 + 符号） | 依据 |
| --- | --- | --- |
| 项目 CRUD 与持久化 | `agenticx/team/registry.py` `Team`、`TeamRegistry.create_team`、`update_team` | `team.yaml` 已有 `description`、`norms`、`repo_bindings`、`cloud_env`、`assistant`、`group_id` |
| 仓库扫描与角色自动组队 | `agenticx/team/assistant.py` `propose_team_roles`、`apply_team_roles` | 已有技术栈探测与批量成员创建/回滚 |
| 规范/仓库/环境表单编辑器 | `desktop/src/components/teams/ProjectResourcesEditor.tsx` | 已有明文密钥拦截与 `updateTeam` 落盘 |
| 侧栏项目树与全局导航 | `desktop/src/components/sidebar/SidebarSpaces.tsx`、`desktop/src/store.ts` `openTeamSpace` | 已有三段点击与主群/讨论组树 |
| 项目任务提要与独立任务 Tab | `agenticx/team/task_feed.py`、`desktop/src/components/work-panel/TaskExecutionDetail.tsx` | 已有委派与图任务全过程展示 |

### 1.2 仍然缺的

| 编号 | 差距 | 证据（路径、符号、行号） | 用户能感知的后果 |
| --- | --- | --- | --- |
| G-01 | 新建项目表单过重且无项目头像 | `desktop/src/components/teams/ProjectSpaceHome.tsx:515-635` 新建弹窗要求先选大卡片类型并填名称、目标、规范；`Team` 模型无 `avatar_url` 字段 | 创建项目门槛高，列表与切换器缺少项目视觉辨识度 |
| G-02 | 每个项目缺少可真实对话的专属 Super Agent（团队助理）会话 | `Team.assistant` 仅保存静态配置字典；无 `team-pm:<team_id>` 隔离会话、无开场引导与关联仓库动作卡、也无对话式改目标/规范/仓库/组队工具 | 建完项目停留在静态概览页，无法像项目经理一样聊天推进建队与配规范 |
| G-03 | 项目切换下拉与「项目配置」入口层级不够聚焦 | `PersonalProjectWorkspace.tsx:398-460` 设置侧栏仅 3 项且混在主工作台页签内；顶栏下拉无头像与底部配置入口 | 想改项目头像、成员、规范、仓库、环境时入口分散 |

### 1.3 结论

做。按三波推进：
- **W1（极简建项 + 项目头像）**：`Team` 模型支持 `avatar_url` 与默认 `assistant.name = "团队助理"`；新建项目弹窗精简为头像选择器（内置 8 款预设 + 自定义上传）+ 名称输入（`0/20`），全链路展示项目头像。
- **W2（每项目专属 Super Agent 1:1 对话 + 对话式项目管理）**：实现 `team-pm:<team_id>` 专属会话创建/开场引导、Meta-Agent 运行时项目上下文注入与 3 个项目管理工具；建项后直达与团队助理 1:1 聊天，侧栏项目树置顶「团队助理 · Super Agent」。
- **W3（带头像项目切换下拉 + 四栏「项目配置」视图）**：顶部项目下拉呈现头像与底部「项目配置」入口，设置页升级为清晰的四栏结构（项目概览/工作规范/代码仓库/云端开发环境），与对话式修改双向实时同步。

## 2. 参照：借什么、不借什么

| 参照来源 | 借鉴 | 不借鉴 |
| --- | --- | --- |
| 极简建项 + 专属团队助理开场对话体验（用户 2026-12-24 交互反馈） | 头像+名称 2 秒建项；进门直达团队助理 1:1 聊天与内嵌关联仓库卡片；对话改规范与组队；带头像项目切换器 + 四栏项目配置 | 不引入外链图床（内置本地 SVG/渐变预设）；不破坏 Near 既有 1:N 项目群聊与多窗格能力 |

## 3. 北极星与非目标

### 3.1 一句话

> 2 秒选头像起名即可建项目，进门就和本项目专属「团队助理（Super Agent）」像项目经理一样边聊边关联仓库、定规范、招专家、派任务，并随时可在四栏「项目配置」中可视化管理。

### 3.2 非目标（全计划有效，不得顺手做）

- 不改动全局 Meta-Agent（Near）的普通单聊行为与历史会话隔离。
- 不改动企业协作项目的云端鉴权协议。
- 不在未获确认时修改用户既有的 `ChatPane.tsx` / `WorkPanel.tsx` 未提交改动（若 W2 触及 `ChatPane.tsx`，必须逐行保全全部 16 个用户既有 hunk）。

## 4. 分层职责

| 层 | 负责 | 不负责 |
| --- | --- | --- |
| `agenticx/team/registry.py` | `Team.avatar_url` 字段与 `assistant.name` 默认值（`"团队助理"`）读写校验 | 不管理聊天会话 |
| `agenticx/team/project_manager.py`（新增） | 为 `team-pm:<team_id>` 拼装项目上下文提示词块、提供 3 个项目管理工具定义与分发执行、生成首次开场引导消息 | 不接管群聊路由 |
| `agenticx/studio/team_routes.py` & `server.py` | 暴露 `POST /api/teams/{team_id}/assistant/session`；在 `/api/chat` 的 Meta 分支挂载 `team-pm:<team_id>` 提示词与工具 | 不改变现有分身与群聊接口契约 |
| Desktop `teams/` & `sidebar/` & `ChatPane.tsx` | 极简建项弹窗、项目头像展示、团队助理 1:1 窗格与开场仓库引导卡、侧栏置顶项、四栏项目配置页 | 不在前端绕过后端直接写 `team.yaml` |

## 5. 冻结契约

### C-01 项目头像与团队助理元数据

- `Team` 新增可选字符串字段 `avatar_url: str = ""`（允许预设标识 `preset:<id>`、本地 `data:image/...` 或相对静态路径，最大长度 512KB；为空时前端回落默认预设）。
- `Team.assistant` 新增可选字符串字段 `name`（默认 `"团队助理"`，上限 32 字）与 `session_id`（绑定的团队助理专属会话 ID）。
- `POST /api/teams` 与 `PATCH /api/teams/{team_id}` 均接受 `avatar_url`；`create_team` 允许 `description`/`norms` 留空。

### C-02 团队助理专属会话（`team-pm:<team_id>`）

- 会话归属标识固定为 `avatar_id = f"team-pm:{team_id}"`。
- 新增幂等接口 `POST /api/teams/{team_id}/assistant/session`：若 `team.assistant.session_id` 对应的会话仍存在则直接返回；否则创建新会话（`avatar_id = f"team-pm:{team_id}"`，`name = f"{team.name} · {assistant_name}"`），写入开场欢迎消息（含 `metadata: {"project_onboarding": {"team_id": team_id, "team_name": team.name, "dismissed": False}}`），将 `session_id` 持久化到 `team.assistant`，返回 `{"ok": True, "session_id": sid, "assistant_name": assistant_name, "created": bool}`。

### C-03 项目经理对话式工具

仅对 `avatar_id == f"team-pm:{team_id}"` 的会话开放以下 3 个工具（严格锁定到当前 `team_id`，禁止跨项目越权修改）：
1. `project_update_profile(description?, norms?, assistant_name?)`：更新项目目标、工作规范或团队助理名称。
2. `project_bind_repo(path, kind?)`：追加或更新项目的代码仓库 / 本地目录绑定（`kind` 为 `"git"` 或 `"local"`）。
3. `project_assemble_team(repo_path?, goal?, apply?)`：调用既有 `propose_team_roles` 预览推荐专家角色；当 `apply=True` 时调用 `apply_team_roles` 批量落盘成员并同步项目主群成员列表。

### C-04 项目头像预设与四栏配置导航

- 前端提供 `desktop/src/components/teams/project-avatars.ts`：内置 8 款纯本地矢量/渐变预设头像（`preset:meadow` 等），零外部网络依赖，外加自定义本地图片上传。
- 项目配置页左侧固定 4 个导航项：`overview`（项目概览：头像/名称行内编辑 + 成员与角色表）、`norms`（项目工作规范与目标）、`repos`（代码仓库与本地目录）、`env`（云端开发环境与变量）。

## 6. 子规划清单与推荐实施模型

| 子规划文件 | 波次 | 模型 | 理由 |
| --- | --- | --- | --- |
| `2026-12-24-psa-01-light-create-and-avatar.plan.md` | W1 | Muse Ember 1.1 | 模型扩展 + 新建弹窗视觉精简 + 头像组件，边界清晰 |
| `2026-12-24-psa-02-super-agent-chat.plan.md` | W2 | Muse Ember 1.1 | 后端 `project_manager.py` + `team-pm:` 路由挂载 + 前端开场引导卡与侧栏置顶 |
| `2026-12-24-psa-03-project-settings-view.plan.md` | W3 | Muse Ember 1.1 | 顶栏带头像项目切换器 + 四栏项目配置视图与行内头像/名称编辑 |

## 7. 波次与依赖

- W1 先行（冻结 `Team.avatar_url`、`assistant.name` 与 `ProjectAvatar` 组件）。
- W2 依赖 W1 的 `Team.assistant` 与 `ProjectAvatar`；W2 后端与前端按无文件重叠拆分并行。
- W3 依赖 W1 的 `ProjectAvatar` 与 `avatar_url` 接口，并与 W2 共享 `team.yaml` 数据源；W3 与 W2 无文件重叠的部分可无缝衔接。

### 7.1 风险与回滚

| 风险 | 影响 | 缓解 |
| --- | --- | --- |
| `team-pm:<id>` 工具越权修改其他项目 | 跨项目数据污染 | 工具实现中 `team_id` 仅从会话 `avatar_id` 解析，绝不信任模型参数传入的 `team_id` |
| `ChatPane.tsx` 存在用户 16 个未提交 hunk | 误覆盖既有工作 | W2 实施前快照基线，提交采用 `-U0` 精准行号拼接并双向核验 0 泄露 |
| `server.py` 改动引发冷启动异常 | 桌面端后端不可用 | 仅在 Meta-Agent 分支最小插入，改完必跑隔离 `HOME` 冷启动冒烟 |

回滚：三波均为向后兼容增量（`avatar_url` / `assistant.name` 可选），可按提交逐波回退。

## 8. 验收门（主规划级）

| 波次 | 验收项 | 验证人 | 判定命令 / 方式 |
| --- | --- | --- | --- |
| W1 | 建项弹窗仅需头像+名称（0/20），后端持久化 `avatar_url` 与默认「团队助理」 | 父 Agent（独立验收） | `python -m pytest -o addopts='' tests/test_team_api.py -q` + 前端 Vitest & Vite 构建 |
| W2 | 建项后直达团队助理 1:1 聊天，开场卡可关联目录/跳过，3 个项目管理工具可对话改规范/绑仓库/组队，侧栏置顶团队助理 | 父 Agent（独立验收） | `python -m pytest -o addopts='' tests/test_project_manager.py -q` + 隔离 `HOME` 冷启动冒烟 + 前端 Vitest |
| W3 | 顶栏带头像项目下拉 + 底部「项目配置」入口，四栏配置页可编辑头像/名称/成员/规范/仓库/环境且实时同步 | 父 Agent（独立验收）+ 用户桌面实测 | 前端 Vitest + `vite build` + OXC 校验 |

## 9. 子规划编写要求

每个子规划标注 `Plan-Kind: sub` 与 `Parent-Plan: 2026-12-24-project-super-agent-master`，包含根因与证据、契约引用、改动清单、FR/AC、测试命令、完成判定、回滚方式与越界边界。

## 10. 契约变更记录

（空。）
