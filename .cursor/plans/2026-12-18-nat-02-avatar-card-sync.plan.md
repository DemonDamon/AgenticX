# Near 团队能力补齐 02：工牌发布/回滚同步到 AvatarConfig 与群成员读取路径

Planned-with: GLM-5.4（Trae）
Suggested-Impl-Model: GLM-5.4
Status: implemented
Plan-Id: 2026-12-18-nat-02-avatar-card-sync
Parent-Plan: `.cursor/plans/2026-12-18-near-agent-team-master.plan.md`

> 起草时基线：分支 `feat/near-agent-team`，HEAD `a67f8e9dc`（2026-12-18，nat-01 已落地）。下文行号是起草时的行号；实施时目标行已移动的，以锚点代码为准，不按旧行号整段替换。
> 本子规划只覆盖 master plan `C-02` 中「工牌即配置版本」的运行时生效部分：把成员工牌 `card` 的更新与回滚同步写入该成员 `avatar_id` 对应的 `AvatarConfig`，并核对群聊/运行时读取路径无缓存、无需重启即生效。不含新建成员时的首次同步、不含 UI、不含 TeamAssistant、不含 FlowRun/ArtifactSpace、不改 `AvatarConfig` 字段与 nat-01 已落地的团队存储与路由契约。

## Goal

在 nat-01 已落地的团队注册表与 `/api/teams*` API 之上，新增独立的工牌同步层 `agenticx/team/avatar_sync.py`：把 `TeamMember.card` 的 `prompt` / `tools` / `skills` / `brains` 按固定规则映射为 `AvatarConfig` 的 `system_prompt` / `tools_enabled` / `skills_enabled` + `resident_skills` / `brains_enabled`，在 `PATCH /api/teams/{team_id}/members/{member_id}`（请求体含 `card`）与 `POST /api/teams/{team_id}/members/{member_id}/card/rollback` 成功后写入目标 `avatar_id` 的 `avatar.yaml`；同步失败执行成员文件字节级补偿；目标 avatar 缺失或非法时成员操作仍成功且返回明确状态并写告警日志；提供 `AGX_TEAM_AVATAR_SYNC` 独立开关（默认开启）与 `AGX_TEAM_SPACE=0` 联动；通过现有 `AvatarRegistry` / 群聊读取函数验证新配置下一次读取立即生效、无需重启。

## 根因与证据

| 事实 | 路径与锚点（文件、符号） | 起草时行号 |
| --- | --- | --- |
| 现有数字专家配置字段：`id/name/role/avatar_url/portrait_style/system_prompt/description/tags/workspace_dir/created_by/default_provider/default_model/pinned/color/tools_enabled/skills_enabled/resident_skills/brains_enabled/created_at/updated_at`；`tools_enabled: Dict[str,bool]`、`skills_enabled: Optional[Dict[str,bool]]`、`resident_skills: Optional[List[str]]`、`brains_enabled: Optional[Any]` | `agenticx/avatar/registry.py`：`AvatarConfig` 定义 | 105-133 |
| `AvatarConfig.to_dict` 省略空值（`id/name/pinned` 除外）；`skills_enabled is not None` 才写出、`resident_skills` 非空才写出、`brains_enabled is not None` 才写出 | `agenticx/avatar/registry.py`：`AvatarConfig.to_dict` | 135-147 |
| `AvatarRegistry` 只保存 `root` 路径，不缓存配置；`get_avatar` 每次调用 `_read_config` 从 `avatar.yaml` 读取；`__init__` 会 `mkdir` 根目录 | `agenticx/avatar/registry.py`：`__init__`、`_read_config`、`get_avatar` | 163-165、173-184、288-289 |
| `AvatarRegistry.update_avatar(avatar_id, patch)` 可复用于部分字段更新：不存在返回 `None`；`skills_enabled` 为 `None`/空 dict 时置 `None`；`resident_skills` 为 `None`/`[]` 置 `None`、否则去空去重；`brains_enabled` 支持 `None`/`"*"`/list；`color`/`tags` 归一化；其余已知字段 `setattr`；最后更新 `updated_at`、写 YAML、`_sync_enterprise` | `agenticx/avatar/registry.py`：`update_avatar` | 383-478 |
| 工具策略语义：头像 `tools_enabled` 键优先于全局 `tools_enabled` 键，二者都缺省为启用（`True`）；avatar map 中不存在的键不表示禁用 | `agenticx/runtime/enterprise_agent_publish.py`：`effective_tool_enabled`；`agenticx/studio/server.py`：`_filter_tools_by_policy` | 100-109；2801-2822 |
| 桌面端工具页只对工具条目保存 `{tool_id: bool}` 覆盖；技能页只把 `false` 项写入 `skills_enabled`，并将常驻技能全量写入 `resident_skills` | `desktop/src/components/AvatarSettingsPanel.tsx`：`DEFAULT_TOOLS`、注释与保存调用；`desktop/src/utils/avatar-skills-save.ts`：`buildAvatarSkillsSavePayload` | 72-77、111、291-303、349-376；1-11 |
| 技能运行语义：`resolve_resident_skill_names` 先读全局常驻列表，再读 `AvatarRegistry().get_avatar(aid).resident_skills`，并跳过全局禁用或 `avatar.skills_enabled[name] is False` 的技能；`skills_enabled` 除 `false` 外无别的过滤语义 | `agenticx/skills/resident.py`：`resolve_resident_skill_names`；`agenticx/tools/skill_bundle.py`：`filter_skills_by_enablement` | 30-56；502-518 |
| 知识库挂载语义：`load_avatar_brains_enabled` 每次新建 `AvatarRegistry()` 读 `brains_enabled`；`None` = 仅全局，`"*"` = 所有可见，list = 显式 id 且与可见集求交 | `agenticx/brain/mount.py`：`resolve_mounted_brain_ids`、`load_avatar_brains_enabled` | 46-75、103-115 |
| 单分身会话与循环路径每轮读取 `avatar_registry.get_avatar(active_avatar_id)`，用 `tools_enabled` 过滤工具；常驻技能通过 `append_resident_skills_to_prompt(bound_avatar_id=...)` 注入 | `agenticx/studio/server.py`：`avatar_registry.get_avatar` 调用点、`_filter_tools_by_policy` 调用点、常驻技能注入 | 5033-5040、5143-5147、5307-5312、6191-6211 |
| 委派与子智能体路径每次新建 `AvatarRegistry()` 或读会话绑定的 avatar 配置：`_delegate_tool_schemas` 用 `tools_enabled`；`_resolve_delegate_avatar_config` 新建 `AvatarRegistry().get_avatar`；`AgentTeamManager._spawn_grant_names` 新建 `AvatarRegistry().get_avatar(bound)` 并用 `tools_enabled` | `agenticx/runtime/meta_tools.py`：`_delegate_tool_schemas`、`_resolve_delegate_avatar_config`；`agenticx/runtime/team_manager.py`：`_spawn_grant_names` | 2099-2125、2128-2141；561-594 |
| 群聊路径：`GroupChatRouter` 持有 `avatar_registry` 实例，但每次发言在 `_reply_from_avatar` 调用 `self.avatar_registry.get_avatar(avatar_id)` 读取 `name/role/system_prompt/avatar_url/default_provider/default_model`；成员摘要与成员列表方法也只调用 `get_avatar`；`_group_chat_tools()` 为静态工具集，不读取 avatar 的 `tools_enabled`，群聊路径也不调用 `resolve_resident_skill_names` / `load_avatar_brains_enabled` | `agenticx/runtime/group_router.py`：`_group_chat_tools`、`_avatar_member_summary`、`_jev_member_rows`、`_reply_from_avatar`、Team 模式 worker 构造 | 647-653、1511-1542、2161-2178、3307-3320 |
| Studio 装配：`create_studio_app()` 创建单个 `avatar_registry = AvatarRegistry()`，挂到 `app.state.avatar_registry`；team 路由按 `team_space_enabled()` 条件注册，晚于 avatar registry 创建 | `agenticx/studio/server.py`：装配段与 team 路由注册段 | 2237-2241、2505-2512 |
| nat-01 已落地：成员更新/回滚在 `TeamRegistry.update_member` / `rollback_card` 中追加版本并写 `members.yaml`；`team_routes.py` 对应路由目前仅返回 `{"member": ...}`；错误统一由 `_team_http_error(exc)` 映射 | `agenticx/team/registry.py`：`update_member`、`rollback_card`、`_team_dir`；`agenticx/studio/team_routes.py`：`_team_http_error`、`update_team_member`、`rollback_team_member_card` | registry.py 494-558、585-619、223-226；team_routes.py 42-55、210-231、246-266 |
| 测试隔离：autouse fixture 把 `HOME` 指向每用例 `tmp_path/agx_home`；nat-01 API 测试 fixture 再显式设 `AGX_HOME=tmp_path/agx_home` 并清掉 `AGX_TEAM_SPACE` / `AGX_DESKTOP_TOKEN` | `tests/conftest.py`：`_isolated_agenticx_home`；`tests/test_team_api.py`：`team_client` | 32-51；34-43 |

根因：nat-01 只把工牌存进团队成员的 `card` / `card_history`，没有任何代码把工牌写入 `AvatarConfig`；群聊、单分身会话、委派、子智能体、常驻技能与知识库挂载读取的仍是旧的 `avatar.yaml`。`AvatarRegistry` 本身没有内存缓存，因此缺的是「发布/回滚后按固定映射写回目标 avatar 的同步链路」与「失败/缺失可观测、可补偿、可开关」的契约，而不是新缓存层。

## 契约引用

- master plan `C-02 TeamMember 与导师制 / 工牌版本`：
  - 成员字段：`team_id`、`member_id`、`member_kind`（`"agent"` | `"human"`）、`avatar_id`（agent 必填）、`user_id`（human 必填）、`role_key`、`role_name`、`mentor_user_id`、`co_mentors`、`card_version`（int，从 1 起）、`card`（`{prompt, tools, skills, brains}`）、`card_history`。
  - 修改 `card` 必须先生成新版本并写 `card_history`；回滚到指定版本 = 追加一条新版本（`card` 等于目标版本），不回删历史。
  - API 与错误码保持 nat-01 已落地契约：`PATCH /api/teams/{team_id}/members/{member_id}`、`POST .../card/rollback` 的路径、请求字段、`member` 结构与 404/403/422/409 语义不变；`mentor_user_id` / `co_mentors` 权限、团队创建者权限沿用 nat-01。
  - 兼容：`AvatarConfig` 不新增导师字段；同一 avatar 在不同团队可持不同工牌（本规划同步只写目标 `avatar_id` 的 AvatarConfig，不改其它团队成员的 `card` / `card_history`）。
- master plan `C-01 Team 对象`：`AGX_TEAM_SPACE` 默认开启；关闭时 `/api/teams*` 返回 404，旧群聊与专家行为不变。
- master plan 验收门波 1：「`nat-02` 发布/回滚工牌后群成员侧读到新配置且回滚生效，专属 pytest 全绿；`AGX_TEAM_SPACE=0` 时 `/api/teams*` 返回 404」。
- master plan 风险表「存量兼容」：旧群/旧 avatar 缺省无导师；开关默认开，关开关回到旧行为。

## In scope

- 新增 `agenticx/team/avatar_sync.py`：映射纯函数、同步函数、响应状态对象、开关解析、成员文件字节快照/补偿、异常 `AvatarSyncError`。
- 修改 `agenticx/team/__init__.py`：导出上述新增符号。
- 修改 `agenticx/studio/team_routes.py`：成员 `PATCH`（含 `card`）与 `rollback` 改走同步编排函数；成功响应按契约附加顶层 `avatar_sync`；`AvatarSyncError` 映射为 HTTP 500 `avatar_sync_failed`。
- 新增测试 `tests/test_team_avatar_sync.py`：映射规则、更新/回滚同步与保留字段、作用域隔离、错误与权限不写 avatar、avatar 缺失/非法/人类成员、写失败补偿、两个开关、群聊与运行时读取路径无缓存生效。
- 开关 `AGX_TEAM_AVATAR_SYNC`（默认开启，独立回滚）及与 `AGX_TEAM_SPACE` 的联动。

## Out of scope

- 不改 `agenticx/team/registry.py`（`TeamRegistry`、`TeamMember`、`normalize_card`、异常与 nat-01 存储/版本/权限语义保持原样）。
- 不改 `agenticx/avatar/registry.py`（`AvatarConfig` 字段、`AvatarRegistry` 方法与写入行为保持原样，只调用现有 `update_avatar` / `get_avatar`）。
- 不在 `create_member`（`POST /api/teams/{team_id}/members`）时同步 avatar：按任务契约只覆盖「更新工牌（`update_member` 带 `card`）」与「回滚（`rollback_card`）」；新建成员版本 1 的工牌写入 `members.yaml` 与 `card_history`，不改写 `AvatarConfig`，待首次带 `card` 的 `PATCH` 或 `rollback` 才生效。
- 不改 `agenticx/runtime/group_router.py`：群聊成员发言目前只消费 `AvatarConfig` 的 `name/role/system_prompt/avatar_url/default_provider/default_model`；`tools_enabled` / `skills` / `brains_enabled` 的群聊内生效不在本子规划范围（详见 D6）。
- 不新增任何 HTTP 路由、不改请求参数与 `member` 结构；不在 `agenticx/studio/server.py` 增加任何代码或 import。
- 不做桌面 UI（属 `nat-03`）、TeamAssistant（`nat-04`）、Flow/ArtifactSpace/邀请/渠道绑定（`nat-09` 至 `nat-11`）。
- 不校验 `card.tools` 中的工具名是否存在，不校验 `card.brains` 中的 brain id 是否存在，不校验 `card.skills` 中的技能是否存在（沿用 `AvatarConfig` 对未知名称的容忍语义）。
- 不做同一 `avatar_id` 在多团队间运行时配置隔离或冲突仲裁（见 D5）。
- 不新增第三方依赖，不修改 `pyproject.toml`。

## 设计决定

### D1 卡片字段 → AvatarConfig 字段的固定映射

纯函数 `build_avatar_patch(card: Any) -> Dict[str, Any]` 只做映射与类型规范化，不读写文件、不抛异常。入参 `card` 按 nat-01 `normalize_card` 的合法形状 `{"prompt": str, "tools": list, "skills": list, "brains": list}` 处理；防御式规则：`card` 不是 dict 时按 `{}` 处理，缺失的 `prompt` 按 `""`、缺失的 `tools/skills/brains` 按 `[]` 处理，非字符串的 `prompt` 按 `""` 处理。

列表规范化函数 `_clean_name_list(value) -> List[str]` 对 `prompt` 以外的三个列表字段统一使用：
1. `value` 不是 list → 返回 `[]`；
2. 逐项遍历：仅保留 `isinstance(item, str)` 的项（非字符串项直接跳过，不转成字符串、不报错）；
3. 每项 `.strip()`，丢弃空串；
4. 按首次出现顺序去重（保留原顺序）；
5. 返回新的 list。

输出 dict 恒含且仅含这 5 个键：`system_prompt`、`tools_enabled`、`skills_enabled`、`resident_skills`、`brains_enabled`。

| `TeamMember.card` 字段 | `AvatarConfig` 目标字段 | 精确换算规则 | 空值 / 缺失语义 | 未知值与边界 |
| --- | --- | --- | --- | --- |
| `prompt`（str） | `system_prompt` | 原样写入（不做 `strip`，保持与 nat-01 存储的 `card.prompt` 逐字符一致，便于 diff/回滚可逆）；非 str 防御为 `""` | 缺失或 `""` → 写入 `""`；`to_dict` 会省略空 `system_prompt`，但再次读取字段值为 `""` | 无「未知」概念；任意字符串都接受 |
| `tools`（list） | `tools_enabled`（`Dict[str,bool]`） | `names = _clean_name_list(card["tools"])`；`tools_enabled = {name: True for name in names}`；只写 `True` 键，不生成任何 `False` 键；整个 dict 覆盖 avatar 原有 `tools_enabled` | 缺失或清洗后为空 → `{}`（清空原 avatar 的工具覆盖，运行时按「avatar 键优先于全局键，都缺省启用」回落到全局策略/默认启用） | 未知工具名按清洗后的名字原样写入 `{name: True}`，不做存在性校验、不报 422；运行时无同名工具时不产生效果。`"*"` 在 `tools` 中按普通工具名处理（无特殊通配语义） |
| `skills`（list） | `resident_skills` 与 `skills_enabled` | `names = _clean_name_list(card["skills"])`；`resident_skills = names or None`；`skills_enabled = None`（恒为 `None`） | 缺失或清洗后为空 → `resident_skills = None`、`skills_enabled = None` | 未知技能名原样写入 `resident_skills`；`resolve_resident_skill_names` 运行时会跳过全局禁用列表 `skills.disabled` 中的名称（全局策略不被同步改写）。`skills_enabled = None` 用于清除 avatar 上旧的 `false` 覆盖，否则卡片列出的常驻技能会被旧的 `skills_enabled[name] is False` 过滤；卡片没有「禁用技能列表」字段，因此不生成任何 `skills_enabled` 条目。`"*"` 在 `skills` 中按普通技能名处理 |
| `brains`（list） | `brains_enabled`（`Optional[Any]`） | `names = _clean_name_list(card["brains"])`；若 `"*" in names` → `brains_enabled = "*"`；否则 `brains_enabled = names or None` | 缺失或清洗后为空 → `None`（仅挂载全局知识库，与 `AvatarConfig` 默认 `None` 语义一致） | 未知 brain id 原样写入 list，运行期 `resolve_mounted_brain_ids` 会与可见 brain 集合求交后忽略未知项；`"*"` 是唯一特殊值，表示所有可见 brain |

未映射字段一律原样保留，不得写入、不得删除：`id`、`name`、`role`、`avatar_url`、`portrait_style`、`description`、`tags`、`workspace_dir`、`created_by`、`default_provider`、`default_model`、`pinned`、`color`、`created_at`。`updated_at` 由 `AvatarRegistry.update_avatar` 统一写为当前 UTC ISO 时间。`card` 中没有字段映射到 `default_provider` / `default_model` / `name` / `role` / `description` / `tags` / `color`（这些保持 avatar 自身配置）。

> 取舍说明：`prompt` 映射到 `system_prompt`。`AvatarConfig` 中承载长期行为指令的字段只有 `system_prompt`；现有桌面端保存「基本信息」时也把它作为 system_prompt 持久化；群聊 `_reply_from_avatar` 与单分身会话都读取 `system_prompt`。`description` / `tags` / `role` 属于展示元数据，不承接 `card.prompt`。

### D2 同步触发点与响应契约

- 触发点只有两处，均由 `agenticx/studio/team_routes.py` 调用 `agenticx/team/avatar_sync.py` 的编排函数：
  1. `PATCH /api/teams/{team_id}/members/{member_id}` 请求体含 `card` 键：调用 `publish_member_card(registry, team_id, member_id, patch, actor=resolved_actor, avatar_registry=app.state.avatar_registry)`；内部依次执行 nat-01 `registry.update_member` 与同步。请求体不含 `card`（如只改 `role_name` / 导师字段）时仍直接调用 `registry.update_member`，不构造 avatar registry、不做任何 avatar 读写、响应保持 `{"member": ...}`。
  2. `POST /api/teams/{team_id}/members/{member_id}/card/rollback`：调用 `rollback_member_card(registry, team_id, member_id, version, actor=resolved_actor, avatar_registry=app.state.avatar_registry)`；内部依次执行 `registry.rollback_card` 与同步。
- `POST /api/teams/{team_id}/members`（新建成员）、`DELETE`、`GET`、`diff` 与团队级路由不触发同步，行为与 nat-01 完全一致。
- 不新增路由、请求字段；`member` 对象字段与 nat-01 完全一致。仅在上述两个「工牌变更成功且触发同步」的响应中增加顶层键 `avatar_sync`，其余成功响应不出现该键。
- `avatar_sync` 值固定为 3 个键的对象：`{"status": str, "avatar_id": str, "card_version": int}`：
  - `status` 取值固定为 `"applied"` | `"skipped"` | `"disabled"` | `"avatar_not_found"`；
  - `avatar_id` 为成员 `avatar_id.strip()`（human 成员为 `""`）；
  - `card_version` 为本次操作后的成员 `card_version`。
- 权限 / 校验失败顺序沿用 nat-01（存在性 404 → 权限 403 → 字段校验 422 → 写入）；这些失败在 `registry.update_member` / `rollback_card` 内抛出，编排函数不进入同步阶段，不构造 avatar registry、不产生任何 avatar 读写；HTTP 响应与 nat-01 相同（404 `team_not_found` / `team_member_not_found` / `card_version_not_found`、403 `mentor_permission_denied`、422 字符串 detail）。
- 直接调用 `TeamRegistry.update_member` / `rollback_card`（不经过 `team_routes.py` 或编排函数）不触发同步；本子规划的同步入口是 `publish_member_card` / `rollback_member_card` 与 HTTP 路由。

### D3 实现顺序、原子性与失败补偿

单次带 `card` 的 `PATCH` / `rollback` 的顺序固定：

1. 计算 `members.yaml` 路径：`team_id` 必须匹配 `^[A-Za-z0-9_-]+$`（与 nat-01 相同正则，复制到 `avatar_sync.py`，不读取/写入不合法路径）；若匹配且 `registry.root / team_id / members.yaml` 存在，读取其原始文本作为字节快照 `snapshot`；否则 `path=None, snapshot=None`（后续若 `update_member` / `rollback_card` 抛 404/403/422，直接向上抛出，不做恢复）。
2. 调用 nat-01 `registry.update_member(...)`（追加新版本并写 `members.yaml`）或 `registry.rollback_card(...)`。抛出任何 `TeamRegistryError` 直接向上抛出；此阶段尚未触碰 avatar。
3. 调用 `sync_member_card_to_avatar(member, avatar_registry=...)`：
   - `member.member_kind != "agent"` → 返回 `status="skipped"`，不构造 avatar registry、不读写 avatar；
   - `avatar_id` 为空或 不匹配 `^[A-Za-z0-9_-]+$` → 写 `WARNING` 日志（含 `team_avatar_sync avatar_not_found`、`team_id`、`member_id`、`avatar_id`、`card_version`），返回 `status="avatar_not_found"`，不构造/不访问 `AvatarRegistry`；
   - `avatar_sync_enabled()` 为假 → 返回 `status="disabled"`，不构造 avatar registry、不读写 avatar；
   - 否则构造或使用传入的 `avatar_registry`，执行 `updated = avatar_registry.update_avatar(avatar_id, build_avatar_patch(member.card))`：
     - 返回 `None`（目标 avatar 不存在）→ 写同格式 `WARNING` 日志，返回 `status="avatar_not_found"`，不创建 avatar 目录、不写任何 avatar 文件；
     - 抛出任意异常 → 向上抛出 `AvatarSyncError`；
     - 成功 → 返回 `status="applied"`。
4. 若第 3 步抛出异常（任意异常，含 `AvatarSyncError`、`OSError`、YAML 序列化错误等）：
   - 若 `path` 与 `snapshot` 均非空：把 `snapshot` 原样写回 `members.yaml`（恢复本次更新前的 `card_version`、`card`、`card_history` 与文件字节）；
   - 若恢复写入本身抛 `OSError`，写 `ERROR` 日志 `team_avatar_sync restore_failed` 并保留原始异常链；
   - 写 `ERROR` 日志 `team_avatar_sync failed`（含 `team_id`、`member_id`、`avatar_id`、`card_version`）；
   - 抛出 `AvatarSyncError("avatar_sync_failed")`（`code = "avatar_sync_failed"`，继承 `TeamRegistryError`）；路由的 `_team_http_error` 把它映射为 HTTP 500 `{"detail": "avatar_sync_failed"}`，不返回 `member`。
5. 只有第 3 步返回状态对象时，响应才为 `{"member": member.to_dict(), "avatar_sync": 状态对象}`（含 `avatar_not_found` / `disabled` / `skipped`）。

边界说明：`avatar_not_found` 与 `skipped` / `disabled` 不属于异常，成员更新保持成功并返回 200；`avatar_not_found` 同时通过响应 `avatar_sync.status` 与 `WARNING` 日志暴露，不静默丢失。写失败补偿只负责恢复成员文件；`AvatarRegistry.update_avatar` 内部是单文件覆写，若文件系统在写入中途失败导致 `avatar.yaml` 不完整，不做第二份 avatar 备份回写（测试用替身在写入前抛异常验证成员文件恢复与 avatar 原文件字节不变）。

### D4 开关与回滚方式

- 新增环境变量 `AGX_TEAM_AVATAR_SYNC`，解析规则与 `AGX_TEAM_SPACE` 一致：`os.environ.get(...).strip().lower()` 属于 `{"0", "false"}` 视为关闭，其余（未设置、空串、`1`、`true`、其他值）视为开启，默认开启。
- `avatar_sync_enabled()` 返回 `_env_enabled("AGX_TEAM_SPACE") and _env_enabled("AGX_TEAM_AVATAR_SYNC")`，即关闭 `AGX_TEAM_SPACE` 时同步必然关闭（同时 `/api/teams*` 路由不注册，返回 404）；单独关闭 `AGX_TEAM_AVATAR_SYNC=0` 时团队 API 仍可用、工牌版本仍追加与落盘，但同步函数直接返回 `status="disabled"`，不构造 `AvatarRegistry()`、不读写任何 avatar 文件。
- 两个开关都在每次调用时读取环境变量，不在 import 时固化；测试可通过 `monkeypatch.setenv` 切换。
- 运行时回滚：设 `AGX_TEAM_AVATAR_SYNC=0` 重启 Studio 即停止工牌对 avatar 的写入，团队工牌历史仍保留；再设 `AGX_TEAM_SPACE=0` 可回到 nat-01 关闭行为。已写入 `avatar.yaml` 的值不会自动回退，可通过重新 `rollback` 工牌（开关重新开启后）或直接走 `/api/avatars` 更新恢复。
- 代码回滚：回退本规划对应提交，删除 `agenticx/team/avatar_sync.py` 与 `tests/test_team_avatar_sync.py`，还原 `agenticx/studio/team_routes.py` 与 `agenticx/team/__init__.py` 的改动；已同步的 `avatar.yaml` 无代码再写，可保留或通过桌面端/`/api/avatars` 手工恢复；无需数据迁移。

### D5 同步范围、共享 avatar 与路径安全

- 每次同步只操作 `member.avatar_id` 指向的单个 avatar 目录下的 `avatar.yaml`，通过 `AvatarRegistry.update_avatar(avatar_id, patch)` 读写；不改其它 avatar、不改 `avatar.yaml` 以外的 avatar 文件（workspace、portrait、brains 等）。
- 不跨团队：只更新本次 `PATCH` / `rollback` 所属 `team_id` 的 `member_id` 的 `card` / `card_history` 与对应的一个 avatar；不遍历其它团队、不改其它团队的 `members.yaml`。
- 同一 `avatar_id` 被多个团队/多个成员引用时，`AvatarConfig` 只有一份：后一次成功的发布/回滚覆盖前一次写入的映射字段；其它团队成员存储的 `card` / `card_history` 不受影响（master C-02 允许同一 avatar 在不同团队持不同工牌，但运行时只读取唯一 active `AvatarConfig` 的这一边界写死，不做多团队隔离存储）。
- 路径安全：`avatar_id` 在进入 `AvatarRegistry` 前必须匹配 `^[A-Za-z0-9_-]+$`；不匹配（如 `../escape`、含 `/`、空串）一律按 `avatar_not_found` 处理并写告警，不调用 `AvatarRegistry.get_avatar` / `update_avatar`，不在 `avatars` 根目录之外产生任何读写。`members.yaml` 补偿路径 `registry.root / team_id / MEMBERS_CONFIG_FILE` 只在 `team_id` 匹配同一安全正则时使用。

### D6 群聊 / 运行时读取路径与生效范围（无缓存）

| 读取方 | 读取位置与方式 | 读取的 AvatarConfig 字段 | 同步后生效时机 |
| --- | --- | --- | --- |
| 群聊成员回复 `GroupChatRouter._reply_from_avatar` | 每轮 `self.avatar_registry.get_avatar(avatar_id)`（会话持有 app 的同一个 registry 实例；`get_avatar` 每次读磁盘 YAML，无内存缓存） | `name`、`role`、`system_prompt`、`avatar_url`、`default_provider`、`default_model` | 下一次群聊轮次即读到新的 `system_prompt`（`card.prompt` 映射目标），无需重启 |
| 群聊成员摘要 / 成员列表 / Team 模式 worker | `_avatar_member_summary`、`_jev_member_rows`、worker 构造处调用 `get_avatar` | `name`、`role`、`description`、`system_prompt` | 下一次调用即读到；这些字段中只有 `system_prompt` 来自工牌映射 |
| 群聊成员工具集 `_group_chat_tools()` | 静态返回 `STUDIO_TOOLS` 去掉固定禁用项，未传 avatar / 未读 `tools_enabled` | 不读取 avatar 配置 | 同步的 `tools_enabled` 不改变群聊成员本轮工具集；属既有行为，本子规划不改 `group_router.py` |
| 单分身 Studio 会话 / 循环 | 每轮（及循环）`avatar_registry.get_avatar(active_avatar_id)`，`_filter_tools_by_policy` 用 `tools_enabled`，`append_resident_skills_to_prompt` 读 `resident_skills` + `skills_enabled`，brain 挂载读 `brains_enabled` | `system_prompt`、`tools_enabled`、`resident_skills`、`skills_enabled`、`brains_enabled`、`name`、`role` | 下一轮对话/下一次工具过滤/下一次常驻技能注入即读到，无需重启 |
| 委派 `delegate_to_avatar` | `_delegate_tool_schemas` 用 `tools_enabled`；`_resolve_delegate_avatar_config` 每次新建 `AvatarRegistry().get_avatar` | `tools_enabled`、`system_prompt` 等 | 下一次委派调用即读到 |
| 子智能体 spawn | `AgentTeamManager._spawn_grant_names` 每次新建 `AvatarRegistry().get_avatar(bound)` 读 `tools_enabled` | `tools_enabled` | 下一次 spawn 即读到 |
| 常驻技能 | `resolve_resident_skill_names(bound_avatar_id=...)` 每次新建 `AvatarRegistry().get_avatar` | `resident_skills`、`skills_enabled` | 下一次调用即读到 |
| 知识库挂载 | `load_avatar_brains_enabled(avatar_id)` 每次新建 `AvatarRegistry().get_avatar` | `brains_enabled` | 下一次挂载解析即读到 |

结论：`AvatarRegistry` 无配置缓存（实例只持有 `root`），`get_avatar` 与各运行时读取点每次从 `avatar.yaml` 读盘，因此同步写回后无需重启、无需清缓存；群聊当前仅应用 `system_prompt` 等字段，`tools_enabled` / 常驻技能 / `brains_enabled` 在单分身、委派、spawn、常驻技能与知识库路径生效；群聊内工具/技能/知识挂载方的读取改造不在本子规划范围，测试按 D6 分别验证群聊读取 `system_prompt`（通过 `GroupChatRouter` 持有的 registry 与 `get_avatar`）及运行时消费函数 `resolve_resident_skill_names` / `load_avatar_brains_enabled`。

### D7 错误映射

| 异常 | HTTP 状态 | `detail` | 触发场景 |
| --- | --- | --- | --- |
| `TeamNotFoundError` / `TeamMemberNotFoundError` / `CardVersionNotFoundError` / `TeamPermissionDeniedError` / `TeamValidationError` / `TeamNameConflictError` | 保持 nat-01 不变 | 保持 nat-01 不变 | 同步前由 `update_member` / `rollback_card` 抛出，不进入同步 |
| `AvatarSyncError`（`class AvatarSyncError(TeamRegistryError): code = "avatar_sync_failed"`） | 500 | `"avatar_sync_failed"` | avatar 写入抛异常，成员文件已按字节快照恢复 |

## 改动清单

### 1. 新增 `agenticx/team/avatar_sync.py`

- 位置：新文件。文件首 docstring 说明「Team member card → AvatarConfig sync」，末尾 `Author: Damon Li`；`from __future__ import annotations`；只使用标准库 + 包内导入；不在模块顶层 import `agenticx.avatar.registry`（在 `sync_member_card_to_avatar` 内延迟导入 `AvatarRegistry`，避免 import 期副作用与冷启动重量）。
- 模块常量：`AVATAR_SYNC_ENV = "AGX_TEAM_AVATAR_SYNC"`、`_OFF_VALUES = {"0", "false"}`、`_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")`、`_logger = logging.getLogger(__name__)`、从 `agenticx.team.registry` 导入 `DEFAULT_ACTOR`、`MEMBERS_CONFIG_FILE`、`TeamMember`、`TeamRegistry`、`TeamRegistryError`。
- 异常：`class AvatarSyncError(TeamRegistryError): code = "avatar_sync_failed"`。
- `_env_enabled(name: str) -> bool`：读取 `os.environ.get(name, "")`，`strip().lower()` 不在 `_OFF_VALUES` 返回 True，否则 False。
- `avatar_sync_enabled() -> bool`：`return _env_enabled("AGX_TEAM_SPACE") and _env_enabled(AVATAR_SYNC_ENV)`。
- `_clean_name_list(value: Any) -> List[str]`：按 D1 第 1-5 步实现。
- `build_avatar_patch(card: Any) -> Dict[str, Any]`：按 D1 返回固定 5 键 dict，插入顺序固定为 `system_prompt`、`tools_enabled`、`skills_enabled`、`resident_skills`、`brains_enabled`。
- `_log_avatar_not_found(member: TeamMember, avatar_id: str) -> None`：`_logger.warning("team_avatar_sync avatar_not_found team_id=%s member_id=%s avatar_id=%s card_version=%s", member.team_id, member.member_id, avatar_id, member.card_version)`。
- `sync_member_card_to_avatar(member: TeamMember, *, avatar_registry: Any = None) -> Dict[str, Any]`：
  - 基础结果 `{"avatar_id": str(member.avatar_id or "").strip(), "card_version": int(member.card_version)}`；
  - `member.member_kind != "agent"` → `{**base, "status": "skipped"}`；
  - `avatar_id` 不匹配 `_SAFE_ID_RE`（含空串）→ 若 `avatar_id` 非空写 `_log_avatar_not_found`，返回 `status="avatar_not_found"`（空串返回 `status="skipped"`）；
  - `not avatar_sync_enabled()` → `status="disabled"`；
  - `from agenticx.avatar.registry import AvatarRegistry`；`registry = avatar_registry or AvatarRegistry()`；`patch = build_avatar_patch(member.card)`；
  - `try: updated = registry.update_avatar(avatar_id, patch) except Exception as exc: raise AvatarSyncError("avatar_sync_failed") from exc`；
  - `updated is None` → 写 `_log_avatar_not_found`，返回 `status="avatar_not_found"`；
  - 否则返回 `status="applied"`。
- `_snapshot_members_file(registry: TeamRegistry, team_id: str) -> Tuple[Optional[Path], Optional[str]]`：`team_id` 不匹配 `_SAFE_ID_RE` 返回 `(None, None)`；`path = registry.root / team_id / MEMBERS_CONFIG_FILE`；不存在返回 `(path, None)`；存在返回 `(path, path.read_text(encoding="utf-8"))`。
- `_sync_with_compensation(registry: TeamRegistry, members_path: Optional[Path], snapshot: Optional[str], member: TeamMember, avatar_registry: Any) -> Dict[str, Any]`：调用 `sync_member_card_to_avatar`；捕获任意 `Exception` 时：若 `members_path` 与 `snapshot` 均非 None 则 `members_path.write_text(snapshot, encoding="utf-8")`（恢复失败捕获 `OSError` 并 `_logger.exception("team_avatar_sync restore_failed team_id=%s member_id=%s", member.team_id, member.member_id)`，不吞原始异常链）；`_logger.error("team_avatar_sync failed team_id=%s member_id=%s avatar_id=%s card_version=%s", ... , exc_info=True)`；`raise AvatarSyncError("avatar_sync_failed") from exc`。
- `publish_member_card(registry: TeamRegistry, team_id: str, member_id: str, patch: Any, *, actor: str = DEFAULT_ACTOR, avatar_registry: Any = None) -> Tuple[TeamMember, Optional[Dict[str, Any]]]`：
  - 若 `not isinstance(patch, dict)` 或 `"card" not in patch`：直接 `return registry.update_member(team_id, member_id, patch, actor=actor), None`；
  - 否则先 `path, snapshot = _snapshot_members_file(registry, team_id)`，再 `member = registry.update_member(team_id, member_id, patch, actor=actor)`，再 `sync_result = _sync_with_compensation(registry, path, snapshot, member, avatar_registry)`，返回 `(member, sync_result)`。
- `rollback_member_card(registry: TeamRegistry, team_id: str, member_id: str, version: int, *, actor: str = DEFAULT_ACTOR, avatar_registry: Any = None) -> Tuple[TeamMember, Dict[str, Any]]`：
  - 先 `path, snapshot = _snapshot_members_file(registry, team_id)`，再 `member = registry.rollback_card(team_id, member_id, version, actor=actor)`，再 `sync_result = _sync_with_compensation(registry, path, snapshot, member, avatar_registry)`，返回 `(member, sync_result)`。

### 2. 修改 `agenticx/team/__init__.py`

- 位置：现有导出文件，仅追加 import 与 `__all__` 条目；不改已有导出顺序与名字。
- 追加导入：`from agenticx.team.avatar_sync import AVATAR_SYNC_ENV, AvatarSyncError, avatar_sync_enabled, build_avatar_patch, publish_member_card, rollback_member_card, sync_member_card_to_avatar`。
- `__all__` 追加同名字符串：`"AVATAR_SYNC_ENV"`、`"AvatarSyncError"`、`"avatar_sync_enabled"`、`"build_avatar_patch"`、`"publish_member_card"`、`"rollback_member_card"`、`"sync_member_card_to_avatar"`。

### 3. 修改 `agenticx/studio/team_routes.py`

- 位置：现有路由模块；只改下列三处，其他路由（`list_teams`、`create_team`、`get_team`、`update_team`、`delete_team`、`list_team_members`、`create_team_member`、`diff_team_member_card`、`delete_team_member`）一行不改。
- 3.1 顶部导入区追加：
```python
from agenticx.team.avatar_sync import (
    AvatarSyncError,
    publish_member_card,
    rollback_member_card,
)
```
- 3.2 `_team_http_error(exc)` 在函数开头（`TeamValidationError` 判断之前）追加：
```python
    if isinstance(exc, AvatarSyncError):
        return HTTPException(status_code=500, detail="avatar_sync_failed")
```
- 3.3 `update_team_member` 处理函数中把 `registry.update_member(...)` 改为：
```python
        resolved_actor = _resolve_actor(payload, actor)
        try:
            member, avatar_sync = publish_member_card(
                registry,
                team_id,
                member_id,
                patch,
                actor=resolved_actor,
                avatar_registry=getattr(app.state, "avatar_registry", None),
            )
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        body: dict[str, Any] = {"member": member.to_dict()}
        if avatar_sync is not None:
            body["avatar_sync"] = avatar_sync
        return body
```
- 3.4 `rollback_team_member_card` 处理函数中把 `registry.rollback_card(...)` 改为：
```python
        resolved_actor = _resolve_actor(payload, actor)
        try:
            member, avatar_sync = rollback_member_card(
                registry,
                team_id,
                member_id,
                version,
                actor=resolved_actor,
                avatar_registry=getattr(app.state, "avatar_registry", None),
            )
        except TeamRegistryError as exc:
            raise _team_http_error(exc)
        return {"member": member.to_dict(), "avatar_sync": avatar_sync}
```
- 不修改 `register_team_routes` 签名、`_resolve_actor`、`_reject_unknown_fields`、`team_space_enabled`。

### 4. 新增 `tests/test_team_avatar_sync.py`

- 位置：新文件。文件首 docstring 说明覆盖工牌同步映射、更新/回滚、失败补偿、开关与群聊读取路径，末尾 `Author: Damon Li`；`from __future__ import annotations`；绝对导入；只写 `tmp_path` 下的 `AGX_HOME`，不写真实 `~/.agenticx`。
- 隔离夹具：

```python
@pytest.fixture()
def sync_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_TEAM_AVATAR_SYNC", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app, tmp_path / "agx_home"
```

  说明：与 nat-01 `team_client` 一致，`TestClient(app)` 不进入 lifespan 上下文；avatar 用 `AvatarRegistry().create_avatar(...)` 直接建在 `AGX_HOME/avatars` 下（与 `app.state.avatar_registry` 同根），读回用新建 `AvatarRegistry().get_avatar(...)` 与 `app.state.avatar_registry.get_avatar(...)` 双路径验证无缓存。
- 包含用例与对应 AC 见下文 `FR / NFR / AC` 表。

## FR / NFR / AC

### FR-1 映射规则与类型规范化

- **FR-1**：WHEN 调用 `build_avatar_patch(card)`，THEN 输出固定 5 键对象，按 D1 表格精确换算 `prompt → system_prompt`、`tools → tools_enabled`、`skills → resident_skills` 且 `skills_enabled=None`、`brains → brains_enabled`；列表只保留 `str` 项、去首尾空白、丢弃空串、保序去重；空列表语义与 `"*"` 语义固定；未知名称不报错、原样保留；函数不读写文件。
  - **AC-1.1**：`tests/test_team_avatar_sync.py::test_build_avatar_patch_maps_and_normalizes`。输入：`card = {"prompt": "你是架构师", "tools": ["bash_exec", " bash_exec ", "", "file_read", 123], "skills": ["skill-a", "", "skill-a", "skill-b"], "brains": ["brain-1", " brain-1 ", "brain-2"]}`。断言：`build_avatar_patch(card) == {"system_prompt": "你是架构师", "tools_enabled": {"bash_exec": True, "file_read": True}, "skills_enabled": None, "resident_skills": ["skill-a", "skill-b"], "brains_enabled": ["brain-1", "brain-2"]}`；且 `set(result.keys()) == {"system_prompt", "tools_enabled", "skills_enabled", "resident_skills", "brains_enabled"}`。
  - **AC-1.2**：`tests/test_team_avatar_sync.py::test_build_avatar_patch_empty_star_and_unknown`。输入：`{}`、`None`、`{"prompt": "", "tools": [], "skills": [], "brains": []}`、`{"prompt": "p", "tools": ["no_such_tool"], "skills": ["*"], "brains": ["*"]}`、`{"prompt": "p", "tools": [], "skills": [], "brains": ["brain-1", "*"]}`、`{"prompt": 7, "tools": "not-list", "skills": [None, {"x": 1}], "brains": None}`。断言：前三种空输入均返回 `{"system_prompt": "", "tools_enabled": {}, "skills_enabled": None, "resident_skills": None, "brains_enabled": None}`；`no_such_tool` 返回 `{"no_such_tool": True}` 且不抛异常；`skills=["*"]` 返回 `resident_skills == ["*"]`；两种含 `"*"` 的 brains 均返回 `brains_enabled == "*"`；最后一种返回 `system_prompt == ""`、`tools_enabled == {}`、`resident_skills is None`、`brains_enabled is None`。

### FR-2 工牌更新触发同步与保留未映射字段

- **FR-2**：WHEN 通过 `PATCH /api/teams/{team_id}/members/{member_id}` 更新成员且请求体含 `card` 并通过 nat-01 权限/校验，THEN 成员版本按 nat-01 递增且 `members.yaml` 更新后，按 D1 写入目标 `avatar_id` 的 `AvatarConfig`，响应为 `{"member": ..., "avatar_sync": {"status": "applied", "avatar_id": ..., "card_version": ...}}`；未映射字段原样保留；请求体不含 `card` 时不做 avatar 读写、响应不含 `avatar_sync`；新建成员（`POST .../members`）不触发同步；同步只作用于本次成员对应的 avatar，不影响其它团队、其它成员或其它 avatar。
  - **AC-2.1**：`tests/test_team_avatar_sync.py::test_card_patch_syncs_avatar_and_preserves_unmapped_fields`。输入：`sync_client`；直接用 `AvatarRegistry().create_avatar("研发一号", role="工程师", system_prompt="旧指令", description="负责交付", tags=["研发", "交付"], created_by="tester", default_provider="deepseek", default_model="m1", tools_enabled={"old_tool": False}, skills_enabled={"skill-x": False}, resident_skills=["old-skill"], brains_enabled=["old-brain"], color="violet")` 建 avatar `av_id`，再 `AvatarRegistry().update_avatar(av_id, {"pinned": True})`，记录 `before = AvatarRegistry().get_avatar(av_id)`；`POST /api/teams` body `{"name": "同步队", "actor": "alice"}`；`POST /api/teams/{team_id}/members` body `{"member_kind": "agent", "avatar_id": av_id, "card": {"prompt": "旧工牌"}, "actor": "alice"}`；断言创建响应键集合 `{"member"}` 且 `AvatarRegistry().get_avatar(av_id).system_prompt == "旧指令"`（新建成员不同步）；`PATCH /api/teams/{team_id}/members/{member_id}` body `{"card": {"prompt": "新职责", "tools": ["bash_exec", "file_read"], "skills": ["skill-a"], "brains": ["brain-1"]}, "actor": "alice"}`。断言：PATCH 200 且响应键集合 `{"member", "avatar_sync"}`；`member["card_version"] == 2`；`avatar_sync == {"status": "applied", "avatar_id": av_id, "card_version": 2}`；`fresh = AvatarRegistry().get_avatar(av_id)` 与 `app.state.avatar_registry.get_avatar(av_id)` 均满足 `system_prompt == "新职责"`、`tools_enabled == {"bash_exec": True, "file_read": True}`、`skills_enabled is None`、`resident_skills == ["skill-a"]`、`brains_enabled == ["brain-1"]`；`fresh.name == before.name`、`fresh.role == before.role`、`fresh.description == before.description`、`fresh.tags == before.tags`、`fresh.color == before.color`、`fresh.default_provider == before.default_provider`、`fresh.default_model == before.default_model`、`fresh.avatar_url == before.avatar_url`、`fresh.portrait_style == before.portrait_style`、`fresh.workspace_dir == before.workspace_dir`、`fresh.created_by == before.created_by`、`fresh.pinned is True`、`fresh.created_at == before.created_at`、`fresh.updated_at` 非空；`avatar.yaml` 存在且 `yaml.safe_load` 中 `system_prompt == "新职责"`、`tools_enabled == {"bash_exec": True, "file_read": True}`。
  - **AC-2.2**：`tests/test_team_avatar_sync.py::test_non_card_patch_and_member_create_do_not_sync`。输入：`sync_client`；建 avatar（`system_prompt="旧指令"`、`tools_enabled={"x": True}`）并记录 `avatar.yaml` 文本 `raw_before`；建队 `actor="alice"`；建 agent 成员 `avatar_id=av_id`、`card={"prompt": "v1"}`、`actor="alice"` → 断言响应键集合 `{"member"}`、`AvatarRegistry().get_avatar(av_id).system_prompt == "旧指令"`、`avatar.yaml` 文本仍等于 `raw_before`；`PATCH .../members/{member_id}` body `{"role_name": "高级开发", "actor": "alice"}` → 断言 200、响应键集合 `{"member"}`（无 `avatar_sync`）、`member["card_version"] == 1`、`avatar.yaml` 文本仍等于 `raw_before`。
  - **AC-2.3**：`tests/test_team_avatar_sync.py::test_sync_scoped_to_target_avatar_and_other_team_untouched`。输入：建两个 avatar `av1` / `av2`（均 `system_prompt="初始"`）；建两个团队 `队A`、`队B`（`actor="alice"`），各建一个 agent 成员分别绑定 `av1` / `av2`（`card={"prompt": "v1"}`）；记录 B 队成员 `member_b_id`、`members.yaml` 字节 `members_b_before`、`av2/avatar.yaml` 字节 `av2_before`；对 A 队成员 `PATCH` `{"card": {"prompt": "A 新工牌", "tools": ["bash_exec"], "skills": ["skill-a"], "brains": []}, "actor": "alice"}`。断言：PATCH 200、`avatar_sync["status"] == "applied"`、`avatar_sync["avatar_id"] == av1`；`AvatarRegistry().get_avatar(av1).system_prompt == "A 新工牌"`；`AvatarRegistry().get_avatar(av2).system_prompt == "初始"`；`av2/avatar.yaml` 字节仍等于 `av2_before`；B 队 `members.yaml` 字节仍等于 `members_b_before`；`GET /api/teams/{team_b}/members` 返回 B 成员 `card_version == 1`。

### FR-3 工牌回滚触发同步

- **FR-3**：WHEN `POST /api/teams/{team_id}/members/{member_id}/card/rollback` 成功追加新版本，THEN 按回滚后的成员 `card`（即目标历史版本内容）重新执行 D1 映射写入目标 avatar，响应为 `{"member": ..., "avatar_sync": {"status": "applied", "avatar_id": ..., "card_version": 新版本号}}`；历史条目不被改写；权限/版本不存在错误不触碰 avatar。
  - **AC-3.1**：`tests/test_team_avatar_sync.py::test_rollback_card_syncs_avatar_to_target_version`。输入：`sync_client`；建 avatar `av_id`（`system_prompt="初始"`、`name="回滚一号"`、`role="工程师"`、`description="简介"`、`tags=["t"]`、`color="cyan"`、`default_model="m1"`）；建队 `actor="alice"`；建成员 `avatar_id=av_id`、`card={"prompt": "v1", "tools": ["a"], "skills": ["s1"], "brains": ["b1"]}`、`actor="alice"`；`PATCH` card `{"prompt": "v2", "tools": ["a", "b"], "skills": ["s2"], "brains": ["b2"]}`、`actor="alice"` → 断言 `avatar_sync["status"] == "applied"` 且 avatar `system_prompt == "v2"`、`resident_skills == ["s2"]`；`POST .../card/rollback` body `{"version": 1, "actor": "alice"}`。断言：回滚 200 且响应键集合 `{"member", "avatar_sync"}`；`member["card_version"] == 3`；`member["card"] == {"prompt": "v1", "tools": ["a"], "skills": ["s1"], "brains": ["b1"]}`；`member["card_history"]` 长度 3 且 `[h["version"] for h in history] == [1, 2, 3]`、`history[0]["card"]["prompt"] == "v1"`、`history[1]["card"]["prompt"] == "v2"`、`history[2]["card"] == member["card"]`；`avatar_sync == {"status": "applied", "avatar_id": av_id, "card_version": 3}`；新建 `AvatarRegistry().get_avatar(av_id)` 满足 `system_prompt == "v1"`、`tools_enabled == {"a": True}`、`skills_enabled is None`、`resident_skills == ["s1"]`、`brains_enabled == ["b1"]`，且 `name == "回滚一号"`、`role == "工程师"`、`description == "简介"`、`tags == ["t"]`、`color == "cyan"`、`default_model == "m1"`。

### FR-4 失败、权限、校验、目标缺失与写失败补偿

- **FR-4**：WHEN 成员更新/回滚在同步前失败（团队不存在、成员不存在、无权限、字段校验失败、版本不存在）THEN 不产生任何 avatar 读写，错误码与 nat-01 相同；WHEN 目标 `avatar_id` 不存在或非法（含路径字符）THEN 成员仍成功、响应 `avatar_sync.status == "avatar_not_found"`、写 `WARNING` 日志、不创建/修改 avatar 文件；WHEN 成员是 human THEN 响应 `avatar_sync.status == "skipped"`，不读写 avatar；WHEN avatar 写入抛异常 THEN `members.yaml` 恢复为操作前字节、响应 500 `avatar_sync_failed`、`avatar.yaml` 不变。
  - **AC-4.1**：`tests/test_team_avatar_sync.py::test_failures_and_permission_errors_never_write_avatar`。输入：`sync_client`；建 avatar `av_id`（`system_prompt="原指令"`、`tools_enabled={"x": True}`），记录 `avatar.yaml` 字节 `avatar_before`；建队 `actor="alice"`；建成员 `avatar_id=av_id`、`mentor_user_id="alice"`、`card={"prompt": "v1"}`、`actor="alice"`；记录 `members.yaml` 字节 `members_before`（`card_version=1`）。依次请求：① `PATCH .../members/{member_id}` body `{"card": {"prompt": "v2"}, "actor": "bob"}` → 403 `detail == "mentor_permission_denied"`；② `PATCH` body `{"card": {"prompt": 1}, "actor": "alice"}` → 422；③ `PATCH` body `{"card": {"prompt": "v2"}, "bogus": 1, "actor": "alice"}` → 422 `detail == "unknown field: bogus"`；④ `PATCH /api/teams/{team_id}/members/missing` body `{"card": {"prompt": "v2"}, "actor": "alice"}` → 404 `detail == "team_member_not_found"`；⑤ `PATCH /api/teams/missing/members/{member_id}` body `{"card": {"prompt": "v2"}, "actor": "alice"}` → 404 `detail == "team_not_found"`；⑥ `POST .../card/rollback` body `{"version": 99, "actor": "alice"}` → 404 `detail == "card_version_not_found"`；⑦ `POST .../card/rollback` body `{"version": 1, "actor": "bob"}` → 403 `detail == "mentor_permission_denied"`。断言：①-⑦ 状态码与 detail 如上；全部请求后 `avatar.yaml` 字节仍等于 `avatar_before`；`members.yaml` 字节仍等于 `members_before`；`AvatarRegistry().get_avatar(av_id).system_prompt == "原指令"`。
  - **AC-4.2**：`tests/test_team_avatar_sync.py::test_avatar_not_found_and_unsafe_avatar_id_keep_member_success`。输入：`sync_client`（`agx_home = tmp_path/"agx_home"`）与 `caplog: pytest.LogCaptureFixture`；建队 `actor="alice"`；建 agent 成员 `avatar_id="av-missing"`、`card={"prompt": "v1"}`、`actor="alice"`；`PATCH` card `{"prompt": "v2", "tools": ["bash_exec"]}`、`actor="alice"`；`POST .../card/rollback` body `{"version": 1, "actor": "alice"}`；另建 agent 成员 `avatar_id="../escape"`、`card={"prompt": "e1"}`、`actor="alice"`，再 `PATCH` card `{"prompt": "e2"}`、`actor="alice"`。断言：缺失 avatar 的 PATCH 200、`member["card_version"] == 2`、`avatar_sync == {"status": "avatar_not_found", "avatar_id": "av-missing", "card_version": 2}`；回滚 200、`member["card_version"] == 3`、`avatar_sync == {"status": "avatar_not_found", "avatar_id": "av-missing", "card_version": 3}`；`(agx_home / "avatars" / "av-missing").exists() is False`；`(agx_home / "avatars").exists()` 时其下无名为 `av-missing` 的目录；`caplog` 中存在 `WARNING` 日志包含 `"avatar_not_found"`、`"av-missing"`、`member_id`；非法 avatar_id 的 PATCH 200、`member["card_version"] == 2`、`avatar_sync == {"status": "avatar_not_found", "avatar_id": "../escape", "card_version": 2}`、`(agx_home / "escape").exists() is False`（未在 avatars 外创建文件）。
  - **AC-4.3**：`tests/test_team_avatar_sync.py::test_human_member_card_patch_returns_skipped`。输入：`sync_client`；建队 `actor="alice"`；建 human 成员 `{"member_kind": "human", "user_id": "u-1", "actor": "alice"}`；记录 `agx_home / "avatars"` 下的条目列表（目录存在时）；`PATCH .../members/{member_id}` body `{"card": {"prompt": "human card"}, "actor": "alice"}`。断言：200；响应键集合 `{"member", "avatar_sync"}`；`member["card_version"] == 2`；`avatar_sync == {"status": "skipped", "avatar_id": "", "card_version": 2}`；`agx_home / "avatars"` 条目列表与请求前相同（无新增目录/文件）。
  - **AC-4.4**：`tests/test_team_avatar_sync.py::test_avatar_write_failure_restores_member_and_returns_500`。输入：`sync_client` 与 `monkeypatch: pytest.MonkeyPatch`；建 avatar `av_id`（`system_prompt="初始"`、`tools_enabled={"x": True}`）；建队 `actor="alice"`；建成员 `avatar_id=av_id`、`card={"prompt": "v1"}`、`actor="alice"`；记录 `avatar_yaml = Path(agx_home / "avatars" / av_id / "avatar.yaml")` 字节 `avatar_before`、`members_path = Path(agx_home / "teams" / team_id / "members.yaml")` 字节 `members_before`；定义 `def _boom_update_avatar(self, avatar_id, patch): raise OSError("disk full")`，在 `with monkeypatch.context() as mp:` 内 `mp.setattr(AvatarRegistry, "update_avatar", _boom_update_avatar)` 后 `PATCH` body `{"card": {"prompt": "v2"}, "actor": "alice"}`。断言：状态码 500、`resp.json() == {"detail": "avatar_sync_failed"}`；`members_path.read_text(encoding="utf-8") == members_before`（`card_version` 仍为 1、`card_history` 长度 1）；`avatar_yaml.read_text(encoding="utf-8") == avatar_before`。退出 context 后再次 `PATCH` body `{"card": {"prompt": "v2"}, "actor": "alice"}` → 200、`member["card_version"] == 2`、`avatar_sync["status"] == "applied"`；随后记录当前 `avatar_yaml` 字节 `avatar_v2`、`members_path` 字节 `members_v2`，再在 `with monkeypatch.context()` 内替换 `update_avatar` 抛 `OSError("disk full")` 后 `POST .../card/rollback` body `{"version": 1, "actor": "alice"}` → 500 `detail == "avatar_sync_failed"`、`members_path` 字节仍等于 `members_v2`、`avatar_yaml` 字节仍等于 `avatar_v2`。

### FR-5 开关与联动

- **FR-5**：WHEN `AGX_TEAM_AVATAR_SYNC` 为 `"0"` / `"false"`（忽略大小写与首尾空白）THEN 带 `card` 的 `PATCH` 与 `rollback` 仍成功追加成员版本，响应 `avatar_sync.status == "disabled"`，不构造 `AvatarRegistry()`、不读写任何 avatar 文件；WHEN `AGX_TEAM_SPACE` 为关闭值 THEN `/api/teams*` 全部 404（nat-01 行为），直接调用同步编排函数也返回 `status == "disabled"` 且不写 avatar；两者默认开启。
  - **AC-5.1**：`tests/test_team_avatar_sync.py::test_avatar_sync_switch_off_skips_all_writes`。输入：对 `value in ("0", "false", " FALSE ")` 逐次：`monkeypatch.setenv("AGX_HOME", str(tmp_path / f"agx_off_{i}"))`、`monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)`、`monkeypatch.setenv("AGX_TEAM_AVATAR_SYNC", value)`；`app = create_studio_app(); client = TestClient(app)`；`AvatarRegistry().create_avatar("关闭同步", role="工程师", system_prompt="旧指令", tools_enabled={"x": True})` 得 `av_id`，记录 `avatar.yaml` 字节 `avatar_before`；建队 `actor="alice"`；建成员 `avatar_id=av_id`、`card={"prompt": "v1"}`、`actor="alice"`；`PATCH` card `{"prompt": "v2", "tools": ["bash_exec"]}`、`actor="alice"`；`POST .../card/rollback` body `{"version": 1, "actor": "alice"}`。断言：PATCH 200、`member["card_version"] == 2`、`avatar_sync == {"status": "disabled", "avatar_id": av_id, "card_version": 2}`；回滚 200、`member["card_version"] == 3`、`avatar_sync == {"status": "disabled", "avatar_id": av_id, "card_version": 3}`；`avatar.yaml` 字节仍等于 `avatar_before`；新建 `AvatarRegistry().get_avatar(av_id)` 的 `system_prompt == "旧指令"`、`tools_enabled == {"x": True}`。
  - **AC-5.2**：`tests/test_team_avatar_sync.py::test_team_space_switch_off_404_and_direct_service_disabled`。输入：`monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_space_off"))`、`monkeypatch.setenv("AGX_TEAM_SPACE", "0")`、`monkeypatch.delenv("AGX_TEAM_AVATAR_SYNC", raising=False)`；`app = create_studio_app(); client = TestClient(app)`；断言 `GET /api/teams`、`POST /api/teams` body `{"name": "X"}` 均 404；`AvatarRegistry().create_avatar("空间关闭", system_prompt="旧指令")` 得 `av_id`，记录 `avatar.yaml` 字节 `avatar_before`；`registry = TeamRegistry(root=tmp_path / "agx_space_off" / "teams")`；`team = registry.create_team("离线队", actor="alice")`；`member = registry.create_member(team.id, member_kind="agent", avatar_id=av_id, card={"prompt": "v1"}, actor="alice")`；调用 `publish_member_card(registry, team.id, member.member_id, {"card": {"prompt": "v2"}}, actor="alice", avatar_registry=AvatarRegistry())`。断言：返回 `updated_member.card_version == 2`、`sync_result == {"status": "disabled", "avatar_id": av_id, "card_version": 2}`；`avatar.yaml` 字节仍等于 `avatar_before`；`AvatarRegistry().get_avatar(av_id).system_prompt == "旧指令"`；`(tmp_path / "agx_space_off" / "teams").exists()` 为 True（直接 registry 写入的目录）。

### FR-6 群聊 / 运行时读取路径无缓存生效

- **FR-6**：WHEN 工牌同步成功写入 `avatar.yaml` THEN 下一次读取 `AvatarRegistry.get_avatar`（含 `app.state.avatar_registry`、新建 `AvatarRegistry()`、`GroupChatRouter` 持有的 registry）即返回新配置，无需重启或清缓存；群聊成员回复路径下一轮读到新的 `system_prompt`；运行时消费函数 `resolve_resident_skill_names` 读到新的 `resident_skills` 且旧 `skills_enabled` 禁用覆盖被清除、`load_avatar_brains_enabled` 读到新的 `brains_enabled`。
  - **AC-6.1**：`tests/test_team_avatar_sync.py::test_group_and_runtime_read_paths_see_new_card_without_restart`。输入：`sync_client`；建 avatar `av_id`（`name="群成员"`、`role="开发"`、`system_prompt="旧指令"`、`tools_enabled={"old_tool": False}`、`skills_enabled={"skill-a": False}`、`resident_skills=["old"]`、`brains_enabled=["old-brain"]`、`description="简介"`、`color="cyan"`）；建队 `actor="alice"`；建成员 `avatar_id=av_id`、`card={"prompt": "v0"}`、`actor="alice"`；`PATCH` card `{"prompt": "新指令", "tools": ["bash_exec"], "skills": ["skill-a"], "brains": ["brain-1"]}`、`actor="alice"` → 断言 `avatar_sync["status"] == "applied"`。断言：① `app.state.avatar_registry.get_avatar(av_id)` 与新建 `AvatarRegistry().get_avatar(av_id)` 均满足 `system_prompt == "新指令"`、`tools_enabled == {"bash_exec": True}`、`skills_enabled is None`、`resident_skills == ["skill-a"]`、`brains_enabled == ["brain-1"]`、`name == "群成员"`、`role == "开发"`；② `from agenticx.runtime.group_router import GroupChatRouter; router = GroupChatRouter(avatar_registry=app.state.avatar_registry, llm_factory=lambda provider, model: None, max_tool_rounds=1)`，断言 `router.avatar_registry.get_avatar(av_id).system_prompt == "新指令"` 且 `router._avatar_member_summary([av_id]) == [{"id": av_id, "name": "群成员", "role": "开发"}]`；③ `from agenticx.skills.resident import resolve_resident_skill_names; names = resolve_resident_skill_names(bound_avatar_id=av_id)` 断言 `"skill-a" in names` 且 `"old" not in names`；④ `from agenticx.brain.mount import load_avatar_brains_enabled; assert load_avatar_brains_enabled(av_id) == ["brain-1"]`。

### FR-7 兼容与隔离

- **FR-7**：WHEN 本子规划改动落地 THEN nat-01 全部已落地测试保持通过；`AvatarConfig` 字段集合不变；`server.py` 无改动、冷启动无新增 import；`tests/test_team_avatar_sync.py` 只写 `tmp_path` 下的 `AGX_HOME`，不写真实 `~/.agenticx`；未带 `card` 的 `PATCH` 响应保持 `{"member": ...}`。
  - **AC-7.1**：现有测试 `tests/test_team_registry.py` 与 `tests/test_team_api.py` 全部通过（列入完成判定命令）。
  - **AC-7.2**：`tests/test_team_api.py::test_avatar_config_and_groups_routes_untouched` 继续通过：`AvatarConfig.__dataclass_fields__` 无团队/导师字段；`GET /api/avatars` 与 `GET /api/groups` 返回 200（列入完成判定命令）。
  - **AC-7.3**：`tests/test_team_avatar_sync.py` 通过 `sync_client` 把 `AGX_HOME` 指向 `tmp_path / "agx_home"` 且清空 `AGENTICX_HOME` / `AGX_TEAM_SPACE` / `AGX_TEAM_AVATAR_SYNC` / `AGX_DESKTOP_TOKEN`；完成判定命令中 `tests/conftest.py` 的 `_guard_real_agenticx_home` 不报错，仓库不产生真实 `~/.agenticx` 写入。

### NFR

- **NFR-1 冷启动安全**：`agenticx/studio/server.py` 零改动，不新增任何 import；`agenticx/team/avatar_sync.py` 不在模块顶层 import `agenticx.avatar.registry`，`AvatarRegistry` 与实际同步只在路由请求处理时延迟导入/调用；`tests/test_team_api.py::test_team_space_switch_off_returns_404` 保持通过。
- **NFR-2 依赖零新增**：只使用标准库、`pyyaml`、`fastapi`、`pydantic`（间接）、`httpx`/`fastapi.testclient`（测试）；不改 `pyproject.toml`。
- **NFR-3 测试隔离**：新增测试经 `sync_client` 把所有读写落在 `tmp_path / "agx_home"`；不读取也不写入真实 `~/.agenticx`。
- **NFR-4 路径安全**：`avatar_id` 与 `team_id` 仅允许 `[A-Za-z0-9_-]+`；不合法 `avatar_id` 按 `avatar_not_found` 处理且不传进 `AvatarRegistry`；不合法 `team_id` 不读快照、不写补偿、交给 nat-01 按不存在处理。
- **NFR-5 错误契约**：nat-01 已有 404/403/422/409 的 `detail` 字符串原样保持；新增失败响应固定为 HTTP 500 `detail == "avatar_sync_failed"`；`avatar_sync` 状态字段枚举值固定，无额外自由文本。
- **NFR-6 幂等与可重复回滚**：连续多次 `PATCH card` 或 `rollback` 每次都按当前卡片重新计算完整映射（不累加旧映射），同一卡片重复同步结果一致；成员版本号仍按 nat-01 规则单调递增。

## 测试命令

以下命令均在仓库根目录 `/Users/damonli/myWork/AgenticX` 执行，解释器 `/opt/miniconda3/bin/python3`。

```bash
/opt/miniconda3/bin/python3 -m pytest tests/test_team_avatar_sync.py -q --no-cov
/opt/miniconda3/bin/python3 -m pytest tests/test_team_registry.py tests/test_team_api.py -q --no-cov
```

## 完成判定

一条命令，退出码 0 即完成：

```bash
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_avatar_sync.py tests/test_team_registry.py tests/test_team_api.py -q --no-cov
```

附加人工核对项（评审时执行）：`git status --short` 只出现本规划「越界边界」列出的 4 个代码/测试文件与 plan 文件本身；`git diff --stat` 中 `agenticx/team/registry.py`、`agenticx/avatar/registry.py`、`agenticx/studio/server.py` 无改动；如修改 `team_routes.py` 后本地可启动 Studio，执行 `GET /api/health`、`GET /api/avatars`、`GET /api/teams` 返回 200（非完成判定必要条件）。

## 回滚方式

- **运行时回滚**：设 `AGX_TEAM_AVATAR_SYNC=0`（或 `false`）后重启 Studio，工牌更新/回滚不再写 avatar，团队工牌版本与 `card_history` 仍正常记录；设 `AGX_TEAM_SPACE=0` 后 `/api/teams*` 全部 404。已写入 `avatar.yaml` 的值保持最后一次成功同步结果，可重新开启开关后 `rollback` 工牌恢复，或通过 `/api/avatars` 更新恢复。
- **代码回滚**：回退本规划对应提交，删除 `agenticx/team/avatar_sync.py`、`tests/test_team_avatar_sync.py`，还原 `agenticx/studio/team_routes.py` 与 `agenticx/team/__init__.py`；无需数据迁移；已存在的 `members.yaml` 与 `avatar.yaml` 仍可被 nat-01 / 现有 avatar 代码读取。

## 越界边界

允许改动的文件范围（通配符，一行一个）：

```text
agenticx/team/avatar_sync.py
agenticx/team/__init__.py
agenticx/studio/team_routes.py
tests/test_team_avatar_sync.py
```

不得触碰的文件 / 函数 / 代码块：

- `agenticx/avatar/registry.py`（`AvatarConfig`、`AvatarRegistry` 一律不改；只允许调用现有 `update_avatar` / `get_avatar`）。
- `agenticx/team/registry.py`（`Team`、`TeamMember`、`TeamRegistry`、`normalize_card`、异常类型、`_write_members`、YAML 键顺序与所有 nat-01 方法一律不改；`avatar_sync.py` 只读取 `registry.root` 与调用 `registry.update_member` / `registry.rollback_card`，不通过修改 registry 实现同步）。
- `agenticx/studio/server.py`（全部不改，包括 `create_studio_app` 装配段与顶部 import 区）。
- `agenticx/studio/team_routes.py` 中除「改动清单 3」指定的 `_team_http_error`、`update_team_member`、`rollback_team_member_card` 三处外的所有内容，特别是 `create_team_member`、`delete_team_member`、`diff_team_member_card`、`register_team_routes` 签名与 `team_space_enabled`。
- `agenticx/runtime/*`（含 `group_router.py`、`meta_tools.py`、`team_manager.py`、`enterprise_agent_publish.py`）、`agenticx/skills/resident.py`、`agenticx/brain/mount.py`、`agenticx/tools/skill_bundle.py`、`agenticx/avatar/group_chat.py`、`agenticx/avatar/group_members.py`。
- `tests/test_team_registry.py`、`tests/test_team_api.py`、`tests/test_group_human_members.py`、`tests/test_work_item_api.py`、`tests/test_resident_skills.py`、`tests/test_meta_prompt_resident.py`、`tests/conftest.py` 等所有既有测试文件。
- `desktop/*`、`enterprise/*`、`packaging/*`、`pyproject.toml`。
- master plan 文件 `.cursor/plans/2026-12-18-near-agent-team-master.plan.md` 及其它子规划文件。

清单以外的改动一律先停下询问；不得顺手修改任何未列出的文件。

## 变更记录

- 2026-12-18：初版起草（基于 nat-01 已落地代码与 master C-02；固定映射、触发点、响应 `avatar_sync`、失败补偿、开关与 AC）。
