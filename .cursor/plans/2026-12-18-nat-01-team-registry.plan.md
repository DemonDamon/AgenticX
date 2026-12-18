# Near 团队能力补齐 01：Team / TeamMember 本地注册表与 Studio API

Planned-with: GLM-5.4（Trae）
Suggested-Impl-Model: GLM-5.4
Status: implemented
Plan-Id: 2026-12-18-nat-01-team-registry
Parent-Plan: `.cursor/plans/2026-12-18-near-agent-team-master.plan.md`

> 起草时基线：分支 `feat/near-agent-team`，HEAD `0d96ca185`（2026-12-18）。下文行号是起草时的行号；实施时目标行已移动的，以锚点代码为准，不按旧行号整段替换。
> 本子规划只覆盖 master plan 的 C-01（Team 对象）与 C-02（TeamMember、导师制、工牌版本）的本地持久化与 Studio API，不含 UI、不同步到 avatar 或群成员执行路径、不含 TeamAssistant、不含 ArtifactSpace。

## Goal

在本地建立以「团队」为主键的持久化对象模型：`Team` 与 `TeamMember` 以 YAML 落盘到 `~/.agenticx/teams/<team_id>/`（按 `AGX_HOME` 解析，支持构造参数注入根目录），成员角色工牌可版本化、可字段级 diff、可回滚（回滚只追加新版本，不回删历史）；在 Studio 暴露 `/api/teams*` 全部 C-01/C-02 契约接口，支持 `AGX_TEAM_SPACE` 回滚开关与最小导师权限语义；不改 `AvatarConfig` 与现有 `/api/groups*` 行为。

## 根因与证据

| 事实 | 路径与锚点（文件、符号） | 起草时行号 |
| --- | --- | --- |
| 现有数字专家只有个人维度配置，没有团队、成员、导师、工牌版本字段 | `agenticx/avatar/registry.py`：`AvatarConfig` 字段列表；`AvatarRegistry.__init__` 与 `_write_config` | 105-157；163-193 |
| 现有 YAML 持久化与路径解析风格：`<root>/<id>/<file>.yaml`，根路径调用时按 `AGX_HOME` 解析，支持模块属性覆盖 | `agenticx/avatar/registry.py`：`_avatars_root`、`__getattr__`、`AVATAR_CONFIG_FILE`；`agenticx/utils/agx_home.py`：`_env_agx_home`、`agx_home`、`lazy_home_path` | registry.py 36-52；agx_home.py 54-62、123-133 |
| 现有多成员本地 registry（群聊）的落盘与 CRUD 写法可参照，但不修改它 | `agenticx/avatar/group_chat.py`：`_groups_root`、`GroupChatConfig`、`GroupChatRegistry`（`root` 可注入、`yaml.dump` 写 `group.yaml`、id 为 `uuid4().hex[:12]`） | 18-32、35-131 |
| Studio 应用装配入口、注册表挂在 `app.state`、token 校验函数、路由模块注册位置 | `agenticx/studio/server.py`：`create_studio_app`；`manager/avatar_registry/group_registry` 装配；`_check_token`；`register_enterprise_worker_routes` 之后的注册段 | 1816；2236-2241；2457-2461；2495-2503 |
| 现有群接口块（不得改动）与错误响应写法（`HTTPException(status_code=..., detail=...)`） | `agenticx/studio/server.py`：`# --- Group Chat CRUD ---` 到 `delete_group` | 8398-8884 |
| 冷启动健康端点与全局鉴权中间件（设置 `AGX_DESKTOP_TOKEN` 后除豁免路径外要求请求头） | `agenticx/studio/server.py`：`_desktop_auth_guard`、`health` | 2215-2227；6059-6062 |
| 测试全局隔离：autouse fixture 把 `HOME`/`USERPROFILE` 指向每用例 `tmp_path/agx_home`，并守护真实 `~/.agenticx` 不被写入 | `tests/conftest.py`：`_isolated_agenticx_home`、`_guard_real_agenticx_home` | 32-51；98-134 |
| 现有 Studio API 测试的建 app / 建客户端写法：`app = create_studio_app(); client = TestClient(app)`，不进入 lifespan 上下文 | `tests/test_group_human_members.py`：`_client_and_group`；`tests/test_work_item_api.py`：`_client_and_group` | 111-120；15-24 |
| 本机测试运行方式与 pytest 配置：`asyncio_mode=auto`、`import-mode=importlib`、`addopts` 默认带 `--cov`，需 `--no-cov` 关闭 | `pyproject.toml`：`[tool.pytest.ini_options]` | 307-326 |

根因：团队与成员对象没有落点；群聊与数字专家都以各自维度存储，没有团队主键、导师归属、工牌历史版本与对应 Studio API，后续波次的工牌同步、团队空间 UI、团队助理、产物空间都缺少可依赖的团队注册表。

## 契约引用

- master plan `C-01 Team 对象`：
  - 持久化根目录 `~/.agenticx/teams/<team_id>/team.yaml`，按 `AGX_HOME` 解析，复用 `agenticx/avatar/registry.py` 的路径解析风格。
  - Team 字段：`id`、`scope`（`"local"` | `"tenant"`）、`name`、`description`、`norms`、`repo_bindings`（list，元素 `{path, kind}`）、`cloud_env`（对象，可为空）、`created_by`、`created_at`、`updated_at`。
  - 路由：`GET /api/teams` → `{teams: [...]}`；`POST /api/teams`（body `name`，可选 `description/norms/repo_bindings/cloud_env`）→ `{team: {...}}`；`GET /api/teams/{team_id}` → `{team: {...}, members: [...]}`；`PATCH /api/teams/{team_id}`（可改 `name/description/norms/repo_bindings/cloud_env`）→ `{team: {...}}`；`DELETE /api/teams/{team_id}` → `{ok: true}`。
  - 错误码：不存在 404 `detail="team_not_found"`；重名 409 `detail="team_name_conflict"`；非法字段 422。
  - 开关：`AGX_TEAM_SPACE` 默认开启；关闭时 `/api/teams*` 返回 404，旧群聊与专家行为不变。
- master plan `C-02 TeamMember 与导师制 / 工牌版本`：
  - 成员存储 `~/.agenticx/teams/<team_id>/members.yaml`；成员字段：`team_id`、`member_id`、`member_kind`（`"agent"` | `"human"`）、`avatar_id`（agent 必填）、`user_id`（human 必填）、`role_key`、`role_name`、`mentor_user_id`、`co_mentors`（list[str]）、`card_version`（int，从 1 起）、`card`（`{prompt, tools, skills, brains}`）、`card_history`（list，元素 `{version, card, updated_by, updated_at}`）。
  - 修改 `card` 必须先生成新版本并写 `card_history`；回滚到指定版本 = 追加一条新版本（其 `card` 等于目标版本），不回删历史。
  - 路由：`GET /api/teams/{team_id}/members` → `{members: [...]}`；`POST /api/teams/{team_id}/members`（`member_kind` + 对应 id，可选 `role_key/role_name/mentor_user_id/co_mentors/card`）→ `{member: {...}}`；`PATCH /api/teams/{team_id}/members/{member_id}`（改 `card` / 导师）→ `{member: {...}}`；`GET /api/teams/{team_id}/members/{member_id}/card/diff?version=N` → `{from_version, to_version, changes: [{field, before, after}]}`；`POST /api/teams/{team_id}/members/{member_id}/card/rollback`（body `version`）→ `{member: {...}}`；`DELETE /api/teams/{team_id}/members/{member_id}` → `{ok: true}`。
  - 错误码：团队不存在 404 `team_not_found`；成员不存在 404 `team_member_not_found`；版本不存在 404 `card_version_not_found`；无权限 403 `mentor_permission_denied`。
  - 权限语义：`mentor_user_id` 或 `co_mentors` 包含当前操作者可改该成员工牌；团队管理员（本地为团队创建者）可改成员与团队设置；普通成员只读；本地模式操作者由请求体或 query 的 `actor` 传入，缺省 `"local-owner"`。
  - 兼容：`AvatarConfig` 不新增导师字段；同一 avatar 在不同团队可持不同工牌。
- 仓库约束：`AGENTS.md` 对 `agenticx/studio/server.py` 顶部 import 与冷启动敏感；本规划不新增顶部 import，只在 `create_studio_app()` 内注册段插入一个块，并给出冷启动冒烟验收命令。

## In scope

- 新增本地团队存储包 `agenticx/team/`：`agenticx/team/__init__.py`、`agenticx/team/registry.py`（`Team`、`TeamMember` dataclass、`TeamRegistry`、异常类型、路径解析、YAML 读写、工牌版本化 / diff / rollback、权限与字段校验）。
- 新增 Studio 路由模块 `agenticx/studio/team_routes.py`：`team_space_enabled()`、`register_team_routes(...)`，注册 C-01 / C-02 全部 `/api/teams*` 路由。
- 修改 `agenticx/studio/server.py`：在 `create_studio_app()` 现有路由注册段末尾按开关条件注册团队路由（一个插入块，约 8 行）。
- 新增测试 `tests/test_team_registry.py`（注册表单元测试）与 `tests/test_team_api.py`（Studio API 集成测试）。
- `AGX_TEAM_SPACE` 开关、`actor` 权限规则、错误码与状态码、YAML 落盘、持久化后重建 registry 读回。

## Out of scope

- 不改 `agenticx/avatar/registry.py`、不改 `AvatarConfig`、不改 `agenticx/avatar/group_chat.py` 与群聊执行路径。
- 不改现有 `/api/groups*` 路由块（`agenticx/studio/server.py:8398-8884`）及群成员 / 工作项接口。
- 不做工牌发布 / 回滚同步到 `AvatarConfig` 或群成员生效路径（属后续 `nat-02`）。
- 不做桌面 UI（属后续 `nat-03`）。
- 不做 TeamAssistant 能力注册表、冷启动 propose/apply、批量建队回滚（属后续 `nat-04`）。
- 不做 ArtifactSpace、邀请链接、能力包、飞书群绑定（属后续 `nat-09` / `nat-10` / `nat-11`）。
- 不接入企业租户存储、不做 `scope="tenant"` 的远端持久化（本规划只用 `scope` 字段记录取值）。
- 不新增第三方依赖；不修改 `pyproject.toml`。

## 设计决定

### D1 模块落点

- **选择**：注册表新包 `agenticx/team/registry.py`，路由新模块 `agenticx/studio/team_routes.py`。
- **理由**：团队是独立领域对象，与 `agenticx/avatar/registry.py`、`agenticx/avatar/group_chat.py` 同层，不混入 `agenticx/runtime/` 的执行器代码；路由跟进仓库现有 `*_routes.py` 拆分方式（`credentials_routes.py`、`steer_routes.py` 等），避免向 `server.py` 正文追加大量路由，满足 `AGENTS.md` 对 `server.py` 冷启动敏感的约束。
- **备选（放弃）**：把路由直接内联进 `agenticx/studio/server.py`。会让 `server.py` 单文件多出约 200 行路由，且改动行数大、冷启动风险高。

### D2 存储格式与路径解析

- 根目录解析：`agenticx/team/registry.py` 提供 `_teams_root()`，内部调用 `lazy_home_path(__name__, "TEAMS_ROOT", "teams")`，并像 `agenticx/avatar/registry.py` 一样提供 `__getattr__("TEAMS_ROOT") -> agx_home().joinpath("teams")`；`TeamRegistry(root: Path | None = None)` 在构造时解析并 `mkdir(parents=True, exist_ok=True)`。调用时解析，不在 import 时定死 `Path.home()`。
- `team.yaml`：顶层映射，键与顺序固定为 `id, scope, name, description, norms, repo_bindings, cloud_env, created_by, created_at, updated_at`；`yaml.safe_dump(team.to_dict(), sort_keys=False, allow_unicode=True)`。
- `members.yaml`：顶层列表，元素为成员映射，键与顺序固定为 `team_id, member_id, member_kind, avatar_id, user_id, role_key, role_name, mentor_user_id, co_mentors, card_version, card, card_history`，列表顺序即成员创建顺序；`yaml.safe_dump([m.to_dict() for m in members], sort_keys=False, allow_unicode=True)`。新建团队时同步写出空列表 `[]` 的 `members.yaml`。
- 序列化响应字段完整，不省略空字符串 / 空列表 / 空字典，保证 `team.to_dict()`、`member.to_dict()` 与 YAML 内容一致。
- id 生成：`team_id`、`member_id` 均为 `uuid.uuid4().hex[:12]`。路径参数合法性：`team_id` 与 `member_id` 必须匹配 `^[A-Za-z0-9_-]+$`，否则按不存在处理（404），防止路径穿越；不把非法路径拼接进文件系统。
- 时间戳：`datetime.now(timezone.utc).isoformat()`；创建团队 / 成员的初始版本与每个新版本各自取一次当前时间。
- 排序：`list_teams()` 按 `(created_at, id)` 升序返回；成员按 `members.yaml` 列表顺序返回。

### D3 工牌版本语义

- 创建成员即版本 1：`card_version = 1`，`card_history = [{version: 1, card: <创建时 card>, updated_by: <actor>, updated_at: <now>}]`。`card` 缺省为 `{"prompt": "", "tools": [], "skills": [], "brains": []}`。
- `PATCH` 成员带 `card`：无论新旧 `card` 是否相等，一律追加新版本：`card_version += 1`，`card = 规范化后的新 card`，向 `card_history` 末尾追加 `{version: 新 card_version, card: 新 card 的深拷贝, updated_by: actor, updated_at: now}`；历史条目原样保留，不改写。
- 回滚 `rollback_card(version)`：在 `card_history` 中找到 `version` 对应条目，取该条目 `card` 的深拷贝作为新 `card`，追加一条新版本（版本号为当前 `card_version + 1`），目标版本等于当前版本时同样追加新版本；历史条目数量只增不减，旧条目内容逐字节保持。
- `diff_card(version)`：`from_version = 当前 card_version`，`to_version = 查询参数 version`；按固定字段顺序 `("prompt", "tools", "skills", "brains")` 逐字段深比较当前 `card` 与目标版本 `card`，仅输出不相等字段，元素为 `{"field": 字段名, "before": 当前值, "after": 目标版本值}`；无差异返回 `changes: []`；`version` 不在 `card_history` 中返回 404 `card_version_not_found`。
- 合法 `card` 形状：必须是 dict，只允许键 `prompt`（str）、`tools`（list）、`skills`（list）、`brains`（list）；缺省键补默认值；未知键、类型不符抛 `TeamValidationError`（API 422）。

### D4 权限与 actor 规则

操作者解析规则（所有变更类入口通用）：`actor = 请求体中的非空字符串 actor`（若存在）否则 `query 参数 actor`（若为非空字符串）否则 `"local-owner"`；一律 `.strip()` 后使用。`GET` 类接口（列表、详情、成员列表、diff）不校验 actor，任何调用方只读。

| 操作 | 允许的 actor | 违反时 |
| --- | --- | --- |
| 创建团队 `POST /api/teams` | 任意 actor，写入 `created_by` | 不适用 |
| 修改 / 删除团队（`PATCH` / `DELETE /api/teams/{team_id}`） | `actor == team.created_by` | 403 `mentor_permission_denied` |
| 新增 / 删除成员，改成员的 `role_key` / `role_name` / `mentor_user_id` / `co_mentors` | `actor == team.created_by` | 403 `mentor_permission_denied` |
| 改成员 `card`、回滚 `card` | `actor == member.mentor_user_id`（非空且相等）或 `actor in member.co_mentors` | 403 `mentor_permission_denied` |
| 同一次 PATCH 同时含 `card` 与成员管理字段 | 同时满足「管理员」与「导师」两条规则 | 任一不满足即 403 |

补充规则：新增成员时未传 `mentor_user_id` 或传空字符串，`mentor_user_id` 缺省等于本次 `actor`（本地单人模式下创建者即导师）；`co_mentors` 缺省 `[]`，逐项 `strip()`、丢弃空串、按原顺序去重。团队管理员不自动拥有导师权限；管理员要改某成员工牌，需要该成员的 `mentor_user_id` 或 `co_mentors` 包含自己，或先把自己写进导师字段。

### D5 开关与路由注册方式

- **选择：条件注册。** `create_studio_app()` 内读取 `team_space_enabled()`：返回 True 才构造 `TeamRegistry()`、写入 `app.state.team_registry` 并调用 `register_team_routes(...)`；返回 False 时不注册任何 `/api/teams*` 路由，也不创建 `teams` 目录。FastAPI 对未注册路径自动返回 404。
- `team_space_enabled()` 定义在 `agenticx/studio/team_routes.py`：读取环境变量 `AGX_TEAM_SPACE`，`strip().lower()` 后属于 `{"0", "false"}` 返回 False，其余（含未设置、空串、`1`、`true`）返回 True。
- **备选（放弃）**：在每条路由处理函数内检查开关并抛 404。需要在 12 个处理函数里重复判断，且关闭时仍占用路由表、仍会注册 `/api/teams` 路径。
- 关闭时旧 `/api/groups*`、`/api/avatars*` 行为完全不变（不触碰现有注册代码）。

### D6 错误映射与校验顺序

> 2026-12-18 主会话审定：实现时发现原 AC-3.1 的非法创建 body 未带 `actor`，与本节「权限检查先于字段校验」冲突（缺省 actor 为 `local-owner` ≠ 创建者 `alice` → 403）。以本节顺序为准，AC-3.1 已补 `"actor":"alice"`；不改校验顺序。
>
> 2026-12-18 独立评审修正：未知字段与 `rollback` 的 `version` 校验全部下移到 registry，严格位于存在性/权限检查之后（路由只解析与映射异常）；`scope`/`member_kind` 先判 `str` 再判集合（非字符串 422）；`card` 列表元素逐项须为字符串；`cloud_env` 须可被 `yaml.safe_dump` 序列化；registry 入口对 `actor` 做 `strip()` 且空串回落 `DEFAULT_ACTOR`；`team.yaml`/`members.yaml` 原子写入（临时文件 + `os.replace`）；`members.yaml` 存在但解析失败/非 list/缺必填键时抛 `TeamRegistryError("team_storage_corrupt")`，路由映射为 500 `team_storage_corrupt`，不静默覆盖坏文件。

所有注册表异常继承 `TeamRegistryError`，带类属性 `code`：

| 异常 | HTTP 状态 | `detail` |
| --- | --- | --- |
| `TeamNotFoundError` | 404 | `team_not_found` |
| `TeamMemberNotFoundError` | 404 | `team_member_not_found` |
| `CardVersionNotFoundError` | 404 | `card_version_not_found` |
| `TeamNameConflictError` | 409 | `team_name_conflict` |
| `TeamPermissionDeniedError` | 403 | `mentor_permission_denied` |
| `TeamValidationError` | 422 | 人类可读校验消息（如 `unknown field: foo`、`avatar_id is required for agent member`、`no fields to update`） |

`agenticx/studio/team_routes.py` 中统一用 `_team_http_error(exc)` 把上述异常转成 `HTTPException(status_code=..., detail=...)`。

校验顺序固定，测试用例不混用「无权限」与「非法字段」：存在性检查（404）→ 权限检查（403）→ 字段校验（422）→ 唯一性检查（409）→ 写入。`PATCH` 成员时根据请求体是否出现 `card` 键决定是否做导师校验，根据是否出现 `mentor_user_id/co_mentors/role_key/role_name` 键决定是否做管理员校验。

字段校验规则：

- 团队：`name` 必须是非空字符串（`strip()` 后存储，并用于重名比较，区分大小写、精确相等）；`scope` 属于 `{"local", "tenant"}`，`POST` 缺省 `"local"`、可显式传入（C-01 定义字段，创建后不可改），`PATCH` 不接受 `scope`；`description`、`norms` 必须是字符串（缺省 `""`）；`repo_bindings` 必须是 list，每个元素是 dict 且键集合恰为 `{"path", "kind"}`、两个值均为 `strip()` 后非空字符串，存储为 `{"path": ..., "kind": ...}`；`cloud_env` 必须是 dict 或 `None`（`None` 存为 `{}`）；`POST` 团队请求体只允许 `name/description/norms/repo_bindings/cloud_env/scope/actor`，未知键 422；`PATCH` 团队请求体只允许 `name/description/norms/repo_bindings/cloud_env/actor`，未知键 422；去掉 `actor` 后无字段可改时 422 `no fields to update`。
- 成员：`member_kind` 必填且属于 `{"agent", "human"}`；`agent` 必须有非空字符串 `avatar_id`，`human` 必须有非空字符串 `user_id`；另一 id 字段缺省 `""`；`role_key`、`role_name` 为字符串（缺省 `""`）；`mentor_user_id` 在 `PATCH` 中出现时必须是非空字符串；`co_mentors` 必须是字符串列表；`card` 按 D3 规则规范化。`POST` 成员请求体只允许 `member_kind/avatar_id/user_id/role_key/role_name/mentor_user_id/co_mentors/card/actor`，未知键 422；`PATCH` 成员请求体只允许 `card/mentor_user_id/co_mentors/role_key/role_name/actor`，未知键 422，去掉 `actor` 后无字段可改时 422 `no fields to update`。
- 请求体不是 JSON 对象（由 FastAPI 校验为 422）；`rollback` 的 `version` 缺失、非整数或布尔值 422；`diff` 的 `version` 缺失或非整数 422；`version` 不在 `card_history` 中 404 `card_version_not_found`。
- 团队名字唯一：在整个 `TeamRegistry.root` 内比较所有团队的 `name`（`PATCH` 时排除自身）；`POST` 与 `PATCH` 触发重名均返回 409 `team_name_conflict`。

## 改动清单

### 1. 新增 `agenticx/team/__init__.py`

- 位置：新文件。锚点：包导出。
- 改之前：无此文件、无 `agenticx/team/` 目录。
- 改之后：

```python
#!/usr/bin/env python3
"""Team object model and local registry for AgenticX.

Author: Damon Li
"""

from agenticx.team.registry import (
    DEFAULT_ACTOR,
    Team,
    TeamMember,
    TeamRegistry,
    TeamRegistryError,
    TeamNotFoundError,
    TeamMemberNotFoundError,
    TeamNameConflictError,
    TeamPermissionDeniedError,
    TeamValidationError,
    CardVersionNotFoundError,
    default_card,
)

__all__ = [
    "DEFAULT_ACTOR",
    "Team",
    "TeamMember",
    "TeamRegistry",
    "TeamRegistryError",
    "TeamNotFoundError",
    "TeamMemberNotFoundError",
    "TeamNameConflictError",
    "TeamPermissionDeniedError",
    "TeamValidationError",
    "CardVersionNotFoundError",
    "default_card",
]
```

### 2. 新增 `agenticx/team/registry.py`

- 位置：新文件。锚点：文件首 docstring（末尾 `Author: Damon Li`）、`from __future__ import annotations`、绝对导入。
- 改之前：无此文件。
- 改之后：
  - 模块常量：`TEAM_CONFIG_FILE = "team.yaml"`、`MEMBERS_CONFIG_FILE = "members.yaml"`、`DEFAULT_ACTOR = "local-owner"`、`_SAFE_ID_RE = re.compile(r"^[A-Za-z0-9_-]+$")`、`_CARD_FIELD_ORDER = ("prompt", "tools", "skills", "brains")`。
  - `_teams_root() -> Path`：`return lazy_home_path(__name__, "TEAMS_ROOT", "teams")`；模块 `__getattr__` 对 `TEAMS_ROOT` 返回 `agx_home().joinpath("teams")`，其余名字抛 `AttributeError`。
  - `default_card() -> Dict[str, Any]`：返回新的 `{"prompt": "", "tools": [], "skills": [], "brains": []}`。
  - `normalize_card(value: Any) -> Dict[str, Any]`：按 D3 校验并返回固定键顺序的新 dict，深拷贝 list 字段；非法抛 `ValueError`（由调用方转为 `TeamValidationError`）。
  - `@dataclass class Team`：字段 `id: str`、`scope: str`、`name: str`、`description: str = ""`、`norms: str = ""`、`repo_bindings: List[Dict[str, str]] = field(default_factory=list)`、`cloud_env: Dict[str, Any] = field(default_factory=dict)`、`created_by: str = DEFAULT_ACTOR`、`created_at: str = ""`、`updated_at: str = ""`；`to_dict()` 用 `asdict(self)`；`from_dict(data)` 只取已知字段。
  - `@dataclass class TeamMember`：字段顺序 `team_id`、`member_id`、`member_kind`、`avatar_id = ""`、`user_id = ""`、`role_key = ""`、`role_name = ""`、`mentor_user_id = ""`、`co_mentors: List[str] = field(default_factory=list)`、`card_version: int = 1`、`card: Dict[str, Any] = field(default_factory=default_card)`、`card_history: List[Dict[str, Any]] = field(default_factory=list)`；`to_dict()` 用 `asdict(self)`；`from_dict(data)` 只取已知字段。
  - 异常：`TeamRegistryError(Exception)`（类属性 `code = "team_error"`）及其子类 `TeamNotFoundError`（`code = "team_not_found"`）、`TeamMemberNotFoundError`（`code = "team_member_not_found"`）、`CardVersionNotFoundError`（`code = "card_version_not_found"`）、`TeamNameConflictError`（`code = "team_name_conflict"`）、`TeamPermissionDeniedError`（`code = "mentor_permission_denied"`）、`TeamValidationError`（`code = "invalid_team_payload"`）。
  - `class TeamRegistry`：
    - `__init__(self, root: Path | None = None) -> None`：`self.root = Path(root) if root else _teams_root()`；`self.root.mkdir(parents=True, exist_ok=True)`。
    - 内部文件方法：`_team_dir(team_id) -> Path | None`（非法 id 返回 None）、`_team_config_path(team_id)`、`_members_config_path(team_id)`、`_read_team(team_id) -> Team | None`（读 `team.yaml`，不存在/解析失败/非法 id 返回 None，`setdefault("id", team_id)`）、`_write_team(team) -> None`、`_read_members(team_id) -> List[TeamMember]`（`members.yaml` 不存在返回 `[]`，仅接受顶层 list，跳过非 dict 元素）、`_write_members(team_id, members) -> None`。
    - `create_team(self, name: Any, *, actor: str = DEFAULT_ACTOR, scope: str = "local", description: Any = "", norms: Any = "", repo_bindings: Any = None, cloud_env: Any = None) -> Team`：校验 → 重名检查（`TeamNameConflictError`）→ 生成 id 与时间戳 → 写 `team.yaml` 与空 `members.yaml` → 返回 `Team`。
    - `list_teams(self) -> List[Team]`；`get_team(self, team_id: str) -> Team | None`。
    - `update_team(self, team_id: str, patch: Dict[str, Any], *, actor: str = DEFAULT_ACTOR) -> Team`：不存在抛 `TeamNotFoundError`；`actor != team.created_by` 抛 `TeamPermissionDeniedError`；允许键 `{"name","description","norms","repo_bindings","cloud_env"}`；未知键 / 无字段 / 值非法抛 `TeamValidationError`；重名抛 `TeamNameConflictError`；更新 `updated_at` 并写盘。
    - `delete_team(self, team_id: str, *, actor: str = DEFAULT_ACTOR) -> None`：不存在抛 `TeamNotFoundError`；非创建者抛 `TeamPermissionDeniedError`；`shutil.rmtree(self._team_dir(team_id))`。
    - `list_members(self, team_id: str) -> List[TeamMember]`：团队不存在抛 `TeamNotFoundError`；返回 `_read_members(team_id)`。
    - `create_member(self, team_id: str, *, member_kind: Any, actor: str = DEFAULT_ACTOR, avatar_id: Any = "", user_id: Any = "", role_key: Any = "", role_name: Any = "", mentor_user_id: Any = None, co_mentors: Any = None, card: Any = None) -> TeamMember`：团队不存在 404；`actor != team.created_by` 抛 `TeamPermissionDeniedError`；按 D6 校验；`mentor_user_id` 缺省 / 空串时取 `actor`；`card` 缺省用 `default_card()`；`card_version = 1`，写初始 `card_history` 条目；追加进 `_read_members` 结果并写 `members.yaml`。
    - `update_member(self, team_id: str, member_id: str, patch: Dict[str, Any], *, actor: str = DEFAULT_ACTOR) -> TeamMember`：团队不存在 404；成员不存在 404；按 D4/D6 做权限与字段校验；`card` 规范化后追加新版本；其他字段赋值；写 `members.yaml` 并返回更新后的成员（旧 `card_history` 条目保持原值）。
    - `diff_card(self, team_id: str, member_id: str, version: int) -> Dict[str, Any]`：团队 / 成员不存在对应 404；版本不在 `card_history` 抛 `CardVersionNotFoundError`；按 D3 返回 `{"from_version": member.card_version, "to_version": version, "changes": [...]}`。
    - `rollback_card(self, team_id: str, member_id: str, version: int, *, actor: str = DEFAULT_ACTOR) -> TeamMember`：团队 / 成员不存在对应 404；导师权限校验（403）；目标版本不存在 404；按 D3 追加新版本并写盘。
    - `delete_member(self, team_id: str, member_id: str, *, actor: str = DEFAULT_ACTOR) -> None`：团队 / 成员不存在对应 404；非创建者 403；从列表移除并写 `members.yaml`。
    - 静态辅助：`is_mentor(member: TeamMember, actor: str) -> bool` 判断 `actor` 非空且等于 `member.mentor_user_id` 或在 `member.co_mentors` 中。

### 3. 新增 `agenticx/studio/team_routes.py`

- 位置：新文件。锚点：文件首 docstring（末尾 `Author: Damon Li`）。
- 改之前：无此文件。
- 改之后：
  - `team_space_enabled() -> bool`：按 D5 解析 `AGX_TEAM_SPACE`。
  - `_resolve_actor(payload: dict | None, query_actor: str | None) -> str`：按 D4 解析 actor。
  - `_team_http_error(exc: TeamRegistryError) -> HTTPException`：按 D6 映射。
  - `register_team_routes(app: FastAPI, *, registry: TeamRegistry, check_token: Callable[[Optional[str]], None]) -> None`，注册如下路由；每个路由第一个动作是 `check_token(x_agx_desktop_token)`，请求头参数名统一 `x_agx_desktop_token: str | None = Header(default=None)`；成功响应只含契约字段，不附加 `ok`（`DELETE` 除外）：

| 方法与路径 | 请求 | 成功响应 | 异常 / 状态 |
| --- | --- | --- | --- |
| `GET /api/teams` | 无 | `{"teams": [team.to_dict(), ...]}` 200 | 无 |
| `POST /api/teams` | JSON body（允许键见 D6） | `{"team": team.to_dict()}` 200 | 422；409 `team_name_conflict` |
| `GET /api/teams/{team_id}` | 无 | `{"team": team.to_dict(), "members": [member.to_dict(), ...]}` 200 | 404 `team_not_found` |
| `PATCH /api/teams/{team_id}` | JSON body（允许键见 D6）+ 可选 query `actor` | `{"team": team.to_dict()}` 200 | 404 / 403 / 422 / 409 |
| `DELETE /api/teams/{team_id}` | 可选 query `actor` | `{"ok": True}` 200 | 404 / 403 |
| `GET /api/teams/{team_id}/members` | 无 | `{"members": [member.to_dict(), ...]}` 200 | 404 `team_not_found` |
| `POST /api/teams/{team_id}/members` | JSON body（允许键见 D6）+ 可选 query `actor` | `{"member": member.to_dict()}` 200 | 404 `team_not_found`；403；422 |
| `PATCH /api/teams/{team_id}/members/{member_id}` | JSON body（允许键见 D6）+ 可选 query `actor` | `{"member": member.to_dict()}` 200 | 404 `team_not_found` / `team_member_not_found`；403；422 |
| `GET /api/teams/{team_id}/members/{member_id}/card/diff` | 必填 query `version: int` | `{"from_version": int, "to_version": int, "changes": [{field, before, after}]}` 200 | 404 `team_not_found` / `team_member_not_found` / `card_version_not_found`；version 缺失或非整数 422 |
| `POST /api/teams/{team_id}/members/{member_id}/card/rollback` | JSON body（允许键 `version`、`actor`；`version` 必填 int）+ 可选 query `actor` | `{"member": member.to_dict()}` 200 | 404 三选一；403；version 缺失 / 非整数 422 |
| `DELETE /api/teams/{team_id}/members/{member_id}` | 可选 query `actor` | `{"ok": True}` 200 | 404 二选一；403 |

  - 请求体允许键校验在路由内完成：`extra = set(payload) - allowed`，`extra` 非空抛 `HTTPException(status_code=422, detail=f"unknown field: {sorted(extra)[0]}")`；`actor` 不计入业务 patch；`rollback` 中 `isinstance(version, int) and not isinstance(version, bool)` 不成立时抛 422 `version must be an integer`。
  - 路由不捕获 `HTTPException`；仅捕获 `TeamRegistryError` 并用 `_team_http_error(exc)` 抛出。

### 4. 修改 `agenticx/studio/server.py`

- 位置：现有文件，仅改 `create_studio_app()` 内路由注册段一个插入点；不改顶部 import 区、不改 `manager/avatar_registry/group_registry` 装配、不改 `_check_token`。
- 锚点代码（改之前，`server.py:2502-2505`）：

```python
    register_credentials_routes(app, _check_token)
    register_enterprise_worker_routes(app, _check_token)

    def _check_mcp_admin_token(x_agx_desktop_token: str | None) -> None:
```

- 改之后（在 `register_enterprise_worker_routes(app, _check_token)` 行之后、空行与 `def _check_mcp_admin_token` 之前插入）：

```python
    register_credentials_routes(app, _check_token)
    register_enterprise_worker_routes(app, _check_token)

    from agenticx.studio.team_routes import register_team_routes, team_space_enabled

    if team_space_enabled():
        from agenticx.team import TeamRegistry

        team_registry = TeamRegistry()
        app.state.team_registry = team_registry
        register_team_routes(app, registry=team_registry, check_token=_check_token)

    def _check_mcp_admin_token(x_agx_desktop_token: str | None) -> None:
```

- 不触碰 `server.py:8398-8884` 的 `# --- Group Chat CRUD ---` 到 `delete_group` 路由块；不触碰 `server.py:1816` 函数签名与 `server.py:6059` `/api/health`。

### 5. 新增 `tests/test_team_registry.py`

- 位置：新文件。锚点：文件首 docstring 说明覆盖注册表存储、版本、权限，末尾 `Author: Damon Li`；`from __future__ import annotations`；绝对导入；直接 `TeamRegistry(root=tmp_path / "teams")`，不依赖环境变量。
- 改之前：无此文件。
- 改之后：包含下列用例（输入与断言见 AC 对应条目）：

| 测试函数 | 覆盖 |
| --- | --- |
| `test_create_team_persists_yaml_and_reads_back` | 建队、YAML 落盘、members.yaml 初始化、重建 registry 读回、list 包含 |
| `test_create_team_duplicate_name_raises_conflict` | 重名 `TeamNameConflictError` |
| `test_create_team_validates_fields` | 空名、非法 scope、非法 repo_bindings / cloud_env 抛 `TeamValidationError` |
| `test_update_and_delete_team` | 改名、管理权限 403、重名冲突、删除目录、不存在抛 `TeamNotFoundError` |
| `test_create_member_validation_and_persistence` | agent/human 必填校验、card 规范化、默认导师、历史版本 1、YAML 落盘、非管理员 403 |
| `test_update_card_appends_version_and_history` | 改 card 版本递增、历史保留、重建 registry 读回、非导师 403 |
| `test_diff_card_reports_field_changes` | 字段级 diff 方向与顺序、无差异、非法版本 404 |
| `test_rollback_appends_new_version_and_keeps_history` | 回滚追加版本且历史不删、重建读回、非导师 403、非法版本 404 |
| `test_co_mentor_can_update_card_and_mentor_default_actor` | 共同导师权限、改导师后导师权限变化、缺省 actor / 缺省导师 |

### 6. 新增 `tests/test_team_api.py`

- 位置：新文件。锚点：文件首 docstring 说明覆盖 Studio `/api/teams*` 接口与开关，末尾 `Author: Damon Li`；`from __future__ import annotations`；绝对导入。
- 隔离夹具：

```python
@pytest.fixture()
def team_client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("AGX_HOME", str(tmp_path / "agx_home"))
    monkeypatch.delenv("AGENTICX_HOME", raising=False)
    monkeypatch.delenv("AGX_TEAM_SPACE", raising=False)
    monkeypatch.delenv("AGX_DESKTOP_TOKEN", raising=False)
    app = create_studio_app()
    client = TestClient(app)
    yield client, app, tmp_path / "agx_home" / "teams"
```

  说明：`TestClient(app)` 不进入上下文管理器（与 `tests/test_group_human_members.py:111-120` 一致，避免启动 lifespan 后台任务）；`AGX_HOME` 显式指向 `tmp_path`，与 `tests/conftest.py` 的 `HOME` 隔离叠加，确保不写真实 `~/.agenticx`；`AGX_TEAM_SPACE` 与 `AGX_DESKTOP_TOKEN` 删掉，避免宿主环境污染默认行为。开关用例自建 app 并显式 `setenv("AGX_TEAM_SPACE", ...)`。
- 改之前：无此文件。
- 改之后：包含下列用例（输入与断言见 AC 对应条目）：

| 测试函数 | 覆盖 |
| --- | --- |
| `test_create_list_get_rename_delete_team_via_api` | 建队、列表、详情、改名、删除与删除后 404 |
| `test_team_duplicate_name_409` | 创建重名与改名重名 409 |
| `test_team_not_found_404_and_invalid_fields_422` | 团队 / 成员路由 404 与非法字段 422 |
| `test_team_admin_permission_403` | 团队改删仅创建者可操作、query / body actor 解析 |
| `test_member_create_list_patch_delete_and_validation` | 成员增查改删、必填校验、未知成员 404、非管理员 403 |
| `test_member_card_update_diff_and_rollback_via_api` | 改 card 新版本、diff 预览、rollback 追加、YAML 内容、403 与 404 |
| `test_mentor_and_co_mentor_permissions_via_api` | 导师 / 共同导师权限、管理员改导师后的权限变化 |
| `test_team_space_switch_off_returns_404` | `AGX_TEAM_SPACE` 为 `0` / `false` 时 `/api/teams*` 404、`/api/groups` 仍 200、不建 teams 目录；缺省开启 |
| `test_yaml_files_persisted_under_agx_home_and_rebuilt_registry_reads_back` | `AGX_HOME` 下 `team.yaml` / `members.yaml` 文件内容、重建 registry 与新 app 读回 |
| `test_avatar_config_and_groups_routes_untouched` | `AvatarConfig` 无团队字段、`/api/avatars` 与 `/api/groups` 200 |

## FR / NFR / AC

### FR-1 本地团队注册表与路径解析

- **FR-1**：WHEN 构造 `TeamRegistry()` 未传 `root`，THEN 根目录解析为 `<agx_home()>/teams`（`AGX_HOME` 优先，其次 `~/.agenticx`）；WHEN 传入 `root`，THEN 全部读写只发生在该目录下；团队落盘到 `<root>/<team_id>/team.yaml`，成员落盘到 `<root>/<team_id>/members.yaml`；新建团队即写出空成员列表文件；新建 `TeamRegistry(root=...)` 能从磁盘读回全部字段与历史。
  - **AC-1.1**：`tests/test_team_registry.py::test_create_team_persists_yaml_and_reads_back`。输入：`registry = TeamRegistry(root=tmp_path / "teams")`，`create_team(name="产品研发组", description="负责交付", norms="先写测试", repo_bindings=[{"path": "/repo/a", "kind": "git"}], cloud_env={"region": "cn"}, actor="alice")`。断言：返回 `team.id` 长度 12、`team.scope == "local"`、`team.created_by == "alice"`、`created_at` 与 `updated_at` 非空；`root/team.id/team.yaml` 存在，`yaml.safe_load` 结果等于 `team.to_dict()` 且 `raw["name"] == "产品研发组"`、`raw["repo_bindings"] == [{"path": "/repo/a", "kind": "git"}]`、`raw["cloud_env"] == {"region": "cn"}`；`root/team.id/members.yaml` 存在且 `yaml.safe_load` 结果为 `[]`；`TeamRegistry(root=root).get_team(team.id)` 各字段与创建结果一致；`list_teams()` 包含该 id。
  - **AC-1.2**：`tests/test_team_api.py::test_yaml_files_persisted_under_agx_home_and_rebuilt_registry_reads_back`。输入：通过 `team_client` 建队 `{"name":"落盘队","actor":"alice"}`，再建成员 `{"member_kind":"agent","avatar_id":"av-1","card":{"prompt":"p1"},"actor":"alice"}`，PATCH 成员 card 为 `{"prompt":"p2"}`。断言：`app.state.team_registry.root == (tmp_path / "agx_home" / "teams").resolve()`；`team.yaml` 的 `yaml.safe_load` 等于 `team.to_dict()`；`members.yaml` 的 `yaml.safe_load` 是长度 1 的列表，元素 `member_kind == "agent"`、`card_version == 2`、`card["prompt"] == "p2"`、`len(card_history) == 2`、`card_history[0]["card"]["prompt"] == "p1"`、`card_history[1]["card"]["prompt"] == "p2"`；直接 `TeamRegistry(root=app.state.team_registry.root)` 读回的团队与成员字段同上；再用同一 `AGX_HOME` 新建第二个 `create_studio_app()` 与 `TestClient`，`GET /api/teams/{team_id}` 返回的成员 `card_version == 2` 且 `card_history` 长度 2。

### FR-2 Team API CRUD

- **FR-2**：WHEN 调用 `/api/teams` 的 `GET` / `POST` / `GET /{id}` / `PATCH /{id}` / `DELETE /{id}`，THEN 响应形状、字段、状态码严格符合 C-01；重名返回 409 `team_name_conflict`；团队不存在返回 404 `team_not_found`；未知字段或非法字段值返回 422；创建者以 `created_by` 记录操作者。
  - **AC-2.1**：`tests/test_team_api.py::test_create_list_get_rename_delete_team_via_api`。输入：`POST /api/teams` body `{"name":"产品研发组","description":"负责交付","norms":"先写测试","repo_bindings":[{"path":"/repo/a","kind":"git"}],"cloud_env":{"region":"cn"}}`；随后 `GET /api/teams`、`GET /api/teams/{id}`、`PATCH /api/teams/{id}` body `{"name":"新名字","norms":"新规范"}`、`DELETE /api/teams/{id}`。断言：POST 200 且响应键集合为 `{"team"}`，`team` 含 `id/scope/name/description/norms/repo_bindings/cloud_env/created_by/created_at/updated_at`，`scope == "local"`、`created_by == "local-owner"`；列表 200 且键集合为 `{"teams"}`，含刚建团队；详情 200 且键集合为 `{"team","members"}`、`members == []`；PATCH 200 且 `team["name"] == "新名字"`、`team["norms"] == "新规范"`、其余字段保留；DELETE 200 且响应等于 `{"ok": True}`；删除后 `GET /api/teams/{id}` 404 且 `detail == "team_not_found"`，列表为空。
  - **AC-2.2**：`tests/test_team_api.py::test_team_duplicate_name_409`。输入：先建 `{"name":"研发组"}`；再建 `{"name":"研发组"}`；再建 `{"name":"另一个组"}` 后 PATCH 为 `{"name":"研发组"}`。断言：第二次创建 409 且 `detail == "team_name_conflict"`；改名 409 且 `detail == "team_name_conflict"`；列表仍为 2 个团队。
  - **AC-2.3**：`tests/test_team_api.py::test_team_not_found_404_and_invalid_fields_422`。输入：对 `team_id="missing"` 分别 `GET /api/teams/missing`、`PATCH /api/teams/missing` body `{"name":"x"}`、`DELETE /api/teams/missing`、`GET /api/teams/missing/members`；再 `POST /api/teams` body 分别为 `{"name":""}`、`{"name":"x","bogus":1}`、`{"name":"x","scope":"org"}`、`{"name":"x","repo_bindings":"bad"}`、`{"name":"x","cloud_env":[]}`；建一个正常团队 `{"name":"正常队"}` 后对其分别 `PATCH` body `{"bogus":1}` 与 `{"name":""}`。断言：上述缺失团队的 4 个请求均为 404 且 `detail == "team_not_found"`；非法 POST / PATCH 全部 422；非法请求不产生或修改团队（`GET /api/teams` 只有「正常队」且名字仍为「正常队」）。
  - **AC-2.4**：`tests/test_team_registry.py::test_create_team_validates_fields` 与 `test_update_and_delete_team`。输入：`create_team` 依次给空名 `"   "`、`scope="org"`、`repo_bindings=[{"path":"/a"}]`（缺 `kind`）、`repo_bindings=[{"path":"","kind":"git"}]`、`cloud_env=["x"]`；另建 `name="初始"`、`actor="alice"`，用 `actor="alice"` 改 `name/description/norms/repo_bindings/cloud_env`，用 `actor="bob"` 改与删，再改回已存在名，最后由 `alice` 删除。断言：非法输入各抛 `TeamValidationError`；合法改名与字段更新生效且 YAML 同步；`bob` 改 / 删抛 `TeamPermissionDeniedError`（`code == "mentor_permission_denied"`）；改名冲突抛 `TeamNameConflictError`（`code == "team_name_conflict"`）；`alice` 删除后 `get_team` 返回 `None` 且目录不存在。

### FR-3 TeamMember CRUD 与校验

- **FR-3**：WHEN 调用成员列表、创建、修改非工牌字段、删除接口，THEN 成员字段完整落盘并返回；`member_kind` 只接受 `agent` / `human` 且对应 id 必填；未知字段与非法值返回 422；团队 / 成员不存在按 C-02 返回 404；成员管理只允许团队创建者。
  - **AC-3.1**：`tests/test_team_api.py::test_member_create_list_patch_delete_and_validation`。输入：以 `actor="alice"` 建队 `{"name":"团队A","actor":"alice"}`；`POST /api/teams/{id}/members` body `{"member_kind":"agent","avatar_id":"av-1","role_key":"dev","role_name":"开发","co_mentors":["carol"],"card":{"prompt":"p1","tools":["bash"]},"actor":"alice"}`；`GET` 成员列表；`PATCH` 成员 `{"role_name":"高级开发","actor":"alice"}`；`DELETE ?actor=alice`；再尝试 `PATCH` 已删成员。另对同一团队发非法创建（以下非法 body 一律带 `"actor":"alice"`，以满足 D6「权限检查先于字段校验」的顺序）：`{"member_kind":"agent","actor":"alice"}`（缺 `avatar_id`）、`{"member_kind":"human","actor":"alice"}`（缺 `user_id`）、`{"member_kind":"robot","avatar_id":"a","actor":"alice"}`、`{"member_kind":"agent","avatar_id":"a","bogus":1,"actor":"alice"}`、`{"member_kind":"human","user_id":"u1","co_mentors":"carol","actor":"alice"}`、以及 `actor="bob"` 的合法 body。断言：创建 200 且响应键集合为 `{"member"}`，`mentor_user_id == "alice"`、`co_mentors == ["carol"]`、`card_version == 1`、`card == {"prompt":"p1","tools":["bash"],"skills":[],"brains":[]}`、`card_history` 长度 1 且 `card_history[0] == {"version":1,"card":<同 card>,"updated_by":"alice","updated_at":<非空>}`；列表 200 且 `{"members":[member]}`；PATCH 后 `role_name == "高级开发"`、`card_version == 1`、历史长度 1；DELETE 返回 `{"ok":True}` 后列表为空；已删成员 PATCH 404 `detail == "team_member_not_found"`；非法创建分别 422（`bob` 的合法 body 为 403 `mentor_permission_denied`）；对不存在团队创建成员 404 `detail == "team_not_found"`；对不存在成员 PATCH / DELETE 404 `detail == "team_member_not_found"`。
  - **AC-3.2**：`tests/test_team_registry.py::test_create_member_validation_and_persistence`。输入：`registry` 建队 `name="团队A"`、`actor="alice"`；分别调用 `create_member`：agent 缺 `avatar_id`、human 缺 `user_id`、`member_kind="robot"`、合法 agent 但 `card={"prompt":"p","unknown":1}`、合法 agent 但 `co_mentors="carol"`、`actor="bob"` 的合法请求、合法请求 `member_kind="agent", avatar_id="av-1", role_key="dev", role_name="开发", card={"prompt":"p","tools":["bash"]}, actor="alice"`。断言：前五类抛 `TeamValidationError`；`bob` 抛 `TeamPermissionDeniedError`；合法结果字段符合 C-02 全字段，`mentor_user_id == "alice"`、`card_version == 1`、`card == {"prompt":"p","tools":["bash"],"skills":[],"brains":[]}`、`card_history[0]["version"] == 1`、`card_history[0]["updated_by"] == "alice"`；`members.yaml` 的 `yaml.safe_load` 是单元素列表且等于 `member.to_dict()`；新建 `TeamRegistry(root=root)` 读回一致。

### FR-4 工牌版本、diff 与 rollback

- **FR-4**：WHEN 修改成员 `card`，THEN `card_version` 递增 1 并向 `card_history` 追加新版本，旧历史原样保留；WHEN 调用 diff，THEN 返回当前版本到指定历史版本的字段级 `before/after`；WHEN 调用 rollback，THEN 追加一条内容等于目标历史版本的新版本，不回删历史；WHEN 指定版本不存在，THEN 返回 404 `card_version_not_found`。
  - **AC-4.1**：`tests/test_team_api.py::test_member_card_update_diff_and_rollback_via_api`。输入：`team_client` 建队 `{"name":"团队B","actor":"alice"}`；建成员 `{"member_kind":"agent","avatar_id":"av-1","card":{"prompt":"v1","tools":["a"],"skills":[],"brains":[]},"actor":"alice"}`；PATCH card 为 `{"prompt":"v2","tools":["a","b"],"skills":["s"],"brains":[]}` 且 `actor="alice"`；`GET .../card/diff?version=1`；`GET .../card/diff?version=2`；`GET .../card/diff?version=9`；`GET .../card/diff?version=abc`；`POST .../card/rollback` body `{"version":1,"actor":"alice"}`；`GET .../card/diff?version=2`。断言：PATCH 200，`card_version == 2`、`card` 为 v2、`card_history` 长度 2 且 `card_history[0]["card"]` 仍为 v1；diff?version=1 返回 `from_version == 2`、`to_version == 1`、`changes == [{"field":"prompt","before":"v2","after":"v1"},{"field":"tools","before":["a","b"],"after":["a"]},{"field":"skills","before":["s"],"after":[]}]`（`brains` 相等不出现，顺序固定）；diff?version=2 返回 `changes == []`；diff?version=9 404 且 `detail == "card_version_not_found"`；diff?version=abc 422；rollback 200，`member["card_version"] == 3`、`member["card"] == {"prompt":"v1","tools":["a"],"skills":[],"brains":[]}`、`card_history` 长度 3、版本序列 `[1,2,3]`、`card_history[0]` 与 `card_history[1]` 内容不变、`card_history[2]["updated_by"] == "alice"`；随后 diff?version=2 返回 `from_version == 3`、`to_version == 2`、`changes` 含 `prompt` 的 `before == "v1"`、`after == "v2"` 与 `tools` 的 `before == ["a"]`、`after == ["a","b"]`；`members.yaml` 读回成员 `card_version == 3` 且历史长度 3。
  - **AC-4.2**：`tests/test_team_registry.py::test_update_card_appends_version_and_history`。输入：建队 `actor="alice"`，建成员 `mentor_user_id="alice"`、`card={"prompt":"p1"}`；`update_member` 以 `actor="alice"` 改 `card={"prompt":"p2","tools":["bash","search"],"skills":["s1"],"brains":["b1"]}`；再以 `actor="bob"` 改 `card={"prompt":"p3"}`；再以 `actor="alice"` 改 `{"role_name":"高级开发"}`。断言：第一次更新后 `card_version == 2`，`card_history` 长度 2，`card_history[0]["card"] == {"prompt":"p1","tools":[],"skills":[],"brains":[]}`，`card_history[1]["card"]` 等于当前 `card` 且 `card_history[1]["updated_by"] == "alice"`；`bob` 抛 `TeamPermissionDeniedError`；仅改 `role_name` 后 `card_version` 仍为 2、历史长度 2；重建 `TeamRegistry` 读回 `card_version == 2` 与相同历史。
  - **AC-4.3**：`tests/test_team_registry.py::test_diff_card_reports_field_changes`。输入：建成员 v1 `card={"prompt":"old","tools":["a"],"skills":[],"brains":[]}`；改 card 为 `{"prompt":"new","tools":["a","b"],"skills":["s"],"brains":[]}` 得 v2；调用 `diff_card(team_id, member_id, 1)`、`diff_card(..., 2)`、`diff_card(..., 99)`。断言：version 1 返回 `{"from_version": 2, "to_version": 1, "changes": [{"field":"prompt","before":"new","after":"old"},{"field":"tools","before":["a","b"],"after":["a"]},{"field":"skills","before":["s"],"after":[]}]}`；version 2 返回 `changes == []`；version 99 抛 `CardVersionNotFoundError`（`code == "card_version_not_found"`）。
  - **AC-4.4**：`tests/test_team_registry.py::test_rollback_appends_new_version_and_keeps_history`。输入：建成员 v1 `card={"prompt":"A"}`；依次更新为 `{"prompt":"B"}`（v2）、`{"prompt":"C"}`（v3）；`rollback_card(..., 1, actor="alice")`；再 `rollback_card(..., 1, actor="bob")`；再 `rollback_card(..., 99, actor="alice")`。断言：回滚后 `card_version == 4`、`card["prompt"] == "A"`、历史长度 4、版本序列 `[1,2,3,4]`、前三条 `card` 依次为 A/B/C 且未被改写、第四条 `card["prompt"] == "A"`、`updated_by == "alice"`；重建 registry 读回一致；`bob` 抛 `TeamPermissionDeniedError`；版本 99 抛 `CardVersionNotFoundError`。

### FR-5 导师权限与 actor 规则

- **FR-5**：WHEN 变更类请求携带 `actor`（请求体优先于 query，缺省 `"local-owner"`），THEN 团队设置与成员管理只允许 `team.created_by`；改成员 `card` 与回滚只允许 `member.mentor_user_id` 或 `member.co_mentors` 中的 actor；无权限一律 403 `mentor_permission_denied`；读接口不受限；新增成员缺省导师为创建时的 actor。
  - **AC-5.1**：`tests/test_team_api.py::test_team_admin_permission_403`。输入：`POST /api/teams` body `{"name":"权限队","actor":"alice"}`；`PATCH /api/teams/{id}` body `{"norms":"x"}`（默认 actor）；`PATCH /api/teams/{id}?actor=alice` body `{"norms":"x"}`；`PATCH /api/teams/{id}?actor=bob` body `{"norms":"x","actor":"alice"}`；`DELETE /api/teams/{id}?actor=bob`；`DELETE /api/teams/{id}?actor=alice`。断言：默认 actor 与非创建者 `bob` 的 PATCH / DELETE 均 403 且 `detail == "mentor_permission_denied"`；query `actor=alice` 的 PATCH 200；query 为 `bob` 但 body `actor=alice` 的 PATCH 200（body 优先）；`alice` 的 DELETE 200；处理函数内角色判断不依赖 `AGX_DESKTOP_TOKEN`。
  - **AC-5.2**：`tests/test_team_api.py::test_mentor_and_co_mentor_permissions_via_api`。输入：建队 `actor="alice"`；建成员 `{"member_kind":"agent","avatar_id":"av-1","mentor_user_id":"alice","co_mentors":["carol"],"card":{"prompt":"v1"},"actor":"alice"}`；PATCH card `{"card":{"prompt":"v2"},"actor":"carol"}`；PATCH card `{"card":{"prompt":"v3"},"actor":"dave"}`；PATCH 成员 `{"mentor_user_id":"erin","actor":"alice"}`；PATCH card `{"card":{"prompt":"v4"},"actor":"alice"}`；PATCH card `{"card":{"prompt":"v5"},"actor":"erin"}`；rollback `{"version":1,"actor":"erin"}`。断言：`carol` 改 card 200 且 `card_version == 2`；`dave` 403 `detail == "mentor_permission_denied"`；`alice` 改导师 200（`mentor_user_id == "erin"`）；此后 `alice` 改 card 403，`erin` 改 card 200（`card_version == 3`），`erin` rollback 200（`card_version == 4`、`card["prompt"] == "v1"`、`card_history` 长度 4 且版本序列 `[1,2,3,4]`、前三条保留 v1/v2/v5）。
  - **AC-5.3**：`tests/test_team_registry.py::test_co_mentor_can_update_card_and_mentor_default_actor`。输入：不传 actor 建队 → 断言 `created_by == "local-owner"`；不传 `mentor_user_id` 建成员 → 断言 `mentor_user_id == "local-owner"`；另建成员 `mentor_user_id="alice"`、`co_mentors=["carol"]`，以 `carol` 改 card 成功、以 `dave` 改 card 抛 `TeamPermissionDeniedError`；管理员 `alice` 改 `mentor_user_id="erin"` 成功；随后以 `alice` 改 card 抛 `TeamPermissionDeniedError`，以 `erin` 改 card 成功。

### FR-6 开关 `AGX_TEAM_SPACE`

- **FR-6**：WHEN `AGX_TEAM_SPACE` 未设置或不为 `"0"` / `"false"`，THEN `/api/teams*` 路由在 `create_studio_app()` 时被注册并可访问；WHEN 值为 `"0"` 或 `"false"`（忽略大小写与首尾空白），THEN 不注册 `/api/teams*` 路由、所有 `/api/teams*` 请求返回 404、不创建 `teams` 目录、不设置 `app.state.team_registry`，且 `/api/groups` 仍返回 200。
  - **AC-6.1**：`tests/test_team_api.py::test_team_space_switch_off_returns_404`。输入：对 `value in ("0", "false", " FALSE ")`，每次设置 `AGX_HOME=tmp_path / "agx_off"`、`AGX_TEAM_SPACE=value` 后调用 `create_studio_app()` 并建 `TestClient`，请求 `GET /api/teams`、`POST /api/teams` body `{"name":"X"}`、`GET /api/teams/abc/members`、`GET /api/groups`。断言：前三个请求状态码均 404；`/api/groups` 200；`(tmp_path / "agx_off" / "teams").exists() is False`；`getattr(app.state, "team_registry", None) is None`。随后删除 `AGX_TEAM_SPACE` 新建 app，断言 `GET /api/teams` 200 且响应 `{"teams": []}`。
  - **AC-6.2**：`tests/test_team_api.py::test_avatar_config_and_groups_routes_untouched`。输入：`team_client`（开关开启）。断言：`"mentor_user_id" not in AvatarConfig.__dataclass_fields__` 且 `"card_history" not in AvatarConfig.__dataclass_fields__` 且 `"co_mentors" not in AvatarConfig.__dataclass_fields__`；`GET /api/avatars` 200；`GET /api/groups` 200 且响应 `ok is True`。

### FR-7 兼容与隔离

- **FR-7**：WHEN 本子规划改动落地，THEN 现有群接口与数字专家接口行为不变；测试只写 `tmp_path` 下的 `AGX_HOME`，不写真实 `~/.agenticx`；`server.py` 冷启动无 import 错误且核心路由可用。
  - **AC-7.1**：现有回归测试 `tests/test_group_human_members.py` 与 `tests/test_work_item_api.py` 保持通过（列入完成判定命令）。
  - **AC-7.2**：冷启动冒烟（见「测试命令」）全部返回 200，且 `POST /api/teams` 能建队读回。

### NFR

- **NFR-1 冷启动安全**：`agenticx/studio/server.py` 不新增顶部 import；`agenticx.studio.team_routes` 与 `agenticx.team` 的导入放在 `create_studio_app()` 的注册段内（延迟导入）；实施后必须执行冷启动冒烟，`/api/health`、`/api/session`、`/api/avatars`、`/api/sessions` 返回 200。
- **NFR-2 依赖零新增**：只使用标准库、`pyyaml`、`fastapi`、`pydantic`（间接）、`httpx`/`fastapi.testclient`（测试）；不改 `pyproject.toml`。
- **NFR-3 测试隔离**：新增测试不读取也不写入真实 `~/.agenticx`；所有落盘路径经 `tmp_path` 或 `AGX_HOME=tmp_path/...` 注入；`tests/conftest.py` 的 `_guard_real_agenticx_home` 不报错。
- **NFR-4 路径安全**：`team_id`、`member_id` 仅允许 `[A-Za-z0-9_-]`；非法 id 一律按不存在返回 404，不把用户输入拼进文件路径。
- **NFR-5 错误契约**：404 / 409 / 403 的 `detail` 字符串与 C-01 / C-02 完全一致；422 返回字符串消息；所有路由在设置 `AGX_DESKTOP_TOKEN` 时按现有 `check_token` 规则鉴权。

## 测试命令

以下命令均在仓库根目录 `/Users/damonli/myWork/AgenticX` 执行，解释器 `/opt/miniconda3/bin/python3`（Python 3.13，pytest 9.1.0）。

```bash
/opt/miniconda3/bin/python3 -m pytest tests/test_team_registry.py -q --no-cov
/opt/miniconda3/bin/python3 -m pytest tests/test_team_api.py -q --no-cov
/opt/miniconda3/bin/python3 -m pytest tests/test_group_human_members.py tests/test_work_item_api.py -q --no-cov
```

冷启动冒烟（改 `server.py` 后必跑；用临时 `AGX_HOME` 避免写真实目录）：

```bash
AGX_HOME="$(mktemp -d)" .venv/bin/agx serve --host 127.0.0.1 --port 8769
```

另开终端：

```bash
for path in /api/health /api/session /api/avatars /api/sessions; do
  curl -s -o /dev/null -w "$path %{http_code}\n" "http://127.0.0.1:8769$path"
done
curl -s -X POST http://127.0.0.1:8769/api/teams -H 'Content-Type: application/json' -d '{"name":"smoke-team"}'
curl -s http://127.0.0.1:8769/api/teams
```

预期：四个 GET 均为 `200`；POST 返回含 `"team"` 的 JSON 且 `name == "smoke-team"`；GET 返回的 `teams` 含该团队。未设置 `AGX_DESKTOP_TOKEN`；若设置了，上述 curl 需带 `X-AGX-Desktop-Token` 头。完成后 Ctrl-C 结束进程。

## 完成判定

一条命令，退出码 0 即完成：

```bash
cd /Users/damonli/myWork/AgenticX && /opt/miniconda3/bin/python3 -m pytest tests/test_team_registry.py tests/test_team_api.py tests/test_group_human_members.py tests/test_work_item_api.py -q --no-cov
```

附加人工核对项（评审时执行）：冷启动冒烟四路由 200 且 `/api/teams` 建队读回成功；`git status --short` 只出现本规划「越界边界」列出的文件与 plan 文件本身。

## 回滚方式

- **运行时回滚**：设置 `AGX_TEAM_SPACE=0`（或 `false`）后重启 Studio，`/api/teams*` 全部 404，旧群聊与数字专家行为不变；无需删除磁盘数据。
- **代码回滚**：回退本规划对应提交，删除 `agenticx/team/`、`agenticx/studio/team_routes.py`、`tests/test_team_registry.py`、`tests/test_team_api.py` 并还原 `agenticx/studio/server.py` 的插入块即可。本规划不改任何既有数据文件、不做数据迁移；已写入 `<agx_home>/teams/` 的目录在回退后无代码读取，可保留或手工删除。

## 越界边界

允许改动的文件范围（通配符，一行一个）：

```text
agenticx/team/__init__.py
agenticx/team/registry.py
agenticx/studio/team_routes.py
agenticx/studio/server.py
tests/test_team_registry.py
tests/test_team_api.py
```

不得触碰的文件 / 函数 / 代码块：

- `agenticx/avatar/registry.py`（`AvatarConfig`、`AvatarRegistry` 一律不改）；`agenticx/avatar/group_chat.py`、`agenticx/avatar/group_members.py`、`agenticx/runtime/group_router.py`。
- `agenticx/studio/server.py` 中除「改动清单 4」插入块以外的一切内容，特别是顶部 import 区（第 1-158 行）、`_desktop_auth_guard`（2215-2227）、`_check_token`（2457-2461）、`# --- Group Chat CRUD ---` 到 `delete_group` 的 `/api/groups*` 路由块（8398-8884）、`/api/avatars` 路由块（7471 起）、`/api/health`（6059-6062）。
- `tests/test_group_human_members.py`、`tests/test_work_item_api.py` 等既有测试文件；`tests/conftest.py`。
- `agenticx/runtime/*`（含 `team_manager.py`、`group_router.py`）、`agenticx/studio/session_manager.py`、`agenticx/studio/storage/*`。
- `desktop/*`、`enterprise/*`、`packaging/*`、`pyproject.toml`。
- master plan 文件 `.cursor/plans/2026-12-18-near-agent-team-master.plan.md` 及其它子规划文件。

清单以外的改动一律先停下询问；不得顺手修改任何未列出的文件。
